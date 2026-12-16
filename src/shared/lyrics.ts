/**
 * The lyrics of the song that is playing, in the form that crosses from the main process to the
 * UI (docs/BRIEF.md, "Fallback visuals"). Pushed whenever they change and asked for once at
 * start, like the match. The UI works out the current line itself, from the same song clock as
 * everything else (`lineAt`), so nothing is sent as the song moves on.
 *
 * Pure types, validation and the line lookup: no I/O, so it compiles for both sides.
 */
import { isTrackUri } from './match';

/** A line and when it is sung, in seconds into the song. An empty text is a break. */
export interface TimedLine {
  at: number;
  text: string;
}

export type Lyrics =
  | { status: 'synced'; lines: TimedLine[] }
  /** Text without times. An empty line separates verses. */
  | { status: 'plain'; lines: string[] }
  /** None found, not looked for yet, or an instrumental. The UI shows nothing in any case. */
  | { status: 'none' };

export interface LyricsSnapshot {
  /** The song they belong to; null when there is none. */
  trackUri: string | null;
  lyrics: Lyrics;
}

export const NO_LYRICS: Lyrics = { status: 'none' };
export const INITIAL_LYRICS: LyricsSnapshot = { trackUri: null, lyrics: NO_LYRICS };

/** Far beyond any song: a longer text is not this song's lyrics. */
export const MAX_LYRIC_LINES = 1_000;
export const MAX_LYRIC_LINE_LENGTH = 500;
const MAX_LYRIC_SECONDS = 86_400;

/**
 * The index of the line being sung at `seconds`: the last one that has begun, or -1 before the
 * first. `lines` must be in order (the main process sorts them).
 */
export function lineAt(lines: readonly TimedLine[], seconds: number): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((lines[middle]?.at ?? Infinity) <= seconds) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLineText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_LYRIC_LINE_LENGTH;
}

/**
 * Checks lyrics that crossed a process boundary or came out of the store, and rebuilds them from
 * the known fields only. Anything that does not fit, lines out of order included, makes the
 * whole invalid (null): half a song's lyrics would be worse than none.
 */
export function parseLyrics(value: unknown): Lyrics | null {
  if (!isRecord(value)) return null;
  if (value.status === 'none') return { status: 'none' };
  const { lines } = value;
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_LYRIC_LINES) return null;
  if (value.status === 'plain') {
    return lines.every(isLineText) ? { status: 'plain', lines: [...lines] } : null;
  }
  if (value.status !== 'synced') return null;
  const timed: TimedLine[] = [];
  let previous = 0;
  for (const line of lines as unknown[]) {
    if (!isRecord(line) || !isLineText(line.text)) return null;
    const { at, text } = line;
    if (typeof at !== 'number' || !(at >= previous && at < MAX_LYRIC_SECONDS)) return null;
    timed.push({ at, text });
    previous = at;
  }
  return { status: 'synced', lines: timed };
}

/** The same for a whole snapshot. */
export function parseLyricsSnapshot(value: unknown): LyricsSnapshot | null {
  if (!isRecord(value)) return null;
  const { trackUri } = value;
  if (trackUri !== null && !isTrackUri(trackUri)) return null;
  const lyrics = parseLyrics(value.lyrics);
  return lyrics === null ? null : { trackUri, lyrics };
}
