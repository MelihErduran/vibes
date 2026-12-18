/**
 * What the library asks of the resolver service (controller.ts): to ask YouTube about a video
 * for any track, and to show the track that is playing again after the library wrote to the
 * store. The writes themselves are the library's (src/main/library/); here the test makes them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { START_WAIT_MS } from './decisions';
import { pinInStore } from './pinning';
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

/** SOKAK resolved by a search that found the official video, a label's upload and a live take. */
async function resolved(h: Harness = harness()): Promise<Harness> {
  h.youtube.searchAnswers.push([IDS.official, IDS.label, IDS.live]);
  h.service.setTrack(SOKAK);
  await h.clock.advance(START_WAIT_MS);
  expect(h.shown()).toBe(IDS.official);
  return h;
}

describe('asking YouTube about a video for any track', () => {
  it('costs one unit, stores nothing, and need not be about the track playing', async () => {
    const h = await resolved();
    const before = h.youtube.requests.units;
    expect(await h.service.checkVideo(OTHER, IDS.pasted)).toMatchObject({
      status: 'ok',
      facts: { videoId: IDS.pasted, title: known(IDS.pasted).title },
    });
    expect(h.youtube.requests.units).toBe(before + 1);
    expect(h.store.getVideoFacts([IDS.pasted]).size).toBe(0);
    expect(h.store.getTrack(OTHER.uri)).toBeNull();
    expect(h.shown()).toBe(IDS.official);
  });

  it('says when YouTube does not know the video, or will not play it here', async () => {
    const h = harness();
    expect(await h.service.checkVideo(SOKAK, IDS.gone)).toEqual({ status: 'not-found' });
    expect(await h.service.checkVideo(SOKAK, IDS.blocked)).toEqual({
      status: 'not-playable',
      rejected: 'not-embeddable',
    });
  });

  it('asks nobody without a key', async () => {
    const h = harness({ key: null });
    expect(await h.service.checkVideo(SOKAK, IDS.pasted)).toEqual({ status: 'ok', facts: null });
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });

  it('takes the video on trust when YouTube cannot be asked, or the id is none', async () => {
    const h = harness();
    h.youtube.videoAnswers.push({ kind: 'offline' });
    expect(await h.service.checkVideo(SOKAK, IDS.pasted)).toEqual({ status: 'ok', facts: null });
    expect(await h.service.checkVideo(SOKAK, 'not an id')).toEqual({ status: 'ok', facts: null });
  });

  it('asks nobody once the service is stopped', async () => {
    const h = harness();
    h.service.stop();
    expect(await h.service.checkVideo(SOKAK, IDS.pasted)).toEqual({ status: 'ok', facts: null });
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });
});

describe('after the library pinned or unpinned', () => {
  it('the track playing shows the pin, and goes back to its own pick without it', async () => {
    const h = await resolved();
    pinInStore(h.store, SOKAK, IDS.pasted, known(IDS.pasted), T0);
    h.service.storeChanged(SOKAK.uri, 'pin');
    expect(h.shown()).toBe(IDS.pasted);
    expect(h.match()).toMatchObject({ pinned: true, index: 0, count: 4 });

    h.store.unpinVideo(SOKAK.uri);
    h.service.storeChanged(SOKAK.uri, 'pin');
    expect(h.shown()).toBe(IDS.official);
    expect(h.match()).toMatchObject({ pinned: false, index: 0, count: 3 });
  });

  it('a pin for a track with no video shows at once', async () => {
    const h = harness({ key: null });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 1_000);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'no-api-key' });

    pinInStore(h.store, SOKAK, IDS.pasted, null, T0);
    h.service.storeChanged(SOKAK.uri, 'pin');
    expect(h.shown()).toBe(IDS.pasted);
  });
});

describe('after the library turned a video down, or allowed it again', () => {
  it('the video on screen stays when it was another one', async () => {
    const h = await resolved();
    h.store.rejectVideo(SOKAK, IDS.label, T0);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.shown()).toBe(IDS.official);
    expect(h.match()).toMatchObject({ index: 0, count: 2 });

    h.store.unrejectVideo(SOKAK.uri, IDS.label);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.shown()).toBe(IDS.official);
    expect(h.match()).toMatchObject({ index: 0, count: 3 });
  });

  it('the next candidate shows when it was the one on screen', async () => {
    const h = await resolved();
    h.store.rejectVideo(SOKAK, IDS.official, T0);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.shown()).toBe(IDS.label);
    expect(h.match()).toMatchObject({ index: 0, count: 2 });
  });

  it('a better video allowed again does not take the place of the one on screen', async () => {
    const h = await resolved();
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    expect(h.shown()).toBe(IDS.label);

    h.store.unrejectVideo(SOKAK.uri, IDS.official);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.shown()).toBe(IDS.label);
    expect(h.match()).toMatchObject({ index: 1, count: 3 });
  });

  it('looks further when the last one was turned down, as "wrong video" does', async () => {
    const h = await resolved();
    h.youtube.searchAnswers.push([IDS.reupload]);
    for (const id of [IDS.official, IDS.label, IDS.live]) h.store.rejectVideo(SOKAK, id, T0);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'search' });
    await h.clock.advance(10_000);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'none-left' });
  });

  it('a video allowed again shows for a track that had none left', () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], T0 - HOUR, { queriesRun: 3 });
      },
    });
    h.service.setTrack(SOKAK);
    h.store.rejectVideo(SOKAK, IDS.official, T0);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'none-left' });

    h.store.unrejectVideo(SOKAK.uri, IDS.official);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.shown()).toBe(IDS.official);
  });

  it('leaves a track with no video as it is when nothing became available', async () => {
    const h = harness({ key: null });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 1_000);
    const before = h.snapshots.length;
    h.store.rejectVideo(SOKAK, IDS.pasted, T0);
    h.service.storeChanged(SOKAK.uri, 'standing');
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'no-api-key' });
    expect(h.snapshots).toHaveLength(before);
  });
});

describe('after the library set or forgot an offset', () => {
  it('the video on screen has the offset now in force', async () => {
    const h = await resolved();
    h.store.setOffset(SOKAK, IDS.official, 12.5, T0);
    h.service.storeChanged(SOKAK.uri, 'offset');
    expect(h.shown()).toBe(IDS.official);
    expect(h.match()).toMatchObject({ offset: { seconds: 12.5, origin: 'user' } });

    h.store.clearOffset(SOKAK.uri, IDS.official);
    h.service.storeChanged(SOKAK.uri, 'offset');
    const match = h.match();
    if (match.status !== 'matched') throw new Error('not matched');
    expect(match.offset.origin).not.toBe('user');
  });

  it('changes nothing for an offset of a video that is not on screen', async () => {
    const h = await resolved();
    const before = h.snapshots.length;
    h.store.setOffset(SOKAK, IDS.label, 4, T0);
    h.service.storeChanged(SOKAK.uri, 'offset');
    expect(h.snapshots).toHaveLength(before);
  });
});

describe('a change for a track that is not playing', () => {
  it('shows nothing new: the store is read when the track plays', async () => {
    const h = await resolved();
    const before = h.snapshots.length;
    pinInStore(h.store, OTHER, IDS.pasted, known(IDS.pasted), T0);
    for (const change of ['pin', 'standing', 'offset'] as const) {
      h.service.storeChanged(OTHER.uri, change);
    }
    expect(h.snapshots).toHaveLength(before);

    h.service.setTrack(OTHER);
    expect(h.shown()).toBe(IDS.pasted);
    expect(h.match()).toMatchObject({ pinned: true, cached: true });
  });
});
