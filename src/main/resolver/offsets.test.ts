import { afterEach, describe, expect, it } from 'vitest';
import type { MatchedVideo } from '@shared/match';
import { MAX_OFFSET_SECONDS, type VideoOffset } from '@shared/sync';
import { MEMORY } from '../store/database';
import { openSqliteStore, type OpenedStore } from '../store/sqlite-store';
import {
  applyOffsetAction,
  firstGuess,
  isOffsetAction,
  offsetInForce,
  offsetTraceDetail,
  userOffsetAfter,
  type MatchedMatch,
} from './offsets';
import { SOKAK } from './test-support';

const GUESS: VideoOffset = { seconds: 0, origin: 'guess' };
const MINE: VideoOffset = { seconds: 2.5, origin: 'user' };

const stores: OpenedStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function memoryStore(): OpenedStore {
  const store = openSqliteStore(MEMORY);
  stores.push(store);
  return store;
}

/** A made-up video for the invented track SOKAK (214 s). */
function video(overrides: Partial<MatchedVideo> = {}): MatchedVideo {
  return {
    videoId: 'officialMV1',
    title: null,
    channelTitle: null,
    durationSeconds: 261,
    kind: 'music-video',
    score: 100,
    confidence: 0.9,
    reasons: [],
    sources: ['youtube-search'],
    ...overrides,
  };
}

function matched(offset: VideoOffset, shown = video()): MatchedMatch {
  return {
    status: 'matched',
    trackUri: SOKAK.uri,
    video: shown,
    index: 0,
    count: 1,
    pinned: false,
    cached: false,
    offset,
  };
}

describe('userOffsetAfter', () => {
  it('adds a nudge to the offset in force, whoever set it', () => {
    expect(userOffsetAfter(GUESS, { kind: 'nudge', deltaSeconds: 0.1 })).toBe(0.1);
    expect(userOffsetAfter(MINE, { kind: 'nudge', deltaSeconds: -1 })).toBe(1.5);
    expect(
      userOffsetAfter({ seconds: 0, origin: 'expected' }, { kind: 'nudge', deltaSeconds: 1 }),
    ).toBe(1);
  });

  it('keeps whole milliseconds, so many small nudges add up exactly', () => {
    let offset: VideoOffset = GUESS;
    for (let i = 0; i < 30; i += 1) {
      offset = {
        seconds: userOffsetAfter(offset, { kind: 'nudge', deltaSeconds: 0.1 }) ?? 0,
        origin: 'user',
      };
    }
    expect(offset.seconds).toBe(3);
    expect(userOffsetAfter(GUESS, { kind: 'set', seconds: 12.34567 })).toBe(12.346);
  });

  it('stops at the limit either way', () => {
    const near = { seconds: MAX_OFFSET_SECONDS - 0.5, origin: 'user' } as const;
    expect(userOffsetAfter(near, { kind: 'nudge', deltaSeconds: 1 })).toBe(MAX_OFFSET_SECONDS);
    expect(
      userOffsetAfter(
        { seconds: -MAX_OFFSET_SECONDS, origin: 'user' },
        {
          kind: 'nudge',
          deltaSeconds: -MAX_OFFSET_SECONDS,
        },
      ),
    ).toBe(-MAX_OFFSET_SECONDS);
  });

  it('sets, confirms what is in force, and forgets', () => {
    expect(userOffsetAfter(MINE, { kind: 'set', seconds: -30 })).toBe(-30);
    expect(userOffsetAfter(GUESS, { kind: 'confirm' })).toBe(0);
    expect(userOffsetAfter(MINE, { kind: 'confirm' })).toBe(2.5);
    expect(userOffsetAfter(MINE, { kind: 'reset' })).toBeNull();
  });

  it('never makes -0', () => {
    const seconds = userOffsetAfter(
      { seconds: 0.1, origin: 'user' },
      {
        kind: 'nudge',
        deltaSeconds: -0.1,
      },
    );
    expect(Object.is(seconds, 0)).toBe(true);
  });
});

describe('isOffsetAction', () => {
  it('checks the numbers that came from the UI', () => {
    expect(isOffsetAction({ kind: 'nudge', deltaSeconds: -1 })).toBe(true);
    expect(isOffsetAction({ kind: 'set', seconds: MAX_OFFSET_SECONDS })).toBe(true);
    expect(isOffsetAction({ kind: 'confirm' })).toBe(true);
    expect(isOffsetAction({ kind: 'reset' })).toBe(true);
    expect(isOffsetAction({ kind: 'nudge', deltaSeconds: Number.NaN })).toBe(false);
    expect(isOffsetAction({ kind: 'set', seconds: MAX_OFFSET_SECONDS + 1 })).toBe(false);
    expect(isOffsetAction({ kind: 'set', seconds: '1' as unknown as number })).toBe(false);
  });
});

describe('offsetInForce', () => {
  it("is the user's when one is stored, and the first guess otherwise", () => {
    const store = memoryStore();
    expect(offsetInForce(store, SOKAK, video())).toEqual(GUESS);
    store.setOffset(SOKAK, 'officialMV1', 3.25, 1);
    expect(offsetInForce(store, SOKAK, video())).toEqual({ seconds: 3.25, origin: 'user' });
    // Per video: another video of the track still has its guess.
    expect(offsetInForce(store, SOKAK, video({ videoId: 'labelUpld01' }))).toEqual(GUESS);
  });

  it('expects a lyric video as long as the song to start with it', () => {
    const lyrics = video({ kind: 'lyric-video', durationSeconds: SOKAK.durationSeconds + 2 });
    expect(firstGuess(SOKAK, lyrics)).toEqual({ seconds: 0, origin: 'expected' });
    expect(offsetInForce(memoryStore(), SOKAK, lyrics)).toEqual({ seconds: 0, origin: 'expected' });
  });
});

describe('applyOffsetAction', () => {
  it("stores the user's offset, and returns the same match with it", () => {
    const store = memoryStore();
    const before = matched(GUESS);
    const after = applyOffsetAction(store, SOKAK, before, { kind: 'nudge', deltaSeconds: 1 }, 7);
    expect(after).toEqual({ ...before, offset: { seconds: 1, origin: 'user' } });
    expect(store.getOffset(SOKAK.uri, 'officialMV1')).toEqual({ seconds: 1, at: 7 });
  });

  it('forgets it on reset, back to the first guess', () => {
    const store = memoryStore();
    store.setOffset(SOKAK, 'officialMV1', 2.5, 1);
    const lyrics = video({ kind: 'visualizer', durationSeconds: SOKAK.durationSeconds });
    const after = applyOffsetAction(store, SOKAK, matched(MINE, lyrics), { kind: 'reset' }, 7);
    expect(after.offset).toEqual({ seconds: 0, origin: 'expected' });
    expect(store.getOffset(SOKAK.uri, 'officialMV1')).toBeNull();
  });

  it('writes nothing when nothing would change', () => {
    const store = memoryStore();
    store.setOffset(SOKAK, 'officialMV1', 2.5, 1);
    applyOffsetAction(store, SOKAK, matched(MINE), { kind: 'confirm' }, 7);
    applyOffsetAction(store, SOKAK, matched(MINE), { kind: 'set', seconds: 2.5 }, 8);
    expect(store.getOffset(SOKAK.uri, 'officialMV1')).toEqual({ seconds: 2.5, at: 1 });
  });

  it('lets a store failure through, having changed nothing', () => {
    const store = memoryStore();
    store.close();
    expect(() => applyOffsetAction(store, SOKAK, matched(GUESS), { kind: 'confirm' }, 7)).toThrow();
  });
});

describe('offsetTraceDetail', () => {
  it('says the action and the offset in whole ms, and nothing that names anything', () => {
    expect(
      offsetTraceDetail({ kind: 'nudge', deltaSeconds: 0.1 }, { seconds: 1.2345, origin: 'user' }),
    ).toEqual({ action: 'nudge', ms: 1235, origin: 'user' });
    expect(offsetTraceDetail({ kind: 'reset' }, GUESS)).toEqual({
      action: 'reset',
      ms: 0,
      origin: 'guess',
    });
  });
});
