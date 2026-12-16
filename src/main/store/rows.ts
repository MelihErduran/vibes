/**
 * Turns database rows into the store's contract types, and says which field is wrong when one
 * does not fit. Column names are those of the current schema (`schema.ts`); `sqlite-store.ts`
 * reads with them, and `salvage.ts` uses them to read the user's data out of a damaged file.
 *
 * Pure: a row is a plain object of column values, typed `unknown` because a database file can
 * hold anything. No I/O.
 */
import type { OfficialChannel, TrackQuery, VideoFacts } from '../resolver/types';
import {
  ARTIST_RECORD,
  NO_MATCH,
  OFFICIAL_CHANNELS,
  STORED_CANDIDATE,
  STORED_OFFSET,
  STORED_SONG_OPTIONS,
  TRACK_QUERY,
  VIDEO_FACTS,
  firstProblem,
  flagOf,
  isCount,
  isId,
  isTime,
  parseJson,
  type Shape,
} from './decode';
import type {
  ArtistRecord,
  NoMatch,
  StoredCandidate,
  StoredOffset,
  StoredSongOptions,
  UserChoice,
} from './store';

export type Row = Readonly<Record<string, unknown>>;

/** A decoded value, or the name of the field that kept the row from decoding. */
export type Decoded<T> = { ok: true; value: T } | { ok: false; field: string };

function decoded<T>(value: unknown, shape: Shape<T>): Decoded<T> {
  const field = firstProblem(value, shape);
  return field === null ? { ok: true, value: value as T } : { ok: false, field };
}

/** An optional id column: its value when it decodes, otherwise null. */
export function idOrNull(value: unknown): string | null {
  return isId(value) ? (value as string) : null;
}

/** An optional time column: its value when it decodes, otherwise null. */
export function timeOrNull(value: unknown): number | null {
  return isTime(value) ? (value as number) : null;
}

/** The Spotify fields of a `tracks` row. */
export function trackQueryFromRow(row: Row): Decoded<TrackQuery> {
  return decoded(
    {
      uri: row.uri,
      kind: row.kind,
      name: row.name,
      artist: row.artist,
      album: row.album,
      albumArtist: row.album_artist,
      durationSeconds: row.duration_seconds,
    },
    TRACK_QUERY,
  );
}

/** A `tracks` row's pin; null when there is none or it does not decode. */
export function pinFromRow(row: Row): UserChoice | null {
  const videoId = idOrNull(row.pinned_video_id);
  const at = timeOrNull(row.pinned_at);
  return videoId !== null && at !== null ? { videoId, at } : null;
}

/** A `tracks` row's negative entry; null when there is none or it does not decode. */
export function noMatchFromRow(row: Row): NoMatch | null {
  if (row.no_match_reason === null) return null;
  const result = decoded(
    { reason: row.no_match_reason, detail: row.no_match_detail, at: row.no_match_at },
    NO_MATCH,
  );
  return result.ok ? result.value : null;
}

/** A `tracks` row's official channels; null when the JSON does not decode. */
export function officialChannelsFromRow(row: Row): OfficialChannel[] | null {
  const channels = parseJson(row.official_channels);
  return OFFICIAL_CHANNELS(channels) ? (channels as OfficialChannel[]) : null;
}

/** A `tracks` row's count of search queries answered; null when it is not a count. */
export function queriesRunFromRow(row: Row): number | null {
  return isCount(row.queries_run) ? (row.queries_run as number) : null;
}

/** An `offsets` row's offset. */
export function offsetFromRow(row: Row): Decoded<StoredOffset> {
  return decoded({ seconds: row.seconds, at: row.set_at }, STORED_OFFSET);
}

/** A `song_options` row. */
export function songOptionsFromRow(row: Row): Decoded<StoredSongOptions> {
  const choice = (value: unknown): unknown => (value === null ? null : flagOf(value));
  return decoded(
    {
      options: {
        cover: choice(row.cover),
        lyrics: choice(row.lyrics),
        lyricsShiftSeconds: row.lyrics_shift,
      },
      at: row.set_at,
    },
    STORED_SONG_OPTIONS,
  );
}

export function candidateFromRow(row: Row): Decoded<StoredCandidate> {
  return decoded(
    {
      videoId: row.video_id,
      kind: row.kind,
      score: row.score,
      confidence: row.confidence,
      rejected: row.rejected,
      reasons: parseJson(row.reasons),
      sources: parseJson(row.sources),
      searchRank: row.search_rank,
      factsFetchedAt: row.facts_fetched_at,
    },
    STORED_CANDIDATE,
  );
}

export function videoFactsFromRow(row: Row): Decoded<VideoFacts> {
  return decoded(
    {
      videoId: row.video_id,
      title: row.title,
      channelId: row.channel_id,
      channelTitle: row.channel_title,
      description: row.description,
      durationSeconds: row.duration_seconds,
      viewCount: row.view_count,
      categoryId: row.category_id,
      publishedAt: row.published_at,
      embeddable: flagOf(row.embeddable),
      ageRestricted: flagOf(row.age_restricted),
      regionBlocked: flagOf(row.region_blocked),
      live: flagOf(row.live),
      licensedContent: flagOf(row.licensed_content),
      madeForKids: flagOf(row.made_for_kids),
      fetchedAt: row.fetched_at,
    },
    VIDEO_FACTS,
  );
}

export function artistFromRow(row: Row): Decoded<ArtistRecord> {
  return decoded(
    {
      key: row.artist_key,
      channels: parseJson(row.channels),
      musicbrainzId: row.musicbrainz_id,
      wikidataId: row.wikidata_id,
      theAudioDbId: row.theaudiodb_id,
      fetchedAt: row.fetched_at,
    },
    ARTIST_RECORD,
  );
}

/** The parameters for writing a track's Spotify fields, named after the columns. */
export function trackParams(track: TrackQuery): Record<string, string | number> {
  return {
    uri: track.uri,
    kind: track.kind,
    name: track.name,
    artist: track.artist,
    album: track.album,
    album_artist: track.albumArtist,
    duration_seconds: track.durationSeconds,
  };
}
