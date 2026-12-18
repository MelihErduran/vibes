/**
 * The store: what vibes remembers between runs, as an interface (docs/BRIEF.md, "Architecture":
 * `NowPlayingSource` → `SongClock` → `Resolver` → `Store`). The SQLite implementation is in
 * `sqlite-store.ts`; this file has no I/O, so the resolver can be written and tested against
 * the interface alone.
 *
 * What it holds, after the brief's "Resolver: finding the right video":
 *
 * - per track (by Spotify URI): the ranked candidates, the chosen video, a pinned video, the
 *   user's "wrong video" rejections, when the track was resolved and validated, and a negative
 *   entry when nothing matched (item 1, item 5);
 * - per track and video: the sync offset the user set ("Sync engine": "Persist per (track,
 *   video)");
 * - per track: what the user chose to show with it, cover or video and its lyrics;
 * - per video: YouTube's facts (`VideoFacts`), and a mark when the embedded player could not
 *   play it (item 3);
 * - per artist: official channels and ids from the free sources (item 2);
 * - per track: its lyrics, or that there are none ("Fallback visuals");
 * - the day's YouTube quota use, and the tracks waiting for tomorrow's quota (item 3);
 * - app settings.
 *
 * The YouTube API key is kept apart, encrypted, by `api-key.ts`.
 *
 * Rules every implementation keeps:
 *
 * - Synchronous. Nothing here reads a clock: every time is an argument, in epoch milliseconds.
 * - Reads never throw because of what is stored. A row that does not decode into its contract
 *   type is skipped, as if it were not there, and reported through `onDamage` (field names
 *   only). Writes check their input against the same contract types and throw a TypeError
 *   naming the field that does not fit, before anything is written.
 * - YouTube API data is refreshed or deleted within 30 days (CLAUDE.md). The resolver refreshes
 *   (`listVideoIdsFetchedBefore`, `listTracksScoredBefore`, then `upsertVideoFacts`,
 *   `saveResolution` with `how: 'rescored'` and `forgetVideos` for what YouTube no longer
 *   returns); `deleteVideoFactsFetchedBefore` is the backstop. The rule throughout: data that
 *   came from YouTube, or was worked out from it, goes; ids stay, and so do the user's own
 *   decisions (pins, rejections, sync offsets and song options).
 * - A track's official channels (the artist's YouTube channel ids the candidates were scored
 *   with) are what the free sources said (MusicBrainz, Wikidata, TheAudioDB), not YouTube API
 *   data, so the 30-day deletes leave them alone. So does the count of searches sent.
 * - No track names, artists, URIs, video titles or keys in any error message or log line.
 */
import type { Lyrics } from '@shared/lyrics';
import type { CandidateSource, NoMatchReason } from '@shared/match';
import type { SongOptions } from '@shared/showing';
import type { OfficialChannel, ScoredCandidate, TrackQuery, VideoFacts } from '../resolver/types';

/**
 * How long YouTube API data may be kept: "Stored API data must be refreshed or deleted within
 * 30 days" (CLAUDE.md, from YouTube's developer policies). The store never applies it by
 * itself; callers pass `now - YOUTUBE_DATA_MAX_AGE_MS` as a cutoff.
 */
export const YOUTUBE_DATA_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// ---- Tracks and their matches ---------------------------------------------------------------

/**
 * A candidate as it is kept for a track: the scorer's verdict on it, plus where it came from.
 * The order of a track's candidates is its ranking, best first.
 */
export interface StoredCandidate extends ScoredCandidate {
  sources: CandidateSource[];
  /** Position in YouTube's search results, from 0, when a search found it. */
  searchRank: number | null;
  /**
   * `fetchedAt` of the facts the candidate was scored with; null when it was scored without
   * any (a free source and no API key). Its kind, score and reasons were worked out from those
   * facts, so they are YouTube API data exactly as old as the facts: see
   * `deleteVideoFactsFetchedBefore`.
   */
  factsFetchedAt: number | null;
}

/** A video the user picked out, and when: a pin, or a "wrong video" rejection. */
export interface UserChoice {
  videoId: string;
  /** Epoch milliseconds. */
  at: number;
}

/**
 * The sync offset the user set for one video of one track (src/shared/sync.ts). Only the user's
 * own are stored: a first guess is worked out again whenever the video is shown.
 */
export interface StoredOffset {
  /** Seconds into the video where the song's 0:00 lands. May be negative. */
  seconds: number;
  /** Epoch milliseconds. */
  at: number;
}

/** What the user chose to show with one track (src/shared/showing.ts). */
export interface StoredSongOptions {
  options: SongOptions;
  /** Epoch milliseconds. */
  at: number;
}

/** A negative entry: the resolver found no video, so the track is not searched on every play. */
export interface NoMatch {
  reason: NoMatchReason;
  /** For `failed`: what went wrong, in words with no track names in them. */
  detail: string | null;
  /** Epoch milliseconds. The caller decides when an entry is old enough to try again. */
  at: number;
}

/** Everything the store knows about one track. */
export interface StoredTrack {
  /** As Spotify last reported it: enough to resolve the track again without Spotify. */
  track: TrackQuery;
  /** Best first. Empty when none were kept, or when they have expired. */
  candidates: StoredCandidate[];
  /**
   * The resolver's pick. It need not be among `candidates` (they may have expired, see
   * `deleteVideoFactsFetchedBefore`). A pin, when there is one, wins over it.
   */
  chosenVideoId: string | null;
  /** A video the user pasted a link to. Survives every later resolution until unpinned. */
  pin: UserChoice | null;
  /** Videos the user said are wrong for this track, oldest first. */
  rejections: UserChoice[];
  /** When the candidates were last found afresh (searched for); null if never. */
  resolvedAt: number | null;
  /** When the candidates were last scored, afresh or again with refreshed facts. */
  validatedAt: number | null;
  /**
   * Set when nothing matched; cleared when a video is saved or chosen for the track (a
   * re-scoring that leaves no video keeps it).
   */
  noMatch: NoMatch | null;
  /**
   * The artist's official channels the candidates were scored with, as the free sources gave
   * them; empty when none were known. Not YouTube API data: kept through the 30-day deletes,
   * so the candidates can be scored again with the same evidence.
   */
  officialChannels: OfficialChannel[];
  /**
   * How many of the resolver's search queries were answered for these candidates: 0 when a free
   * link was taken without a search (or none was ever made). Tells "look further" which query
   * comes next, so none is sent twice for the same resolution.
   */
  queriesRun: number;
}

/** What every verdict saved with `saveResolution` has. */
interface ResolutionBase {
  track: TrackQuery;
  /** Best first. Replaces every candidate the track had. */
  candidates: readonly StoredCandidate[];
  chosenVideoId: string | null;
  /** Epoch milliseconds. */
  at: number;
}

/**
 * The candidates were just found (searched for). Sets `resolvedAt`, `validatedAt`, the official
 * channels and the count of queries.
 */
export interface FoundResolution extends ResolutionBase {
  how: 'found';
  officialChannels: readonly OfficialChannel[];
  queriesRun: number;
}

/**
 * The same candidates scored again (refreshed facts, or a channel learnt since). Sets
 * `validatedAt` only. The count of queries stays; so do the official channels unless new ones
 * are given. With no chosen video it leaves a negative entry as it was: a re-scoring has
 * nothing to replace it with.
 */
export interface RescoredResolution extends ResolutionBase {
  how: 'rescored';
  officialChannels?: readonly OfficialChannel[];
}

/** The resolver's verdict on a track, saved with `saveResolution`. */
export type Resolution = FoundResolution | RescoredResolution;

/** What `deleteVideoFactsFetchedBefore` removed. */
export interface FactsDeleted {
  facts: number;
  candidates: number;
}

/** What `forgetVideos` removed. */
export interface VideosForgotten extends FactsDeleted {
  /** Tracks whose chosen video was one of them, and now have none. */
  choicesCleared: number;
}

// ---- Videos -----------------------------------------------------------------------------------

/** The embedded player refused a video (an IFrame API error code), so the resolver skips it. */
export interface PlayerFailure {
  code: number;
  /** Epoch milliseconds. */
  at: number;
}

// ---- Artists ----------------------------------------------------------------------------------

/**
 * What the free sources said about an artist. A record with no channels and no ids means the
 * artist was looked up and nothing was found; no record means it was never looked up.
 */
export interface ArtistRecord {
  /** Normalised by the caller; the store compares it as it is. */
  key: string;
  channels: OfficialChannel[];
  musicbrainzId: string | null;
  wikidataId: string | null;
  theAudioDbId: string | null;
  /** Epoch milliseconds. */
  fetchedAt: number;
}

// ---- Quota and the queue ----------------------------------------------------------------------

/** YouTube Data API use on one Pacific day. */
export interface QuotaUse {
  /** `search.list` calls, which have their own bucket of 100 a day. */
  searches: number;
  /** Units of the shared 10,000 a day. */
  units: number;
}

/** A track waiting for tomorrow's quota. */
export interface PendingEntry {
  track: TrackQuery;
  /** Epoch milliseconds. */
  queuedAt: number;
  attempts: number;
  lastAttemptAt: number | null;
}

/**
 * `added`; `already-queued` (nothing changes but the track's fields); `full`: the queue is at
 * its cap and no entry has failed yet to make room, so the track was not queued.
 */
export type EnqueueResult = 'added' | 'already-queued' | 'full';

// ---- Lyrics -----------------------------------------------------------------------------------

export interface StoredLyrics {
  lyrics: Lyrics;
  fetchedAt: number;
}

// ---- Settings ---------------------------------------------------------------------------------

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

// ---- Reporting damage -------------------------------------------------------------------------

/** A stored row that was skipped because it did not decode. Names only, never values. */
export interface Damage {
  table: string;
  /** The contract field (or column) that did not fit. */
  field: string;
}

// ---- The store --------------------------------------------------------------------------------

export interface Store {
  // Tracks and matches

  /** Null when the track is unknown, or its row is damaged. */
  getTrack(uri: string): StoredTrack | null;
  /**
   * Every track there is a row for, each as `getTrack` gives it, in the order of their URIs: the
   * ones resolved, and the ones only pinned, turned down, queued or chosen for. Read in one go,
   * so the list is the store at one moment. A track whose row is damaged is left out.
   */
  listTracks(): StoredTrack[];
  /**
   * Saves the resolver's verdict: replaces the track's candidates and sets the chosen video. A
   * found resolution, or one with a chosen video, clears any negative entry; a re-scoring with
   * no chosen video leaves it. The pin and the rejections are left alone.
   */
  saveResolution(resolution: Resolution): void;
  /**
   * Records that nothing matched: sets the negative entry and clears the chosen video. The
   * candidates, the pin and the rejections are left alone. Not for a track that still has a
   * video to show: a negative entry and a chosen video exclude each other.
   */
  recordNoMatch(track: TrackQuery, noMatch: NoMatch): void;
  /** Sets the chosen video; a video (not null) also clears the negative entry. False if the track is unknown. */
  setChosenVideo(uri: string, videoId: string | null): boolean;
  pinVideo(track: TrackQuery, videoId: string, at: number): void;
  /** False if there was no pin. */
  unpinVideo(uri: string): boolean;
  /** "Wrong video". Saying it again updates the time. */
  rejectVideo(track: TrackQuery, videoId: string, at: number): void;
  /** False if the video was not rejected for the track. */
  unrejectVideo(uri: string, videoId: string): boolean;
  /** The user's sync offset for this video of this track; null when none, or its row is damaged. */
  getOffset(uri: string, videoId: string): StoredOffset | null;
  /**
   * Sets the user's sync offset for this video of this track, replacing any. `seconds` is
   * stored as given: rounding is the caller's. It must be finite and within
   * MAX_OFFSET_SECONDS of 0 (`isOffsetSeconds`).
   */
  setOffset(track: TrackQuery, videoId: string, seconds: number, at: number): void;
  /** False if there was no offset for the video and track. */
  clearOffset(uri: string, videoId: string): boolean;
  /** The user's sync offsets for the videos of this track, by video id; damaged rows are absent. */
  getOffsets(uri: string): Map<string, StoredOffset>;
  /** What the user chose to show with this track; null when nothing, or its row is damaged. */
  getSongOptions(uri: string): StoredSongOptions | null;
  /** Replaces them all. Options with no choice in them (`isNoChoice`) are not kept. */
  setSongOptions(track: TrackQuery, options: SongOptions, at: number): void;
  /**
   * Tracks with a candidate scored with facts fetched before `cutoff`, the oldest first: the
   * ones to score again with refreshed facts before their candidates expire.
   */
  listTracksScoredBefore(cutoff: number, limit: number): string[];

  // Video facts (YouTube API data)

  /** The facts known for these ids. Ids with none, or with a damaged row, are absent. */
  getVideoFacts(videoIds: readonly string[]): Map<string, VideoFacts>;
  /** Inserts or replaces. Facts older than what is stored for a video do not replace it. */
  upsertVideoFacts(facts: readonly VideoFacts[]): void;
  /** Ids whose facts were fetched before `cutoff`, the oldest first: the ones to refresh. */
  listVideoIdsFetchedBefore(cutoff: number, limit: number): string[];
  /**
   * The 30-day rule. Deletes the facts fetched before `cutoff`, and every candidate scored with
   * facts fetched before `cutoff` (its kind, score, reasons and search rank came from them).
   * Keeps what is not YouTube's: tracks and their Spotify fields, chosen video ids, pins,
   * rejections, sync offsets, negative entries, official channels, counts of queries and player
   * failures.
   */
  deleteVideoFactsFetchedBefore(cutoff: number): FactsDeleted;
  /**
   * The other half of a refresh ("delete or refresh": a refresh asks `videos.list` again and
   * drops what it no longer returns). Ids it was asked about and did not return are gone from
   * YouTube (deleted, made private), so they lose their facts, every candidate row, whatever
   * its source or age, and their place as any track's chosen video. Pins, rejections, sync
   * offsets and player failures stay: they are the user's, or vibes's own.
   */
  forgetVideos(videoIds: readonly string[]): VideosForgotten;

  // Player failures (seen by vibes's own player, not YouTube API data)

  markUnplayable(videoId: string, code: number, at: number): void;
  getUnplayable(videoIds: readonly string[]): Map<string, PlayerFailure>;
  /** False if the video was not marked. */
  clearUnplayable(videoId: string): boolean;

  // Artists

  /** Null when the artist was never looked up, or its row is damaged. */
  getArtist(key: string): ArtistRecord | null;
  putArtist(record: ArtistRecord): void;
  /** How many were deleted. */
  deleteArtistsFetchedBefore(cutoff: number): number;

  // Quota, per Pacific day (`YYYY-MM-DD`, supplied by the caller)

  /** Zero for a day with nothing recorded. */
  getQuota(day: string): QuotaUse;
  /**
   * Adds to the day's counts in one statement and returns the new totals. YouTube counts every
   * request sent, failed ones included, so record a request when it is sent, not when it works.
   */
  addQuota(day: string, use: Partial<QuotaUse>): QuotaUse;
  /** Deletes the days before `day`. How many were deleted. */
  deleteQuotaBefore(day: string): number;

  // Tracks waiting for tomorrow's quota

  enqueue(track: TrackQuery, at: number): EnqueueResult;
  /**
   * Fewest attempts first, then the longest waiting: the tracks that have not been tried get
   * tomorrow's searches before ones that keep failing, and among equals the queue is fair.
   */
  listPending(limit: number): PendingEntry[];
  /** Counts a failed try. False if the track is not queued. */
  notePendingAttempt(uri: string, at: number): boolean;
  /** False if the track was not queued. */
  removePending(uri: string): boolean;
  countPending(): number;

  // Lyrics (from LRCLIB, not YouTube API data)

  /** Null when the track's lyrics were never looked up, or the row is damaged. */
  getLyrics(uri: string): StoredLyrics | null;
  putLyrics(uri: string, lyrics: Lyrics, fetchedAt: number): void;
  /** How many were deleted. */
  deleteLyricsFetchedBefore(cutoff: number): number;

  // Settings

  /** Undefined when absent or damaged. The caller checks the value's shape. */
  getSetting(key: string): JsonValue | undefined;
  setSetting(key: string, value: JsonValue): void;
  /** False if there was no such setting. */
  deleteSetting(key: string): boolean;

  /**
   * Runs `work` as one transaction: all of its writes happen, or none. Calls may nest. `work`
   * must be synchronous.
   */
  transaction<T>(work: () => T): T;
  close(): void;
}
