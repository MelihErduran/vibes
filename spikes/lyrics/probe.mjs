#!/usr/bin/env node
/**
 * M4 spike: how well does LRCLIB (https://lrclib.net) cover the fixture tracks?
 *
 *   node spikes/lyrics/probe.mjs            # the ten committed fixture tracks, nothing else
 *
 * For each track: the exact lookup (`/api/get`: title, artist, album, duration), the same
 * without the album, and the search. Prints coverage only: how many lines, whether they carry
 * times, how far the length is off, and whether the times fit inside the song. Never prints or
 * stores a line of lyrics. One request at a time, half a second apart. No key is needed.
 *
 * Only tracks that are committed test data are sent (CLAUDE.md, "Gotchas").
 */
import { readFileSync } from 'node:fs';

const API = 'https://lrclib.net/api';
const USER_AGENT = 'vibes/0.0.0 (desktop app, development probe)';
const PAUSE_MS = 500;

const tracks = JSON.parse(
  readFileSync(new URL('../../src/main/resolver/fixtures/tracks.json', import.meta.url), 'utf8'),
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ask(path, params) {
  const started = performance.now();
  const response = await fetch(`${API}/${path}?${new URLSearchParams(params)}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(20_000),
  }).catch((error) => ({ status: 0, error }));
  const body = response.status === 0 ? null : await response.json().catch(() => null);
  const ms = Math.round(performance.now() - started);
  await sleep(PAUSE_MS);
  return { status: response.status, body, ms };
}

/** Times in an LRC text, in seconds. */
function times(lrc) {
  return [...lrc.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)].map((m) => Number(m[1]) * 60 + Number(m[2]));
}

function describe(entry, song) {
  if (!entry) return 'nothing';
  if (entry.instrumental) return 'instrumental';
  const off = `${(entry.duration - song).toFixed(1)} s`;
  if (entry.syncedLyrics) {
    const at = times(entry.syncedLyrics);
    const sorted = at.every((t, i) => i === 0 || t >= at[i - 1]);
    return `synced, ${at.length} lines, ${at[0]?.toFixed(1)} to ${at.at(-1)?.toFixed(1)} s of ${song.toFixed(0)}, length off by ${off}${sorted ? '' : ', NOT IN ORDER'}`;
  }
  if (entry.plainLyrics) return `plain, ${entry.plainLyrics.split('\n').length} lines, length off by ${off}`;
  return 'an entry with no lyrics';
}

for (const { id, track } of tracks) {
  const song = track.durationSeconds;
  const names = { track_name: track.name, artist_name: track.artist };
  console.log(`\n${id}  (${song.toFixed(1)} s)`);
  const exact = await ask('get', { ...names, album_name: track.album, duration: Math.round(song) });
  console.log(`  get            ${exact.status}  ${exact.ms} ms  ${exact.status === 200 ? describe(exact.body, song) : ''}`);
  const noAlbum = await ask('get', { ...names, duration: Math.round(song) });
  console.log(`  get, no album  ${noAlbum.status}  ${noAlbum.ms} ms  ${noAlbum.status === 200 ? describe(noAlbum.body, song) : ''}`);
  const found = await ask('search', names);
  const list = Array.isArray(found.body) ? found.body : [];
  console.log(`  search         ${found.status}  ${found.ms} ms  ${list.length} entries`);
  for (const entry of list.slice(0, 6)) {
    console.log(`      "${entry.trackName}" by ${entry.artistName}: ${describe(entry, song)}`);
  }
}
