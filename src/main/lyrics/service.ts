/**
 * The lyrics of the song that is playing: from the store at once when they are known, otherwise
 * from LRCLIB after a moment, in case the song is skipped. A failure is tried again a few times
 * while the song plays (decisions.ts, `retryDelay`) and is never stored.
 *
 * Like the resolver, it reads no clock and opens nothing by itself, and its trace names a track
 * by its URI only, which the tracer turns into a number.
 */
import { INITIAL_LYRICS, NO_LYRICS, type Lyrics, type LyricsSnapshot } from '@shared/lyrics';
import type { ResolverTimers, ResolverTraceEvent } from '../resolver/controller';
import { retryDelay } from '../resolver/decisions';
import type { TrackQuery } from '../resolver/types';
import type { Store } from '../store/store';
import type { LyricsSource } from './lrclib';
import { pickLyrics } from './pick';

const DAY_MS = 24 * 60 * 60 * 1_000;

/** How long a song must play before LRCLIB is asked about it. */
export const LYRICS_WAIT_MS = 1_500;

/** Lyrics that were found are kept this long; they rarely change. */
export const FOUND_FRESH_MS = 90 * DAY_MS;
/** "None" is believed for a week, like "no video": people add lyrics to new songs. */
export const NONE_FRESH_MS = 7 * DAY_MS;

export interface LyricsService {
  /** The song that is playing, or null. The same song again changes nothing. */
  setTrack(track: TrackQuery | null): void;
  current(): LyricsSnapshot;
  stop(): void;
}

export interface LyricsServiceOptions {
  store: Pick<Store, 'getLyrics' | 'putLyrics' | 'deleteLyricsFetchedBefore'>;
  source: LyricsSource;
  now: () => number;
  timers: ResolverTimers;
  onSnapshot: (snapshot: LyricsSnapshot) => void;
  trace: (event: ResolverTraceEvent) => void;
}

export function createLyricsService(options: LyricsServiceOptions): LyricsService {
  const { store, source, now, timers, onSnapshot, trace } = options;
  let snapshot = INITIAL_LYRICS;
  let current: { uri: string; abort: AbortController; timer: unknown } | null = null;

  try {
    store.deleteLyricsFetchedBefore(now() - FOUND_FRESH_MS);
  } catch {
    // A store that cannot be written: old lyrics are ignored when they are read.
  }

  function show(trackUri: string | null, lyrics: Lyrics): void {
    const unchanged =
      snapshot.trackUri === trackUri &&
      snapshot.lyrics.status === 'none' &&
      lyrics.status === 'none';
    if (unchanged) return;
    snapshot = { trackUri, lyrics };
    onSnapshot(snapshot);
  }

  function leave(): void {
    if (current === null) return;
    current.abort.abort();
    timers.clear(current.timer);
    current = null;
  }

  /** What the store has, if it is recent enough. */
  function stored(uri: string): Lyrics | null {
    try {
      const found = store.getLyrics(uri);
      if (found === null) return null;
      const age = now() - found.fetchedAt;
      const fresh = found.lyrics.status === 'none' ? NONE_FRESH_MS : FOUND_FRESH_MS;
      return age >= 0 && age < fresh ? found.lyrics : null;
    } catch {
      return null;
    }
  }

  async function look(track: TrackQuery, attempt: number): Promise<void> {
    const job = current;
    if (job?.uri !== track.uri) return;
    const { signal } = job.abort;
    const answer = await source.search(track, signal);
    if (signal.aborted || current !== job) return;
    if (!answer.ok) {
      const { failure } = answer;
      const delay = retryDelay(attempt, failure.kind === 'busy' ? failure.retryAfterMs : null);
      trace({
        step: 'lyrics-failed',
        trackUri: track.uri,
        detail: { failure: failure.kind, retryInMs: delay },
      });
      if (delay !== null) {
        job.timer = timers.set(() => {
          void look(track, attempt + 1);
        }, delay);
      }
      return;
    }
    const lyrics = pickLyrics(track, answer.value);
    trace({
      step: 'lyrics',
      trackUri: track.uri,
      detail: {
        entries: answer.value.length,
        status: lyrics.status,
        lines: lyrics.status === 'none' ? 0 : lyrics.lines.length,
      },
    });
    try {
      store.putLyrics(track.uri, lyrics, now());
    } catch {
      trace({ step: 'lyrics-not-stored', trackUri: track.uri });
    }
    show(track.uri, lyrics);
  }

  return {
    setTrack(track) {
      if ((track?.uri ?? null) === (current?.uri ?? null)) return;
      leave();
      if (track === null) {
        show(null, NO_LYRICS);
        return;
      }
      current = { uri: track.uri, abort: new AbortController(), timer: null };
      const known = stored(track.uri);
      show(track.uri, known ?? NO_LYRICS);
      if (known !== null) return;
      current.timer = timers.set(() => {
        void look(track, 0);
      }, LYRICS_WAIT_MS);
    },
    current: () => snapshot,
    stop: leave,
  };
}

/** For runs that must not ask anyone about the song (VIBES_RESOLVER, the smoke check). */
export function createIdleLyrics(): LyricsService {
  return { setTrack: () => undefined, current: () => INITIAL_LYRICS, stop: () => undefined };
}
