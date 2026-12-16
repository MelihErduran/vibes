/**
 * The sync offset in the resolver service: every video shown carries the offset in force for
 * it (the user's, or the first guess), and the user's four ways of changing it change that and
 * nothing else. Every action names a track and a video; one for anything but what is showing
 * is ignored.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_OFFSET_SECONDS } from '@shared/sync';
import { channelIdOf } from './core/testing';
import { FREE_HEAD_START_MS, START_WAIT_MS } from './decisions';
import {
  closeHarnesses,
  harness,
  HOUR,
  IDS,
  known,
  OTHER,
  seedResolved,
  SOKAK,
  T0,
  type Harness,
} from './test-support';

afterEach(closeHarnesses);

const KUZEY_CHANNEL = { channelId: channelIdOf('Kuzey Plak'), source: 'musicbrainz' } as const;

/** SOKAK resolved by a search that found the official video, a label's upload and a live take. */
async function resolved(h: Harness = harness()): Promise<Harness> {
  h.youtube.searchAnswers.push([IDS.official, IDS.label, IDS.live]);
  h.service.setTrack(SOKAK);
  await h.clock.advance(START_WAIT_MS);
  expect(h.shown()).toBe(IDS.official);
  return h;
}

/** The offset the match carries now, or null when nothing is matched. */
function offsetOf(h: Harness) {
  const match = h.match();
  return match.status === 'matched' ? match.offset : null;
}

describe('the offset shown with a video', () => {
  it('is an unconfirmed first guess of 0 s for a music video nobody has set', async () => {
    const h = await resolved();
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'guess' });
    expect(h.store.getOffset(SOKAK.uri, IDS.official)).toBeNull();
  });

  it('is expected for a lyric video as long as the song', async () => {
    const h = await resolved();
    h.youtube.catalog.set(IDS.pasted, {
      ...known(IDS.pasted),
      title: 'Gölge - Sokak Lambası (Lyric Video)',
      durationSeconds: SOKAK.durationSeconds + 2,
    });
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    expect(h.match()).toMatchObject({ video: { kind: 'lyric-video' }, pinned: true });
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'expected' });
  });

  it("is the user's on a cached play, for the video it was set for", () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official, IDS.label], T0 - HOUR);
        store.setOffset(SOKAK, IDS.official, 4.2, T0 - HOUR);
      },
    });
    h.service.setTrack(SOKAK);
    expect(h.match()).toMatchObject({ status: 'matched', cached: true });
    expect(offsetOf(h)).toEqual({ seconds: 4.2, origin: 'user' });
  });

  it('follows the video through "wrong video", a pin, an unpin and back again', async () => {
    const h = await resolved();
    h.service.setOffset(SOKAK.uri, IDS.official, 3);
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    expect(h.shown()).toBe(IDS.label);
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'guess' });

    h.service.nudgeOffset(SOKAK.uri, IDS.label, -1);
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'guess' });

    h.service.unpinVideo(SOKAK.uri);
    expect(h.shown()).toBe(IDS.label);
    expect(offsetOf(h)).toEqual({ seconds: -1, origin: 'user' });

    // Pinning the turned-down video lifts the rejection: its offset was kept all along.
    await h.service.pinVideo(SOKAK.uri, IDS.official);
    expect(h.shown()).toBe(IDS.official);
    expect(offsetOf(h)).toEqual({ seconds: 3, origin: 'user' });
  });

  it('follows a re-score that changes the pick', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 20_000, channels: [KUZEY_CHANNEL], complete: true });
    h.youtube.searchAnswers.push([IDS.official, IDS.label]);
    h.store.setOffset(SOKAK, IDS.label, 7.5, T0);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
    expect(h.shown()).toBe(IDS.official);
    h.service.nudgeOffset(SOKAK.uri, IDS.official, 0.5);

    await h.clock.advance(20_000);
    expect(h.shown()).toBe(IDS.label);
    expect(offsetOf(h)).toEqual({ seconds: 7.5, origin: 'user' });
  });

  it('is the first guess when the store cannot read it, and the video still shows', async () => {
    const h = harness({
      wrapStore: (store) => ({
        ...store,
        getOffset: () => {
          throw new Error('SQLITE_IOERR');
        },
      }),
    });
    await resolved(h);
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'guess' });
    expect(h.events).toContainEqual({
      step: 'store-failed',
      trackUri: SOKAK.uri,
      detail: { during: 'read', name: 'Error' },
    });
  });
});

describe('changing the offset', () => {
  it('adds nudges up, in whole milliseconds, and keeps the result as the user’s', async () => {
    const h = await resolved();
    const pushed = h.snapshots.length;
    for (let i = 0; i < 10; i += 1) h.service.nudgeOffset(SOKAK.uri, IDS.official, 0.1);
    h.service.nudgeOffset(SOKAK.uri, IDS.official, 1);
    expect(offsetOf(h)).toEqual({ seconds: 2, origin: 'user' });
    expect(h.snapshots).toHaveLength(pushed + 11);
    expect(h.store.getOffset(SOKAK.uri, IDS.official)).toEqual({
      seconds: 2,
      at: T0 + START_WAIT_MS,
    });
  });

  it('stops a nudge at the limit, and sends nothing when that changes nothing', async () => {
    const h = await resolved();
    h.service.setOffset(SOKAK.uri, IDS.official, MAX_OFFSET_SECONDS - 0.5);
    h.service.nudgeOffset(SOKAK.uri, IDS.official, 1);
    expect(offsetOf(h)).toEqual({ seconds: MAX_OFFSET_SECONDS, origin: 'user' });
    const pushed = h.snapshots.length;
    h.service.nudgeOffset(SOKAK.uri, IDS.official, 1);
    expect(h.snapshots).toHaveLength(pushed);
  });

  it('sets "song starts now", confirms, and resets to the guess', async () => {
    const h = await resolved();
    h.service.confirmOffset(SOKAK.uri, IDS.official);
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'user' });
    expect(h.store.getOffset(SOKAK.uri, IDS.official)?.seconds).toBe(0);

    h.service.setOffset(SOKAK.uri, IDS.official, -12.3456);
    expect(offsetOf(h)).toEqual({ seconds: -12.346, origin: 'user' });

    h.service.resetOffset(SOKAK.uri, IDS.official);
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'guess' });
    expect(h.store.getOffset(SOKAK.uri, IDS.official)).toBeNull();
  });

  it('is remembered the next time the track plays', async () => {
    const h = await resolved();
    h.service.setOffset(SOKAK.uri, IDS.official, 5);
    h.service.setTrack(OTHER);
    h.service.setTrack(SOKAK);
    expect(h.match()).toMatchObject({ cached: true });
    expect(offsetOf(h)).toEqual({ seconds: 5, origin: 'user' });
  });

  it('changes nothing but the offset: not the video, not the stage, not the requests', async () => {
    const h = await resolved();
    const before = h.match();
    const requests = { ...h.youtube.requests };
    const lookups = h.free.lookups.length;
    h.service.nudgeOffset(SOKAK.uri, IDS.official, 1);
    expect(h.match()).toEqual({ ...before, offset: { seconds: 1, origin: 'user' } });
    await h.clock.advance(HOUR);
    expect(h.youtube.requests).toEqual(requests);
    expect(h.free.lookups).toHaveLength(lookups);
  });

  it('leaves a resolution under way alone', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 30_000, complete: true });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS / 2);
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    h.service.nudgeOffset(SOKAK.uri, IDS.pasted, 2);

    await h.clock.advance(30_000);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.official);
    expect(h.shown()).toBe(IDS.pasted);
    expect(offsetOf(h)).toEqual({ seconds: 2, origin: 'user' });
  });

  it('is not a say in the pick: a later answer may still change the video', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 20_000, channels: [KUZEY_CHANNEL], complete: true });
    h.youtube.searchAnswers.push([IDS.official, IDS.label]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
    h.service.confirmOffset(SOKAK.uri, IDS.official);
    await h.clock.advance(20_000);
    // As in service.test.ts without the confirm: the artist's channel moves the pick.
    expect(h.shown()).toBe(IDS.label);
  });

  it('changes nothing when the store cannot write it', async () => {
    const h = harness({
      wrapStore: (store) => ({
        ...store,
        setOffset: () => {
          throw new Error('SQLITE_FULL');
        },
      }),
    });
    await resolved(h);
    const pushed = h.snapshots.length;
    h.service.nudgeOffset(SOKAK.uri, IDS.official, 1);
    expect(offsetOf(h)).toEqual({ seconds: 0, origin: 'guess' });
    expect(h.snapshots).toHaveLength(pushed);
    expect(h.events.at(-1)).toEqual({
      step: 'store-failed',
      trackUri: SOKAK.uri,
      detail: { during: 'write', name: 'Error' },
    });
  });

  it('says in the trace what was done and where the offset is, and nothing that names anything', async () => {
    const h = await resolved();
    h.service.nudgeOffset(SOKAK.uri, IDS.official, 0.25);
    h.service.resetOffset(SOKAK.uri, IDS.official);
    expect(h.events.filter((event) => event.step === 'offset')).toEqual([
      { step: 'offset', trackUri: SOKAK.uri, detail: { action: 'nudge', ms: 250, origin: 'user' } },
      { step: 'offset', trackUri: SOKAK.uri, detail: { action: 'reset', ms: 0, origin: 'guess' } },
    ]);
    const details = JSON.stringify(h.events.map((event) => event.detail ?? null));
    for (const secret of [SOKAK.uri, SOKAK.name, SOKAK.artist, IDS.official]) {
      expect(details).not.toContain(secret);
    }
  });
});

describe('offset actions for anything but the video showing', () => {
  it('are ignored', async () => {
    const h = await resolved();
    const pushed = h.snapshots.length;
    h.service.nudgeOffset(OTHER.uri, IDS.official, 1);
    h.service.setOffset(SOKAK.uri, IDS.label, 1);
    h.service.confirmOffset(SOKAK.uri, 'not an id');
    h.service.resetOffset(OTHER.uri, IDS.official);
    h.service.nudgeOffset(SOKAK.uri, IDS.official, Number.NaN);
    h.service.setOffset(SOKAK.uri, IDS.official, MAX_OFFSET_SECONDS + 1);
    expect(h.snapshots).toHaveLength(pushed);
    expect(h.store.getOffset(SOKAK.uri, IDS.official)).toBeNull();
    expect(h.store.getOffset(SOKAK.uri, IDS.label)).toBeNull();
    expect(h.store.getTrack(OTHER.uri)).toBeNull();
    expect(h.events.filter((event) => event.step === 'ignored')).toHaveLength(6);
  });

  it('are ignored while there is no video', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.lyricsFan], []);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(h.match()).toMatchObject({ status: 'no-match' });
    h.service.confirmOffset(SOKAK.uri, IDS.lyricsFan);
    expect(h.store.getOffset(SOKAK.uri, IDS.lyricsFan)).toBeNull();
    expect(h.match()).toMatchObject({ status: 'no-match' });
  });
});
