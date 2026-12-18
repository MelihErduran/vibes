/**
 * The songs demo mode plays (D-070): two of the fixture tracks
 * (src/main/resolver/fixtures/tracks.json), chosen by Melih, each with the official video he
 * confirmed for it. Nobody's Spotify is read and no search is made: the video is known, and so
 * is where the song starts in it.
 *
 * Each song has a URI of its own, not its Spotify one, so that nothing kept for the real song
 * (a pin, an offset, what shows with it) touches the demo, and nothing done in the demo lands
 * on the real song: demo songs are kept in memory only (`memory-store.ts`, `match-router.ts`).
 *
 * The demo is silent. Their audio may not be put in a public repository, and the player is
 * always muted, so the video and the lyrics follow a song that nobody hears.
 */
import type { TrackInfo } from '@shared/now-playing';
import type { FixedVideo } from '../resolver/fixed';

export interface DemoSong {
  /** What a now-playing source would report for it, under a URI of the demo's own. */
  track: TrackInfo;
  /** The official video, on the artist's channel, which plays in YouTube's own player. */
  videoId: string;
  /** Seconds into the video where the song's 0:00 lands. */
  offsetSeconds: number;
}

/** Spotify's track ids are 22 characters of base 62; no real one begins like these. */
const DEMO_URI_PREFIX = 'spotify:track:vibesdemo';

export const DEMO_SONGS: readonly DemoSong[] = [
  {
    track: {
      uri: `${DEMO_URI_PREFIX}0000000000001`,
      kind: 'track',
      name: "B's On The Table (feat. 21 Savage)",
      artist: 'Drake',
      album: 'ICEMAN',
      albumArtist: 'Drake',
      durationSeconds: 133.647,
      artworkUrl: 'https://i.scdn.co/image/ab67616d0000b273fe9d3ab9adb1d3b59835b81c',
    },
    videoId: 'Z8wKeg_nRVI',
    // Melih's measure (2026-12-18): the song begins 29 s into the video.
    offsetSeconds: 29,
  },
  {
    track: {
      uri: `${DEMO_URI_PREFIX}0000000000002`,
      kind: 'track',
      name: 'I Wanna Be Honest',
      artist: 'PureSnow',
      album: 'Beverly',
      albumArtist: 'PureSnow',
      durationSeconds: 140.983,
      artworkUrl: 'https://i.scdn.co/image/ab67616d0000b2738f1ba7258f434ce2423c0cfc',
    },
    videoId: '1_PJiCgloqo',
    // Not measured: the video is as long as the song (2:21.8 against 2:21).
    offsetSeconds: 0,
  },
];

export const DEMO_TRACKS: readonly TrackInfo[] = DEMO_SONGS.map((song) => song.track);

/** True for the URI of a demo song: what is done with it stays in memory. */
export function isDemoUri(uri: string): boolean {
  return uri.startsWith(DEMO_URI_PREFIX);
}

/**
 * The video for a demo song, for the demo's fixed resolver. Its offset is `expected`: known,
 * nothing to confirm.
 */
export function demoVideoFor(trackUri: string): FixedVideo | null {
  const song = DEMO_SONGS.find((candidate) => candidate.track.uri === trackUri);
  if (song === undefined) return null;
  return { videoId: song.videoId, start: { seconds: song.offsetSeconds, origin: 'expected' } };
}
