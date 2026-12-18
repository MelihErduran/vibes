import { describe, expect, it } from 'vitest';
import {
  MAX_LIBRARY_VIDEOS,
  parseLibraryAnswer,
  parseLibraryList,
  summaryOf,
} from '@shared/library';
import { MAX_MATCH_TEXT_LENGTH } from '@shared/match';
import { NO_SONG_OPTIONS } from '@shared/showing';
import { scoreCandidate } from '../resolver/core';
import { GOLGE_CHANNEL, IDS, known, SOKAK, T0, vid } from '../resolver/test-support';
import type { TrackQuery } from '../resolver/types';
import { YOUTUBE_DATA_MAX_AGE_MS, type StoredCandidate, type StoredTrack } from '../store/store';
import { describeSong, type DescribeInput } from './describe';

/** A candidate as the store keeps it, scored by the real scorer from the test catalogue. */
function candidate(id: string): StoredCandidate {
  const scored = scoreCandidate(
    SOKAK,
    { videoId: id, sources: ['youtube-search'], searchRank: 0, facts: known(id) },
    { officialChannels: [GOLGE_CHANNEL] },
  );
  return { ...scored, sources: ['youtube-search'], searchRank: 0, factsFetchedAt: T0 };
}

function stored(overrides: Partial<StoredTrack> = {}): StoredTrack {
  return {
    track: SOKAK,
    candidates: [candidate(IDS.official), candidate(IDS.label), candidate(IDS.live)],
    chosenVideoId: IDS.official,
    pin: null,
    rejections: [],
    resolvedAt: T0,
    validatedAt: T0,
    noMatch: null,
    officialChannels: [GOLGE_CHANNEL],
    queriesRun: 1,
    ...overrides,
  };
}

const FACTS = new Map(
  [IDS.official, IDS.label, IDS.live, IDS.pasted, IDS.blocked].map((id) => [id, known(id)]),
);

function input(overrides: Partial<DescribeInput> = {}): DescribeInput {
  return {
    stored: stored(),
    facts: FACTS,
    unplayable: new Set(),
    offsets: new Map(),
    options: NO_SONG_OPTIONS,
    coverAlways: false,
    playing: false,
    onScreen: null,
    now: T0 + 1_000,
    keyAvailable: true,
    ...overrides,
  };
}

const standings = (song: ReturnType<typeof describeSong>): [string, string][] =>
  song.videos.map((video) => [video.videoId, video.standing]);

describe('a song with a video', () => {
  it('shows the best one, and lists the others it could show, best first', () => {
    const song = describeSong(input());
    expect(song).toMatchObject({
      trackUri: SOKAK.uri,
      name: SOKAK.name,
      artist: SOKAK.artist,
      album: SOKAK.album,
      durationSeconds: SOKAK.durationSeconds,
      noVideo: null,
      choices: 3,
      cover: null,
      showsCover: false,
      edited: false,
      playing: false,
    });
    expect(song.video).toMatchObject({
      videoId: IDS.official,
      title: known(IDS.official).title,
      channelTitle: 'Gölge',
      durationSeconds: 261,
      kind: 'music-video',
      standing: 'shown',
      pinned: false,
    });
    expect(song.video).toBe(song.videos[0]);
    expect(standings(song)).toEqual([
      [IDS.official, 'shown'],
      [IDS.label, 'available'],
      [IDS.live, 'available'],
    ]);
  });

  it('gives each video the user’s offset, or the first guess', () => {
    const song = describeSong(
      input({ offsets: new Map([[IDS.label, { seconds: -2.5, at: T0 }]]) }),
    );
    expect(song.videos[1]?.offset).toEqual({ seconds: -2.5, origin: 'user' });
    expect(song.videos[0]?.offset.origin).not.toBe('user');
    // Another performance of the song plays loosely (src/shared/sync.ts).
    expect(song.videos[2]?.offset).toEqual({ seconds: 0, origin: 'loose' });
    expect(song.edited).toBe(true);
  });

  it('shows the pin, whatever it scores, and says so', () => {
    const song = describeSong(input({ stored: stored({ pin: { videoId: IDS.pasted, at: T0 } }) }));
    expect(song.video).toMatchObject({ videoId: IDS.pasted, pinned: true, standing: 'shown' });
    expect(song.video?.title).toBe('Some Clip I Like');
    expect(song.choices).toBe(4);
    expect(song.edited).toBe(true);
    expect(standings(song).slice(1)).toEqual([
      [IDS.official, 'available'],
      [IDS.label, 'available'],
      [IDS.live, 'available'],
    ]);
  });

  it('shows a pin nothing is known about', () => {
    const song = describeSong(
      input({ stored: stored({ candidates: [], pin: { videoId: vid('unknownVid1'), at: T0 } }) }),
    );
    expect(song.video).toMatchObject({
      videoId: vid('unknownVid1'),
      title: null,
      channelTitle: null,
      durationSeconds: null,
      pinned: true,
    });
  });

  it('steps past a video turned down or one the player failed on, and lists them after', () => {
    const song = describeSong(
      input({
        stored: stored({ rejections: [{ videoId: IDS.official, at: T0 }] }),
        unplayable: new Set([IDS.label]),
      }),
    );
    expect(song.video?.videoId).toBe(IDS.live);
    expect(song.choices).toBe(1);
    expect(standings(song)).toEqual([
      [IDS.live, 'shown'],
      [IDS.official, 'turned-down'],
      [IDS.label, 'unplayable'],
    ]);
    expect(song.edited).toBe(true);
  });

  it('keeps the video on screen as the one shown, as the window does', () => {
    const song = describeSong(input({ playing: true, onScreen: IDS.label }));
    expect(song.playing).toBe(true);
    expect(song.video?.videoId).toBe(IDS.label);
    expect(standings(song)).toEqual([
      [IDS.label, 'shown'],
      [IDS.official, 'available'],
      [IDS.live, 'available'],
    ]);
    // Not one that may no longer be shown.
    const gone = describeSong(
      input({
        stored: stored({ rejections: [{ videoId: IDS.label, at: T0 }] }),
        onScreen: IDS.label,
      }),
    );
    expect(gone.video?.videoId).toBe(IDS.official);
  });

  it('lists a pin YouTube will not play here as ruled out, and shows the next', () => {
    const song = describeSong(input({ stored: stored({ pin: { videoId: IDS.blocked, at: T0 } }) }));
    expect(song.video?.videoId).toBe(IDS.official);
    expect(song.videos.at(-1)).toMatchObject({
      videoId: IDS.blocked,
      standing: 'ruled-out',
      pinned: true,
    });
  });
});

describe('a song with no video', () => {
  it('gives the resolver’s last word', () => {
    const song = describeSong(
      input({
        stored: stored({
          candidates: [],
          chosenVideoId: null,
          noMatch: { reason: 'nothing-found', detail: null, at: T0 },
        }),
      }),
    );
    expect(song).toMatchObject({ video: null, noVideo: 'nothing-found', choices: 0, videos: [] });
  });

  it('has none left when every candidate is turned down', () => {
    const song = describeSong(
      input({
        stored: stored({
          rejections: [IDS.official, IDS.label, IDS.live].map((videoId) => ({ videoId, at: T0 })),
        }),
      }),
    );
    expect(song).toMatchObject({ video: null, noVideo: 'none-left', choices: 0 });
    expect(standings(song).map(([, standing]) => standing)).toEqual([
      'turned-down',
      'turned-down',
      'turned-down',
    ]);
  });

  it('waits to be looked up when nothing was found yet, or what was found has expired', () => {
    const never = describeSong(
      input({ stored: stored({ candidates: [], chosenVideoId: null, resolvedAt: null }) }),
    );
    expect(never).toMatchObject({ video: null, noVideo: null, choices: 0 });

    const expired = describeSong(input({ now: T0 + YOUTUBE_DATA_MAX_AGE_MS + 1 }));
    expect(expired).toMatchObject({ video: null, noVideo: null, choices: 0, videos: [] });
  });

  it('still lists a video turned down that is no longer a candidate, by what is known of it', () => {
    const song = describeSong(
      input({
        stored: stored({
          candidates: [],
          chosenVideoId: null,
          noMatch: { reason: 'none-left', detail: null, at: T0 },
          rejections: [
            { videoId: IDS.label, at: T0 },
            { videoId: vid('unknownVid1'), at: T0 + 1 },
          ],
        }),
        offsets: new Map([[IDS.label, { seconds: 7, at: T0 }]]),
      }),
    );
    expect(song.noVideo).toBe('none-left');
    expect(song.videos).toEqual([
      {
        videoId: IDS.label,
        title: known(IDS.label).title,
        channelTitle: 'Kuzey Plak',
        durationSeconds: 262,
        kind: null,
        standing: 'turned-down',
        pinned: false,
        offset: { seconds: 7, origin: 'user' },
      },
      {
        videoId: vid('unknownVid1'),
        title: null,
        channelTitle: null,
        durationSeconds: null,
        kind: null,
        standing: 'turned-down',
        pinned: false,
        offset: { seconds: 0, origin: 'guess' },
      },
    ]);
  });
});

describe('the cover', () => {
  it('shows by the song’s own choice, and otherwise by every song’s', () => {
    for (const coverAlways of [false, true]) {
      expect(describeSong(input({ coverAlways }))).toMatchObject({
        cover: null,
        showsCover: coverAlways,
        edited: false,
      });
      for (const cover of [false, true]) {
        const options = { ...NO_SONG_OPTIONS, cover };
        expect(describeSong(input({ coverAlways, options }))).toMatchObject({
          cover,
          showsCover: cover,
          edited: true,
        });
      }
    }
  });

  it('a choice about the lyrics is a say in the song too', () => {
    const options = { ...NO_SONG_OPTIONS, lyricsShiftSeconds: 1.5 };
    expect(describeSong(input({ options })).edited).toBe(true);
  });
});

describe('what goes to the window', () => {
  const long = 'ş'.repeat(MAX_MATCH_TEXT_LENGTH + 50);
  const wild: TrackQuery = {
    ...SOKAK,
    name: long,
    artist: long,
    album: long,
    durationSeconds: NaN,
  };

  it('passes the window’s own check, long names and odd numbers included', () => {
    const song = describeSong(
      input({
        stored: stored({
          track: wild,
          candidates: [candidate(IDS.official)],
          rejections: [
            // An id the player could never load is left out.
            { videoId: 'not-a-video-id', at: T0 },
            { videoId: IDS.label, at: T0 },
          ],
        }),
        // A title longer than YouTube allows, as a damaged or hostile answer could hold.
        facts: new Map([
          [IDS.official, { ...known(IDS.official), title: long, durationSeconds: -5 }],
          [IDS.label, known(IDS.label)],
        ]),
      }),
    );
    expect(song.name).toHaveLength(MAX_MATCH_TEXT_LENGTH);
    expect(song.durationSeconds).toBe(0);
    expect(song.video?.title).toHaveLength(MAX_MATCH_TEXT_LENGTH);
    expect(song.video?.durationSeconds).toBeNull();
    expect(song.videos.map((video) => video.videoId)).toEqual([IDS.official, IDS.label]);
    expect(parseLibraryAnswer({ ok: true, song })).toEqual({ ok: true, song });
    expect(parseLibraryList({ songs: [summaryOf(song)], more: 0 })).toEqual({
      songs: [summaryOf(song)],
      more: 0,
    });
  });

  it('lists no more videos than a song may have, the one shown among them', () => {
    const rejections = Array.from({ length: MAX_LIBRARY_VIDEOS + 20 }, (_, n) => ({
      videoId: vid(`turned${String(n).padStart(5, '0')}`),
      at: T0 + n,
    }));
    const song = describeSong(input({ stored: stored({ rejections }) }));
    expect(song.videos).toHaveLength(MAX_LIBRARY_VIDEOS);
    expect(song.videos[0]).toMatchObject({ videoId: IDS.official, standing: 'shown' });
    expect(parseLibraryAnswer({ ok: true, song })).not.toBeNull();
  });

  it('the row is the song without its other videos', () => {
    const song = describeSong(input());
    const { videos, ...rest } = song;
    expect(videos).toHaveLength(3);
    expect(summaryOf(song)).toEqual(rest);
  });
});
