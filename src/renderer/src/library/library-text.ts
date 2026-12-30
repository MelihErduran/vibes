/**
 * The words of the library window: what a row says about its song, what each video's standing
 * is called, the buttons, and the answers to what could not be done. All in one place, neutral
 * and short, because the wording is Melih's to change (as the match's is, in match-text.ts).
 * Tables are keyed by every value, so a new one does not compile until it has words. Pure
 * (library-text.test.ts).
 */
import type { LibraryRefusal, LibrarySong, LibraryStanding, LibraryVideo } from '@shared/library';
import type { NoMatchReason, VideoKind } from '@shared/match';
import { formatClock } from '../now-playing/time-format';
import { formatOffset } from '../sync/sync-text';
import type { LibraryFilter } from './library-view';

export const LIBRARY_TEXT = {
  title: 'Library',
  search: 'Search songs, artists and videos',
  filters: 'Which songs to list',
  loading: 'Reading the library…',
  failed: 'The library could not be read.',
  retry: 'Try again',
  /** No song at all: nothing has played with vibes open yet. */
  empty:
    'No songs yet. A song comes here once vibes has looked for its video, or you have chosen ' +
    'something for it.',
  /** Songs, but none passes the search and the filter. */
  noneListed: 'No song fits.',
  playing: 'playing',
  noVideos: 'No video is known for this song yet.',
  /** Above a song's videos: YouTube is named as their source (D-068). */
  videosSource: 'Videos from YouTube',
  pin: {
    placeholder: 'Paste a YouTube link to pin it to this song',
    label: 'YouTube link to pin to this song',
    checking: 'Checking…',
  },
  cover: 'Show the cover instead of the video',
  offset: 'Offset',
  offsetTitle: 'How far into this video the song’s 0:00 lands, in seconds',
  /** Under the list: where the titles come from. */
  source: 'Video titles and channels are from YouTube.',
} as const;

export const FILTER_LABELS: Readonly<Record<LibraryFilter, string>> = {
  all: 'All',
  video: 'With a video',
  'no-video': 'Without a video',
  changed: 'Changed by you',
};

const KINDS: Readonly<Record<VideoKind, string>> = {
  'music-video': 'Music video',
  visualizer: 'Visualizer',
  'lyric-video': 'Lyric video',
  live: 'Live clip',
  session: 'Studio clip',
  'behind-the-scenes': 'Behind the scenes',
  'art-track': 'Art track',
  other: 'Video',
};

/** What kind of clip a video is; a plain word when that is not known. */
export function kindLabel(kind: VideoKind | null): string {
  return kind === null ? KINDS.other : KINDS[kind];
}

const NO_VIDEO: Readonly<Record<NoMatchReason, string>> = {
  'nothing-found': 'No video found',
  'none-left': 'No videos left to try',
  quota: 'Waiting for tomorrow’s YouTube searches',
  'no-api-key': 'No video without a YouTube API key',
  offline: 'Offline when it was looked up',
  failed: 'Could not look for a video',
};

/** For a song nobody has looked for yet, or whose find has expired. */
const NOT_LOOKED_UP = 'Looked up when it plays';

export interface SongStatus {
  text: string;
  /** `quiet`: nothing to do. `missing`: the song has no video. */
  tone: 'plain' | 'quiet' | 'missing';
}

/** What a row says after the song's name: its video, or why it has none. */
export function songStatus(song: LibrarySong): SongStatus {
  const { video } = song;
  if (video !== null) {
    const parts = [kindLabel(video.kind)];
    if (video.pinned) parts.push('pinned');
    if (video.offset.origin === 'user') parts.push(formatOffset(video.offset.seconds));
    if (song.showsCover) parts.push('shows its cover');
    return { text: parts.join(', '), tone: 'plain' };
  }
  if (song.showsCover) return { text: 'Shows its cover', tone: 'quiet' };
  return song.noVideo === null
    ? { text: NOT_LOOKED_UP, tone: 'quiet' }
    : { text: NO_VIDEO[song.noVideo], tone: 'missing' };
}

const STANDINGS: Readonly<Record<LibraryStanding, string>> = {
  shown: 'shown with the song',
  available: 'could be shown',
  'turned-down': 'wrong video',
  unplayable: 'could not be played',
  'ruled-out': 'not shown',
};

export function standingLabel(standing: LibraryStanding): string {
  return STANDINGS[standing];
}

/** The line under a video's title: its channel, kind, length and standing, as far as known. */
export function videoFacts(video: LibraryVideo): string {
  return [
    video.channelTitle,
    video.kind === null ? null : kindLabel(video.kind),
    video.durationSeconds === null ? null : formatClock(video.durationSeconds),
    video.pinned ? 'pinned' : null,
    standingLabel(video.standing),
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

/** A video's name: its title, or its id when nothing else is known. */
export function videoName(video: LibraryVideo): string {
  return video.title ?? `YouTube video ${video.videoId}`;
}

/** What can be done to a video, by its standing. */
export interface VideoActions {
  /** Pin it: null when it is pinned already. The label says which of the two it is to the user. */
  use: 'Pin' | 'Use this video' | null;
  unpin: boolean;
  /** "Wrong video", or take that back; the second also lets the player try a failed video again. */
  turnDown: 'Wrong video' | 'Allow again' | 'Try again';
}

export function videoActions(video: LibraryVideo): VideoActions {
  const { standing, pinned } = video;
  return {
    use: pinned && standing === 'shown' ? null : standing === 'shown' ? 'Pin' : 'Use this video',
    unpin: pinned,
    turnDown:
      standing === 'turned-down'
        ? 'Allow again'
        : standing === 'unplayable'
          ? 'Try again'
          : 'Wrong video',
  };
}

const REFUSALS: Readonly<Record<LibraryRefusal, string>> = {
  'unknown-song': 'vibes no longer has this song.',
  'not-a-video': 'That is not a link to a YouTube video.',
  'not-found': 'YouTube does not know that video, or it is private.',
  'not-playable': 'YouTube does not let that video play here.',
  failed: 'That could not be saved.',
};

/** Why an action did nothing. `failed` is also what the window says when the request went wrong. */
export function describeRefusal(reason: LibraryRefusal): string {
  return REFUSALS[reason];
}

/** Under the list: how many songs are listed, of how many, and whether the list was cut. */
export function countLine(listed: number, total: number, more: number): string {
  const songs = (count: number): string => (count === 1 ? '1 song' : `${String(count)} songs`);
  const line = listed === total ? songs(total) : `${String(listed)} of ${songs(total)}`;
  return more === 0 ? line : `${line}. ${String(more)} more are not listed.`;
}
