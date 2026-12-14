/**
 * A recording: what the real services answered while the resolver looked for one fixture track's
 * video, kept so that the same resolution can be replayed offline (replay.ts) any number of times
 * without spending quota. `npm run fixtures:record` makes them (record.ts); they live in
 * `recordings/` next to this file, one `<fixture id>.json` each, and never go into git: YouTube
 * API data may be kept for 30 days at most (CLAUDE.md, D-031), and the recorder deletes older
 * ones whenever it runs.
 *
 * What is in one, and why it is organised by meaning rather than by URL (requests.ts says more):
 *
 *   {
 *     "format": 1,
 *     "fixtureId": "artist-title",
 *     "track": { ...the fixture's TrackQuery, exactly },
 *     "recordedAt": 1797271200000,
 *     "region": "TR",
 *     "searches": [{ "q": "...", "regionCode": "TR", "shape": { "maxResults": "25", ... },
 *                    "at": ..., "body": { "items": [{ "id": { "videoId": "..." } }] } }],
 *     "videos": { "shape": { "fields": "...", "part": "..." },
 *                 "items": { "<video id>": { ...the item exactly as YouTube returned it } },
 *                 "missing": ["<video id YouTube did not return>"] },
 *     "free": [{ "url": "https://musicbrainz.org/ws/2/...", "source": "musicbrainz",
 *                "attempts": [503, 200], "at": ...,
 *                "answer": { "status": 200, "json": { ... }, "retryAfter": null, "location": null } }],
 *     "spent": { "searches": 2, "units": 3, "freeRequests": 14 }
 *   }
 *
 * - Searches by query and region; video items by id (plus the ids YouTube left out), so a replay
 *   can answer a `videos.list` call for any grouping of ids the recording has seen.
 * - The free sources by URL. Of several answers to one URL (MusicBrainz's 503 then 200), the last
 *   is the one served; `attempts` keeps the history, for the report. `answer` is null when the last
 *   attempt got no answer at all (a timeout). `json` is absent when the body was not JSON, which
 *   is all the resolver can tell of such a body (sources/http.ts).
 * - Nothing secret: no request headers at all (the API key travels in one), and only YouTube
 *   answers that succeeded, whose bodies hold no key. The recorder refuses to write a file in
 *   which the key appears anyway.
 * - `track` is the fixture's track when it was recorded: a recording for a track that has changed
 *   since is not used (`recordingStatus`).
 *
 * Pure: no I/O, no clock. Reading and writing files is recordings.ts.
 */
import { isVideoId } from '@shared/player-protocol';
import { YOUTUBE_DATA_MAX_AGE_MS } from '../../store/store';
import type { FreeSourceName } from '../sources/types';
import { parseSearchResponse } from '../sources/youtube';
import type { TrackQuery } from '../types';
import type { FixtureEntry } from './fixtures';
import type { RequestMeaning, Shape } from './requests';

/** Changed whenever the format changes in a way an older reader would misread. */
export const RECORDING_FORMAT = 1;

/**
 * A recording older than this is not used and is deleted: it is YouTube API data, which may be
 * stored for 30 days at most (CLAUDE.md, D-031).
 */
export const RECORDING_MAX_AGE_MS = YOUTUBE_DATA_MAX_AGE_MS;

// ---- The format ---------------------------------------------------------------------------------

export interface RecordedSearch {
  q: string;
  regionCode: string | null;
  /** Every other parameter of the request (requests.ts). */
  shape: Shape;
  /** Epoch milliseconds. */
  at: number;
  /** The body as YouTube sent it: `{"items": [{"id": {"videoId": ...}}]}`, trimmed by `fields`. */
  body: unknown;
}

export interface RecordedVideos {
  /** The parameters of the calls but the ids (`part`, `fields`); null when none was made. */
  shape: Shape | null;
  /** Each item exactly as YouTube returned it, by video id. */
  items: Record<string, unknown>;
  /** Ids YouTube was asked about and did not return: deleted or private (D-030). */
  missing: string[];
}

export interface FreeAnswer {
  status: number;
  /** The body as JSON; absent when it was not JSON. */
  json?: unknown;
  /** The `Retry-After` header, as sent. */
  retryAfter: string | null;
  /** The `Location` header, as sent: a redirect's target. */
  location: string | null;
}

export interface RecordedFree {
  url: string;
  source: FreeSourceName;
  /** Each attempt's status, in order; `error` when one got no answer at all. */
  attempts: (number | 'error')[];
  /** The last attempt's answer, which a replay serves; null when it got none. */
  answer: FreeAnswer | null;
  /** Epoch milliseconds of the last attempt. */
  at: number;
}

export interface RecordingCost {
  searches: number;
  units: number;
  freeRequests: number;
}

export interface Recording {
  format: typeof RECORDING_FORMAT;
  fixtureId: string;
  /** The fixture's track when it was recorded. */
  track: TrackQuery;
  /** Epoch milliseconds: when the recording of this track began. */
  recordedAt: number;
  /** The region the resolver was given (`--region`), or null. A replay gives it the same. */
  region: string | null;
  searches: RecordedSearch[];
  videos: RecordedVideos;
  free: RecordedFree[];
  /** What recording it cost: requests sent, failed ones included. */
  spent: RecordingCost;
}

// ---- Whether a recording may be used ------------------------------------------------------------

export type RecordingStatus = { usable: true; ageMs: number } | { usable: false; why: string };

/** Whether `recording` may be replayed for `fixture` at `now`, and if not, why not. */
export function recordingStatus(
  recording: Recording,
  fixture: FixtureEntry,
  now: number,
): RecordingStatus {
  if (recording.fixtureId !== fixture.id) {
    return { usable: false, why: `it was made for another fixture ("${recording.fixtureId}")` };
  }
  if (!sameTrack(recording.track, fixture.track)) {
    return { usable: false, why: 'the fixture track has changed since it was recorded' };
  }
  const ageMs = now - recording.recordedAt;
  if (ageMs < 0) return { usable: false, why: 'its recording time is in the future' };
  if (isExpired(recording.recordedAt, now)) {
    return { usable: false, why: 'it is older than 30 days (YouTube API data, D-031)' };
  }
  return { usable: true, ageMs };
}

/** Whether data recorded at `recordedAt` must be gone by `now` (the 30-day rule). */
export function isExpired(recordedAt: number, now: number): boolean {
  return now - recordedAt >= RECORDING_MAX_AGE_MS;
}

/**
 * How many free sources' URLs got no usable answer in the end: none at all, or "come back
 * later" (429, 5xx) after every retry. A replay serves the same, so the free lookup it replays
 * is missing what those would have said.
 */
export function unansweredFree(recording: Pick<Recording, 'free'>): number {
  return recording.free.filter(
    ({ answer }) => answer === null || answer.status === 429 || answer.status >= 500,
  ).length;
}

const TRACK_FIELDS = [
  'uri',
  'kind',
  'name',
  'artist',
  'album',
  'albumArtist',
  'durationSeconds',
] as const;

export function sameTrack(a: TrackQuery, b: TrackQuery): boolean {
  return TRACK_FIELDS.every((field) => a[field] === b[field]);
}

// ---- Collecting a recording ---------------------------------------------------------------------

type SearchMeaning = Extract<RequestMeaning, { kind: 'search' }>;
type VideosMeaning = Extract<RequestMeaning, { kind: 'videos' }>;
type FreeMeaning = Extract<RequestMeaning, { kind: 'free' }>;

/** What the recorder writes into while one track is resolved. */
export interface RecordingBook {
  /** A successful search. */
  addSearch(meaning: SearchMeaning, body: unknown, at: number): void;
  /**
   * A successful `videos.list` call. Returns what is wrong with it if it cannot be recorded (a
   * body without items, or other parameters than the earlier calls'), null otherwise.
   */
  addVideos(meaning: VideosMeaning, body: unknown): string | null;
  /** One attempt at a free source's URL: its answer, or null when there was none. */
  addFree(meaning: FreeMeaning, answer: FreeAnswer | null, at: number): void;
  hasSearch(q: string, regionCode: string | null): boolean;
  /** The ids every recorded search found, in order, each once. */
  searchedIds(): string[];
  /** Whether the recording can say what YouTube makes of `videoId`: an item, or missing. */
  knowsVideo(videoId: string): boolean;
  finish(header: {
    fixtureId: string;
    track: TrackQuery;
    recordedAt: number;
    region: string | null;
    spent: RecordingCost;
  }): Recording;
}

export function createRecordingBook(): RecordingBook {
  const searches = new Map<string, RecordedSearch>();
  const free = new Map<string, RecordedFree>();
  const items = new Map<string, unknown>();
  const missing = new Set<string>();
  let videosShape: Shape | null = null;

  return {
    addSearch(meaning, body, at) {
      const { q, regionCode, shape } = meaning;
      searches.set(searchKey(q, regionCode), { q, regionCode, shape, at, body });
    },

    addVideos(meaning, body) {
      if (videosShape !== null && !sameShape(videosShape, meaning.shape)) {
        return 'videos.list was called with different parameters within one run';
      }
      if (!isRecord(body) || !Array.isArray(body.items))
        return 'a videos.list answer without items';
      videosShape = meaning.shape;
      const returned = new Set<string>();
      for (const item of body.items as unknown[]) {
        if (!isRecord(item) || !isVideoId(item.id)) continue;
        returned.add(item.id);
        items.set(item.id, item);
        missing.delete(item.id);
      }
      for (const id of meaning.videoIds) {
        if (!returned.has(id) && isVideoId(id)) {
          missing.add(id);
          items.delete(id);
        }
      }
      return null;
    },

    addFree(meaning, answer, at) {
      const known = free.get(meaning.url);
      const attempt = answer === null ? 'error' : answer.status;
      free.set(meaning.url, {
        url: meaning.url,
        source: meaning.source,
        attempts: [...(known?.attempts ?? []), attempt],
        answer,
        at,
      });
    },

    hasSearch: (q, regionCode) => searches.has(searchKey(q, regionCode)),

    searchedIds() {
      const ids: string[] = [];
      for (const search of searches.values()) {
        const hits = parseSearchResponse(search.body);
        if (!hits.ok) continue;
        for (const hit of hits.value) if (!ids.includes(hit.videoId)) ids.push(hit.videoId);
      }
      return ids;
    },

    knowsVideo: (videoId) => items.has(videoId) || missing.has(videoId),

    finish({ fixtureId, track, recordedAt, region, spent }) {
      return {
        format: RECORDING_FORMAT,
        fixtureId,
        track: { ...track },
        recordedAt,
        region,
        searches: [...searches.values()],
        videos: {
          shape: videosShape,
          items: Object.fromEntries([...items.entries()].sort(([a], [b]) => compare(a, b))),
          missing: [...missing].sort(compare),
        },
        free: [...free.values()],
        spent: { ...spent },
      };
    },
  };
}

function searchKey(q: string, regionCode: string | null): string {
  return JSON.stringify([q, regionCode]);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sameShape(a: Shape, b: Shape): boolean {
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...names].every((name) => a[name] === b[name]);
}

// ---- Text ---------------------------------------------------------------------------------------

/** A recording as the file holds it. */
export function formatRecording(recording: Recording): string {
  return `${JSON.stringify(recording, null, 2)}\n`;
}

export type RecordingCheck = { ok: true; recording: Recording } | { ok: false; problem: string };

/**
 * Reads a recording file's text. Checks the format version and the shape of every part the
 * replay reads, so that a damaged or hand-edited file is refused with a reason rather than
 * replayed into nonsense. The bodies themselves are checked later by the app's own parsers.
 */
export function parseRecording(text: string): RecordingCheck {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'it is not JSON' };
  }
  if (!isRecord(value)) return { ok: false, problem: 'it is not a JSON object' };
  if (value.format !== RECORDING_FORMAT) {
    const format = value.format === undefined ? 'none' : JSON.stringify(value.format);
    return {
      ok: false,
      problem: `it is in format ${format}, not ${String(RECORDING_FORMAT)}`,
    };
  }
  const problem = firstProblem(value);
  return problem === null
    ? { ok: true, recording: value as unknown as Recording }
    : { ok: false, problem: `its ${problem} is not what a recording holds` };
}

function firstProblem(value: Record<string, unknown>): string | null {
  const { fixtureId, track, recordedAt, region, searches, videos, free, spent } = value;
  if (typeof fixtureId !== 'string' || fixtureId === '') return 'fixtureId';
  if (!isTrack(track)) return 'track';
  if (!isTime(recordedAt)) return 'recordedAt';
  if (region !== null && typeof region !== 'string') return 'region';
  if (!Array.isArray(searches) || !searches.every(isSearch)) return 'searches';
  if (!isVideos(videos)) return 'videos';
  if (!Array.isArray(free) || !free.every(isFree)) return 'free';
  if (!isCost(spent)) return 'spent';
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isShape(value: unknown): value is Shape {
  return isRecord(value) && Object.values(value).every((v) => typeof v === 'string');
}

function isTrack(value: unknown): value is TrackQuery {
  if (!isRecord(value)) return false;
  const { uri, kind, name, artist, album, albumArtist, durationSeconds } = value;
  return (
    typeof uri === 'string' &&
    (kind === 'track' || kind === 'local') &&
    typeof name === 'string' &&
    typeof artist === 'string' &&
    typeof album === 'string' &&
    typeof albumArtist === 'string' &&
    typeof durationSeconds === 'number' &&
    Number.isFinite(durationSeconds)
  );
}

function isSearch(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.q === 'string' &&
    (value.regionCode === null || typeof value.regionCode === 'string') &&
    isShape(value.shape) &&
    isTime(value.at) &&
    'body' in value
  );
}

function isVideos(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { shape, items, missing } = value;
  return (
    (shape === null || isShape(shape)) &&
    isRecord(items) &&
    Object.keys(items).every((id) => isVideoId(id)) &&
    Array.isArray(missing) &&
    missing.every((id) => isVideoId(id))
  );
}

const FREE_SOURCES: readonly FreeSourceName[] = ['theaudiodb', 'musicbrainz', 'wikidata'];

function isFree(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { url, source, attempts, answer, at } = value;
  return (
    typeof url === 'string' &&
    FREE_SOURCES.some((known) => known === source) &&
    Array.isArray(attempts) &&
    attempts.every((a) => a === 'error' || isCount(a)) &&
    (answer === null || isFreeAnswer(answer)) &&
    isTime(at)
  );
}

function isFreeAnswer(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { status, retryAfter, location } = value;
  return (
    isCount(status) &&
    status >= 200 &&
    status <= 599 &&
    (retryAfter === null || typeof retryAfter === 'string') &&
    (location === null || typeof location === 'string')
  );
}

function isCost(value: unknown): value is RecordingCost {
  return (
    isRecord(value) &&
    isCount(value.searches) &&
    isCount(value.units) &&
    isCount(value.freeRequests)
  );
}
