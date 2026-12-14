/**
 * A `fetch` that answers the resolver's sources from a recording (recording.ts), with no network
 * at all, the way requests.ts says a request is to be understood:
 *
 * - `search.list`: the recorded answer for the same query and region. The other parameters must
 *   be the ones recorded (a changed `maxResults` asks for something the recording does not have).
 * - `videos.list`: built for whatever ids are asked, in that order, from the items recorded by id;
 *   an id YouTube did not return when recorded is left out again. `part` and `fields` must be the
 *   ones recorded.
 * - a free source: the last answer recorded for that URL; no answer at all when the last attempt
 *   got none (the client then sees what it saw then: a request that failed).
 *
 * A request the recording cannot answer is never answered "nothing found": it is listed as a miss
 * (which kind of request and what was missing, never a header and so never the key), and it fails
 * as a request without an answer, so the resolution goes on the way it would offline. Whoever
 * replays checks the misses: any miss means the recording is incomplete and should be made again.
 */
import { isVideoId } from '@shared/player-protocol';
import type { FetchLike } from '../sources';
import type { Recording, RecordedFree, RecordedSearch } from './recording';
import { sameShape } from './recording';
import { answerResponse, requestKind, requestMeaning, shapeDifference } from './requests';

/** A request the recording could not answer. */
export interface ReplayMiss {
  /** `search.list`, `videos.list`, a free source's name, or `other`. */
  kind: string;
  /** What was missing, in a few words. */
  detail: string;
}

/** How many requests of each kind the replay answered or missed. */
export interface ReplayRequests {
  searches: number;
  videos: number;
  free: number;
}

export interface ReplayFetch {
  readonly fetch: FetchLike;
  misses(): ReplayMiss[];
  requests(): ReplayRequests;
}

/** How a request fails that gets no answer from the recording: like one that got none at all. */
class NoAnswer extends TypeError {
  constructor() {
    super('fetch failed');
    this.name = 'NoAnswer';
  }
}

/** How many ids a miss names before it only counts the rest. */
const IDS_NAMED = 5;

export function createReplayFetch(recording: Recording): ReplayFetch {
  const searches = new Map<string, RecordedSearch>(
    recording.searches.map((search) => [JSON.stringify([search.q, search.regionCode]), search]),
  );
  const free = new Map<string, RecordedFree>(recording.free.map((entry) => [entry.url, entry]));
  const { items, shape: videosShape } = recording.videos;
  const missing = new Set(recording.videos.missing);
  const misses: ReplayMiss[] = [];
  const counts: ReplayRequests = { searches: 0, videos: 0, free: 0 };

  const miss = (kind: string, detail: string): never => {
    misses.push({ kind, detail });
    throw new NoAnswer();
  };
  const json = (body: unknown): Response =>
    answerResponse(200, JSON.stringify(body), { location: null, retryAfter: null });

  const fetch: FetchLike = (url) => {
    try {
      return Promise.resolve(answer(url));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new NoAnswer());
    }
  };

  function answer(url: string): Response {
    const meaning = requestMeaning(url);
    const kind = requestKind(meaning);
    switch (meaning.kind) {
      case 'search': {
        counts.searches += 1;
        const region = meaning.regionCode === null ? '' : ` in region ${meaning.regionCode}`;
        const found = searches.get(JSON.stringify([meaning.q, meaning.regionCode]));
        if (found === undefined)
          return miss(kind, `no answer for the query "${meaning.q}"${region}`);
        const differ = shapeDifference(found.shape, meaning.shape);
        if (differ.length > 0) {
          return miss(kind, `asked with other parameters than recorded: ${differ.join(', ')}`);
        }
        return json(found.body);
      }
      case 'videos': {
        counts.videos += 1;
        if (videosShape === null || !sameShape(videosShape, meaning.shape)) {
          const differ = videosShape === null ? [] : shapeDifference(videosShape, meaning.shape);
          return miss(
            kind,
            differ.length > 0
              ? `asked with other parameters than recorded: ${differ.join(', ')}`
              : 'the recording has no videos.list answer',
          );
        }
        const unknown = meaning.videoIds.filter(
          (id) => !(isVideoId(id) && (Object.hasOwn(items, id) || missing.has(id))),
        );
        if (unknown.length > 0) {
          const named = unknown.slice(0, IDS_NAMED).join(', ');
          const more =
            unknown.length > IDS_NAMED ? ` and ${String(unknown.length - IDS_NAMED)} more` : '';
          return miss(
            kind,
            `${String(unknown.length)} of ${String(meaning.videoIds.length)} ids not in the recording: ${named}${more}`,
          );
        }
        return json({
          items: meaning.videoIds.flatMap((id) => (Object.hasOwn(items, id) ? [items[id]] : [])),
        });
      }
      case 'free': {
        counts.free += 1;
        const found = free.get(meaning.url);
        if (found === undefined) return miss(kind, `no answer for ${meaning.url}`);
        // The last attempt got no answer when it was recorded: none now either.
        if (found.answer === null) throw new NoAnswer();
        const { status, retryAfter, location } = found.answer;
        const body = 'json' in found.answer ? JSON.stringify(found.answer.json) : '';
        return answerResponse(status, body, { location, retryAfter });
      }
      case 'other':
        return miss(
          kind,
          `a request to ${meaning.host === '' ? 'an unreadable URL' : meaning.host}`,
        );
    }
  }

  return {
    fetch,
    misses: () => misses.map((m) => ({ ...m })),
    requests: () => ({ ...counts }),
  };
}
