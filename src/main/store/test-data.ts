/**
 * Invented records for the store's tests. Nothing here comes from a real library or from
 * YouTube: names, ids and URIs are made up (CLAUDE.md keeps listening data out of tests).
 * Imported by tests only.
 */
import type { TrackQuery, VideoFacts } from '../resolver/types';
import type { ArtistRecord, StoredCandidate } from './store';

/** A track with Turkish letters in its fields, to prove they survive the round trip. */
export function testTrack(n = 1, overrides: Partial<TrackQuery> = {}): TrackQuery {
  return {
    uri: `spotify:track:${String(n).padStart(22, '0')}`,
    kind: 'track',
    name: `Deneme Şarkısı ${String(n)} (İğne ve Ölçü)`,
    artist: 'Test Sanatçı',
    album: 'Test Albüm',
    albumArtist: 'Test Sanatçı',
    durationSeconds: 200 + n,
    ...overrides,
  };
}

export const LOCAL_TRACK: TrackQuery = {
  uri: 'spotify:local:Test+Artist:Test+Album:Local+Song:215',
  kind: 'local',
  name: 'Local Song',
  artist: 'Test Artist',
  album: 'Test Album',
  albumArtist: '',
  durationSeconds: 215,
};

/** An 11-character id in YouTube's alphabet, made up. */
export function videoId(n: number): string {
  return `testvid${String(n).padStart(4, '0')}`;
}

export function testFacts(
  id: string,
  fetchedAt: number,
  overrides: Partial<VideoFacts> = {},
): VideoFacts {
  return {
    videoId: id,
    title: `Test Sanatçı - Deneme Şarkısı (Resmi Video) ${id}`,
    channelId: 'UCtestchannel000000000001',
    channelTitle: 'Test Sanatçı',
    description: 'An invented description.',
    durationSeconds: 215,
    viewCount: 1_234_567,
    categoryId: '10',
    publishedAt: '2024-01-02T03:04:05Z',
    embeddable: true,
    ageRestricted: false,
    regionBlocked: false,
    live: false,
    licensedContent: true,
    madeForKids: false,
    fetchedAt,
    ...overrides,
  };
}

export function testCandidate(
  id: string,
  overrides: Partial<StoredCandidate> = {},
): StoredCandidate {
  return {
    videoId: id,
    kind: 'music-video',
    score: 42.5,
    confidence: 0.9,
    rejected: null,
    reasons: [
      { code: 'official-channel', points: 30, detail: 'channel listed by MusicBrainz' },
      { code: 'title-has-song', points: 12.5, detail: null },
    ],
    sources: ['youtube-search', 'musicbrainz'],
    searchRank: 0,
    factsFetchedAt: 1_000,
    ...overrides,
  };
}

export function testArtist(
  key = 'test sanatci',
  overrides: Partial<ArtistRecord> = {},
): ArtistRecord {
  return {
    key,
    channels: [
      { channelId: 'UCtestchannel000000000001', source: 'musicbrainz' },
      { channelId: 'UCtestchannel000000000002', source: 'wikidata' },
    ],
    musicbrainzId: '00000000-0000-4000-8000-000000000001',
    wikidataId: 'Q0000001',
    theAudioDbId: null,
    fetchedAt: 5_000,
    ...overrides,
  };
}
