/**
 * Builders for the core's tests: tracks as Spotify reports them and videos as `videos.list`
 * describes them, with the dull fields filled in. Test support only; nothing in the app imports
 * it.
 *
 * Every artist, title and channel in the tests is invented, or a globally famous public song.
 */
import type { CandidateSource } from '@shared/match';
import type { Candidate, ScoreContext, TrackQuery, VideoFacts } from '../types';

/** Any fixed time will do: 20:00 UTC on the day the core was written. */
export const FETCHED_AT = Date.UTC(2026, 11, 13, 20);

export const NO_CONTEXT: ScoreContext = { officialChannels: [] };

export function track(
  name: string,
  artist: string,
  durationSeconds: number,
  more: Partial<TrackQuery> = {},
): TrackQuery {
  return {
    uri: `spotify:track:${name.length}${artist.length}${durationSeconds}`,
    kind: 'track',
    name,
    artist,
    album: 'Album',
    albumArtist: artist,
    durationSeconds,
    ...more,
  };
}

/** A channel id that is the same for the same channel title. */
export function channelIdOf(channelTitle: string): string {
  return `UC-${channelTitle.replace(/\W/gu, '').toLowerCase()}`;
}

export function facts(
  videoId: string,
  title: string,
  channelTitle: string,
  durationSeconds: number | null,
  more: Partial<VideoFacts> = {},
): VideoFacts {
  return {
    videoId,
    title,
    channelId: channelIdOf(channelTitle),
    channelTitle,
    description: '',
    durationSeconds,
    viewCount: 1_000,
    categoryId: '10',
    publishedAt: '2024-05-01T12:00:00Z',
    embeddable: true,
    ageRestricted: false,
    regionBlocked: false,
    live: false,
    licensedContent: false,
    madeForKids: false,
    fetchedAt: FETCHED_AT,
    ...more,
  };
}

/** A video a YouTube search found at `rank` (from 0), with its facts. */
export function found(videoFacts: VideoFacts, rank: number): Candidate {
  return {
    videoId: videoFacts.videoId,
    sources: ['youtube-search'],
    searchRank: rank,
    facts: videoFacts,
  };
}

/** A video a free source or the user put forward, with or without facts. */
export function linked(
  videoId: string,
  sources: CandidateSource[],
  videoFacts: VideoFacts | null = null,
): Candidate {
  return { videoId, sources, searchRank: null, facts: videoFacts };
}

/** Search results in the order given: the first is rank 0. */
export function searchResults(...all: VideoFacts[]): Candidate[] {
  return all.map((videoFacts, rank) => found(videoFacts, rank));
}
