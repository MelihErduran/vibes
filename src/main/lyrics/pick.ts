/**
 * Which of LRCLIB's entries are this song's lyrics. Pure.
 *
 * A search brings up to twenty entries, and most are the same words sent in again with another
 * length: in the spike (docs/DECISIONS.md, D-048), from 244 s short to 167 s long for one song.
 * So an entry counts only if its title and artist are the track's, and its times only if its
 * length is the track's too.
 *
 * Times that fit can still differ between entries by a second or two, because crossfade hides
 * the song's true length (Spotify reports it short by up to 12 s, D-011) and cuts of a song
 * differ. The version most entries agree on is taken: the length cannot settle it.
 */
import { NO_LYRICS, type Lyrics, type TimedLine } from '@shared/lyrics';
import { comparisonForm, parseTrack, type ParsedTrack } from '../resolver/core';
import type { TrackQuery } from '../resolver/types';
import { parseLrc, plainLines } from './lrc';

/** An entry of LRCLIB's search, as far as it is used (lrclib.ts). */
export interface LyricsEntry {
  readonly trackName: string;
  readonly artistName: string;
  readonly durationSeconds: number | null;
  readonly instrumental: boolean;
  readonly plain: string | null;
  readonly synced: string | null;
}

/**
 * How far an entry's length may be from Spotify's for its times to be used: 3 s shorter (a
 * rounded or trimmed file), and 14 s longer (crossfade's 12 s and rounding).
 */
export const SHORTER_BY_S = 3;
export const LONGER_BY_S = 14;

/** Lines compared to tell whether two entries carry the same times. */
const FINGERPRINT_LINES = 6;

export function pickLyrics(track: TrackQuery, entries: readonly LyricsEntry[]): Lyrics {
  const song = parseTrack(track);
  if (song.version.flags.includes('instrumental')) return NO_LYRICS;
  const matching = entries.flatMap((entry) => {
    const named = nameMatch(song, entry, track);
    return named === null ? [] : [{ entry, sameVersion: named.sameVersion }];
  });

  const timed = matching.flatMap(({ entry, sameVersion }) => {
    if (!sameVersion || entry.synced === null || !lengthFits(entry, song)) return [];
    const lines = parseLrc(entry.synced);
    return lines.some((line) => line.text !== '') ? [{ entry, lines }] : [];
  });
  const agreed = mostAgreed(timed);
  if (agreed !== null) return { status: 'synced', lines: agreed };

  // LRCLIB says it has no words, and the entry is about this very recording.
  const fitting = matching.filter(({ entry }) => lengthFits(entry, song));
  if (fitting.some(({ entry }) => entry.instrumental)) return NO_LYRICS;

  // The words are right even when the times are another version's: shown without times. The
  // track's own version first, then in the search's order.
  const byVersion = [
    ...matching.filter(({ sameVersion }) => sameVersion),
    ...matching.filter(({ sameVersion }) => !sameVersion),
  ];
  for (const { entry } of byVersion) {
    const lines = plainLines(entry.plain ?? textOf(entry.synced));
    if (lines.length > 0) return { status: 'plain', lines };
  }
  return NO_LYRICS;
}

/** Whether an entry is named like the track, and if so whether it is the same version of it. */
function nameMatch(
  song: ParsedTrack,
  entry: LyricsEntry,
  track: TrackQuery,
): { sameVersion: boolean } | null {
  const other = parseTrack({
    ...track,
    name: entry.trackName,
    artist: entry.artistName,
    albumArtist: entry.artistName,
  });
  const titles = new Set([song.title, song.shortTitle].map(comparisonForm).filter(isSomething));
  if (![other.title, other.shortTitle].some((title) => titles.has(comparisonForm(title)))) {
    return null;
  }
  const artists = new Set([song.credit, ...song.artists, ...song.featured].map(comparisonForm));
  const credited = [other.credit, ...other.artists, ...other.featured].map(comparisonForm);
  if (!credited.some((name) => isSomething(name) && artists.has(name))) return null;
  const flags = song.version.flags;
  const otherFlags = other.version.flags;
  return {
    sameVersion:
      flags.length === otherFlags.length && flags.every((flag) => otherFlags.includes(flag)),
  };
}

function isSomething(text: string): boolean {
  return text !== '';
}

function lengthFits(entry: LyricsEntry, song: ParsedTrack): boolean {
  const { durationSeconds: theirs } = entry;
  const ours = song.durationSeconds;
  if (theirs === null || ours === null) return false;
  return theirs >= ours - SHORTER_BY_S && theirs <= ours + LONGER_BY_S;
}

/** The lines of the largest group with the same times; of equal groups, the first found. */
function mostAgreed(timed: readonly { lines: TimedLine[] }[]): TimedLine[] | null {
  const groups = new Map<string, { votes: number; lines: TimedLine[] }>();
  for (const { lines } of timed) {
    const print = lines
      .slice(0, FINGERPRINT_LINES)
      .map((line) => line.at.toFixed(1))
      .join(' ');
    const group = groups.get(print);
    if (group === undefined) groups.set(print, { votes: 1, lines });
    else group.votes += 1;
  }
  let best: { votes: number; lines: TimedLine[] } | null = null;
  for (const group of groups.values()) if (best === null || group.votes > best.votes) best = group;
  return best?.lines ?? null;
}

/** The words of a timed text, for when its times are no use. */
function textOf(synced: string | null): string {
  if (synced === null) return '';
  return parseLrc(synced)
    .map((line) => line.text)
    .join('\n');
}
