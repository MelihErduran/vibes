import { describe, expect, it } from 'vitest';
import type { Lyrics, LyricsSnapshot } from '@shared/lyrics';
import type { ResolverTraceEvent } from '../resolver/controller';
import type { SourceResult } from '../resolver/sources/types';
import { DAY, ManualClock, OTHER, SOKAK, T0 } from '../resolver/test-support';
import { MEMORY } from '../store/database';
import { openSqliteStore } from '../store/sqlite-store';
import type { Store } from '../store/store';
import type { LyricsEntry } from './pick';
import { createLyricsService, LYRICS_WAIT_MS } from './service';

const FOUND: LyricsEntry = {
  trackName: SOKAK.name,
  artistName: SOKAK.artist,
  durationSeconds: SOKAK.durationSeconds,
  instrumental: false,
  plain: null,
  synced: '[00:10.00]bir',
};
const SYNCED: Lyrics = { status: 'synced', lines: [{ at: 10, text: 'bir' }] };

function harness(prepare?: (store: Store) => void) {
  const clock = new ManualClock();
  const store = openSqliteStore(MEMORY, {});
  prepare?.(store);
  const asked: { uri: string; signal: AbortSignal | undefined }[] = [];
  const answers: SourceResult<LyricsEntry[]>[] = [];
  const snapshots: LyricsSnapshot[] = [];
  const events: ResolverTraceEvent[] = [];
  const service = createLyricsService({
    store,
    source: {
      search: (track, signal) => {
        asked.push({ uri: track.uri, signal });
        return Promise.resolve(answers.shift() ?? { ok: true, value: [] });
      },
    },
    now: () => clock.now,
    timers: clock.timers,
    onSnapshot: (snapshot) => snapshots.push(snapshot),
    trace: (event) => events.push(event),
  });
  return { clock, store, asked, answers, snapshots, events, service };
}

describe('the lyrics service', () => {
  it('asks once the song has played a moment, shows what it found and keeps it', async () => {
    const h = harness();
    h.answers.push({ ok: true, value: [FOUND] });
    h.service.setTrack(SOKAK);
    expect(h.service.current()).toEqual({ trackUri: SOKAK.uri, lyrics: { status: 'none' } });
    await h.clock.advance(LYRICS_WAIT_MS - 1);
    expect(h.asked).toEqual([]);
    await h.clock.advance(1);
    expect(h.service.current()).toEqual({ trackUri: SOKAK.uri, lyrics: SYNCED });
    expect(h.store.getLyrics(SOKAK.uri)).toEqual({
      lyrics: SYNCED,
      fetchedAt: T0 + LYRICS_WAIT_MS,
    });

    // The same song again changes nothing; a later play asks nobody.
    const pushed = h.snapshots.length;
    h.service.setTrack({ ...SOKAK });
    expect(h.snapshots).toHaveLength(pushed);
    h.service.setTrack(null);
    h.service.setTrack(SOKAK);
    expect(h.service.current().lyrics).toEqual(SYNCED);
    await h.clock.advance(DAY);
    expect(h.asked).toHaveLength(1);
  });

  it('asks nothing about a song that is skipped, and drops an answer that comes too late', async () => {
    const h = harness();
    h.service.setTrack(SOKAK);
    await h.clock.advance(LYRICS_WAIT_MS - 1);
    h.service.setTrack(OTHER);
    await h.clock.advance(LYRICS_WAIT_MS);
    expect(h.asked.map(({ uri }) => uri)).toEqual([OTHER.uri]);
    h.service.setTrack(null);
    expect(h.asked[0]?.signal?.aborted).toBe(true);
    expect(h.service.current()).toEqual({ trackUri: null, lyrics: { status: 'none' } });
  });

  it('believes "none" for a week, and what it found for ninety days', async () => {
    const asksAfter = async (lyrics: Lyrics, days: number) => {
      const h = harness((store) => {
        store.putLyrics(SOKAK.uri, lyrics, T0 - days * DAY);
      });
      h.service.setTrack(SOKAK);
      await h.clock.advance(LYRICS_WAIT_MS);
      return h.asked.length === 1;
    };
    expect(await asksAfter({ status: 'none' }, 6)).toBe(false);
    expect(await asksAfter({ status: 'none' }, 8)).toBe(true);
    expect(await asksAfter(SYNCED, 89)).toBe(false);
    expect(await asksAfter(SYNCED, 91)).toBe(true);
  });

  it('tries again after a failure, a few times, and stores none of them', async () => {
    const h = harness();
    h.answers.push({ ok: false, failure: { kind: 'offline' } }, { ok: true, value: [FOUND] });
    h.service.setTrack(SOKAK);
    await h.clock.advance(LYRICS_WAIT_MS);
    expect(h.store.getLyrics(SOKAK.uri)).toBeNull();
    await h.clock.advance(60_000);
    expect(h.service.current().lyrics).toEqual(SYNCED);

    const dead = harness();
    for (let i = 0; i < 9; i += 1) dead.answers.push({ ok: false, failure: { kind: 'offline' } });
    dead.service.setTrack(SOKAK);
    await dead.clock.advance(DAY);
    expect(dead.asked).toHaveLength(4);
  });

  it('traces numbers and codes only', async () => {
    const h = harness();
    h.answers.push({ ok: true, value: [FOUND] });
    h.service.setTrack(SOKAK);
    await h.clock.advance(LYRICS_WAIT_MS);
    expect(h.events).toEqual([
      { step: 'lyrics', trackUri: SOKAK.uri, detail: { entries: 1, status: 'synced', lines: 1 } },
    ]);
  });
});
