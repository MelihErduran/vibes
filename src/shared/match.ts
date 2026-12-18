/**
 * Which video goes with the song that is playing, in the form that crosses from the main
 * process to the UI (docs/BRIEF.md, "Resolver: finding the right video").
 *
 * Like the now-playing snapshot, this is pushed whenever it changes and asked for once at
 * start. The UI needs the video id to load and, for the debug panel, why that video was picked.
 * Pure types, constants and validation: no I/O, so it compiles for both the main process and
 * the UI.
 *
 * Titles and channel names in here are YouTube API data. They are shown, never stored by the
 * UI: the 30-day rule for stored API data is the store's business (CLAUDE.md).
 *
 * The validation at the end is used on both sides of the bridge: the preload checks what the
 * main process sends (`parseMatchSnapshot` and the two result parsers), and the main process
 * checks the track URIs the UI sends back (`isTrackUri`).
 */
import { isVideoId } from './player-protocol';
import { parseVideoOffset, type VideoOffset } from './sync';

/**
 * What kind of clip a video is. The brief's order of preference is the official music video
 * first, then other official clips (visualizer, lyric video, live, session); art tracks are
 * never shown, because a static image is no better than the app's own album art.
 */
export type VideoKind =
  | 'music-video'
  | 'visualizer'
  | 'lyric-video'
  | 'live'
  | 'session'
  | 'behind-the-scenes'
  | 'art-track'
  | 'other';

/** Where a candidate video came from. A video found twice lists both. */
export type CandidateSource = 'theaudiodb' | 'musicbrainz' | 'youtube-search' | 'pasted';

/** One line of the scorer's explanation: what it noticed and what that was worth. */
export interface MatchReason {
  /** A stable identifier such as `official-channel` or `title-has-artist`. */
  code: string;
  /** What it added to the score, or took away. Zero for a note that changed nothing. */
  points: number;
  /** The evidence in a few words, for the debug panel. */
  detail: string | null;
}

/** The video chosen for a track, and why. */
export interface MatchedVideo {
  videoId: string;
  /** Null when nothing is known about the video but its id (a pasted link and no API key). */
  title: string | null;
  channelTitle: string | null;
  durationSeconds: number | null;
  kind: VideoKind;
  score: number;
  /** 0 to 1: how sure the scorer is that this is the right video. */
  confidence: number;
  reasons: MatchReason[];
  sources: CandidateSource[];
}

/** Why a track has no video. Every one of these ends in the fallback visuals. */
export type NoMatchReason =
  /** The sources were asked and nothing acceptable came back. */
  | 'nothing-found'
  /** Every candidate has been turned down ("wrong video") or cannot be played here. */
  | 'none-left'
  /** Today's YouTube searches are used up. The track is queued for tomorrow. */
  | 'quota'
  /** The free sources found nothing, and there is no API key to search YouTube with. */
  | 'no-api-key'
  /** The network could not be reached. */
  | 'offline'
  /** Something unexpected went wrong; `detail` says what. */
  | 'failed';

/** How far the search for a video has got. */
export type ResolveStage =
  /** Waiting a moment before spending anything, in case the track is skipped. */
  'waiting' | 'free-sources' | 'search' | 'details';

export type Match =
  /** There is no song to find a video for. */
  | { status: 'none' }
  | { status: 'resolving'; trackUri: string; stage: ResolveStage }
  | {
      status: 'matched';
      trackUri: string;
      video: MatchedVideo;
      /** Position of this video among the track's playable candidates, from 0. */
      index: number;
      /** How many playable candidates the track has. */
      count: number;
      /** The user chose this video; it stays until they say otherwise. */
      pinned: boolean;
      /** Answered from the store, without asking anyone. */
      cached: boolean;
      /**
       * Where the song's 0:00 lands in this video, and whose word that is (src/shared/sync.ts).
       * It travels with the video, and not on a channel of its own, so that the UI can never
       * load a video before it knows where to start it.
       */
      offset: VideoOffset;
    }
  | { status: 'no-match'; trackUri: string; reason: NoMatchReason; detail: string | null };

/** Today's use of the YouTube Data API. A "day" ends at midnight Pacific time. */
export interface QuotaStatus {
  /** The Pacific date the numbers are for, `YYYY-MM-DD`. */
  day: string;
  searchesUsed: number;
  searchLimit: number;
  unitsUsed: number;
  unitLimit: number;
  /** Epoch milliseconds of the next reset. */
  resetsAt: number;
}

/**
 * The YouTube API key, as far as YouTube has said: `present` until a request has been made with
 * it, then `works` or `rejected`. The key itself never reaches the UI.
 */
export type ApiKeyStatus = 'missing' | 'present' | 'works' | 'rejected';

/** A key YouTube's searches can be made with, as far as is known. */
export function isKeyUsable(status: ApiKeyStatus): boolean {
  return status === 'present' || status === 'works';
}

/**
 * Why YouTube refused a key, by its answer (D-069): the key is not one, or has expired; the
 * YouTube Data API is not enabled for its project; or the key's restrictions do not allow it.
 */
export type ApiKeyRefusal = 'invalid' | 'api-disabled' | 'restricted';

/** The whole state the UI gets: sent once on request, then whenever it changes. */
export interface MatchSnapshot {
  match: Match;
  /** Null until the store has been read. */
  quota: QuotaStatus | null;
  apiKey: ApiKeyStatus;
  /** Why YouTube refused the key: set exactly when `apiKey` is `rejected`. */
  apiKeyRefusal: ApiKeyRefusal | null;
  /** Tracks waiting for tomorrow's quota. */
  queued: number;
}

/**
 * The answer to "pin this video" (the user pasted a YouTube link or a video id for the track
 * that is playing).
 */
export type PinResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        /** The text is not a YouTube video link or id. */
        | 'not-a-video'
        /** The track it was meant for is no longer the one playing. */
        | 'track-changed'
        /** YouTube does not know the video, or it is private. */
        | 'not-found'
        /** YouTube says the video cannot be played in an embedded player here. */
        | 'not-playable'
        /** The video could not be pinned: the main process could not save the pin. */
        | 'failed';
    };

/**
 * What one request to YouTube made of a key, to check it (D-069): YouTube answered it; refused
 * the key, and the snapshot's `apiKeyRefusal` says why; could not be reached; or could not be
 * asked, or gave no clear answer (today's quota, a busy service, no key). In the last two the
 * key is tried again with the next song.
 */
export type ApiKeyCheck = 'works' | 'refused' | 'offline' | 'not-checked';

/**
 * The answer to "use this YouTube API key". `ok` means it was stored, encrypted, and `check`
 * says what YouTube made of it at once.
 */
export type SetApiKeyResult =
  | { ok: true; check: ApiKeyCheck }
  | {
      ok: false;
      reason:
        /** Nothing but whitespace was given. */
        | 'empty'
        /** The operating system offers no encryption, so the key was not stored at all. */
        | 'encryption-unavailable'
        | 'write-failed';
    };

export const INITIAL_MATCH_SNAPSHOT: MatchSnapshot = {
  match: { status: 'none' },
  quota: null,
  apiKey: 'missing',
  apiKeyRefusal: null,
  queued: 0,
};

// Validation. As with now playing (src/shared/now-playing.ts), a snapshot that fails is dropped
// whole, so a bug in the main process shows up as a dropped message rather than a broken page.
// The limits below are far above anything real, so only a bug or a hostile sender meets them.

/**
 * The longest track URI either side accepts. A local file's URI carries its artist, album and
 * title percent-encoded (`spotify:local:Artist:Album:Title:215`), where every Turkish letter
 * takes six characters, so a long title can run to several hundred. A catalogue URI is 36.
 */
export const MAX_TRACK_URI_LENGTH = 4_096;

/**
 * The longest title, channel name or detail in a match snapshot. YouTube caps titles at 100
 * characters, and a reason's detail quotes at most a title and a channel name.
 */
export const MAX_MATCH_TEXT_LENGTH = 1_000;

/** The scorer has about fifty reason codes and gives a candidate a dozen or so. */
export const MAX_MATCH_REASONS = 100;

/** Reason codes are short kebab-case identifiers such as `official-channel`. */
const MAX_REASON_CODE_LENGTH = 64;
const REASON_CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * A Spotify URI vibes can look for a video for: `spotify:track:...` or `spotify:local:...`,
 * the only kinds the now-playing source reports as songs. The scheme is matched without regard
 * to case, as the source does (`classifyTrackId`). No control characters, and bounded length.
 */
const TRACK_URI = /^spotify:(?:track|local):\P{Cc}+$/iu;

export function isTrackUri(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_TRACK_URI_LENGTH && TRACK_URI.test(value);
}

/** `YYYY-MM-DD`; only the shape is checked. */
const PACIFIC_DAY = /^\d{4}-\d{2}-\d{2}$/;

type PinRefusal = Extract<PinResult, { ok: false }>['reason'];
type SetApiKeyRefusal = Extract<SetApiKeyResult, { ok: false }>['reason'];

/** Every value of each union, as a table, so adding a value without listing it fails to compile. */
const VIDEO_KINDS: Readonly<Record<VideoKind, true>> = {
  'music-video': true,
  visualizer: true,
  'lyric-video': true,
  live: true,
  session: true,
  'behind-the-scenes': true,
  'art-track': true,
  other: true,
};
const CANDIDATE_SOURCES: Readonly<Record<CandidateSource, true>> = {
  theaudiodb: true,
  musicbrainz: true,
  'youtube-search': true,
  pasted: true,
};
const NO_MATCH_REASONS: Readonly<Record<NoMatchReason, true>> = {
  'nothing-found': true,
  'none-left': true,
  quota: true,
  'no-api-key': true,
  offline: true,
  failed: true,
};
const RESOLVE_STAGES: Readonly<Record<ResolveStage, true>> = {
  waiting: true,
  'free-sources': true,
  search: true,
  details: true,
};
const API_KEY_STATUSES: Readonly<Record<ApiKeyStatus, true>> = {
  missing: true,
  present: true,
  works: true,
  rejected: true,
};
const API_KEY_REFUSALS: Readonly<Record<ApiKeyRefusal, true>> = {
  invalid: true,
  'api-disabled': true,
  restricted: true,
};
const API_KEY_CHECKS: Readonly<Record<ApiKeyCheck, true>> = {
  works: true,
  refused: true,
  offline: true,
  'not-checked': true,
};

/** Checks the main process's answer to "check the key again". */
export function parseApiKeyCheck(value: unknown): ApiKeyCheck | null {
  return isOneOf(API_KEY_CHECKS, value) ? value : null;
}

/** Is `value` one of the reasons YouTube can refuse a key for? */
export function isApiKeyRefusal(value: unknown): value is ApiKeyRefusal {
  return isOneOf(API_KEY_REFUSALS, value);
}
const PIN_REFUSALS: Readonly<Record<PinRefusal, true>> = {
  'not-a-video': true,
  'track-changed': true,
  'not-found': true,
  'not-playable': true,
  failed: true,
};
const SET_API_KEY_REFUSALS: Readonly<Record<SetApiKeyRefusal, true>> = {
  empty: true,
  'encryption-unavailable': true,
  'write-failed': true,
};

function isOneOf<K extends string>(table: Readonly<Record<K, true>>, value: unknown): value is K {
  return typeof value === 'string' && Object.hasOwn(table, value);
}

/** For the other contracts that carry a kind or a reason (src/shared/library.ts). */
export function isVideoKind(value: unknown): value is VideoKind {
  return isOneOf(VIDEO_KINDS, value);
}

export function isNoMatchReason(value: unknown): value is NoMatchReason {
  return isOneOf(NO_MATCH_REASONS, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_MATCH_TEXT_LENGTH;
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || isText(value);
}

function parseReason(value: unknown): MatchReason | null {
  if (!isRecord(value)) return null;
  const { code, points, detail } = value;
  if (
    typeof code !== 'string' ||
    code.length > MAX_REASON_CODE_LENGTH ||
    !REASON_CODE.test(code) ||
    !isFiniteNumber(points) ||
    !isTextOrNull(detail)
  ) {
    return null;
  }
  return { code, points, detail };
}

function parseReasons(value: unknown): MatchReason[] | null {
  if (!Array.isArray(value) || value.length > MAX_MATCH_REASONS) return null;
  const reasons: MatchReason[] = [];
  for (const item of value) {
    const reason = parseReason(item);
    if (!reason) return null;
    reasons.push(reason);
  }
  return reasons;
}

/** Known sources, each at most once. */
function parseSources(value: unknown): CandidateSource[] | null {
  if (!Array.isArray(value)) return null;
  const sources: CandidateSource[] = [];
  for (const item of value) {
    if (!isOneOf(CANDIDATE_SOURCES, item) || sources.includes(item)) return null;
    sources.push(item);
  }
  return sources;
}

function parseMatchedVideo(value: unknown): MatchedVideo | null {
  if (!isRecord(value)) return null;
  const { videoId, title, channelTitle, durationSeconds, kind, score, confidence } = value;
  if (
    !isVideoId(videoId) ||
    !isTextOrNull(title) ||
    !isTextOrNull(channelTitle) ||
    !(durationSeconds === null || (isFiniteNumber(durationSeconds) && durationSeconds >= 0)) ||
    !isOneOf(VIDEO_KINDS, kind) ||
    !isFiniteNumber(score) ||
    !isFiniteNumber(confidence) ||
    confidence < 0 ||
    confidence > 1
  ) {
    return null;
  }
  const reasons = parseReasons(value.reasons);
  const sources = parseSources(value.sources);
  if (!reasons || !sources) return null;
  return {
    videoId,
    title,
    channelTitle,
    durationSeconds,
    kind,
    score,
    confidence,
    reasons,
    sources,
  };
}

function parseMatch(value: unknown): Match | null {
  if (!isRecord(value)) return null;
  if (value.status === 'none') return { status: 'none' };
  const { trackUri } = value;
  if (!isTrackUri(trackUri)) return null;
  switch (value.status) {
    case 'resolving':
      return isOneOf(RESOLVE_STAGES, value.stage)
        ? { status: 'resolving', trackUri, stage: value.stage }
        : null;
    case 'matched': {
      const { index, count, pinned, cached } = value;
      // The video is one of the track's candidates, so its position is below their number.
      if (
        !isCount(index) ||
        !isCount(count) ||
        index >= count ||
        typeof pinned !== 'boolean' ||
        typeof cached !== 'boolean'
      ) {
        return null;
      }
      const video = parseMatchedVideo(value.video);
      const offset = parseVideoOffset(value.offset);
      return video && offset
        ? { status: 'matched', trackUri, video, index, count, pinned, cached, offset }
        : null;
    }
    case 'no-match': {
      const { reason, detail } = value;
      return isOneOf(NO_MATCH_REASONS, reason) && isTextOrNull(detail)
        ? { status: 'no-match', trackUri, reason, detail }
        : null;
    }
    default:
      return null;
  }
}

function parseQuota(value: unknown): QuotaStatus | null {
  if (!isRecord(value)) return null;
  const { day, searchesUsed, searchLimit, unitsUsed, unitLimit, resetsAt } = value;
  if (
    typeof day !== 'string' ||
    !PACIFIC_DAY.test(day) ||
    !isCount(searchesUsed) ||
    !isCount(searchLimit) ||
    !isCount(unitsUsed) ||
    !isCount(unitLimit) ||
    !isFiniteNumber(resetsAt)
  ) {
    return null;
  }
  return { day, searchesUsed, searchLimit, unitsUsed, unitLimit, resetsAt };
}

/**
 * Checks a snapshot that crossed a process boundary and rebuilds it from the known fields
 * only: unknown fields are dropped at every level, and anything missing, of the wrong type, not
 * finite, out of range, longer than the limits above, or not one of the known values makes the
 * whole snapshot invalid (null).
 */
export function parseMatchSnapshot(value: unknown): MatchSnapshot | null {
  if (!isRecord(value)) return null;
  const match = parseMatch(value.match);
  if (!match || !isOneOf(API_KEY_STATUSES, value.apiKey) || !isCount(value.queued)) return null;
  const { apiKey, queued } = value;
  const apiKeyRefusal = value.apiKeyRefusal;
  if (apiKey === 'rejected' ? !isOneOf(API_KEY_REFUSALS, apiKeyRefusal) : apiKeyRefusal !== null) {
    return null;
  }
  const key = { apiKey, apiKeyRefusal: apiKeyRefusal as ApiKeyRefusal | null };
  if (value.quota === null) return { match, quota: null, ...key, queued };
  const quota = parseQuota(value.quota);
  return quota ? { match, quota, ...key, queued } : null;
}

/** Checks the main process's answer to "pin this video". */
export function parsePinResult(value: unknown): PinResult | null {
  if (!isRecord(value)) return null;
  if (value.ok === true) return { ok: true };
  return value.ok === false && isOneOf(PIN_REFUSALS, value.reason)
    ? { ok: false, reason: value.reason }
    : null;
}

/** Checks the main process's answer to "use this API key". */
export function parseSetApiKeyResult(value: unknown): SetApiKeyResult | null {
  if (!isRecord(value)) return null;
  if (value.ok === true) {
    const check = parseApiKeyCheck(value.check);
    return check === null ? null : { ok: true, check };
  }
  return value.ok === false && isOneOf(SET_API_KEY_REFUSALS, value.reason)
    ? { ok: false, reason: value.reason }
    : null;
}
