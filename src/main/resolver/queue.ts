/**
 * The queue of tracks waiting for tomorrow's searches (docs/BRIEF.md, "Resolver", item 3: "when
 * searches run out, show fallback visuals and queue the track for tomorrow").
 *
 * When a new Pacific day starts, and at start if the day changed while the app was closed, the
 * service works through the queue in the background, without the UI: one track at a time, a
 * pause between them, never while a track that is playing is being resolved, and never past the
 * day's reserve of searches (decisions.ts, QUEUE_SEARCH_RESERVE). A queued track is resolved like
 * any other, except that the free sources are given all the time they need first: nobody is
 * waiting, and every link they find may save a search.
 *
 * The timing lives in the service; what is due, and what an outcome means, are here.
 */
import type { PendingEntry, Store } from '../store/store';
import { FREE_MAX_WAIT_MS, isDueToday } from './decisions';
import type { ResolveOptions, Verdict } from './pipeline';

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

/** The first look at the queue after start: once the playing track has had its turn. */
export const QUEUE_START_DELAY_MS = 2 * MINUTE_MS;

/**
 * The look after midnight Pacific waits this long, so that a clock a little ahead of Google's
 * does not search on yesterday's quota (core/quota.ts keeps a margin for the same reason).
 */
export const QUEUE_AFTER_MIDNIGHT_MS = 5 * MINUTE_MS;

/**
 * The pause between two queued tracks. Each one asks MusicBrainz several times at one request a
 * second; half a minute between tracks leaves the free sources free for what is playing.
 */
export const QUEUE_PACE_MS = 30 * SECOND_MS;

/** How many queued tracks are looked through for one that is due. */
export const QUEUE_PAGE = 50;

/** A queued track is resolved with every chance the free sources can give it. */
export const QUEUE_RESOLVE_OPTIONS: ResolveOptions = {
  headStartMs: FREE_MAX_WAIT_MS,
  headStartUntil: 'complete',
  allowShortcut: true,
  firstQuery: 0,
};

/**
 * The next queued track that has not been tried today, other than `skipUri` (the track that is
 * playing, which is resolved in the foreground). The store lists the untried first.
 */
export function nextDue(store: Store, now: number, skipUri: string | null): PendingEntry | null {
  for (const entry of store.listPending(QUEUE_PAGE)) {
    if (entry.track.uri !== skipUri && isDueToday(entry, now)) return entry;
  }
  return null;
}

/**
 * What a queued track's verdict means for the queue.
 *
 * - `done`: it has a video, or there is none to find: it has left the queue (the pipeline saw
 *   to that).
 * - `failed`: something went wrong with this track; it stays, with one more attempt counted.
 * - `offline`: the network is down; it stays, the attempt is counted, and the queue stops.
 * - `stop`: no searches or no key; it stays as it was, and the queue stops for today.
 */
export type QueueOutcome = 'done' | 'failed' | 'offline' | 'stop';

export function queueOutcome(verdict: Verdict): QueueOutcome {
  if (verdict.kind === 'chosen') return 'done';
  switch (verdict.reason) {
    case 'nothing-found':
    case 'none-left':
      return 'done';
    case 'quota':
    case 'no-api-key':
      return 'stop';
    case 'offline':
      return 'offline';
    case 'failed':
      return 'failed';
  }
}
