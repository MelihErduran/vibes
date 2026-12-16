/**
 * What shows with a song: its video or its cover, its lyrics or not, and how far the lyrics'
 * times are moved. The user's choices for one song, kept by the main process
 * (src/main/showing.ts), and what songs without a choice of their own do.
 *
 * Pure types and validation, so it compiles for both sides.
 */
import { isTrackUri } from './match';

/** The choices for one song. Null: none made, so the song does as the others do. */
export interface SongOptions {
  /** The cover in place of the video. */
  cover: boolean | null;
  /**
   * The lyrics: shown even where that makes the video smaller, or not shown at all. With no
   * choice they show where there is room for them (src/renderer/src/layout/layout.ts).
   */
  lyrics: boolean | null;
  /** Added to the time of every line: above 0 the lyrics come later. 0 for as they are. */
  lyricsShiftSeconds: number;
}

export const NO_SONG_OPTIONS: SongOptions = { cover: null, lyrics: null, lyricsShiftSeconds: 0 };

/** LRCLIB's versions of a song disagree by a few seconds at most; a long intro may be more. */
export const MAX_LYRICS_SHIFT_SECONDS = 60;

export function isLyricsShiftSeconds(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= MAX_LYRICS_SHIFT_SECONDS
  );
}

/** Nothing chosen: the same as a song vibes has never been told about. */
export function isNoChoice({ cover, lyrics, lyricsShiftSeconds }: SongOptions): boolean {
  return cover === null && lyrics === null && lyricsShiftSeconds === 0;
}

/** The whole state the UI gets: sent once on request, then whenever it changes. */
export interface Showing {
  /** The song `song` is about; null when there is none. */
  trackUri: string | null;
  song: SongOptions;
  /** The cover for every song without a choice of its own. No video is looked up for those. */
  coverAlways: boolean;
}

export const INITIAL_SHOWING: Showing = {
  trackUri: null,
  song: NO_SONG_OPTIONS,
  coverAlways: false,
};

/** Whether the song shows its cover in place of a video. */
export function coverShows({ song, coverAlways }: Pick<Showing, 'song' | 'coverAlways'>): boolean {
  return song.cover ?? coverAlways;
}

const isChoice = (value: unknown): value is boolean | null =>
  value === null || typeof value === 'boolean';

function parseSongOptions(value: unknown): SongOptions | null {
  if (typeof value !== 'object' || value === null) return null;
  const { cover, lyrics, lyricsShiftSeconds } = value as Record<string, unknown>;
  if (!isChoice(cover) || !isChoice(lyrics) || !isLyricsShiftSeconds(lyricsShiftSeconds)) {
    return null;
  }
  return { cover, lyrics, lyricsShiftSeconds };
}

/** Checks a state that crossed the process boundary, and rebuilds it from the known fields. */
export function parseShowing(value: unknown): Showing | null {
  if (typeof value !== 'object' || value === null) return null;
  const { trackUri, song, coverAlways } = value as Record<string, unknown>;
  const options = parseSongOptions(song);
  if (trackUri !== null && !isTrackUri(trackUri)) return null;
  if (options === null || typeof coverAlways !== 'boolean') return null;
  return { trackUri, song: options, coverAlways };
}
