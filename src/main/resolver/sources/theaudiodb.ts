/**
 * TheAudioDB, asked about one track (docs/DECISIONS.md, D-032): `searchtrack.php` with the
 * artist and the title, on the free v1 key. Its `strMusicVid` field is a quick candidate, often
 * there within a second; for a Turkish library it is rarely filled, and twice in the spike it
 * pointed at a fan's re-upload, so it is scored like any other candidate.
 *
 * What D-032 measured about the answers: one track per call; "nothing found" is
 * `{"track":null}`; every number is a string; names must match closely, ignoring case and some
 * marks but not all (`Dum Tek Tek` finds `Düm Tek Tek`, `Simarik` does not find `Şımarık`),
 * which is why the coordinator asks with Spotify's own spelling. TheAudioDB asks to be named as
 * the source of data that is shown; nothing of it is shown.
 *
 * Reading the answer is pure (`parseSearchTrack`); asking goes through `http.ts`.
 */
import { videoIdFromUrl } from '../core';
import { failed, failureForStatus, type Http } from './http';
import { fieldsOf, isObject } from './json';
import type { SourceResult } from './types';

/** Version 1 with the public key `123`, which allows 30 requests a minute (`http.ts`). */
const API = 'https://www.theaudiodb.com/api/v1/json/123';

/** The track TheAudioDB found, as far as the resolver reads it. */
export interface AudioDbTrack {
  /** TheAudioDB's own id for the artist, kept in the artist cache. */
  artistId: string | null;
  /** The artist's name and its alternative spelling, as TheAudioDB writes them. */
  artistNames: string[];
  /** The video `strMusicVid` links to, when it is a YouTube video. */
  videoId: string | null;
}

export interface TheAudioDb {
  /** The track TheAudioDB has under this artist and title, or null when it has none. */
  searchTrack(
    artist: string,
    title: string,
    signal?: AbortSignal,
  ): Promise<SourceResult<AudioDbTrack | null>>;
}

export function createTheAudioDb(http: Http): TheAudioDb {
  return {
    async searchTrack(artist, title, signal) {
      const query = `s=${encodeURIComponent(artist)}&t=${encodeURIComponent(title)}`;
      const reply = await http.get({ url: `${API}/searchtrack.php?${query}`, signal });
      if (!reply.ok) return reply;
      if (reply.value.status !== 200) {
        return failed(failureForStatus('theaudiodb searchtrack', reply.value));
      }
      return parseSearchTrack(reply.value.body);
    },
  };
}

/** `{"track": null}` is nothing found; otherwise the first (and only) track of the list. */
export function parseSearchTrack(body: unknown): SourceResult<AudioDbTrack | null> {
  if (!isObject(body) || !('track' in body)) return unexpected('track');
  const tracks = body.track;
  if (tracks === null) return { ok: true, value: null };
  if (!Array.isArray(tracks)) return unexpected('track');
  if (tracks.length === 0) return { ok: true, value: null };

  const track = fieldsOf(tracks[0], 'track[0]');
  const artist = track.text('strArtist');
  const alternate = track.optionalText('strArtistAlternate');
  const artistId = track.optionalText('idArtist');
  const link = track.optionalText('strMusicVid');
  if (track.problem !== null) return unexpected(track.problem);
  return {
    ok: true,
    value: {
      artistId: artistId === null || artistId.trim() === '' ? null : artistId,
      artistNames: alternate === null || alternate.trim() === '' ? [artist] : [artist, alternate],
      videoId: link === null ? null : videoIdFromUrl(link),
    },
  };
}

function unexpected(path: string): { ok: false; failure: { kind: 'unexpected'; detail: string } } {
  return { ok: false, failure: { kind: 'unexpected', detail: `theaudiodb searchtrack: ${path}` } };
}
