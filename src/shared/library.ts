/**
 * The library: every song vibes has kept something for, with the video that goes with it and
 * the user's say in it, in the form that crosses from the main process to the library window
 * (docs/BRIEF.md, M7: "library view of matches; swap, pin, paste links, edit offsets").
 *
 * Unlike the match (src/shared/match.ts), which is about the song that is playing, this is
 * about any song, playing or not. It is asked for, not pushed: the list once, a song's videos
 * when its row is opened, and again when the main process says that a song has changed. Every
 * action is answered with the song as it stands afterwards.
 *
 * Titles and channel names in here are YouTube API data, and song names are what Spotify
 * reported: shown, never stored by the UI. Pure types, constants and validation: no I/O, so it
 * compiles for both sides.
 */
import {
  isNoMatchReason,
  isTrackUri,
  isVideoKind,
  MAX_MATCH_TEXT_LENGTH,
  type NoMatchReason,
  type VideoKind,
} from './match';
import { isVideoId } from './player-protocol';
import { parseVideoOffset, type VideoOffset } from './sync';

/** Where a video stands for a song. */
export type LibraryStanding =
  /** The one the song shows when it plays. */
  | 'shown'
  /** It could be shown: "use this video" makes it the one. */
  | 'available'
  /** The user said it is the wrong video for this song. */
  | 'turned-down'
  /** vibes's player could not play it. */
  | 'unplayable'
  /** The resolver would not show it: a cover, another song, a still image, and so on. */
  | 'ruled-out';

/** One video known for a song. */
export interface LibraryVideo {
  videoId: string;
  /** Null when nothing is known about the video but its id. */
  title: string | null;
  channelTitle: string | null;
  durationSeconds: number | null;
  /** Null for a video that was turned down and is no longer among the song's candidates. */
  kind: VideoKind | null;
  standing: LibraryStanding;
  /** The user chose it; it stays until they say otherwise. */
  pinned: boolean;
  /** Where the song's 0:00 lands in it, and whose word that is (src/shared/sync.ts). */
  offset: VideoOffset;
}

/** One song, as a row of the list. */
export interface LibrarySong {
  trackUri: string;
  name: string;
  artist: string;
  album: string;
  durationSeconds: number;
  /** The video it shows when it plays, as far as the store says now; null when none. */
  video: LibraryVideo | null;
  /**
   * With no video: the resolver's last word on why. Null when it has not looked, or what it
   * found has expired: it looks when the song plays. Null, too, when there is a video.
   */
  noVideo: NoMatchReason | null;
  /** How many videos it could show, the one it shows among them. */
  choices: number;
  /** The song's own choice of cover or video (src/shared/showing.ts); null for none. */
  cover: boolean | null;
  /** Its cover shows in place of a video: by its own choice, or by every song's. */
  showsCover: boolean;
  /** The user has had a say in it: a pin, a video turned down, an offset or a choice of theirs. */
  edited: boolean;
  /** It is the song that is playing. */
  playing: boolean;
}

/** A song with every video known for it: what the list shows when a row is opened. */
export interface LibrarySongDetail extends LibrarySong {
  /** The one it shows first, then the others it could show, best first, then the rest. */
  videos: LibraryVideo[];
}

/** The song as a row of the list: without its other videos. */
export function summaryOf(detail: LibrarySongDetail): LibrarySong {
  const { trackUri, name, artist, album, durationSeconds, video, noVideo } = detail;
  const { choices, cover, showsCover, edited, playing } = detail;
  return {
    trackUri,
    name,
    artist,
    album,
    durationSeconds,
    video,
    noVideo,
    choices,
    cover,
    showsCover,
    edited,
    playing,
  };
}

export interface LibraryList {
  /** In no order the UI may rely on: sorting is its own business. */
  songs: LibrarySong[];
  /** How many more there are than MAX_LIBRARY_SONGS; 0 when the list is whole. */
  more: number;
}

/** Why an action did nothing. */
export type LibraryRefusal =
  /** The store has no such song (any more). */
  | 'unknown-song'
  /** The text is not a YouTube video link or id. */
  | 'not-a-video'
  /** YouTube does not know the video, or it is private. */
  | 'not-found'
  /** YouTube says the video cannot be played in an embedded player here. */
  | 'not-playable'
  /** The store could not be read or written. */
  | 'failed';

/** The answer to every action, and to asking for a song: the song as it stands now. */
export type LibraryAnswer =
  { ok: true; song: LibrarySongDetail } | { ok: false; reason: LibraryRefusal };

/**
 * "Something about this song changed": the list should ask for it again. Null: it may be any
 * song, or which song is playing, so the whole list is asked for again.
 */
export interface LibraryChange {
  trackUri: string | null;
}

// Validation, as for the match: what fails is dropped whole, and the limits are far above
// anything real.

/** Songs in one list. A library that plays fifty new songs a day takes most of a year to get here. */
export const MAX_LIBRARY_SONGS = 10_000;

/** Videos for one song: the candidates kept (a dozen at most) and every video turned down. */
export const MAX_LIBRARY_VIDEOS = 100;

const STANDINGS: Readonly<Record<LibraryStanding, true>> = {
  shown: true,
  available: true,
  'turned-down': true,
  unplayable: true,
  'ruled-out': true,
};

const REFUSALS: Readonly<Record<LibraryRefusal, true>> = {
  'unknown-song': true,
  'not-a-video': true,
  'not-found': true,
  'not-playable': true,
  failed: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_MATCH_TEXT_LENGTH;
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || isText(value);
}

function isSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseVideo(value: unknown): LibraryVideo | null {
  if (!isRecord(value)) return null;
  const { videoId, title, channelTitle, durationSeconds, kind, standing, pinned } = value;
  const offset = parseVideoOffset(value.offset);
  if (
    !isVideoId(videoId) ||
    !isTextOrNull(title) ||
    !isTextOrNull(channelTitle) ||
    !(durationSeconds === null || isSeconds(durationSeconds)) ||
    !(kind === null || isVideoKind(kind)) ||
    typeof standing !== 'string' ||
    !Object.hasOwn(STANDINGS, standing) ||
    typeof pinned !== 'boolean' ||
    offset === null
  ) {
    return null;
  }
  return {
    videoId,
    title,
    channelTitle,
    durationSeconds,
    kind,
    standing: standing as LibraryStanding,
    pinned,
    offset,
  };
}

function parseSong(value: unknown): LibrarySong | null {
  if (!isRecord(value)) return null;
  const { trackUri, name, artist, album, durationSeconds, noVideo, choices, cover } = value;
  const { showsCover, edited, playing } = value;
  const video = value.video === null ? null : parseVideo(value.video);
  if (
    !isTrackUri(trackUri) ||
    !isText(name) ||
    !isText(artist) ||
    !isText(album) ||
    !isSeconds(durationSeconds) ||
    (video === null && value.video !== null) ||
    !(noVideo === null || isNoMatchReason(noVideo)) ||
    // A song with a video has no reason for having none.
    (video !== null && noVideo !== null) ||
    !isCount(choices) ||
    !(cover === null || typeof cover === 'boolean') ||
    typeof showsCover !== 'boolean' ||
    typeof edited !== 'boolean' ||
    typeof playing !== 'boolean'
  ) {
    return null;
  }
  return {
    trackUri,
    name,
    artist,
    album,
    durationSeconds,
    video,
    noVideo,
    choices,
    cover,
    showsCover,
    edited,
    playing,
  };
}

function parseSongDetail(value: unknown): LibrarySongDetail | null {
  const song = parseSong(value);
  if (song === null || !isRecord(value)) return null;
  if (!Array.isArray(value.videos) || value.videos.length > MAX_LIBRARY_VIDEOS) return null;
  const videos: LibraryVideo[] = [];
  for (const item of value.videos) {
    const video = parseVideo(item);
    // Each video once.
    if (video === null || videos.some((known) => known.videoId === video.videoId)) return null;
    videos.push(video);
  }
  return { ...song, videos };
}

/**
 * Checks a list that crossed the process boundary and rebuilds it from the known fields only.
 * One song that does not fit makes the whole list invalid (null), as does the same song twice.
 */
export function parseLibraryList(value: unknown): LibraryList | null {
  if (!isRecord(value) || !isCount(value.more)) return null;
  if (!Array.isArray(value.songs) || value.songs.length > MAX_LIBRARY_SONGS) return null;
  const songs: LibrarySong[] = [];
  const seen = new Set<string>();
  for (const item of value.songs) {
    const song = parseSong(item);
    if (song === null || seen.has(song.trackUri)) return null;
    seen.add(song.trackUri);
    songs.push(song);
  }
  return { songs, more: value.more };
}

/** The same for the answer to an action. */
export function parseLibraryAnswer(value: unknown): LibraryAnswer | null {
  if (!isRecord(value)) return null;
  if (value.ok === true) {
    const song = parseSongDetail(value.song);
    return song === null ? null : { ok: true, song };
  }
  const { reason } = value;
  return value.ok === false && typeof reason === 'string' && Object.hasOwn(REFUSALS, reason)
    ? { ok: false, reason: reason as LibraryRefusal }
    : null;
}

/** The same for the news that a song changed. */
export function parseLibraryChange(value: unknown): LibraryChange | null {
  if (!isRecord(value)) return null;
  const { trackUri } = value;
  return trackUri === null || isTrackUri(trackUri) ? { trackUri } : null;
}

/** The part of the page's address, after the `#`, that makes it the library window's. */
export const LIBRARY_HASH = 'library';
