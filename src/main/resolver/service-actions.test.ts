/**
 * The user's say in the resolver service: "wrong video", pinning a pasted link, unpinning, a
 * retry, the API key, and what the player reports. Every action names a track; one for a track
 * that is no longer playing is ignored.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { FREE_HEAD_START_MS, START_WAIT_MS } from './decisions';
import { PROBE_VIDEO_ID } from './youtube-gate';
import {
  closeHarnesses,
  freeLink,
  harness,
  HOUR,
  IDS,
  known,
  OTHER,
  seedResolved,
  SOKAK,
  T0,
  TODAY,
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

describe('"wrong video"', () => {
  it('turns the video down and steps to the next candidate', async () => {
    const h = await resolved();
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    expect(h.shown()).toBe(IDS.label);
    expect(h.match()).toMatchObject({ index: 0, count: 2, pinned: false });
    expect(h.store.getTrack(SOKAK.uri)?.rejections).toEqual([
      { videoId: IDS.official, at: T0 + START_WAIT_MS },
    ]);

    h.service.wrongVideo(SOKAK.uri, IDS.label);
    expect(h.shown()).toBe(IDS.live);
    expect(h.match()).toMatchObject({ index: 0, count: 1 });
  });

  it('is remembered the next time the track plays', async () => {
    const h = await resolved();
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    h.service.setTrack(OTHER);
    h.service.setTrack(SOKAK);
    expect(h.match()).toMatchObject({ status: 'matched', cached: true });
    expect(h.shown()).toBe(IDS.label);
  });

  it('looks further with the other queries when every candidate is turned down', async () => {
    const h = await resolved();
    h.youtube.searchAnswers.push([IDS.reupload]);
    for (const id of [IDS.official, IDS.label, IDS.live]) h.service.wrongVideo(SOKAK.uri, id);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'search' });
    await h.clock.advance(10_000);

    expect(h.youtube.searches.map((s) => s.q)).toEqual([
      'Gölge Sokak Lambası',
      'Gölge Sokak Lambası official video',
      'Gölge Sokak Lambası live session',
    ]);
    expect(h.match()).toEqual({
      status: 'no-match',
      trackUri: SOKAK.uri,
      reason: 'none-left',
      detail: null,
    });
    expect(h.store.getTrack(SOKAK.uri)?.noMatch?.reason).toBe('none-left');
  });

  it('shows what looking further found', async () => {
    const h = await resolved();
    h.youtube.catalog.set(IDS.pasted, {
      ...known(IDS.official),
      videoId: IDS.pasted,
      title: 'Gölge - Sokak Lambası (Official Music Video)',
    });
    h.youtube.searchAnswers.push([IDS.pasted]);
    for (const id of [IDS.official, IDS.label, IDS.live]) h.service.wrongVideo(SOKAK.uri, id);
    await h.clock.advance(10_000);
    expect(h.shown()).toBe(IDS.pasted);
    expect(h.match()).toMatchObject({ index: 0, count: 1 });
  });

  it('searches after all when the pick was a free link taken without one', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, freeLink(IDS.official, 300), { afterMs: 600, complete: true });
    h.youtube.searchAnswers.push([IDS.label]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 600);
    expect(h.youtube.requests.searches).toBe(0);

    h.service.wrongVideo(SOKAK.uri, IDS.official);
    await h.clock.advance(10_000);
    expect(h.youtube.searches.map((s) => s.q)).toEqual(['Gölge Sokak Lambası']);
    expect(h.shown()).toBe(IDS.label);
  });

  it('never sends the same query twice for one resolution', async () => {
    const h = await resolved();
    for (const id of [IDS.official, IDS.label, IDS.live]) h.service.wrongVideo(SOKAK.uri, id);
    await h.clock.advance(10_000);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'none-left' });
    expect(h.store.getTrack(SOKAK.uri)?.queriesRun).toBe(3);

    // Another play, a pin turned down: nothing is left, and every query was sent already.
    h.service.setTrack(OTHER);
    h.service.setTrack(SOKAK);
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    h.service.wrongVideo(SOKAK.uri, IDS.pasted);
    await h.clock.advance(10_000);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'none-left' });
    expect(h.youtube.requests.searches).toBe(3);
  });

  it("looks further from the store's count on a later play", async () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], T0 - HOUR, { queriesRun: 1 });
      },
    });
    h.service.setTrack(SOKAK);
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    await h.clock.advance(10_000);
    expect(h.youtube.searches.map((s) => s.q)).toEqual([
      'Gölge Sokak Lambası official video',
      'Gölge Sokak Lambası live session',
    ]);

    const done = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], T0 - HOUR, { queriesRun: 3 });
      },
    });
    done.service.setTrack(SOKAK);
    done.service.wrongVideo(SOKAK.uri, IDS.official);
    expect(done.match()).toMatchObject({ status: 'no-match', reason: 'none-left' });
    await done.clock.advance(10_000);
    expect(done.youtube.requests.searches).toBe(0);
  });

  it('says none are left, without a search, when no searches are left today', async () => {
    const h = await resolved();
    h.store.addQuota(TODAY, { searches: 94 });
    for (const id of [IDS.official, IDS.label, IDS.live]) h.service.wrongVideo(SOKAK.uri, id);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'none-left' });
    await h.clock.advance(HOUR);
    expect(h.youtube.requests.searches).toBe(1);
  });

  it('takes a turned-down pin off the screen while the track is still being resolved', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 30_000, complete: true });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS / 2);
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    expect(h.shown()).toBe(IDS.pasted);

    h.service.wrongVideo(SOKAK.uri, IDS.pasted);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'free-sources' });
    await h.clock.advance(5_000);
    expect(h.shown()).toBe(IDS.official);
  });

  it('on the pinned video, also removes the pin', async () => {
    const h = await resolved();
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    expect(h.shown()).toBe(IDS.pasted);
    h.service.wrongVideo(SOKAK.uri, IDS.pasted);
    expect(h.store.getTrack(SOKAK.uri)?.pin).toBeNull();
    expect(h.shown()).toBe(IDS.official);
    expect(h.match()).toMatchObject({ pinned: false });
  });
});

describe('pinning a pasted link', () => {
  it('refuses text that is not a video', async () => {
    const h = await resolved();
    for (const input of ['hello', 'https://example.com/watch?v=pastedVid01', '']) {
      expect(await h.service.pinVideo(SOKAK.uri, input)).toEqual({
        ok: false,
        reason: 'not-a-video',
      });
    }
  });

  it('refuses a link for a track that is no longer playing', async () => {
    const h = await resolved();
    expect(await h.service.pinVideo(OTHER.uri, IDS.pasted)).toEqual({
      ok: false,
      reason: 'track-changed',
    });
    expect(h.store.getTrack(SOKAK.uri)?.pin).toBeNull();
  });

  it('refuses it when the track changes while YouTube is asked', async () => {
    const h = await resolved();
    h.youtube.latencyMs = 1_000;
    const pinned = h.service.pinVideo(SOKAK.uri, IDS.pasted);
    h.service.setTrack(OTHER);
    await h.clock.advance(2_000);
    expect(await pinned).toEqual({ ok: false, reason: 'track-changed' });
    expect(h.store.getTrack(SOKAK.uri)?.pin).toBeNull();
  });

  it('refuses a video YouTube does not know', async () => {
    const h = await resolved();
    expect(await h.service.pinVideo(SOKAK.uri, IDS.gone)).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });

  it('refuses a video that cannot be embedded', async () => {
    const h = await resolved();
    expect(await h.service.pinVideo(SOKAK.uri, `youtu.be/${IDS.blocked}`)).toEqual({
      ok: false,
      reason: 'not-playable',
    });
    expect(h.shown()).toBe(IDS.official);
  });

  it('pins a link checked with YouTube, and lifts an earlier "wrong video" on it', async () => {
    const h = await resolved();
    h.service.wrongVideo(SOKAK.uri, IDS.label);
    expect(
      await h.service.pinVideo(SOKAK.uri, `https://www.youtube.com/watch?v=${IDS.label}`),
    ).toEqual({
      ok: true,
    });
    const match = h.match();
    expect(match).toMatchObject({ status: 'matched', pinned: true, index: 0 });
    if (match.status !== 'matched') throw new Error('not matched');
    expect(match.video.videoId).toBe(IDS.label);
    expect(match.video.title).toBe('Gölge - Sokak Lambası (Official Video)');
    expect(match.video.sources[0]).toBe('pasted');
    const stored = h.store.getTrack(SOKAK.uri);
    expect(stored?.pin?.videoId).toBe(IDS.label);
    expect(stored?.rejections).toEqual([]);
  });

  it('pins a video the scorer would never pick', async () => {
    const h = await resolved();
    expect(await h.service.pinVideo(SOKAK.uri, IDS.pasted)).toEqual({ ok: true });
    expect(h.shown()).toBe(IDS.pasted);
    expect(h.store.getVideoFacts([IDS.pasted]).get(IDS.pasted)?.title).toBe('Some Clip I Like');
  });

  it('pins on trust without a key, with nothing known about the video', async () => {
    const h = harness({ key: null });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 1_000);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'no-api-key' });

    expect(await h.service.pinVideo(SOKAK.uri, IDS.pasted)).toEqual({ ok: true });
    const match = h.match();
    expect(match).toMatchObject({ status: 'matched', pinned: true, index: 0, count: 1 });
    if (match.status !== 'matched') throw new Error('not matched');
    expect(match.video).toMatchObject({ videoId: IDS.pasted, title: null, durationSeconds: null });
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });

  it('says the video could not be pinned when the store fails', async () => {
    const h = harness({
      wrapStore: (store) => ({
        ...store,
        pinVideo: () => {
          throw new Error('SQLITE_FULL');
        },
      }),
    });
    await resolved(h);
    expect(await h.service.pinVideo(SOKAK.uri, IDS.pasted)).toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(h.shown()).toBe(IDS.official);
  });

  it('pins on trust when YouTube cannot be asked', async () => {
    const h = await resolved();
    h.youtube.videoAnswers.push({ kind: 'offline' });
    expect(await h.service.pinVideo(SOKAK.uri, IDS.pasted)).toEqual({ ok: true });
    expect(h.match()).toMatchObject({ pinned: true });
  });

  it('lets the player try again a video it failed on', async () => {
    const h = await resolved();
    h.store.markUnplayable(IDS.label, 150, T0);
    expect(await h.service.pinVideo(SOKAK.uri, IDS.label)).toEqual({ ok: true });
    expect(h.store.getUnplayable([IDS.label]).size).toBe(0);
    expect(h.shown()).toBe(IDS.label);
  });
});

describe('unpinning', () => {
  it("goes back to the resolver's own pick", async () => {
    const h = await resolved();
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    h.service.unpinVideo(SOKAK.uri);
    expect(h.shown()).toBe(IDS.official);
    expect(h.match()).toMatchObject({ pinned: false });
    expect(h.store.getTrack(SOKAK.uri)?.pin).toBeNull();
  });

  it('resolves the track when there is no pick to go back to', async () => {
    const h = harness({ key: null });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 1_000);
    await h.service.pinVideo(SOKAK.uri, IDS.pasted);
    h.service.unpinVideo(SOKAK.uri);
    // The "no key" verdict is still believed.
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'no-api-key' });
  });
});

describe('retry', () => {
  it('looks again at once for a track with no video', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.lyricsFan], [], [], [IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'nothing-found' });
    const stagesBefore = h.stages().length;

    h.service.retry(SOKAK.uri);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'free-sources' });
    await h.clock.advance(1_000);
    expect(h.stages().slice(stagesBefore)).not.toContain('waiting');
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.requests.searches).toBe(4);
  });

  it('is ignored for a track that has a video, or is no longer playing', async () => {
    const h = await resolved();
    const pushed = h.snapshots.length;
    h.service.retry(SOKAK.uri);
    h.service.retry(OTHER.uri);
    await h.clock.advance(HOUR);
    expect(h.snapshots).toHaveLength(pushed);
    expect(h.youtube.requests.searches).toBe(1);
  });
});

describe('the API key', () => {
  it('resolves at once a track that had no video for want of a key', async () => {
    const h = harness({ key: null });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 1_000);
    expect(h.service.current()).toMatchObject({
      apiKey: 'missing',
      match: { status: 'no-match', reason: 'no-api-key' },
    });

    expect(await h.service.setApiKey('  a-new-key  ')).toEqual({ ok: true, check: 'works' });
    expect(h.service.current().apiKey).toBe('works');
    expect(h.youtube.videoCalls[0]).toMatchObject({ key: 'a-new-key', videoIds: [PROBE_VIDEO_ID] });
    await h.clock.advance(1_000);
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.searches[0]?.key).toBe('a-new-key');
  });

  it('says at once why YouTube refused a new key, and looks for nothing with it', async () => {
    const h = harness({ key: null });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 1_000);
    h.youtube.videoAnswers.push({ kind: 'key-rejected', why: 'api-disabled' });
    expect(await h.service.setApiKey('a-key')).toEqual({ ok: true, check: 'refused' });
    expect(h.service.current()).toMatchObject({
      apiKey: 'rejected',
      apiKeyRefusal: 'api-disabled',
      match: { status: 'no-match', reason: 'no-api-key' },
    });
    await h.clock.advance(1_000);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 1 });

    // The API is enabled meanwhile: checking again finds the video without pasting the key.
    h.youtube.searchAnswers.push([IDS.official]);
    expect(await h.service.checkApiKey()).toBe('works');
    expect(h.service.current()).toMatchObject({ apiKey: 'works', apiKeyRefusal: null });
    await h.clock.advance(1_000);
    expect(h.shown()).toBe(IDS.official);
  });

  it('keeps a key it could not check, and tries it with the song', async () => {
    const h = harness({ key: null });
    h.youtube.videoAnswers.push({ kind: 'offline' });
    expect(await h.service.setApiKey('a-key')).toEqual({ ok: true, check: 'offline' });
    h.youtube.videoAnswers.push({ kind: 'busy', retryAfterMs: null });
    expect(await h.service.checkApiKey()).toBe('not-checked');
    expect(h.service.current()).toMatchObject({ apiKey: 'present', apiKeyRefusal: null });
  });

  it('checks no key when there is none', async () => {
    const h = harness({ key: null });
    expect(await h.service.checkApiKey()).toBe('not-checked');
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });

  it("says why a key was not stored, in the store's words, and checks none", async () => {
    const h = harness({ key: null });
    expect(await h.service.setApiKey('   ')).toEqual({ ok: false, reason: 'empty' });
    h.keys.answerSetWith('encryption-unavailable');
    expect(await h.service.setApiKey('k')).toEqual({
      ok: false,
      reason: 'encryption-unavailable',
    });
    h.keys.answerSetWith('write-failed');
    expect(await h.service.setApiKey('k')).toEqual({ ok: false, reason: 'write-failed' });
    expect(h.service.current().apiKey).toBe('missing');
    expect(h.youtube.requests.units).toBe(0);
  });

  it('clears the key, falling back to the one from the environment', () => {
    const alone = harness();
    alone.service.clearApiKey();
    expect(alone.service.current().apiKey).toBe('missing');

    const withFallback = harness({ fallback: 'fallback-key' });
    withFallback.service.clearApiKey();
    expect(withFallback.service.current().apiKey).toBe('present');
  });
});

describe('the player', () => {
  it('steps on when the video showing cannot be embedded', async () => {
    const h = await resolved();
    h.service.playerFailed(IDS.official, 150);
    expect(h.shown()).toBe(IDS.label);
    expect(h.store.getUnplayable([IDS.official]).get(IDS.official)?.code).toBe(150);
    // Remembered for every track: the next play skips it too.
    h.service.setTrack(OTHER);
    h.service.setTrack(SOKAK);
    expect(h.shown()).toBe(IDS.label);
  });

  it('marks a video that is not showing without changing what is', async () => {
    const h = await resolved();
    const pushed = h.snapshots.length;
    h.service.playerFailed(IDS.live, 101);
    expect(h.store.getUnplayable([IDS.live]).size).toBe(1);
    expect(h.snapshots).toHaveLength(pushed);
  });

  it("ignores errors that are not the video's fault", async () => {
    const h = await resolved();
    for (const code of [153, 0, -1]) h.service.playerFailed(IDS.official, code);
    expect(h.store.getUnplayable([IDS.official]).size).toBe(0);
    expect(h.shown()).toBe(IDS.official);
  });
});

describe('actions for a track that is no longer playing', () => {
  it('are ignored', async () => {
    const h = await resolved();
    const pushed = h.snapshots.length;
    h.service.wrongVideo(OTHER.uri, IDS.official);
    h.service.unpinVideo(OTHER.uri);
    h.service.retry(OTHER.uri);
    h.service.wrongVideo(SOKAK.uri, 'not an id');
    expect(h.snapshots).toHaveLength(pushed);
    expect(h.store.getTrack(SOKAK.uri)?.rejections).toEqual([]);
    expect(h.store.getTrack(OTHER.uri)).toBeNull();
  });
});
