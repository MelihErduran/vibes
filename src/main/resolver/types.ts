/**
 * The resolver's vocabulary, shared by its pure core (`core/`), its sources (`sources/`), the
 * store and the service that ties them together (docs/BRIEF.md, "Resolver: finding the right
 * video"). Types only: no I/O, no clock.
 *
 * The pipeline these describe: cache first, then the free sources (TheAudioDB, MusicBrainz,
 * Wikidata), then one YouTube search and one `videos.list` call, then a pure scorer that ranks
 * what was found and says why.
 */
import type { CandidateSource, MatchReason, VideoKind } from '@shared/match';
import type { TrackInfo } from '@shared/now-playing';

/**
 * The song to find a video for: what Spotify reported, and nothing else. `uri` is the cache
 * key. Local files (`kind: 'local'`) have no catalogue id and are matched by title and artist
 * like everything else: no source is ever asked about a Spotify id.
 */
export type TrackQuery = Pick<
  TrackInfo,
  'uri' | 'kind' | 'name' | 'artist' | 'album' | 'albumArtist' | 'durationSeconds'
>;

/**
 * What YouTube says about one video (`videos.list`). Everything here but the id is YouTube API
 * data: it may be kept for 30 days at most and is then refreshed or deleted (CLAUDE.md), which
 * is what `fetchedAt` is for.
 */
export interface VideoFacts {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  /** The start of the description; sources may cut it short. Empty when there is none. */
  description: string;
  /** Null when YouTube gives none (a live broadcast). */
  durationSeconds: number | null;
  viewCount: number | null;
  /** YouTube's category id; `10` is Music. */
  categoryId: string | null;
  /** ISO 8601, as YouTube gives it. */
  publishedAt: string | null;
  /** May be played in an embedded player at all (`status.embeddable`). */
  embeddable: boolean;
  /** Age-restricted videos need a signed-in viewer, so an embed cannot play them (D-019). */
  ageRestricted: boolean;
  /** Not available in the user's country. */
  regionBlocked: boolean;
  /** A live broadcast or a premiere that has not happened, not a finished video. */
  live: boolean;
  /**
   * Claimed by a YouTube content partner (`contentDetails.licensedContent`): a label's or a
   * distributor's upload rather than a fan's. A sign of an official video, not proof.
   */
  licensedContent: boolean;
  /**
   * YouTube's "made for kids" designation (`status.madeForKids`). The Developer Policies
   * (III.E.4.j) require an API client to look it up for every video it embeds.
   */
  madeForKids: boolean;
  /** Epoch milliseconds at which YouTube was asked. */
  fetchedAt: number;
}

/** A video put forward for a track, with or without facts about it. */
export interface Candidate {
  videoId: string;
  sources: CandidateSource[];
  /** Position in YouTube's search results, from 0, when a search found it. */
  searchRank: number | null;
  /** Null until `videos.list` has been asked: without an API key that is never. */
  facts: VideoFacts | null;
}

/** A YouTube channel a free source says belongs to the artist. A strong signal, not proof. */
export interface OfficialChannel {
  channelId: string;
  source: 'musicbrainz' | 'wikidata' | 'theaudiodb';
}

/** Everything the scorer is told besides the track and the candidates. */
export interface ScoreContext {
  officialChannels: readonly OfficialChannel[];
}

/**
 * Why a candidate can never be the pick, whatever else is true of it. The first eight are the
 * brief's list; the rest come from what YouTube reports about the video.
 */
export type RejectCode =
  | 'cover'
  | 'reaction'
  | 'karaoke'
  /** Slowed, reverb, sped up, 8D, nightcore. */
  | 'altered-audio'
  | 'fan-edit'
  /** Hour-long loops and the like. */
  | 'loop'
  | 'instrumental'
  /** A remix when the Spotify track is not one (or a different remix). */
  | 'remix'
  /** An auto-generated "- Topic" video: a static image. */
  | 'art-track'
  /**
   * An upload of the audio over a still image ("Official Audio"), even on the artist's own
   * channel: no better than the album art the app already shows, for the same reason as an
   * art track.
   */
  | 'audio-only'
  /** The title is about another song or another artist. */
  | 'wrong-song'
  /** Far too short or too long to be this song. */
  | 'duration'
  | 'not-embeddable'
  | 'age-restricted'
  | 'region-blocked'
  | 'live-broadcast';

/** One candidate after scoring. `reasons` explains `score` and `rejected` completely. */
export interface ScoredCandidate {
  videoId: string;
  kind: VideoKind;
  score: number;
  /** 0 to 1: how sure the scorer is that this is the right video for the track. */
  confidence: number;
  rejected: RejectCode | null;
  reasons: MatchReason[];
}
