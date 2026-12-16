/**
 * The resolver service's judgement calls, as pure functions of the data and the time: how long
 * a "no video" verdict is believed, when a link from a free source is good enough to save a
 * YouTube search, what a failure is called, how soon to try again, and which queued tracks are
 * due. Every number here is named, with the reason for its value.
 *
 * Nothing in this file reads a clock or does I/O; the service (service.ts) and the pipeline
 * (pipeline.ts) bring the time and the data.
 */
import type { NoMatchReason } from '@shared/match';
import type { NoMatch, PendingEntry } from '../store/store';
import { isAcceptable, pacificDay } from './core';
import type { GateFailure } from './youtube-gate';
import type { ScoredCandidate } from './types';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// ---- Timing of one track's resolution ----------------------------------------------------------

/**
 * How long a new track waits before anything is asked about it. Pressing "next" over and over
 * moves on within a second or so, and a track passed over that quickly should cost nothing,
 * not even a free source's time (MusicBrainz allows one request a second for everything). A
 * track that stays is resolved after a delay nobody notices next to the network's.
 */
export const START_WAIT_MS = 1_500;

/**
 * The longest the free sources are given before YouTube is searched, so that a link that is
 * about to arrive can still save the search. The head start ends sooner, and usually does, once
 * their quick answers are in (`FreeFindings.quickAnswered`): TheAudioDB's, and an artist's
 * channels from the cache, which are there from the start.
 *
 * - TheAudioDB, measured on 2026-12-15 through the app's own code for the ten fixture tracks (35
 *   lookups in four rounds): its part of a lookup took 0.16 s as a median, 0.15 s at the least
 *   and 0.4 s at the most (two requests, when the title as Spotify spells it found nothing).
 *   A second is two and a half times the slowest. A 503 or 429 is asked again about 2 s later
 *   (sources/http.ts): a link that late is not worth holding every search for.
 * - MusicBrainz is not waited for. A link from it takes two requests paced 1.1 s apart (the
 *   search, then a recording's links), so it cannot come within this second. In D-032 about half
 *   of its attempts were answered 503; in the ten fixture recordings it linked no video at all,
 *   and named an artist's channels within 3 s once. What it says later is scored when it
 *   arrives: the pick may still change, but the search has been sent. That includes the
 *   artist's channel, which a free link on a channel that only MusicBrainz names as the artist's
 *   needs before it is taken without a search.
 *
 * Before 2026-12-15 this was 3 s, ended early only by the end of the whole lookup, which comes
 * in time only when MusicBrainz does not know the artist: nine of the ten fixture tracks waited
 * the full 3 s when they were recorded.
 */
export const FREE_HEAD_START_MS = 1_000;

/**
 * How long the free sources are waited for when they are all there is (no searches left, no
 * key, or the queue working in the background). About twice the slowest lookup measured (35 s,
 * D-032). An answer later than this is still scored when it arrives.
 */
export const FREE_MAX_WAIT_MS = 60_000;

/**
 * YouTube facts newer than this are used as they are; older ones are fetched again before a
 * track is scored with them, and refreshed in the background (maintenance.ts). Three weeks
 * leaves nine days before the 30-day limit (CLAUDE.md), so the app can be closed for a week and
 * still refresh everything in time.
 */
export const FACTS_REFRESH_AGE_MS = 21 * DAY_MS;

// ---- How long a "no video" verdict is believed --------------------------------------------------

/**
 * "Nothing found" and "every candidate turned down" are believed for a week. A new video for
 * an old track is rare, and a week is also how long the free sources remember an artist they
 * found nothing for (D-032). Searching such tracks again on every play would spend the day's
 * hundred searches on songs that have no video.
 */
export const NOTHING_FOUND_FRESH_MS = 7 * DAY_MS;

/** "No API key" is believed while there is still no key, and at most this long. */
export const NO_KEY_FRESH_MS = 7 * DAY_MS;

/**
 * A network failure or an unexpected answer is believed only briefly: long enough that
 * skipping back to a track during an outage does not ask again at once; a track that keeps
 * playing is retried on its own schedule (RETRY_DELAYS_MS).
 */
export const FAILURE_FRESH_MS = 5 * MINUTE_MS;

/** Whether a stored "no video" verdict still stands at `now`, so the track is not resolved again. */
export function isNoMatchFresh(noMatch: NoMatch, now: number, keyAvailable: boolean): boolean {
  const age = now - noMatch.at;
  // A verdict from the future (the clock was set back) is not trusted.
  if (age < 0) return false;
  switch (noMatch.reason) {
    case 'nothing-found':
    case 'none-left':
      return age < NOTHING_FOUND_FRESH_MS;
    case 'quota':
      // Searches come back at midnight Pacific, and the queue takes it from there.
      return pacificDay(noMatch.at) === pacificDay(now);
    case 'no-api-key':
      return !keyAvailable && age < NO_KEY_FRESH_MS;
    case 'offline':
    case 'failed':
      return age < FAILURE_FRESH_MS;
  }
}

/** Reasons that say "try again soon" rather than "there is nothing". */
export function isTransient(reason: NoMatchReason): boolean {
  return reason === 'offline' || reason === 'failed';
}

// ---- When a free link saves the search ----------------------------------------------------------

/**
 * The channel verdicts (core/channel.ts) that tie a video to the artist: a channel id a free
 * source names, the artist's VEVO channel, or a channel named after them.
 */
export const ARTIST_CHANNEL_CODES: ReadonlySet<string> = new Set([
  'official-channel',
  'vevo-channel',
  'artist-channel',
]);

/**
 * Whether a candidate is clearly the right video, so that a search would only confirm it. All
 * of these must hold:
 *
 * - YouTube's facts were read (`videos.list`): a link alone proves nothing about the video.
 * - The scorer accepts it, as a music video: anything else (a lyric video, a live take) leaves a
 *   better clip for a search to find.
 * - It is on a channel that is the artist's (ARTIST_CHANNEL_CODES).
 * - Not one reason counts against it: a doubtful title, a version that differs from the
 *   track's, an odd length, a teaser. A link with any doubt is searched like any other track.
 *
 * Applied to the best candidate from the free sources before the first search. TheAudioDB's
 * links point at fan re-uploads now and then (D-032): those fail the channel test.
 */
export function isClearlyRight(candidate: ScoredCandidate): boolean {
  const codes = candidate.reasons.map((reason) => reason.code);
  return (
    isAcceptable(candidate) &&
    candidate.kind === 'music-video' &&
    !codes.includes('no-facts') &&
    codes.some((code) => ARTIST_CHANNEL_CODES.has(code)) &&
    candidate.reasons.every((reason) => reason.points >= 0)
  );
}

// ---- Failures and retries -----------------------------------------------------------------------

/**
 * Fixed wording for `failed` verdicts, for the UI. No names, titles or ids ever go into one,
 * and neither does what a source said about its failure.
 */
export const FAILURE_DETAILS = {
  youtubeBusy: 'YouTube asked to come back later',
  youtubeUnexpected: 'YouTube gave an answer vibes did not expect',
  freeBusy: 'the music databases asked to come back later',
  freeUnexpected: 'the music databases gave an answer vibes did not expect',
  store: 'the local database could not be used',
  internal: 'something went wrong inside vibes',
} as const;

export interface FailureVerdict {
  reason: Extract<NoMatchReason, 'offline' | 'failed'>;
  detail: string | null;
  /** What the source asked for, when it said how long to wait. */
  retryAfterMs: number | null;
}

/**
 * What a failure that ends a resolution is called: `offline` when there was no answer at all,
 * `failed` with fixed wording otherwise. `from` says whether YouTube or a free source failed.
 */
export function failureVerdict(failure: GateFailure, from: 'youtube' | 'free'): FailureVerdict {
  const youtube = from === 'youtube';
  switch (failure.kind) {
    case 'offline':
      return { reason: 'offline', detail: null, retryAfterMs: null };
    case 'busy':
      return {
        reason: 'failed',
        detail: youtube ? FAILURE_DETAILS.youtubeBusy : FAILURE_DETAILS.freeBusy,
        retryAfterMs: failure.retryAfterMs,
      };
    default:
      return {
        reason: 'failed',
        detail: youtube ? FAILURE_DETAILS.youtubeUnexpected : FAILURE_DETAILS.freeUnexpected,
        retryAfterMs: null,
      };
  }
}

/**
 * When a track that ended in a network failure is tried again while it keeps playing: half a
 * minute, two minutes, five. Three tries cover a song and then some; after that the user can
 * press "retry". Each try can cost a search, which is why there are few and they slow down;
 * while YouTube is unreachable a try costs no search at all (see the probe in youtube-gate.ts).
 */
export const RETRY_DELAYS_MS: readonly number[] = [30 * SECOND_MS, 2 * MINUTE_MS, 5 * MINUTE_MS];

/** The delay before try number `attempt` (from 0), or null when there are no more. */
export function retryDelay(attempt: number, retryAfterMs: number | null): number | null {
  const delay = RETRY_DELAYS_MS[attempt];
  if (delay === undefined) return null;
  return Math.max(delay, retryAfterMs ?? 0);
}

// ---- The queue for tomorrow's searches ----------------------------------------------------------

/**
 * Searches the queue leaves untouched each day, for the tracks actually being listened to.
 * About half of the 95 the guard allows: the queue starts at midnight Pacific, which is the
 * middle of the day in Turkey, so most of the day's listening is still to come.
 */
export const QUEUE_SEARCH_RESERVE = 50;

/** Whether a queued track has not been tried yet on the Pacific day of `now`. */
export function isDueToday(entry: PendingEntry, now: number): boolean {
  return pacificDay(entry.lastAttemptAt ?? entry.queuedAt) < pacificDay(now);
}

/** Whether the queue may start another track with `searchesLeft` searches left today. */
export function queueMayProceed(searchesLeft: number): boolean {
  return searchesLeft > QUEUE_SEARCH_RESERVE;
}
