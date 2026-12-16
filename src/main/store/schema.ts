/**
 * The database schema, as numbered forward-only migrations. `PRAGMA user_version` holds the
 * number of the last one applied; each runs in its own transaction together with the bump of
 * that number, so a database is always at exactly one version. There are no down migrations:
 * a database written by a newer app is refused, untouched (`database.ts`).
 *
 * Adding a migration: append it with the next number and never edit one that has shipped. If it
 * changes `tracks`, `rejections`, `offsets`, `song_options` or `settings`, also check `salvage.ts`, which reads
 * those tables out of a damaged file by column name.
 *
 * Tables are STRICT, so a column can only ever hold its declared type, and timestamps are
 * INTEGER epoch milliseconds. Enum values (kinds, reasons, sources) are not constrained in SQL:
 * a CHECK would need a table rebuild for every new value, and the store decodes every row it
 * reads anyway (`decode.ts`).
 */
import type Database from 'better-sqlite3';

export interface Migration {
  version: number;
  description: string;
  up(db: Database.Database): void;
}

const VERSION_1 = `
-- One row per track that has been resolved, pinned, rejected against or queued. The Spotify
-- fields are kept so the track can be resolved again without Spotify. official_channels and
-- queries_run describe the last resolution; they are not YouTube API data and outlive it.
CREATE TABLE tracks (
  uri              TEXT PRIMARY KEY,
  kind             TEXT NOT NULL,
  name             TEXT NOT NULL,
  artist           TEXT NOT NULL,
  album            TEXT NOT NULL,
  album_artist     TEXT NOT NULL,
  duration_seconds REAL NOT NULL,
  chosen_video_id  TEXT,
  pinned_video_id  TEXT,
  pinned_at        INTEGER,
  resolved_at      INTEGER,
  validated_at     INTEGER,
  no_match_reason  TEXT,
  no_match_detail  TEXT,
  no_match_at      INTEGER,
  official_channels TEXT NOT NULL DEFAULT '[]', -- JSON: OfficialChannel[]
  queries_run      INTEGER NOT NULL DEFAULT 0,
  CHECK ((pinned_video_id IS NULL) = (pinned_at IS NULL)),
  CHECK ((no_match_reason IS NULL) = (no_match_at IS NULL))
) STRICT;

-- A track's ranked candidates. Scored from YouTube API data when facts_fetched_at is set, and
-- deleted with those facts (the 30-day rule).
CREATE TABLE candidates (
  track_uri        TEXT NOT NULL REFERENCES tracks (uri) ON DELETE CASCADE,
  video_id         TEXT NOT NULL,
  rank             INTEGER NOT NULL,
  kind             TEXT NOT NULL,
  score            REAL NOT NULL,
  confidence       REAL NOT NULL,
  rejected         TEXT,
  reasons          TEXT NOT NULL, -- JSON: MatchReason[]
  sources          TEXT NOT NULL, -- JSON: CandidateSource[]
  search_rank      INTEGER,
  facts_fetched_at INTEGER,
  PRIMARY KEY (track_uri, video_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX candidates_by_facts_age ON candidates (facts_fetched_at)
  WHERE facts_fetched_at IS NOT NULL;

-- "Wrong video": the user's data, kept through every expiry.
CREATE TABLE rejections (
  track_uri   TEXT NOT NULL REFERENCES tracks (uri) ON DELETE CASCADE,
  video_id    TEXT NOT NULL,
  rejected_at INTEGER NOT NULL,
  PRIMARY KEY (track_uri, video_id)
) STRICT, WITHOUT ROWID;

-- YouTube's facts about a video (videos.list): API data, kept 30 days at most.
CREATE TABLE video_facts (
  video_id         TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  channel_id       TEXT NOT NULL,
  channel_title    TEXT NOT NULL,
  description      TEXT NOT NULL,
  duration_seconds REAL,
  view_count       INTEGER,
  category_id      TEXT,
  published_at     TEXT,
  embeddable       INTEGER NOT NULL,
  age_restricted   INTEGER NOT NULL,
  region_blocked   INTEGER NOT NULL,
  live             INTEGER NOT NULL,
  licensed_content INTEGER NOT NULL,
  made_for_kids    INTEGER NOT NULL,
  fetched_at       INTEGER NOT NULL
) STRICT;
CREATE INDEX video_facts_by_age ON video_facts (fetched_at);

-- Videos vibes's own embedded player could not play, with the IFrame API's error code.
CREATE TABLE player_failures (
  video_id  TEXT PRIMARY KEY,
  code      INTEGER NOT NULL,
  failed_at INTEGER NOT NULL
) STRICT;

-- What the free sources (MusicBrainz, Wikidata, TheAudioDB) said about an artist.
CREATE TABLE artists (
  artist_key     TEXT PRIMARY KEY,
  channels       TEXT NOT NULL, -- JSON: OfficialChannel[]
  musicbrainz_id TEXT,
  wikidata_id    TEXT,
  theaudiodb_id  TEXT,
  fetched_at     INTEGER NOT NULL
) STRICT;
CREATE INDEX artists_by_age ON artists (fetched_at);

-- YouTube Data API use per Pacific day (YYYY-MM-DD).
CREATE TABLE quota (
  day      TEXT PRIMARY KEY,
  searches INTEGER NOT NULL DEFAULT 0,
  units    INTEGER NOT NULL DEFAULT 0
) STRICT;

-- Tracks waiting for tomorrow's quota. Their fields are in tracks.
CREATE TABLE pending (
  track_uri       TEXT PRIMARY KEY REFERENCES tracks (uri) ON DELETE CASCADE,
  queued_at       INTEGER NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER
) STRICT;
CREATE INDEX pending_in_order ON pending (attempts, queued_at);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL -- JSON
) STRICT;
`;

const VERSION_2 = `
-- The sync offset the user set for one video of one track: how many seconds into the video
-- the song's 0:00 lands (src/shared/sync.ts). The user's data, like a pin: kept through every
-- expiry, the 30-day deletes and the forgetting of videos YouTube no longer returns. A first
-- guess is never stored: it is worked out again whenever the video is shown.
CREATE TABLE offsets (
  track_uri TEXT NOT NULL REFERENCES tracks (uri) ON DELETE CASCADE,
  video_id  TEXT NOT NULL,
  seconds   REAL NOT NULL,
  set_at    INTEGER NOT NULL,
  PRIMARY KEY (track_uri, video_id)
) STRICT, WITHOUT ROWID;
`;

const VERSION_3 = `
-- What LRCLIB had for a track (src/main/lyrics/): a cache, "none" included. Not tied to the
-- tracks table, which holds what the resolver has looked at.
CREATE TABLE lyrics (
  track_uri  TEXT PRIMARY KEY,
  lyrics     TEXT NOT NULL, -- JSON, src/shared/lyrics.ts
  fetched_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`;

const VERSION_4 = `
-- What the user chose to show with one song (src/shared/showing.ts): the user's data, like an
-- offset. Null: no choice, so the song does as the others do. A song nothing is chosen for has
-- no row.
CREATE TABLE song_options (
  track_uri    TEXT PRIMARY KEY REFERENCES tracks (uri) ON DELETE CASCADE,
  cover        INTEGER,
  lyrics       INTEGER,
  lyrics_shift REAL NOT NULL DEFAULT 0,
  set_at       INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
`;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    description:
      'tracks, candidates, rejections, video facts, player failures, artists, quota, queue, settings',
    up(db) {
      db.exec(VERSION_1);
    },
  },
  {
    version: 2,
    description: 'sync offsets per track and video (M3)',
    up(db) {
      db.exec(VERSION_2);
    },
  },
  {
    version: 3,
    description: 'lyrics per track (M4)',
    up(db) {
      db.exec(VERSION_3);
    },
  },
  {
    version: 4,
    description: 'what to show per track: cover, lyrics, the lyrics’ times',
    up(db) {
      db.exec(VERSION_4);
    },
  },
];

/** The version this build of the app writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;

export function userVersionOf(db: Database.Database): number {
  const version = db.pragma('user_version', { simple: true });
  return typeof version === 'number' ? version : 0;
}

/**
 * Applies the migrations after the database's version, each in its own transaction. Throws if
 * one fails, leaving the database at the last version that succeeded. The caller has already
 * refused a database newer than `migrations` (`database.ts`).
 */
export function migrate(
  db: Database.Database,
  migrations: readonly Migration[] = MIGRATIONS,
): { from: number; to: number } {
  checkMigrations(migrations);
  const from = userVersionOf(db);
  for (const migration of migrations) {
    if (migration.version <= from) continue;
    db.transaction(() => {
      migration.up(db);
      // A whole number checked above, so this cannot inject anything.
      db.pragma(`user_version = ${String(migration.version)}`);
    })();
  }
  return { from, to: userVersionOf(db) };
}

/** Versions must run 1, 2, 3, ... with no gaps, or `user_version` would mean nothing. */
export function checkMigrations(migrations: readonly Migration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `store: migration ${String(index + 1)} is numbered ${String(migration.version)}`,
      );
    }
  });
}
