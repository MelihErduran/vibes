/**
 * What the capture makes of the helper's lines (capture.ts): which songs it records, that they
 * are exactly what the app's own decoder makes of the same lines, and what it tells the owner.
 */
import { describe, expect, it } from 'vitest';
import {
  parseHelperMessage,
  sampleDecoder,
  type RawTrack,
} from '../../now-playing/macos/helper-protocol';
import {
  automationAppName,
  createCapture,
  describeTrack,
  formatLength,
  type Capture,
} from './capture';

// Invented ids and names: nothing here comes from a real library.
const SONG_A = 'spotify:track:0000000000000000000001';
const SONG_B = 'spotify:track:0000000000000000000002';
const LOCAL = 'spotify:local:%C3%96rnek+Kaset:Ev+Kay%C4%B1tlar%C4%B1:Mutfakta+%C4%B0lk+Prova:187';
const AD = 'spotify:ad:000000000000000000000000000000ad';
const OTHER_AD = 'spotify:ad:000000000000000000000000000000ae';
const EPISODE = 'spotify:episode:0000000000000000000003';
const CHAPTER = 'spotify:chapter:0000000000000000000004';
const AT = 1_800_000_000_000;

function metadata(fields: Partial<RawTrack> = {}): RawTrack {
  return {
    name: 'Test Song (feat. Guest) - Remastered 2011',
    artist: 'Test Artist',
    album: 'Test Album',
    albumArtist: 'Test Album Artist',
    duration: 215_040,
    artworkUrl: 'https://i.scdn.co/image/0000000000000000000000000000000000000001',
    ...fields,
  };
}

/** A sample line as the helper prints it; `track` is added when given, as the helper does. */
function sample(
  state: 'playing' | 'paused' | 'stopped',
  id: string | null,
  track?: RawTrack,
): string {
  const line: Record<string, unknown> =
    id === null
      ? { type: 'sample', state, id, at: AT }
      : { type: 'sample', state, id, position: 12.5, t0: AT, t1: AT + 6, at: AT + 6 };
  if (track !== undefined) line.track = track;
  return JSON.stringify(line);
}

function other(type: 'hello' | 'connecting' | 'not-running'): string {
  return JSON.stringify({ type, at: AT });
}

function error(number: number, message = 'Something failed.'): string {
  return JSON.stringify({ type: 'error', number, message, at: AT });
}

function newCapture(known: ReadonlyMap<string, string> = new Map()): Capture {
  return createCapture({ known, app: 'Terminal' });
}

/** Feeds lines in and returns everything the owner is told. */
function feed(capture: Capture, lines: readonly string[]): string[] {
  return lines.flatMap((line) => capture.take(line));
}

describe('createCapture', () => {
  it('records a playing song exactly as the app decodes it', () => {
    const lines = [other('hello'), other('connecting'), sample('playing', SONG_A, metadata())];
    const capture = newCapture();
    expect(feed(capture, lines)).toEqual([
      'Connected to Spotify.',
      '1. Test Artist - Test Song (feat. Guest) - Remastered 2011 · Test Album · 3:35',
    ]);

    // The app's own decoder, shown the same lines.
    const decode = sampleDecoder();
    let last: ReturnType<typeof decode> = null;
    for (const line of lines) {
      const message = parseHelperMessage(line);
      if (message === null) throw new Error('not a helper line');
      last = decode(message);
    }
    if (last === null || !('sample' in last) || last.sample.kind !== 'track') {
      throw new Error('the decoder made no song of it');
    }
    const { artworkUrl, ...query } = last.sample.track;
    expect(artworkUrl).not.toBeNull();
    expect(capture.tracks()).toEqual([query]);
    expect(capture.tracks()).toEqual([
      {
        uri: SONG_A,
        kind: 'track',
        name: 'Test Song (feat. Guest) - Remastered 2011',
        artist: 'Test Artist',
        album: 'Test Album',
        albumArtist: 'Test Album Artist',
        durationSeconds: 215.04,
      },
    ]);
  });

  it('records a song only once it plays, with the metadata sent while it was paused', () => {
    const capture = newCapture();
    expect(feed(capture, [sample('paused', SONG_A, metadata()), sample('paused', SONG_A)])).toEqual(
      ['Connected to Spotify.'],
    );
    expect(capture.tracks()).toEqual([]);
    expect(feed(capture, [sample('playing', SONG_A)])).toEqual([
      '1. Test Artist - Test Song (feat. Guest) - Remastered 2011 · Test Album · 3:35',
    ]);
    expect(capture.tracks()).toHaveLength(1);
  });

  it('records each song once, and says so when one comes back', () => {
    const capture = newCapture();
    const b = metadata({ name: 'Other Song', duration: 180_000 });
    const out = feed(capture, [
      sample('playing', SONG_A, metadata()),
      sample('paused', SONG_A),
      sample('playing', SONG_A),
      // The helper reads the metadata again now and then.
      sample('playing', SONG_A, metadata()),
      sample('playing', SONG_B, b),
      sample('playing', SONG_A, metadata()),
      sample('playing', SONG_A),
    ]);
    expect(out).toEqual([
      'Connected to Spotify.',
      '1. Test Artist - Test Song (feat. Guest) - Remastered 2011 · Test Album · 3:35',
      '2. Test Artist - Other Song · Test Album · 3:00',
      'Played again, recorded once: 1. Test Artist - Test Song (feat. Guest) - Remastered 2011',
    ]);
    expect(capture.tracks().map((track) => track.uri)).toEqual([SONG_A, SONG_B]);
  });

  it('notices a song coming back even when its first reading is dropped', () => {
    const capture = newCapture();
    const slow = JSON.stringify({
      type: 'sample',
      state: 'playing',
      id: SONG_A,
      position: 1,
      t0: AT,
      t1: AT + 1_000,
      at: AT + 1_000,
      track: metadata(),
    });
    const out = feed(capture, [
      sample('playing', SONG_A, metadata()),
      sample('playing', SONG_B, metadata({ name: 'Other Song' })),
      slow,
      sample('playing', SONG_A),
    ]);
    expect(out.at(-1)).toMatch(/^Played again, recorded once: 1\./);
  });

  it('records a local file, with empty strings for what Spotify did not give', () => {
    const capture = newCapture();
    const out = feed(capture, [
      sample(
        'playing',
        LOCAL,
        metadata({
          name: 'Mutfakta İlk Prova',
          artist: null,
          album: '',
          albumArtist: null,
          duration: 187_000,
          artworkUrl: null,
        }),
      ),
    ]);
    expect(out).toEqual([
      'Connected to Spotify.',
      '1. (no artist) - Mutfakta İlk Prova · 3:07 (local file)',
    ]);
    expect(capture.tracks()).toEqual([
      {
        uri: LOCAL,
        kind: 'local',
        name: 'Mutfakta İlk Prova',
        artist: '',
        album: '',
        albumArtist: '',
        durationSeconds: 187,
      },
    ]);
  });

  it('mentions ads, episodes and other ids once each, and records none of them', () => {
    const capture = newCapture();
    const out = feed(capture, [
      sample('playing', AD),
      sample('playing', AD),
      sample('playing', EPISODE),
      sample('paused', EPISODE),
      sample('playing', CHAPTER),
      sample('playing', 'not-a-spotify-id'),
      sample('playing', OTHER_AD),
      sample('playing', AD),
    ]);
    expect(out).toEqual([
      'Connected to Spotify.',
      'Skipped an ad.',
      'Skipped a podcast episode.',
      'Skipped something that is not a song (spotify:chapter).',
      'Skipped something that is not a Spotify song.',
      'Skipped an ad.',
    ]);
    expect(capture.tracks()).toEqual([]);
  });

  it('skips a song whose duration cannot be right, until it gets one that can', () => {
    const capture = newCapture();
    const seconds = metadata({ name: 'Seconds Song', duration: 215 });
    const out = feed(capture, [
      sample('playing', SONG_A, seconds),
      sample('playing', SONG_A),
      sample('playing', SONG_A, seconds),
    ]);
    expect(out).toEqual([
      'Connected to Spotify.',
      'Skipped Test Artist - Seconds Song: Spotify gives its length as 215, which cannot be right.',
    ]);
    expect(capture.tracks()).toEqual([]);

    expect(feed(capture, [sample('playing', SONG_A, metadata({ name: 'Seconds Song' }))])).toEqual([
      '1. Test Artist - Seconds Song · Test Album · 3:35',
    ]);

    const other = newCapture();
    expect(feed(other, [sample('playing', SONG_B, metadata({ duration: null }))])).toContain(
      'Skipped Test Artist - Test Song (feat. Guest) - Remastered 2011: Spotify gives no length for it, which cannot be right.',
    );
  });

  it('says when a song is in the file already', () => {
    const capture = newCapture(new Map([[SONG_A, 'test-artist-test-song']]));
    expect(feed(capture, [sample('playing', SONG_A, metadata())])).toContain(
      '1. Test Artist - Test Song (feat. Guest) - Remastered 2011 · Test Album · 3:35  [already in the file as "test-artist-test-song"]',
    );
    expect(capture.tracks()).toHaveLength(1);
  });

  it('says nothing about a Spotify with no track', () => {
    const capture = newCapture();
    expect(feed(capture, [sample('stopped', null), sample('stopped', null)])).toEqual([
      'Connected to Spotify.',
    ]);
  });

  it('says once per spell that Spotify is not running, and when it is back', () => {
    const capture = newCapture();
    const out = feed(capture, [
      other('hello'),
      other('not-running'),
      other('not-running'),
      // Spotify quitting in the middle of a reading.
      error(-609, 'Connection is invalid.'),
      other('not-running'),
      other('connecting'),
      sample('stopped', null),
      other('not-running'),
    ]);
    expect(out).toEqual([
      'Spotify is not running. Open it: this waits for it.',
      'Connected to Spotify.',
      'Spotify is not running. Open it: this waits for it.',
    ]);
  });

  it('says where to allow "control Spotify", once while it is refused', () => {
    const capture = newCapture();
    const refused = error(-1743, 'Not authorized to send Apple events to Spotify.');
    const out = feed(capture, [
      other('connecting'),
      refused,
      other('connecting'),
      refused,
      other('connecting'),
      sample('playing', SONG_A, metadata()),
    ]);
    expect(out).toEqual([
      'macOS has not allowed Terminal to control Spotify, so Spotify cannot be read.',
      'To allow it: System Settings > Privacy & Security > Automation, then turn on Spotify under Terminal. This tries again every few seconds.',
      'Connected to Spotify.',
      '1. Test Artist - Test Song (feat. Guest) - Remastered 2011 · Test Album · 3:35',
    ]);
  });

  it('reports other errors once per spell, and the reconnection after them', () => {
    const capture = newCapture();
    const out = feed(capture, [
      sample('playing', SONG_A, metadata()),
      error(-1712, 'AppleEvent timed out.'),
      error(-1712, 'AppleEvent timed out.'),
      JSON.stringify({ type: 'error', number: null, message: 'Something odd.', at: AT }),
      sample('playing', SONG_A),
    ]);
    expect(out.slice(2)).toEqual([
      'Spotify did not answer (error -1712: AppleEvent timed out.). Still trying.',
      'Spotify did not answer (Something odd.). Still trying.',
      'Connected to Spotify again.',
    ]);
  });

  it('reports a line the helper should not print, shortened', () => {
    const capture = newCapture();
    expect(feed(capture, ['osascript: something went wrong'])).toEqual([
      'Ignored a line the helper should not print: osascript: something went wrong',
    ]);
    const [long] = feed(capture, ['x'.repeat(500)]);
    expect(long).toHaveLength('Ignored a line the helper should not print: '.length + 123);
  });
});

describe('automationAppName', () => {
  it('names the app by its bundle id first', () => {
    // A terminal built on Ghostty says `ghostty` in TERM_PROGRAM; its bundle id is its own.
    expect(
      automationAppName({ __CFBundleIdentifier: 'com.cmuxterm.app', TERM_PROGRAM: 'ghostty' }),
    ).toBe('cmux');
    expect(automationAppName({ __CFBundleIdentifier: 'com.apple.Terminal' })).toBe('Terminal');
    expect(automationAppName({ __CFBundleIdentifier: 'com.example.shell' })).toBe(
      'the app you are running this from (bundle id com.example.shell)',
    );
  });

  it('falls back on TERM_PROGRAM, then on a description', () => {
    expect(automationAppName({ TERM_PROGRAM: 'iTerm.app' })).toBe('iTerm');
    expect(automationAppName({ TERM_PROGRAM: 'tmux' })).toBe(
      'the terminal app you are running this from',
    );
    expect(automationAppName({})).toBe('the terminal app you are running this from');
  });
});

describe('describing songs', () => {
  it('formats lengths the way players do', () => {
    expect(formatLength(0)).toBe('0:00');
    expect(formatLength(201.733)).toBe('3:21');
    expect(formatLength(59.999)).toBe('0:59');
    expect(formatLength(3_723)).toBe('1:02:03');
  });

  it('leaves out an album there is none of', () => {
    expect(
      describeTrack({
        uri: SONG_A,
        kind: 'track',
        name: 'Işığı Söndür',
        artist: 'İpek Örnek',
        album: '',
        albumArtist: '',
        durationSeconds: 201.733,
      }),
    ).toBe('İpek Örnek - Işığı Söndür · 3:21');
  });
});
