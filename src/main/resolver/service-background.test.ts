/**
 * The free lookup of a track that has reached a verdict outlives the track (D-032: "the channel
 * lookup finishes in the background and the track is scored again when it arrives"): it is
 * scored and saved silently, at most a few run at once, a track that comes back takes its
 * lookup back, and `stop()` calls them all off. A track with no verdict is still called off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { UNITS_PER_DAY } from './core';
import { channelIdOf } from './core/testing';
import { FREE_HEAD_START_MS, START_WAIT_MS } from './decisions';
import { BACKGROUND_LOOKUPS_MAX } from './service';
import type { OfficialChannel } from './types';
import {
  closeHarnesses,
  freeLink,
  GOLGE_CHANNEL,
  harness,
  IDS,
  OTHER,
  SOKAK,
  song,
  THIRD,
  TODAY,
  type Harness,
} from './test-support';

afterEach(closeHarnesses);

const KUZEY_CHANNEL: OfficialChannel = {
  channelId: channelIdOf('Kuzey Plak'),
  source: 'musicbrainz',
};
const SETTLE_MS = START_WAIT_MS + FREE_HEAD_START_MS;

/** SOKAK resolved by a search, its lookup still waiting for the channel (at 20 s). */
async function settledWithSlowLookup(h: Harness, channel = KUZEY_CHANNEL): Promise<void> {
  h.free.plan(SOKAK.uri, { afterMs: 20_000, channels: [channel], complete: true });
  h.youtube.searchAnswers.push([IDS.official, IDS.label, IDS.live]);
  h.service.setTrack(SOKAK);
  await h.clock.advance(SETTLE_MS);
  expect(h.shown()).toBe(IDS.official);
}

function lookupOf(h: Harness, uri: string) {
  const lookup = h.free.lookups.find((l) => l.uri === uri);
  if (lookup === undefined) throw new Error('never looked up');
  return lookup;
}

describe('a settled track that is skipped', () => {
  it('keeps its lookup, and scores and saves what it says, without a word to the UI', async () => {
    const h = harness();
    await settledWithSlowLookup(h);
    h.service.setTrack(OTHER);
    expect(lookupOf(h, SOKAK.uri).signal?.aborted).toBe(false);
    await h.clock.advance(SETTLE_MS);
    const pushed = h.snapshots.length;

    await h.clock.advance(20_000);
    const stored = h.store.getTrack(SOKAK.uri);
    expect(stored?.chosenVideoId).toBe(IDS.label);
    expect(stored?.officialChannels).toEqual([KUZEY_CHANNEL]);
    expect(h.snapshots.slice(pushed).filter((s) => JSON.stringify(s).includes(SOKAK.uri))).toEqual(
      [],
    );
    expect(h.snapshots).toHaveLength(pushed);
  });

  it('asks YouTube about a new link only within the guard', async () => {
    const allowed = harness();
    allowed.free.plan(SOKAK.uri, freeLink(IDS.reupload, 20_000), {
      afterMs: 21_000,
      complete: true,
    });
    allowed.youtube.searchAnswers.push([IDS.official]);
    allowed.service.setTrack(SOKAK);
    await allowed.clock.advance(SETTLE_MS);
    allowed.service.setTrack(OTHER);
    const before = allowed.youtube.videoCalls.length;
    await allowed.clock.advance(25_000);
    expect(allowed.youtube.videoCalls.slice(before).map((c) => c.videoIds)).toContainEqual([
      IDS.reupload,
    ]);

    const spent = harness();
    spent.free.plan(SOKAK.uri, freeLink(IDS.reupload, 20_000), { afterMs: 21_000, complete: true });
    spent.youtube.searchAnswers.push([IDS.official]);
    spent.service.setTrack(SOKAK);
    await spent.clock.advance(SETTLE_MS);
    spent.store.addQuota(TODAY, { units: UNITS_PER_DAY });
    spent.service.setTrack(OTHER);
    const sent = spent.youtube.videoCalls.length;
    await spent.clock.advance(25_000);
    expect(spent.youtube.videoCalls).toHaveLength(sent);
    // Scored without facts all the same, and saved: the official video stays first.
    const stored = spent.store.getTrack(SOKAK.uri);
    expect(stored?.chosenVideoId).toBe(IDS.official);
    expect(stored?.candidates.find((c) => c.videoId === IDS.reupload)?.factsFetchedAt).toBeNull();
  });

  it('is not kept when the track had no verdict yet', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 20_000, channels: [KUZEY_CHANNEL], complete: true });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS / 2);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'free-sources' });

    h.service.setTrack(OTHER);
    expect(lookupOf(h, SOKAK.uri).signal?.aborted).toBe(true);
    await h.clock.advance(30_000);
    expect(h.store.getTrack(SOKAK.uri)).toBeNull();
  });

  it(`keeps at most ${String(BACKGROUND_LOOKUPS_MAX)}, calling off the oldest`, async () => {
    const h = harness();
    const tracks = [
      SOKAK,
      OTHER,
      THIRD,
      song(4, 'Dördüncü', 'Gölge', 200),
      song(5, 'Beşinci', 'Gölge', 200),
    ];
    for (const track of tracks) {
      h.free.plan(track.uri, { afterMs: 60_000, complete: true });
      h.youtube.searchAnswers.push([IDS.official]);
    }
    for (const track of tracks) {
      h.service.setTrack(track);
      await h.clock.advance(SETTLE_MS);
    }
    // The last is playing; the four before it were skipped after their verdicts.
    const aborted = tracks.map((track) => lookupOf(h, track.uri).signal?.aborted);
    expect(aborted).toEqual([true, false, false, false, false]);
    expect(BACKGROUND_LOOKUPS_MAX).toBe(3);
  });

  it('is all called off by stop()', async () => {
    const h = harness();
    await settledWithSlowLookup(h);
    h.service.setTrack(OTHER);
    await h.clock.advance(SETTLE_MS);
    h.service.stop();
    expect(lookupOf(h, SOKAK.uri).signal?.aborted).toBe(true);
    expect(h.clock.pendingCount).toBe(0);
    await h.clock.advance(60_000);
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.official);
  });
});

describe('a skipped track that comes back while its lookup runs', () => {
  it('shows the stored pick at once, and changes it when the channel arrives', async () => {
    const h = harness();
    await settledWithSlowLookup(h);
    h.service.setTrack(OTHER);
    await h.clock.advance(SETTLE_MS);

    h.service.setTrack(SOKAK);
    expect(h.match()).toMatchObject({ status: 'matched', cached: true });
    expect(h.shown()).toBe(IDS.official);
    // The same lookup, not a new one.
    expect(h.free.lookups.filter((l) => l.uri === SOKAK.uri)).toHaveLength(1);

    await h.clock.advance(20_000);
    expect(h.shown()).toBe(IDS.label);
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.label);
  });

  it('does not override what the user did on this play', async () => {
    const h = harness();
    await settledWithSlowLookup(h, GOLGE_CHANNEL);
    h.service.setTrack(OTHER);
    await h.clock.advance(SETTLE_MS);

    h.service.setTrack(SOKAK);
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    expect(h.shown()).toBe(IDS.label);
    // With the channel the live take outranks the label's upload; the user is looking at that.
    await h.clock.advance(20_000);
    expect(h.shown()).toBe(IDS.label);
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.live);
  });

  it('is shown the answer of a lookup that finished just before it came back', async () => {
    const h = harness();
    // An editor's link to the label's upload arrives at 20 s and outranks the search's pick.
    h.free.plan(SOKAK.uri, freeLink(IDS.label, 20_000, 'musicbrainz'), {
      afterMs: 20_000,
      complete: true,
    });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(SETTLE_MS);
    expect(h.shown()).toBe(IDS.official);

    h.youtube.latencyMs = 5_000;
    h.service.setTrack(OTHER);
    // The lookup started after the wait: it completes 20 s later, and its link is being checked.
    await h.clock.advance(START_WAIT_MS + 20_000 - SETTLE_MS + 1);
    h.service.setTrack(SOKAK);
    expect(h.shown()).toBe(IDS.official);

    await h.clock.advance(5_000);
    expect(h.shown()).toBe(IDS.label);
    expect(h.match()).toMatchObject({ status: 'matched', index: 0 });
  });
});
