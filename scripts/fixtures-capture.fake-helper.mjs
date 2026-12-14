#!/usr/bin/env node
// A stand-in for the app's Spotify helper (src/main/now-playing/macos/spotify-helper.jxa.js),
// so that scripts/fixtures-capture.mjs can be run and tested without Spotify:
//
//   node scripts/fixtures-capture.mjs --helper scripts/fixtures-capture.fake-helper.mjs --dry-run
//
// It prints what the real helper prints, line for line in the same JSON shapes (durations in
// milliseconds, metadata only when the track changes), for a made-up session: Spotify not
// running, the "control Spotify" permission refused and then granted, a paused song that is
// never played, songs with ğ, ş, ı and İ, "feat." and "- Remastered" titles, a local file, an
// ad, a podcast episode, an audiobook chapter, a song whose duration cannot be right, an Apple
// event error, Spotify quitting and coming back, and songs played twice. Then, like the real
// helper, it waits, and it exits when its stdin closes. Every name and id here is invented.
//
// Environment, for tests:
//   FAKE_HELPER_STEP_MS  pause between lines, in ms (default 120; 0 prints them all at once)
//   FAKE_HELPER_EXIT     after this many lines, print a complaint on stderr and exit with code 3

import { setTimeout as delay } from 'node:timers/promises';

const STEP_MS = Number(process.env.FAKE_HELPER_STEP_MS ?? 120);
const EXIT_AFTER =
  process.env.FAKE_HELPER_EXIT === undefined ? null : Number(process.env.FAKE_HELPER_EXIT);

/** Metadata as the helper reads it: `duration` in milliseconds, as Spotify gives it. */
function metadata(name, artist, album, albumArtist, duration, artworkUrl) {
  return { name, artist, album, albumArtist, duration, artworkUrl };
}

const ART = 'https://i.scdn.co/image/00000000000000000000000000000000000000';
const SONGS = {
  pausedAtStart: {
    id: 'spotify:track:0000000000000000000001',
    track: metadata(
      'Paused Before Start',
      'Test Artist',
      'Test Album',
      'Test Artist',
      187_000,
      `${ART}01`,
    ),
  },
  turkish: {
    id: 'spotify:track:0000000000000000000002',
    track: metadata(
      'Işığı Söndür',
      'İpek Örnek',
      'Deneme Şarkıları',
      'İpek Örnek',
      201_733,
      `${ART}02`,
    ),
  },
  feat: {
    id: 'spotify:track:0000000000000000000003',
    track: metadata(
      'Long Intro Song (feat. Example Guest)',
      'Test Artist',
      'Test Album',
      'Test Artist',
      245_500,
      `${ART}03`,
    ),
  },
  remastered: {
    id: 'spotify:track:0000000000000000000004',
    track: metadata(
      'Placeholder Anthem - Remastered 2011',
      'The Placeholders',
      'Placeholder Hits',
      'Various Artists',
      210_000,
      `${ART}04`,
    ),
  },
  // As if Spotify had started giving seconds, as its dictionary says: 215 ms cannot be a song.
  badDuration: {
    id: 'spotify:track:0000000000000000000005',
    track: metadata(
      'Seconds Not Milliseconds',
      'Test Artist',
      'Test Album',
      'Test Artist',
      215,
      `${ART}05`,
    ),
  },
  // Local files have no album artist and no artwork here; Spotify reads the rest from the tags.
  local: {
    id: 'spotify:local:%C3%96rnek+Kaset:Ev+Kay%C4%B1tlar%C4%B1:Mutfakta+%C4%B0lk+Prova:187',
    track: metadata('Mutfakta İlk Prova', 'Örnek Kaset', 'Ev Kayıtları', '', 187_000, null),
  },
  live: {
    id: 'spotify:track:0000000000000000000006',
    track: metadata(
      'Example Song - Live at Example Hall',
      'Test Artist',
      'Live at Example Hall',
      'Test Artist',
      288_120,
      `${ART}06`,
    ),
  },
};
const AD = 'spotify:ad:000000000000000000000000000000ad';
const EPISODE = 'spotify:episode:0000000000000000000007';
const CHAPTER = 'spotify:chapter:0000000000000000000008';

let position = 0;

/** A reading, dated now. `song` adds the metadata, as the helper does when the track changes. */
function sample(state, id, song) {
  if (id === null) return () => ({ type: 'sample', state, id: null, at: Date.now() });
  return () => {
    const t0 = Date.now();
    position = state === 'playing' ? position + 0.25 : position;
    const line = { type: 'sample', state, id, position, t0, t1: t0 + 6, at: t0 + 6 };
    if (song !== undefined) line.track = song.track;
    return line;
  };
}

const plain = (type) => () => ({ type, at: Date.now() });
const error = (number, message) => () => ({ type: 'error', number, message, at: Date.now() });
const NOT_AUTHORIZED = error(-1743, 'Not authorized to send Apple events to Spotify.');

const { pausedAtStart, turkish, feat, remastered, badDuration, local, live } = SONGS;
const SESSION = [
  plain('hello'),
  plain('not-running'),
  plain('not-running'),
  plain('connecting'),
  NOT_AUTHORIZED,
  plain('connecting'),
  NOT_AUTHORIZED,
  plain('connecting'),
  sample('paused', pausedAtStart.id, pausedAtStart),
  sample('paused', pausedAtStart.id),
  sample('playing', turkish.id, turkish),
  sample('playing', turkish.id),
  sample('playing', feat.id, feat),
  sample('playing', feat.id),
  sample('playing', AD),
  sample('playing', AD),
  sample('playing', remastered.id, remastered),
  sample('paused', remastered.id),
  sample('playing', remastered.id),
  sample('playing', feat.id, feat),
  sample('playing', EPISODE),
  sample('playing', badDuration.id, badDuration),
  sample('playing', badDuration.id),
  sample('playing', local.id, local),
  error(-1712, 'AppleEvent timed out.'),
  sample('playing', local.id),
  sample('playing', CHAPTER),
  sample('stopped', null),
  plain('not-running'),
  plain('not-running'),
  plain('connecting'),
  sample('stopped', null),
  sample('playing', live.id, live),
  sample('playing', live.id),
  sample('playing', turkish.id, turkish),
  sample('playing', turkish.id),
];

process.stdin.on('end', () => process.exit(0));
process.stdin.resume();

/** Writes to a pipe, which is asynchronous on macOS: waits until the text has gone. */
const flush = (stream, text) =>
  new Promise((done) => {
    stream.write(text, done);
  });

let printed = 0;
for (const line of SESSION) {
  if (EXIT_AFTER !== null && printed >= EXIT_AFTER) {
    await flush(process.stdout, '');
    await flush(process.stderr, 'fake helper: exiting as FAKE_HELPER_EXIT asked\n');
    process.exit(3);
  }
  process.stdout.write(`${JSON.stringify(line())}\n`);
  printed += 1;
  if (STEP_MS > 0) await delay(STEP_MS);
}
// Then it waits, like the real helper, until its stdin closes.
