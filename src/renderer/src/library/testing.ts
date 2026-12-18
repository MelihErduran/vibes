/** Invented songs and videos for the library window's tests. Imported by tests only. */
import type { LibrarySong, LibrarySongDetail, LibraryVideo } from '@shared/library';

export const uri = (n: number): string => `spotify:track:${String(n).padStart(22, '0')}`;
export const id = (n: number): string => `testvid${String(n).padStart(4, '0')}`;

export function video(n = 1, overrides: Partial<LibraryVideo> = {}): LibraryVideo {
  return {
    videoId: id(n),
    title: `Test Sanatçı - Deneme Şarkısı ${String(n)} (Resmi Video)`,
    channelTitle: 'Test Sanatçı',
    durationSeconds: 215,
    kind: 'music-video',
    standing: 'shown',
    pinned: false,
    offset: { seconds: 0, origin: 'guess' },
    ...overrides,
  };
}

export function song(n = 1, overrides: Partial<LibrarySong> = {}): LibrarySong {
  return {
    trackUri: uri(n),
    name: `Deneme Şarkısı ${String(n)}`,
    artist: 'Test Sanatçı',
    album: 'Test Albüm',
    durationSeconds: 200 + n,
    video: video(n),
    noVideo: null,
    choices: 1,
    cover: null,
    showsCover: false,
    edited: false,
    playing: false,
    ...overrides,
  };
}

/** A song with no video, for `reason`; null for one that waits to be looked up. */
export function bare(n: number, reason: LibrarySong['noVideo'] = 'nothing-found'): LibrarySong {
  return song(n, { video: null, noVideo: reason, choices: 0 });
}

export function detail(n = 1, videos: LibraryVideo[] = [video(n)]): LibrarySongDetail {
  return { ...song(n, { video: videos.find((v) => v.standing === 'shown') ?? null }), videos };
}
