/**
 * Checks that a value is what one of the store's contract types says it is. The store runs
 * every row it reads through these before handing it out (JSON columns can be damaged, and a
 * database can be edited by hand or written by another version of the app), and every record
 * it is given before writing it.
 *
 * A `Shape<T>` names a check for every field of `T`, so adding a field to a contract type
 * without saying how to check it does not compile. The enum lists are `Record<Union, true>` for
 * the same reason.
 *
 * Pure: no I/O. Reports name fields, never values.
 */
import type { CandidateSource, MatchReason, NoMatchReason, VideoKind } from '@shared/match';
import { isLyricsShiftSeconds, type SongOptions } from '@shared/showing';
import { isOffsetSeconds } from '@shared/sync';
import type { OfficialChannel, RejectCode, TrackQuery, VideoFacts } from '../resolver/types';
import type {
  ArtistRecord,
  NoMatch,
  StoredCandidate,
  StoredOffset,
  StoredSongOptions,
} from './store';

export type Check = (value: unknown) => boolean;

/** A check for every field of `T`. */
export type Shape<T> = { readonly [K in keyof T]-?: Check };

// ---- Enums --------------------------------------------------------------------------------------

const TRACK_KINDS: Record<TrackQuery['kind'], true> = { track: true, local: true };

const VIDEO_KINDS: Record<VideoKind, true> = {
  'music-video': true,
  visualizer: true,
  'lyric-video': true,
  live: true,
  session: true,
  'behind-the-scenes': true,
  'art-track': true,
  other: true,
};

const REJECT_CODES: Record<RejectCode, true> = {
  cover: true,
  reaction: true,
  karaoke: true,
  'altered-audio': true,
  'fan-edit': true,
  loop: true,
  instrumental: true,
  remix: true,
  'art-track': true,
  'audio-only': true,
  'wrong-song': true,
  duration: true,
  'not-embeddable': true,
  'age-restricted': true,
  'region-blocked': true,
  'live-broadcast': true,
};

const CANDIDATE_SOURCES: Record<CandidateSource, true> = {
  theaudiodb: true,
  musicbrainz: true,
  'youtube-search': true,
  pasted: true,
};

const NO_MATCH_REASONS: Record<NoMatchReason, true> = {
  'nothing-found': true,
  'none-left': true,
  quota: true,
  'no-api-key': true,
  offline: true,
  failed: true,
};

const CHANNEL_SOURCES: Record<OfficialChannel['source'], true> = {
  musicbrainz: true,
  wikidata: true,
  theaudiodb: true,
};

// ---- Checks -------------------------------------------------------------------------------------

export const isText: Check = (value) => typeof value === 'string';

/** Ids and keys: a string with something in it. */
export const isId: Check = (value) => typeof value === 'string' && value.length > 0;

export const isFiniteNumber: Check = (value) => typeof value === 'number' && Number.isFinite(value);

export const isNonNegative: Check = (value) => isFiniteNumber(value) && (value as number) >= 0;

/** Counts, ranks, and times in epoch milliseconds: whole numbers from 0, exact in a double. */
export const isCount: Check = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isTime: Check = isCount;

export const isFlag: Check = (value) => typeof value === 'boolean';

/** A Pacific date as the caller supplies it, for the quota ledger. */
export const isDay: Check = (value) =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

export function oneOf(values: Readonly<Record<string, true>>): Check {
  return (value) => typeof value === 'string' && Object.hasOwn(values, value);
}

export function nullable(check: Check): Check {
  return (value) => value === null || check(value);
}

/** For a field that may be left out. */
export function optional(check: Check): Check {
  return (value) => value === undefined || check(value);
}

export function listOf(check: Check): Check {
  return (value) => Array.isArray(value) && value.every(check);
}

export function shaped<T>(shape: Shape<T>): Check {
  return (value) => firstProblem(value, shape) === null;
}

/** The first field of `value` that does not fit `shape`; `value` itself if it is not an object. */
export function firstProblem<T>(value: unknown, shape: Shape<T>): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'value';
  const record = value as Record<string, unknown>;
  for (const [field, check] of Object.entries<Check>(shape)) {
    if (!check(record[field])) return field;
  }
  return null;
}

export function conforms<T>(value: unknown, shape: Shape<T>): value is T {
  return firstProblem(value, shape) === null;
}

/**
 * Throws a TypeError naming the first field that does not fit, for a write that was handed
 * something its contract type does not allow. The message never contains the value.
 */
export function requireShape<T>(value: T, shape: Shape<T>, what: string): void {
  const problem = firstProblem(value, shape);
  if (problem !== null) throw new TypeError(`store: ${what}: ${problem} does not fit its type`);
}

/** The same for a single argument. */
export function requireValue(value: unknown, check: Check, what: string): void {
  if (!check(value)) throw new TypeError(`store: ${what} does not fit its type`);
}

/** Parses JSON text. Undefined when it is not text or not JSON (JSON itself has no undefined). */
export function parseJson(text: unknown): unknown {
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** A 0/1 column as a boolean; undefined (which no check accepts) for anything else. */
export function flagOf(value: unknown): boolean | undefined {
  return value === 1 ? true : value === 0 ? false : undefined;
}

// ---- Shapes -------------------------------------------------------------------------------------

export const TRACK_QUERY: Shape<TrackQuery> = {
  uri: isId,
  kind: oneOf(TRACK_KINDS),
  name: isText,
  artist: isText,
  album: isText,
  albumArtist: isText,
  durationSeconds: isNonNegative,
};

export const MATCH_REASON: Shape<MatchReason> = {
  code: isId,
  points: isFiniteNumber,
  detail: nullable(isText),
};

export const STORED_CANDIDATE: Shape<StoredCandidate> = {
  videoId: isId,
  kind: oneOf(VIDEO_KINDS),
  score: isFiniteNumber,
  confidence: (value) => isFiniteNumber(value) && (value as number) >= 0 && (value as number) <= 1,
  rejected: nullable(oneOf(REJECT_CODES)),
  reasons: listOf(shaped(MATCH_REASON)),
  sources: listOf(oneOf(CANDIDATE_SOURCES)),
  searchRank: nullable(isCount),
  factsFetchedAt: nullable(isTime),
};

export const VIDEO_FACTS: Shape<VideoFacts> = {
  videoId: isId,
  title: isText,
  channelId: isText,
  channelTitle: isText,
  description: isText,
  durationSeconds: nullable(isNonNegative),
  viewCount: nullable(isCount),
  categoryId: nullable(isText),
  publishedAt: nullable(isText),
  embeddable: isFlag,
  ageRestricted: isFlag,
  regionBlocked: isFlag,
  live: isFlag,
  licensedContent: isFlag,
  madeForKids: isFlag,
  fetchedAt: isTime,
};

export const OFFICIAL_CHANNEL: Shape<OfficialChannel> = {
  channelId: isId,
  source: oneOf(CHANNEL_SOURCES),
};

/** A list of official channels, as a track and an artist record keep them. */
export const OFFICIAL_CHANNELS: Check = listOf(shaped(OFFICIAL_CHANNEL));

export const ARTIST_RECORD: Shape<ArtistRecord> = {
  key: isId,
  channels: OFFICIAL_CHANNELS,
  musicbrainzId: nullable(isId),
  wikidataId: nullable(isId),
  theAudioDbId: nullable(isId),
  fetchedAt: isTime,
};

export const NO_MATCH: Shape<NoMatch> = {
  reason: oneOf(NO_MATCH_REASONS),
  detail: nullable(isText),
  at: isTime,
};

export const SONG_OPTIONS: Shape<SongOptions> = {
  cover: nullable(isFlag),
  lyrics: nullable(isFlag),
  lyricsShiftSeconds: isLyricsShiftSeconds,
};

export const STORED_SONG_OPTIONS: Shape<StoredSongOptions> = {
  options: shaped(SONG_OPTIONS),
  at: isTime,
};

export const STORED_OFFSET: Shape<StoredOffset> = {
  seconds: isOffsetSeconds,
  at: isTime,
};
