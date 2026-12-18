/**
 * The `Store` on SQLite, through better-sqlite3 (docs/BRIEF.md, "Architecture"; D-016). The
 * interface, and the rules it keeps, are in `store.ts`; the tables in `schema.ts`; opening,
 * the version check and damaged files in `database.ts`.
 *
 * Every statement is prepared once, when the store is created. Every row read goes through
 * `rows.ts`, and one that does not decode is skipped and reported to `onDamage`. Every record
 * written is checked first (`decode.ts`), and a call that writes several rows writes them in one
 * transaction, so a bad record leaves nothing half-written.
 */
import type Database from 'better-sqlite3';
import { parseLyrics } from '@shared/lyrics';
import { isNoChoice } from '@shared/showing';
import { isOffsetSeconds } from '@shared/sync';
import type { TrackQuery, VideoFacts } from '../resolver/types';
import { openDatabase, type OpenedDatabase } from './database';
import {
  ARTIST_RECORD,
  NO_MATCH,
  OFFICIAL_CHANNELS,
  SONG_OPTIONS,
  STORED_CANDIDATE,
  TRACK_QUERY,
  VIDEO_FACTS,
  isCount,
  isDay,
  isId,
  isTime,
  nullable,
  oneOf,
  optional,
  parseJson,
  requireShape,
  requireValue,
} from './decode';
import {
  artistFromRow,
  candidateFromRow,
  idOrNull,
  noMatchFromRow,
  offsetFromRow,
  officialChannelsFromRow,
  pinFromRow,
  queriesRunFromRow,
  songOptionsFromRow,
  timeOrNull,
  trackParams,
  trackQueryFromRow,
  videoFactsFromRow,
  type Row,
} from './rows';
import { salvageUserData, type Salvaged } from './salvage';
import { userVersionOf, type Migration } from './schema';
import type {
  ArtistRecord,
  Damage,
  EnqueueResult,
  FactsDeleted,
  JsonValue,
  NoMatch,
  PendingEntry,
  PlayerFailure,
  QuotaUse,
  Resolution,
  Store,
  StoredCandidate,
  StoredOffset,
  StoredTrack,
  UserChoice,
  VideosForgotten,
} from './store';

/**
 * Most tracks the queue for tomorrow's quota holds. At 100 searches a day that is five days of
 * searching: a track that would wait longer is better found again by playing it again, which
 * queues it again. When the queue is full an entry that keeps failing makes room (`enqueue`).
 */
export const PENDING_CAP = 500;

export interface SqliteStoreOptions {
  /** Most tracks the queue holds. Default PENDING_CAP. */
  pendingCap?: number;
  /** Told about each stored row that was skipped because it did not decode. */
  onDamage?: (damage: Damage) => void;
}

export interface OpenSqliteStoreOptions extends SqliteStoreOptions {
  /** For tests: migrations to apply instead of the app's. */
  migrations?: readonly Migration[];
}

/** What the database says about itself. */
export interface StoreDescription {
  userVersion: number;
  /** `wal` for a file, `memory` for a memory database. */
  journalMode: string;
  sqliteVersion: string;
}

/** The store on an open database. */
export interface SqliteStore extends Store {
  describe(): StoreDescription;
}

/** What opening a store found and did. */
export interface OpenReport {
  location: string;
  found: OpenedDatabase['found'];
  fromVersion: number;
  /** A damaged file: where it was moved, and what of the user's data was copied out of it. */
  recovery: { quarantinedAs: string; salvaged: Salvaged } | null;
}

/** A store opened from a location by `openSqliteStore`. */
export interface OpenedStore extends SqliteStore {
  readonly opened: OpenReport;
}

/**
 * Opens the store at `location`: a file path (created if needed), or `:memory:`. Throws
 * `StoreOpenError` when the file cannot be used (`database.ts` says when, and what is left as
 * it was).
 */
export function openSqliteStore(
  location: string,
  options: OpenSqliteStoreOptions = {},
): OpenedStore {
  const opened = openDatabase(location, options.migrations);
  let store: SqliteStore;
  try {
    store = createSqliteStore(opened.db, options);
  } catch (error) {
    opened.db.close();
    throw error;
  }
  const recovery =
    opened.quarantinedAs === null
      ? null
      : {
          quarantinedAs: opened.quarantinedAs,
          salvaged: salvageUserData(opened.quarantinedAs, store),
        };
  const report: OpenReport = {
    location,
    found: opened.found,
    fromVersion: opened.fromVersion,
    recovery,
  };
  return Object.assign(store, { opened: report });
}

/** A store on a database that is already open, configured and migrated (`openDatabase`). */
export function createSqliteStore(
  db: Database.Database,
  options: SqliteStoreOptions = {},
): SqliteStore {
  const pendingCap = options.pendingCap ?? PENDING_CAP;
  requireValue(pendingCap, (value) => isCount(value) && (value as number) > 0, 'pendingCap');
  const damaged = (table: string, field: string): void => {
    options.onDamage?.({ table, field });
  };

  const statements = {
    // Tracks
    upsertTrack: db.prepare<Record<string, string | number>>(`
      INSERT INTO tracks (uri, kind, name, artist, album, album_artist, duration_seconds)
      VALUES (@uri, @kind, @name, @artist, @album, @album_artist, @duration_seconds)
      ON CONFLICT (uri) DO UPDATE SET
        kind = excluded.kind, name = excluded.name, artist = excluded.artist,
        album = excluded.album, album_artist = excluded.album_artist,
        duration_seconds = excluded.duration_seconds`),
    getTrack: db.prepare<[string], Row>(`SELECT * FROM tracks WHERE uri = ?`),
    allTracks: db.prepare<[], Row>(`SELECT * FROM tracks ORDER BY uri`),
    allCandidates: db.prepare<[], Row>(
      `SELECT * FROM candidates ORDER BY track_uri, rank, video_id`,
    ),
    allRejections: db.prepare<[], Row>(`
      SELECT track_uri, video_id, rejected_at FROM rejections
      ORDER BY track_uri, rejected_at, video_id`),
    candidatesOf: db.prepare<[string], Row>(
      `SELECT * FROM candidates WHERE track_uri = ? ORDER BY rank, video_id`,
    ),
    rejectionsOf: db.prepare<[string], Row>(`
      SELECT video_id, rejected_at FROM rejections WHERE track_uri = ?
      ORDER BY rejected_at, video_id`),
    deleteCandidatesOf: db.prepare<[string]>(`DELETE FROM candidates WHERE track_uri = ?`),
    insertCandidate: db.prepare<
      [
        string,
        string,
        number,
        string,
        number,
        number,
        string | null,
        string,
        string,
        number | null,
        number | null,
      ]
    >(`
      INSERT INTO candidates (track_uri, video_id, rank, kind, score, confidence, rejected,
                              reasons, sources, search_rank, facts_fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    // A null @channels or @queries keeps what is stored (a re-scoring).
    saveVerdict: db.prepare<Record<string, string | number | null>>(`
      UPDATE tracks SET
        chosen_video_id = @chosen,
        resolved_at = CASE WHEN @found THEN @at ELSE resolved_at END,
        validated_at = @at,
        official_channels = coalesce(@channels, official_channels),
        queries_run = coalesce(@queries, queries_run),
        no_match_reason = CASE WHEN @clears THEN NULL ELSE no_match_reason END,
        no_match_detail = CASE WHEN @clears THEN NULL ELSE no_match_detail END,
        no_match_at = CASE WHEN @clears THEN NULL ELSE no_match_at END
      WHERE uri = @uri`),
    recordNoMatch: db.prepare<[string, string | null, number, string]>(`
      UPDATE tracks SET
        no_match_reason = ?, no_match_detail = ?, no_match_at = ?, chosen_video_id = NULL
      WHERE uri = ?`),
    chooseVideo: db.prepare<[string, string]>(`
      UPDATE tracks SET
        chosen_video_id = ?, no_match_reason = NULL, no_match_detail = NULL, no_match_at = NULL
      WHERE uri = ?`),
    chooseNone: db.prepare<[string]>(`UPDATE tracks SET chosen_video_id = NULL WHERE uri = ?`),
    pin: db.prepare<[string, number, string]>(
      `UPDATE tracks SET pinned_video_id = ?, pinned_at = ? WHERE uri = ?`,
    ),
    unpin: db.prepare<[string]>(`
      UPDATE tracks SET pinned_video_id = NULL, pinned_at = NULL
      WHERE uri = ? AND pinned_video_id IS NOT NULL`),
    reject: db.prepare<[string, string, number]>(`
      INSERT INTO rejections (track_uri, video_id, rejected_at) VALUES (?, ?, ?)
      ON CONFLICT (track_uri, video_id) DO UPDATE SET rejected_at = excluded.rejected_at`),
    unreject: db.prepare<[string, string]>(
      `DELETE FROM rejections WHERE track_uri = ? AND video_id = ?`,
    ),
    getOffset: db.prepare<[string, string], Row>(
      `SELECT seconds, set_at FROM offsets WHERE track_uri = ? AND video_id = ?`,
    ),
    setOffset: db.prepare<[string, string, number, number]>(`
      INSERT INTO offsets (track_uri, video_id, seconds, set_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (track_uri, video_id) DO UPDATE SET
        seconds = excluded.seconds, set_at = excluded.set_at`),
    clearOffset: db.prepare<[string, string]>(
      `DELETE FROM offsets WHERE track_uri = ? AND video_id = ?`,
    ),
    offsetsOf: db.prepare<[string], Row>(
      `SELECT video_id, seconds, set_at FROM offsets WHERE track_uri = ? ORDER BY video_id`,
    ),
    getSongOptions: db.prepare<[string], Row>(
      `SELECT cover, lyrics, lyrics_shift, set_at FROM song_options WHERE track_uri = ?`,
    ),
    setSongOptions: db.prepare<[string, number | null, number | null, number, number]>(`
      INSERT INTO song_options (track_uri, cover, lyrics, lyrics_shift, set_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (track_uri) DO UPDATE SET
        cover = excluded.cover, lyrics = excluded.lyrics,
        lyrics_shift = excluded.lyrics_shift, set_at = excluded.set_at`),
    clearSongOptions: db.prepare<[string]>(`DELETE FROM song_options WHERE track_uri = ?`),
    tracksScoredBefore: db
      .prepare<[number, number], string>(
        `
      SELECT track_uri FROM candidates WHERE facts_fetched_at < ?
      GROUP BY track_uri ORDER BY min(facts_fetched_at), track_uri LIMIT ?`,
      )
      .pluck(),

    // Video facts
    factsFor: db.prepare<[string], Row>(`
      SELECT * FROM video_facts WHERE video_id IN (SELECT value FROM json_each(?))`),
    upsertFacts: db.prepare<Record<string, string | number | null>>(`
      INSERT INTO video_facts (video_id, title, channel_id, channel_title, description,
                               duration_seconds, view_count, category_id, published_at,
                               embeddable, age_restricted, region_blocked, live,
                               licensed_content, made_for_kids, fetched_at)
      VALUES (@video_id, @title, @channel_id, @channel_title, @description,
              @duration_seconds, @view_count, @category_id, @published_at,
              @embeddable, @age_restricted, @region_blocked, @live,
              @licensed_content, @made_for_kids, @fetched_at)
      ON CONFLICT (video_id) DO UPDATE SET
        title = excluded.title, channel_id = excluded.channel_id,
        channel_title = excluded.channel_title, description = excluded.description,
        duration_seconds = excluded.duration_seconds, view_count = excluded.view_count,
        category_id = excluded.category_id, published_at = excluded.published_at,
        embeddable = excluded.embeddable, age_restricted = excluded.age_restricted,
        region_blocked = excluded.region_blocked, live = excluded.live,
        licensed_content = excluded.licensed_content, made_for_kids = excluded.made_for_kids,
        fetched_at = excluded.fetched_at
      WHERE excluded.fetched_at >= video_facts.fetched_at`),
    deleteFactsFor: db.prepare<[string]>(`
      DELETE FROM video_facts WHERE video_id IN (SELECT value FROM json_each(?))`),
    deleteCandidatesFor: db.prepare<[string]>(`
      DELETE FROM candidates WHERE video_id IN (SELECT value FROM json_each(?))`),
    unchoose: db.prepare<[string]>(`
      UPDATE tracks SET chosen_video_id = NULL
      WHERE chosen_video_id IN (SELECT value FROM json_each(?))`),
    factsFetchedBefore: db
      .prepare<[number, number], string>(
        `
      SELECT video_id FROM video_facts WHERE fetched_at < ?
      ORDER BY fetched_at, video_id LIMIT ?`,
      )
      .pluck(),
    deleteFactsBefore: db.prepare<[number]>(`DELETE FROM video_facts WHERE fetched_at < ?`),
    deleteCandidatesScoredBefore: db.prepare<[number]>(
      `DELETE FROM candidates WHERE facts_fetched_at < ?`,
    ),

    // Player failures
    markUnplayable: db.prepare<[string, number, number]>(`
      INSERT INTO player_failures (video_id, code, failed_at) VALUES (?, ?, ?)
      ON CONFLICT (video_id) DO UPDATE SET code = excluded.code, failed_at = excluded.failed_at`),
    unplayableFor: db.prepare<[string], Row>(`
      SELECT video_id, code, failed_at FROM player_failures
      WHERE video_id IN (SELECT value FROM json_each(?))`),
    clearUnplayable: db.prepare<[string]>(`DELETE FROM player_failures WHERE video_id = ?`),

    // Artists
    getArtist: db.prepare<[string], Row>(`SELECT * FROM artists WHERE artist_key = ?`),
    putArtist: db.prepare<[string, string, string | null, string | null, string | null, number]>(`
      INSERT INTO artists (artist_key, channels, musicbrainz_id, wikidata_id, theaudiodb_id,
                           fetched_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (artist_key) DO UPDATE SET
        channels = excluded.channels, musicbrainz_id = excluded.musicbrainz_id,
        wikidata_id = excluded.wikidata_id, theaudiodb_id = excluded.theaudiodb_id,
        fetched_at = excluded.fetched_at`),
    deleteArtistsBefore: db.prepare<[number]>(`DELETE FROM artists WHERE fetched_at < ?`),

    // Quota
    getQuota: db.prepare<[string], Row>(`SELECT searches, units FROM quota WHERE day = ?`),
    addQuota: db.prepare<[string, number, number], Row>(`
      INSERT INTO quota (day, searches, units) VALUES (?, ?, ?)
      ON CONFLICT (day) DO UPDATE SET
        searches = searches + excluded.searches, units = units + excluded.units
      RETURNING searches, units`),
    deleteQuotaBefore: db.prepare<[string]>(`DELETE FROM quota WHERE day < ?`),

    // Queue
    isQueued: db.prepare<[string], number>(`SELECT 1 FROM pending WHERE track_uri = ?`).pluck(),
    countPending: db.prepare<[], number>(`SELECT count(*) FROM pending`).pluck(),
    pendingToEvict: db
      .prepare<[], string>(
        `
      SELECT track_uri FROM pending WHERE attempts > 0
      ORDER BY attempts DESC, queued_at, track_uri LIMIT 1`,
      )
      .pluck(),
    insertPending: db.prepare<[string, number]>(
      `INSERT INTO pending (track_uri, queued_at) VALUES (?, ?)`,
    ),
    listPending: db.prepare<[number], Row>(`
      SELECT t.*, p.queued_at, p.attempts, p.last_attempt_at
      FROM pending p JOIN tracks t ON t.uri = p.track_uri
      ORDER BY p.attempts, p.queued_at, p.track_uri LIMIT ?`),
    notePendingAttempt: db.prepare<[number, string]>(`
      UPDATE pending SET attempts = attempts + 1, last_attempt_at = ? WHERE track_uri = ?`),
    removePending: db.prepare<[string]>(`DELETE FROM pending WHERE track_uri = ?`),

    // Settings
    getLyrics: db.prepare<[string], Row>(
      `SELECT lyrics, fetched_at FROM lyrics WHERE track_uri = ?`,
    ),
    putLyrics: db.prepare<[string, string, number]>(`
      INSERT INTO lyrics (track_uri, lyrics, fetched_at) VALUES (?, ?, ?)
      ON CONFLICT (track_uri) DO UPDATE SET
        lyrics = excluded.lyrics, fetched_at = excluded.fetched_at`),
    deleteLyricsBefore: db.prepare<[number]>(`DELETE FROM lyrics WHERE fetched_at < ?`),

    getSetting: db.prepare<[string]>(`SELECT value FROM settings WHERE key = ?`).pluck(),
    setSetting: db.prepare<[string, string]>(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`),
    deleteSetting: db.prepare<[string]>(`DELETE FROM settings WHERE key = ?`),

    sqliteVersion: db.prepare<[], string>(`SELECT sqlite_version()`).pluck(),
  };

  const transaction = <T>(work: () => T): T => db.transaction(work)();

  function upsertTrack(track: TrackQuery): void {
    requireShape(track, TRACK_QUERY, 'track');
    statements.upsertTrack.run(trackParams(track));
  }

  function rejectionsFrom(rows: readonly Row[]): UserChoice[] {
    const rejections: UserChoice[] = [];
    for (const rejection of rows) {
      const videoId = idOrNull(rejection.video_id);
      const at = timeOrNull(rejection.rejected_at);
      if (videoId !== null && at !== null) rejections.push({ videoId, at });
      else damaged('rejections', videoId === null ? 'videoId' : 'at');
    }
    return rejections;
  }

  function candidatesFrom(rows: readonly Row[]): StoredCandidate[] {
    const candidates: StoredCandidate[] = [];
    for (const candidate of rows) {
      const decoded = candidateFromRow(candidate);
      if (decoded.ok) candidates.push(decoded.value);
      else damaged('candidates', decoded.field);
    }
    return candidates;
  }

  /** A `tracks` row with its candidates' and its rejections' rows; null when it is damaged. */
  function storedTrackFrom(
    found: Row,
    candidates: readonly Row[],
    rejections: readonly Row[],
  ): StoredTrack | null {
    const track = trackQueryFromRow(found);
    if (!track.ok) {
      damaged('tracks', track.field);
      return null;
    }
    const noMatch = noMatchFromRow(found);
    if (noMatch === null && found.no_match_reason !== null) damaged('tracks', 'noMatch');
    // Evidence for scoring, not the track itself: a damaged value reads as none.
    const officialChannels = officialChannelsFromRow(found);
    if (officialChannels === null) damaged('tracks', 'officialChannels');
    const queriesRun = queriesRunFromRow(found);
    if (queriesRun === null) damaged('tracks', 'queriesRun');
    return {
      track: track.value,
      candidates: candidatesFrom(candidates),
      chosenVideoId: idOrNull(found.chosen_video_id),
      pin: pinFromRow(found),
      rejections: rejectionsFrom(rejections),
      resolvedAt: timeOrNull(found.resolved_at),
      validatedAt: timeOrNull(found.validated_at),
      noMatch,
      officialChannels: officialChannels ?? [],
      queriesRun: queriesRun ?? 0,
    };
  }

  /** Rows by the track they belong to, in the order they came. */
  function byTrack(rows: readonly Row[]): Map<unknown, Row[]> {
    const groups = new Map<unknown, Row[]>();
    for (const row of rows) {
      const group = groups.get(row.track_uri);
      if (group === undefined) groups.set(row.track_uri, [row]);
      else group.push(row);
    }
    return groups;
  }

  function idList(videoIds: readonly string[]): string {
    for (const id of videoIds) requireValue(id, isId, 'videoId');
    return JSON.stringify([...new Set(videoIds)]);
  }

  const store: SqliteStore = {
    getTrack(uri) {
      requireValue(uri, isId, 'uri');
      const found = statements.getTrack.get(uri);
      if (found === undefined) return null;
      return storedTrackFrom(
        found,
        statements.candidatesOf.all(uri),
        statements.rejectionsOf.all(uri),
      );
    },

    listTracks() {
      return transaction(() => {
        const candidates = byTrack(statements.allCandidates.all());
        const rejections = byTrack(statements.allRejections.all());
        const tracks: StoredTrack[] = [];
        for (const found of statements.allTracks.all()) {
          const track = storedTrackFrom(
            found,
            candidates.get(found.uri) ?? [],
            rejections.get(found.uri) ?? [],
          );
          if (track !== null) tracks.push(track);
        }
        return tracks;
      });
    },

    saveResolution(resolution: Resolution) {
      const { track, candidates, chosenVideoId, at, how } = resolution;
      candidates.forEach((candidate, index) => {
        requireShape(candidate, STORED_CANDIDATE, `candidates[${String(index)}]`);
      });
      if (new Set(candidates.map((candidate) => candidate.videoId)).size !== candidates.length) {
        throw new TypeError('store: candidates: a videoId appears twice');
      }
      requireValue(chosenVideoId, nullable(isId), 'chosenVideoId');
      requireValue(at, isTime, 'at');
      requireValue(how, oneOf({ found: true, rescored: true }), 'how');
      const found = resolution.how === 'found';
      const channels = resolution.officialChannels;
      requireValue(
        channels,
        found ? OFFICIAL_CHANNELS : optional(OFFICIAL_CHANNELS),
        'officialChannels',
      );
      if (resolution.how === 'found') requireValue(resolution.queriesRun, isCount, 'queriesRun');
      transaction(() => {
        upsertTrack(track);
        statements.deleteCandidatesOf.run(track.uri);
        candidates.forEach((candidate, rank) => {
          statements.insertCandidate.run(
            track.uri,
            candidate.videoId,
            rank,
            candidate.kind,
            candidate.score,
            candidate.confidence,
            candidate.rejected,
            JSON.stringify(
              candidate.reasons.map(({ code, points, detail }) => ({ code, points, detail })),
            ),
            JSON.stringify(candidate.sources),
            candidate.searchRank,
            candidate.factsFetchedAt,
          );
        });
        statements.saveVerdict.run({
          uri: track.uri,
          chosen: chosenVideoId,
          found: found ? 1 : 0,
          at,
          channels:
            channels === undefined
              ? null
              : JSON.stringify(channels.map(({ channelId, source }) => ({ channelId, source }))),
          queries: resolution.how === 'found' ? resolution.queriesRun : null,
          // A negative entry and a chosen video exclude each other; a re-scoring that leaves no
          // video has nothing to put in its place.
          clears: found || chosenVideoId !== null ? 1 : 0,
        });
      });
    },

    recordNoMatch(track: TrackQuery, noMatch: NoMatch) {
      requireShape(noMatch, NO_MATCH, 'noMatch');
      transaction(() => {
        upsertTrack(track);
        statements.recordNoMatch.run(noMatch.reason, noMatch.detail, noMatch.at, track.uri);
      });
    },

    setChosenVideo(uri, videoId) {
      requireValue(uri, isId, 'uri');
      requireValue(videoId, nullable(isId), 'videoId');
      const result =
        videoId === null
          ? statements.chooseNone.run(uri)
          : statements.chooseVideo.run(videoId, uri);
      return result.changes > 0;
    },

    pinVideo(track, videoId, at) {
      requireValue(videoId, isId, 'videoId');
      requireValue(at, isTime, 'at');
      transaction(() => {
        upsertTrack(track);
        statements.pin.run(videoId, at, track.uri);
      });
    },

    unpinVideo(uri) {
      requireValue(uri, isId, 'uri');
      return statements.unpin.run(uri).changes > 0;
    },

    rejectVideo(track, videoId, at) {
      requireValue(videoId, isId, 'videoId');
      requireValue(at, isTime, 'at');
      transaction(() => {
        upsertTrack(track);
        statements.reject.run(track.uri, videoId, at);
      });
    },

    unrejectVideo(uri, videoId) {
      requireValue(uri, isId, 'uri');
      requireValue(videoId, isId, 'videoId');
      return statements.unreject.run(uri, videoId).changes > 0;
    },

    getOffset(uri, videoId) {
      requireValue(uri, isId, 'uri');
      requireValue(videoId, isId, 'videoId');
      const found = statements.getOffset.get(uri, videoId);
      if (found === undefined) return null;
      const decoded = offsetFromRow(found);
      if (decoded.ok) return decoded.value;
      damaged('offsets', decoded.field);
      return null;
    },

    setOffset(track, videoId, seconds, at) {
      requireValue(videoId, isId, 'videoId');
      requireValue(seconds, isOffsetSeconds, 'seconds');
      requireValue(at, isTime, 'at');
      transaction(() => {
        upsertTrack(track);
        statements.setOffset.run(track.uri, videoId, seconds, at);
      });
    },

    clearOffset(uri, videoId) {
      requireValue(uri, isId, 'uri');
      requireValue(videoId, isId, 'videoId');
      return statements.clearOffset.run(uri, videoId).changes > 0;
    },

    getOffsets(uri) {
      requireValue(uri, isId, 'uri');
      const offsets = new Map<string, StoredOffset>();
      for (const found of statements.offsetsOf.all(uri)) {
        const videoId = idOrNull(found.video_id);
        const decoded = offsetFromRow(found);
        if (videoId !== null && decoded.ok) offsets.set(videoId, decoded.value);
        else damaged('offsets', decoded.ok ? 'videoId' : decoded.field);
      }
      return offsets;
    },

    getSongOptions(uri) {
      requireValue(uri, isId, 'uri');
      const found = statements.getSongOptions.get(uri);
      if (found === undefined) return null;
      const decoded = songOptionsFromRow(found);
      if (decoded.ok) return decoded.value;
      damaged('song_options', decoded.field);
      return null;
    },

    setSongOptions(track, options, at) {
      requireShape(options, SONG_OPTIONS, 'options');
      requireValue(at, isTime, 'at');
      const flag = (choice: boolean | null): number | null => (choice === null ? null : +choice);
      transaction(() => {
        if (isNoChoice(options)) {
          statements.clearSongOptions.run(track.uri);
          return;
        }
        upsertTrack(track);
        statements.setSongOptions.run(
          track.uri,
          flag(options.cover),
          flag(options.lyrics),
          options.lyricsShiftSeconds,
          at,
        );
      });
    },

    listTracksScoredBefore(cutoff, limit) {
      requireValue(cutoff, isTime, 'cutoff');
      requireValue(limit, isCount, 'limit');
      return statements.tracksScoredBefore.all(cutoff, limit);
    },

    getVideoFacts(videoIds) {
      const facts = new Map<string, VideoFacts>();
      if (videoIds.length === 0) return facts;
      for (const found of statements.factsFor.all(idList(videoIds))) {
        const decoded = videoFactsFromRow(found);
        if (decoded.ok) facts.set(decoded.value.videoId, decoded.value);
        else damaged('video_facts', decoded.field);
      }
      return facts;
    },

    upsertVideoFacts(facts) {
      facts.forEach((fact, index) => {
        requireShape(fact, VIDEO_FACTS, `facts[${String(index)}]`);
      });
      transaction(() => {
        for (const fact of facts) {
          statements.upsertFacts.run({
            video_id: fact.videoId,
            title: fact.title,
            channel_id: fact.channelId,
            channel_title: fact.channelTitle,
            description: fact.description,
            duration_seconds: fact.durationSeconds,
            view_count: fact.viewCount,
            category_id: fact.categoryId,
            published_at: fact.publishedAt,
            embeddable: fact.embeddable ? 1 : 0,
            age_restricted: fact.ageRestricted ? 1 : 0,
            region_blocked: fact.regionBlocked ? 1 : 0,
            live: fact.live ? 1 : 0,
            licensed_content: fact.licensedContent ? 1 : 0,
            made_for_kids: fact.madeForKids ? 1 : 0,
            fetched_at: fact.fetchedAt,
          });
        }
      });
    },

    forgetVideos(videoIds): VideosForgotten {
      if (videoIds.length === 0) return { facts: 0, candidates: 0, choicesCleared: 0 };
      const ids = idList(videoIds);
      return transaction(() => ({
        facts: statements.deleteFactsFor.run(ids).changes,
        candidates: statements.deleteCandidatesFor.run(ids).changes,
        choicesCleared: statements.unchoose.run(ids).changes,
      }));
    },

    listVideoIdsFetchedBefore(cutoff, limit) {
      requireValue(cutoff, isTime, 'cutoff');
      requireValue(limit, isCount, 'limit');
      return statements.factsFetchedBefore.all(cutoff, limit);
    },

    deleteVideoFactsFetchedBefore(cutoff): FactsDeleted {
      requireValue(cutoff, isTime, 'cutoff');
      return transaction(() => ({
        facts: statements.deleteFactsBefore.run(cutoff).changes,
        candidates: statements.deleteCandidatesScoredBefore.run(cutoff).changes,
      }));
    },

    markUnplayable(videoId, code, at) {
      requireValue(videoId, isId, 'videoId');
      requireValue(code, (value) => Number.isSafeInteger(value), 'code');
      requireValue(at, isTime, 'at');
      statements.markUnplayable.run(videoId, code, at);
    },

    getUnplayable(videoIds) {
      const failures = new Map<string, PlayerFailure>();
      if (videoIds.length === 0) return failures;
      for (const found of statements.unplayableFor.all(idList(videoIds))) {
        const videoId = idOrNull(found.video_id);
        const at = timeOrNull(found.failed_at);
        const { code } = found;
        if (videoId !== null && at !== null && typeof code === 'number') {
          failures.set(videoId, { code, at });
        } else {
          damaged('player_failures', videoId === null ? 'videoId' : at === null ? 'at' : 'code');
        }
      }
      return failures;
    },

    clearUnplayable(videoId) {
      requireValue(videoId, isId, 'videoId');
      return statements.clearUnplayable.run(videoId).changes > 0;
    },

    getArtist(key) {
      requireValue(key, isId, 'key');
      const found = statements.getArtist.get(key);
      if (found === undefined) return null;
      const decoded = artistFromRow(found);
      if (decoded.ok) return decoded.value;
      damaged('artists', decoded.field);
      return null;
    },

    putArtist(record: ArtistRecord) {
      requireShape(record, ARTIST_RECORD, 'artist');
      statements.putArtist.run(
        record.key,
        JSON.stringify(record.channels.map(({ channelId, source }) => ({ channelId, source }))),
        record.musicbrainzId,
        record.wikidataId,
        record.theAudioDbId,
        record.fetchedAt,
      );
    },

    deleteArtistsFetchedBefore(cutoff) {
      requireValue(cutoff, isTime, 'cutoff');
      return statements.deleteArtistsBefore.run(cutoff).changes;
    },

    getQuota(day) {
      requireValue(day, isDay, 'day');
      const found = statements.getQuota.get(day);
      return found === undefined ? { searches: 0, units: 0 } : quotaOf(found);
    },

    addQuota(day, use) {
      requireValue(day, isDay, 'day');
      const searches = use.searches ?? 0;
      const units = use.units ?? 0;
      requireValue(searches, isCount, 'searches');
      requireValue(units, isCount, 'units');
      const totals = statements.addQuota.get(day, searches, units);
      return totals === undefined ? { searches, units } : quotaOf(totals);
    },

    deleteQuotaBefore(day) {
      requireValue(day, isDay, 'day');
      return statements.deleteQuotaBefore.run(day).changes;
    },

    enqueue(track, at): EnqueueResult {
      requireShape(track, TRACK_QUERY, 'track');
      requireValue(at, isTime, 'at');
      return transaction(() => {
        if (statements.isQueued.get(track.uri) !== undefined) {
          upsertTrack(track);
          return 'already-queued';
        }
        if ((statements.countPending.get() ?? 0) >= pendingCap) {
          const evict = statements.pendingToEvict.get();
          if (evict === undefined) return 'full';
          statements.removePending.run(evict);
        }
        upsertTrack(track);
        statements.insertPending.run(track.uri, at);
        return 'added';
      });
    },

    listPending(limit) {
      requireValue(limit, isCount, 'limit');
      const entries: PendingEntry[] = [];
      for (const found of statements.listPending.all(limit)) {
        const track = trackQueryFromRow(found);
        const queuedAt = timeOrNull(found.queued_at);
        const { attempts } = found;
        if (!track.ok) damaged('pending', track.field);
        else if (queuedAt === null) damaged('pending', 'queuedAt');
        else if (!isCount(attempts)) damaged('pending', 'attempts');
        else {
          entries.push({
            track: track.value,
            queuedAt,
            attempts: attempts as number,
            lastAttemptAt: timeOrNull(found.last_attempt_at),
          });
        }
      }
      return entries;
    },

    notePendingAttempt(uri, at) {
      requireValue(uri, isId, 'uri');
      requireValue(at, isTime, 'at');
      return statements.notePendingAttempt.run(at, uri).changes > 0;
    },

    removePending(uri) {
      requireValue(uri, isId, 'uri');
      return statements.removePending.run(uri).changes > 0;
    },

    countPending() {
      return statements.countPending.get() ?? 0;
    },

    getLyrics(uri) {
      requireValue(uri, isId, 'uri');
      const found = statements.getLyrics.get(uri);
      if (found === undefined) return null;
      const fetchedAt = timeOrNull(found.fetched_at);
      const lyrics = parseLyrics(parseJson(found.lyrics));
      if (fetchedAt !== null && lyrics !== null) return { lyrics, fetchedAt };
      damaged('lyrics', lyrics === null ? 'lyrics' : 'fetchedAt');
      return null;
    },

    putLyrics(uri, lyrics, fetchedAt) {
      requireValue(uri, isId, 'uri');
      requireValue(fetchedAt, isTime, 'fetchedAt');
      requireValue(lyrics, (value) => parseLyrics(value) !== null, 'lyrics');
      statements.putLyrics.run(uri, JSON.stringify(lyrics), fetchedAt);
    },

    deleteLyricsFetchedBefore(cutoff) {
      requireValue(cutoff, isTime, 'cutoff');
      return statements.deleteLyricsBefore.run(cutoff).changes;
    },

    getSetting(key) {
      requireValue(key, isId, 'key');
      const text = statements.getSetting.get(key);
      if (text === undefined) return undefined;
      const value = parseJson(text);
      if (value === undefined) damaged('settings', 'value');
      return value as JsonValue | undefined;
    },

    setSetting(key, value) {
      requireValue(key, isId, 'key');
      const text = JSON.stringify(value) as string | undefined;
      if (text === undefined) throw new TypeError('store: setting value is not JSON');
      statements.setSetting.run(key, text);
    },

    deleteSetting(key) {
      requireValue(key, isId, 'key');
      return statements.deleteSetting.run(key).changes > 0;
    },

    transaction,

    close() {
      if (db.open) db.close();
    },

    describe() {
      const journalMode = db.pragma('journal_mode', { simple: true });
      return {
        userVersion: userVersionOf(db),
        journalMode: typeof journalMode === 'string' ? journalMode : 'unknown',
        sqliteVersion: statements.sqliteVersion.get() ?? 'unknown',
      };
    },
  };

  /** A quota row's counts. A negative or broken count (edited by hand) reads as 0. */
  function quotaOf(found: Row): QuotaUse {
    const searches = isCount(found.searches) ? (found.searches as number) : 0;
    const units = isCount(found.units) ? (found.units as number) : 0;
    if (searches !== found.searches || units !== found.units) damaged('quota', 'counts');
    return { searches, units };
  }

  return store;
}
