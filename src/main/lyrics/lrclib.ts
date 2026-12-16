/**
 * LRCLIB (https://lrclib.net), the free source of lyrics: one search per song, no key. Its exact
 * lookup (`/api/get`) is not used, because it wants the song's true length, and crossfade makes
 * Spotify report it short (docs/DECISIONS.md, D-048).
 *
 * The request says which app is asking, as LRCLIB asks clients to, but carries no contact: the
 * one in `appUserAgent` was chosen for the services that require one (D-029).
 */
import { APP_NAME } from '@shared/app-identity';
import { parseTrack } from '../resolver/core';
import { failed, failureForStatus, type Http } from '../resolver/sources/http';
import type { SourceResult } from '../resolver/sources/types';
import type { TrackQuery } from '../resolver/types';
import type { LyricsEntry } from './pick';

const SEARCH = 'https://lrclib.net/api/search';

/** A lyrics text longer than this is not a song's. */
const MAX_TEXT_LENGTH = 100_000;

export interface LyricsSource {
  /** The entries for a track, in LRCLIB's order. Never rejects. */
  search(track: TrackQuery, signal?: AbortSignal): Promise<SourceResult<LyricsEntry[]>>;
}

export function createLrclib(http: Http, version: string): LyricsSource {
  const headers = { 'User-Agent': `${APP_NAME}/${version} (desktop app)` };
  return {
    async search(track, signal) {
      const url = searchUrl(track);
      if (url === null) return { ok: true, value: [] };
      const answer = await http.get({ url, headers, signal });
      if (!answer.ok) return answer;
      if (answer.value.status !== 200) return failed(failureForStatus('lrclib', answer.value));
      const entries = parseEntries(answer.value.body);
      return entries === null
        ? failed({ kind: 'unexpected', detail: 'lrclib: not a list' })
        : { ok: true, value: entries };
    },
  };
}

/**
 * The title without credits and versions, and the main artist alone: LRCLIB's search wants
 * every word it is given. Null for a track with no title or nobody credited, which would bring
 * twenty songs that share a word.
 */
export function searchUrl(track: TrackQuery): string | null {
  const { title, artists, credit } = parseTrack(track);
  const artist = artists[0] ?? credit;
  if (title.trim() === '' || artist.trim() === '') return null;
  return `${SEARCH}?${new URLSearchParams({ track_name: title, artist_name: artist }).toString()}`;
}

/** Null when the body is not a list. An entry that is not one is left out. */
export function parseEntries(body: unknown): LyricsEntry[] | null {
  if (!Array.isArray(body)) return null;
  return (body as unknown[]).flatMap((value) => {
    if (typeof value !== 'object' || value === null) return [];
    const entry = value as Record<string, unknown>;
    const { trackName, artistName, duration } = entry;
    if (typeof trackName !== 'string' || typeof artistName !== 'string') return [];
    return [
      {
        trackName,
        artistName,
        durationSeconds:
          typeof duration === 'number' && Number.isFinite(duration) && duration > 0
            ? duration
            : null,
        instrumental: entry.instrumental === true,
        plain: textOrNull(entry.plainLyrics),
        synced: textOrNull(entry.syncedLyrics),
      },
    ];
  });
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT_LENGTH
    ? value
    : null;
}
