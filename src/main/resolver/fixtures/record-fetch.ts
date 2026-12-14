/**
 * The `fetch` the fixture recorder gives the resolver's sources: the real one, wrapped so that
 * every answer is also written into the current track's recording (recording.ts), and so that the
 * run cannot spend more of YouTube's quota than it was allowed.
 *
 * - Caps. Each `search.list` and `videos.list` request is counted before it is sent, because
 *   YouTube counts failed requests too (D-030). One that would go past the run's cap is not sent:
 *   it fails as if there were no network, and the recorder ends the run.
 * - What is kept. YouTube's successful answers, by meaning (requests.ts); every attempt at a free
 *   source's URL, the last one being what a replay serves. Of a response only its status, its body
 *   and two headers (`Location`, `Retry-After`) are read. Nothing of the request but its URL is
 *   looked at: the API key travels in a header and is never touched here.
 * - YouTube's failures (a non-200 answer, no answer at all, an answer that is not what the API
 *   documents) are not recorded; they are listed as problems, by kind only, and the recorder does
 *   not save that track.
 *
 * The sources still get the answer as it came: the body and the two headers in a fresh
 * `Response`, the same thing a replay hands them.
 */
import type { RequestMeaning } from './requests';
import { answerResponse, jsonOf, requestMeaning } from './requests';
import type { FreeAnswer, RecordingBook, RecordingCost } from './recording';
import type { FetchLike } from '../sources';
import type { SourceFailure } from '../sources/types';
import { parseSearchResponse, youTubeFailure } from '../sources/youtube';

export interface RunCaps {
  /** `search.list` requests the run may send. */
  searches: number;
  /** `videos.list` requests (one unit each) the run may send. */
  units: number;
}

/** Something that went wrong with YouTube while recording. */
export interface YouTubeProblem {
  method: 'search.list' | 'videos.list';
  /**
   * A failure's kind as the sources name it (D-030's classes), `cap` when the request was not
   * sent because the run's cap was reached, or `unrecordable` for a 200 whose body is not what
   * the API documents.
   */
  kind: SourceFailure['kind'] | 'cap' | 'unrecordable';
  /** The HTTP status, when there was an answer. */
  status: number | null;
}

export interface RecordingFetch {
  readonly fetch: FetchLike;
  /** What the run has sent so far, failed requests included. */
  spent(): RecordingCost;
  /** From now on, answers go into `book`; null to record nothing. */
  recordInto(book: RecordingBook | null): void;
  /** YouTube's problems since the last `recordInto`. */
  problems(): YouTubeProblem[];
}

/** Thrown in place of a request the run's cap does not allow. */
export class CapReached extends Error {
  constructor() {
    super('the run has spent what it was allowed');
    this.name = 'CapReached';
  }
}

export function createRecordingFetch(options: {
  fetch: FetchLike;
  now: () => number;
  caps: RunCaps;
}): RecordingFetch {
  const { now, caps } = options;
  const spent: RecordingCost = { searches: 0, units: 0, freeRequests: 0 };
  let book: RecordingBook | null = null;
  let problems: YouTubeProblem[] = [];

  /** Counts a request before it is sent; false when the cap does not allow it. */
  const count = (meaning: RequestMeaning): boolean => {
    switch (meaning.kind) {
      case 'search':
        if (spent.searches >= caps.searches) return false;
        spent.searches += 1;
        return true;
      case 'videos':
        if (spent.units >= caps.units) return false;
        spent.units += 1;
        return true;
      case 'free':
        spent.freeRequests += 1;
        return true;
      case 'other':
        return true;
    }
  };

  const fetch: FetchLike = async (url, init) => {
    const meaning = requestMeaning(url);
    // The HTTP client refuses every other host before it asks (sources/http.ts).
    if (meaning.kind === 'other') throw new Error('not a request the resolver makes');
    // Read only for YouTube's requests: a free source's is never capped, and is recorded as is.
    const method = meaning.kind === 'search' ? 'search.list' : 'videos.list';
    if (!count(meaning)) {
      problems.push({ method, kind: 'cap', status: null });
      throw new CapReached();
    }
    const target = book;

    let status: number;
    let text: string;
    let headers: { location: string | null; retryAfter: string | null };
    try {
      const response = await options.fetch(url, init);
      status = response.status;
      headers = {
        location: response.headers.get('location'),
        retryAfter: response.headers.get('retry-after'),
      };
      text = await response.text();
    } catch (error) {
      if (meaning.kind === 'free') target?.addFree(meaning, null, now());
      else problems.push({ method, kind: 'offline', status: null });
      throw error;
    }

    const json = jsonOf(text);
    if (meaning.kind === 'free') {
      const answer: FreeAnswer = {
        status,
        ...(json === undefined ? {} : { json }),
        retryAfter: headers.retryAfter,
        location: headers.location,
      };
      target?.addFree(meaning, answer, now());
    } else if (status !== 200) {
      const failure = youTubeFailure(method, { status, body: json, retryAfterMs: null });
      problems.push({ method, kind: failure.kind, status });
    } else if (meaning.kind === 'search') {
      if (parseSearchResponse(json).ok) target?.addSearch(meaning, json, now());
      else problems.push({ method, kind: 'unrecordable', status });
    } else if (target !== null && target.addVideos(meaning, json) !== null) {
      problems.push({ method, kind: 'unrecordable', status });
    }
    return answerResponse(status, text, headers);
  };

  return {
    fetch,
    spent: () => ({ ...spent }),
    recordInto(next) {
      book = next;
      problems = [];
    },
    problems: () => [...problems],
  };
}
