import { describe, expect, it } from 'vitest';
import {
  MAX_LINE_LENGTH,
  HELPER_CONFIG,
  MAX_POSITION_READ_MS,
  NO_TRACK_CONFIRM_MS,
  POSITION_MARGIN_SECONDS,
  classifyTrackId,
  durationSeconds,
  lineSplitter,
  parseHelperMessage,
  sampleDecoder,
  unavailableReasonFor,
  type HelperMessage,
  type SampleMessage,
} from './helper-protocol';

// Invented ids and names: nothing here comes from a real library.
const TRACK_ID = 'spotify:track:0000000000000000000001';
const OTHER_TRACK_ID = 'spotify:track:0000000000000000000002';
const LOCAL_ID = 'spotify:local:Test+Artist:Test+Album:Test+Song:215';
const AD_ID = 'spotify:ad:00000000000000000000000000000abc';
const EPISODE_ID = 'spotify:episode:0000000000000000000003';
const ARTWORK = 'https://i.scdn.co/image/0000000000000000000000000000000000000001';

const METADATA = {
  name: 'Test Song',
  artist: 'Test Artist',
  album: 'Test Album',
  albumArtist: 'Test Album Artist',
  duration: 215_000,
  artworkUrl: ARTWORK,
};

/** A sample line as the helper prints it, run through the parser like the real thing. */
function sampleLine(fields: Record<string, unknown> = {}): SampleMessage {
  const message = parseHelperMessage(
    JSON.stringify({
      type: 'sample',
      state: 'playing',
      id: TRACK_ID,
      position: 12.5,
      t0: 1_000_000,
      t1: 1_000_008,
      at: 1_000_008,
      ...fields,
    }),
  );
  if (message?.type !== 'sample') throw new Error('not a sample line');
  return message;
}

/** Any other line from the helper, run through the parser. */
function otherLine(type: 'hello' | 'connecting' | 'not-running' | 'error'): HelperMessage {
  const message = parseHelperMessage(
    JSON.stringify({ type, at: 1_000_000, number: -1712, message: 'AppleEvent timed out.' }),
  );
  if (message === null) throw new Error('not a helper line');
  return message;
}

/**
 * What one decoder makes of a run of lines, in order: 'track', 'idle:<reason>' or
 * 'dropped:<reason>'. Lines that are not samples give nothing.
 */
function decodeLines(...lines: HelperMessage[]): string[] {
  const decode = sampleDecoder();
  return lines.flatMap((line) => {
    const result = decode(line);
    if (result === null) return [];
    if ('dropped' in result) return [`dropped:${result.dropped}`];
    return [result.sample.kind === 'idle' ? `idle:${result.sample.reason}` : result.sample.kind];
  });
}

describe('lineSplitter', () => {
  it('returns complete lines and keeps a partial one until the rest arrives', () => {
    const split = lineSplitter();
    expect(split('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(split(':2}')).toEqual([]);
    expect(split('\n')).toEqual(['{"b":2}']);
  });

  it('copes with a line delivered one character at a time', () => {
    const split = lineSplitter();
    const lines: string[] = [];
    for (const char of '{"type":"hello","at":1}\n') lines.push(...split(char));
    expect(lines).toEqual(['{"type":"hello","at":1}']);
  });

  it('returns several lines from one chunk, without blank lines or carriage returns', () => {
    const split = lineSplitter();
    expect(split('one\r\n\n  \ntwo\nthree\n')).toEqual(['one', 'two', 'three']);
  });

  it('throws away a runaway line and recovers at the next one', () => {
    const split = lineSplitter();
    expect(split('x'.repeat(MAX_LINE_LENGTH + 1))).toEqual([]);
    expect(split('tail of the runaway line\n')).toEqual(['tail of the runaway line']);
    expect(split('good\n')).toEqual(['good']);
    expect(split(`${'y'.repeat(MAX_LINE_LENGTH + 1)}\nafter\n`)).toEqual(['after']);
  });
});

describe('parseHelperMessage', () => {
  it('reads every kind of line the helper prints', () => {
    expect(parseHelperMessage('{"type":"hello","at":5}')).toEqual({ type: 'hello', at: 5 });
    expect(parseHelperMessage('{"type":"connecting","at":5}')).toEqual({
      type: 'connecting',
      at: 5,
    });
    expect(parseHelperMessage('{"type":"not-running","at":5}')).toEqual({
      type: 'not-running',
      at: 5,
    });
    expect(
      parseHelperMessage('{"type":"error","number":-1743,"message":"Not authorized.","at":5}'),
    ).toEqual({ type: 'error', number: -1743, message: 'Not authorized.', at: 5 });
    expect(
      parseHelperMessage(
        JSON.stringify({
          type: 'sample',
          state: 'paused',
          id: TRACK_ID,
          position: 3.25,
          t0: 10,
          t1: 12,
          at: 12,
          track: METADATA,
        }),
      ),
    ).toEqual({
      type: 'sample',
      state: 'paused',
      id: TRACK_ID,
      reading: { position: 3.25, t0: 10, t1: 12 },
      track: METADATA,
      at: 12,
    });
    expect(parseHelperMessage('{"type":"sample","state":"stopped","id":null,"at":7}')).toEqual({
      type: 'sample',
      state: 'stopped',
      id: null,
      reading: null,
      track: null,
      at: 7,
    });
  });

  it('refuses anything else', () => {
    const garbage = [
      '',
      'not json',
      '{"type":"hello","at":5',
      '[]',
      '42',
      '"hello"',
      'null',
      '{"at":5}',
      '{"type":"goodbye","at":5}',
      '{"type":"hello"}',
      '{"type":"hello","at":"5"}',
      '{"type":"sample","state":"buffering","id":null,"at":5}',
      '{"type":"sample","id":null,"at":5}',
      '{"type":"sample","state":"playing","id":42,"at":5}',
      '{"type":"sample","state":"playing","at":5}',
    ];
    for (const line of garbage) expect(parseHelperMessage(line), line).toBeNull();
  });

  it('keeps the metadata it can read and makes the rest null', () => {
    const message = sampleLine({
      track: { name: 'Test Song', artist: 7, album: null, duration: '215000', artworkUrl: false },
    });
    expect(message.track).toEqual({
      name: 'Test Song',
      artist: null,
      album: null,
      albumArtist: null,
      duration: null,
      artworkUrl: null,
    });
    expect(sampleLine({ track: 'not an object' }).track).toBeNull();
  });

  it('has no reading when the position or either clock reading is missing or not a number', () => {
    expect(sampleLine({ position: null }).reading).toBeNull();
    expect(sampleLine({ position: '12.5' }).reading).toBeNull();
    expect(sampleLine({ t0: undefined }).reading).toBeNull();
    expect(sampleLine({ t1: 'later' }).reading).toBeNull();
  });

  it('treats an empty id as no track, and an error without a number as one with none', () => {
    expect(sampleLine({ id: '' }).id).toBeNull();
    expect(parseHelperMessage('{"type":"error","message":"TypeError","at":5}')).toEqual({
      type: 'error',
      number: null,
      message: 'TypeError',
      at: 5,
    });
  });
});

describe('classifyTrackId', () => {
  it('knows catalogue tracks and local files', () => {
    expect(classifyTrackId(TRACK_ID)).toEqual({ kind: 'track' });
    expect(classifyTrackId(LOCAL_ID)).toEqual({ kind: 'local' });
    expect(classifyTrackId('Spotify:Track:0000000000000000000001')).toEqual({ kind: 'track' });
  });

  it('gives ads and podcast episodes no video', () => {
    expect(classifyTrackId(AD_ID)).toEqual({ idle: 'ad' });
    expect(classifyTrackId(EPISODE_ID)).toEqual({ idle: 'episode' });
  });

  it('treats only a missing or empty id as having no track', () => {
    expect(classifyTrackId(null)).toEqual({ idle: 'no-track' });
    expect(classifyTrackId('')).toEqual({ idle: 'no-track' });
  });

  it('reports any other id it does not know as unsupported, not as no track', () => {
    const unknown = [
      'spotify:chapter:0000000000000000000004',
      'spotify:show:0000000000000000000005',
      'spotify:track',
      'spotify:',
      'other:track:0000000000000000000001',
      'not an id',
      ' ',
    ];
    for (const id of unknown) expect(classifyTrackId(id), id).toEqual({ idle: 'unsupported' });
  });
});

describe('durationSeconds', () => {
  it('converts the milliseconds Spotify reports into seconds', () => {
    expect(durationSeconds(215_000)).toBe(215);
    expect(durationSeconds(82_508)).toBe(82.508);
    expect(durationSeconds(1000)).toBe(1);
    expect(durationSeconds(24 * 60 * 60 * 1000)).toBe(86_400);
  });

  it('refuses a duration that makes sense only in another unit', () => {
    // 215 is a 3:35 song in seconds, as the dictionary promises; read as milliseconds it is
    // a fifth of a second. Refused rather than guessed at.
    expect(durationSeconds(215)).toBeNull();
    expect(durationSeconds(999)).toBeNull();
    // More than a day: microseconds, perhaps.
    expect(durationSeconds(215_000_000)).toBeNull();
  });

  it('refuses a missing, zero, negative or non-finite duration', () => {
    for (const raw of [null, 0, -215_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(durationSeconds(raw), String(raw)).toBeNull();
    }
  });
});

describe('unavailableReasonFor', () => {
  it('knows a refused permission', () => {
    expect(unavailableReasonFor(-1743)).toBe('not-authorized');
    expect(unavailableReasonFor(-1744)).toBe('not-authorized');
  });

  it('knows the errors of a Spotify that is quitting or not yet up', () => {
    expect(unavailableReasonFor(-600)).toBe('not-running');
    expect(unavailableReasonFor(-609)).toBe('not-running');
    expect(unavailableReasonFor(-2700)).toBe('not-running');
  });

  it('explains nothing else', () => {
    for (const number of [-1712, -1728, -10000, 0, null]) {
      expect(unavailableReasonFor(number), String(number)).toBeNull();
    }
  });
});

describe('sampleDecoder', () => {
  it('turns a reading of a playing track into a track sample dated at the middle of the read', () => {
    const decode = sampleDecoder();
    expect(decode(sampleLine({ track: METADATA }))).toEqual({
      sample: {
        kind: 'track',
        track: {
          uri: TRACK_ID,
          kind: 'track',
          name: 'Test Song',
          artist: 'Test Artist',
          album: 'Test Album',
          albumArtist: 'Test Album Artist',
          durationSeconds: 215,
          artworkUrl: ARTWORK,
        },
        state: 'playing',
        position: 12.5,
        at: 1_000_004,
      },
    });
  });

  it('remembers the metadata for readings that do not repeat it', () => {
    const decode = sampleDecoder();
    decode(sampleLine({ track: METADATA }));
    const next = decode(sampleLine({ position: 12.75, t0: 1_000_250, t1: 1_000_256 }));
    expect(next).toMatchObject({
      sample: { kind: 'track', position: 12.75, at: 1_000_253, track: { name: 'Test Song' } },
    });
  });

  it('takes newer metadata for the same track when it comes', () => {
    const decode = sampleDecoder();
    decode(sampleLine({ track: { ...METADATA, artworkUrl: null } }));
    expect(decode(sampleLine({ track: METADATA }))).toMatchObject({
      sample: { track: { artworkUrl: ARTWORK } },
    });
  });

  it('passes the paused and stopped states on', () => {
    const decode = sampleDecoder();
    expect(decode(sampleLine({ state: 'paused', track: METADATA }))).toMatchObject({
      sample: { kind: 'track', state: 'paused' },
    });
    expect(decode(sampleLine({ state: 'stopped', position: 0 }))).toMatchObject({
      sample: { kind: 'track', state: 'stopped', position: 0 },
    });
  });

  it('marks a local file, and fills what it lacks with empty values', () => {
    const decode = sampleDecoder();
    const result = decode(
      sampleLine({
        id: LOCAL_ID,
        track: { name: 'Test Song', artist: 'Test Artist', duration: 215_000 },
      }),
    );
    expect(result).toEqual({
      sample: {
        kind: 'track',
        track: {
          uri: LOCAL_ID,
          kind: 'local',
          name: 'Test Song',
          artist: 'Test Artist',
          album: '',
          albumArtist: '',
          durationSeconds: 215,
          artworkUrl: null,
        },
        state: 'playing',
        position: 12.5,
        at: 1_000_004,
      },
    });
  });

  it('drops readings of a track whose metadata has not arrived', () => {
    const decode = sampleDecoder();
    expect(decode(sampleLine())).toEqual({ dropped: 'no-metadata' });
    decode(sampleLine({ track: METADATA }));
    expect(decode(sampleLine({ id: OTHER_TRACK_ID }))).toEqual({ dropped: 'no-metadata' });
  });

  it('keeps the metadata that came with a reading it had to drop', () => {
    const decode = sampleDecoder();
    expect(decode(sampleLine({ track: METADATA, t1: 1_000_000 + 400 }))).toEqual({
      dropped: 'slow-read',
    });
    expect(decode(sampleLine())).toMatchObject({ sample: { kind: 'track' } });
  });

  describe('ads', () => {
    it('reports an ad as idle, playing or paused, without needing metadata', () => {
      const decode = sampleDecoder();
      expect(decode(sampleLine({ id: AD_ID, position: 4, at: 2_000 }))).toEqual({
        sample: { kind: 'idle', reason: 'ad', state: 'playing', at: 2_000 },
      });
      expect(decode(sampleLine({ id: AD_ID, state: 'paused', at: 3_000 }))).toEqual({
        sample: { kind: 'idle', reason: 'ad', state: 'paused', at: 3_000 },
      });
    });

    it('ignores metadata sent with an ad, and its position however odd', () => {
      const decode = sampleDecoder();
      const ad = decode(
        sampleLine({ id: AD_ID, position: 9999, track: { name: 'Advert', duration: 30 } }),
      );
      expect(ad).toEqual({
        sample: { kind: 'idle', reason: 'ad', state: 'playing', at: 1_000_008 },
      });
    });

    it('goes back to the track after an ad without needing its metadata again', () => {
      const decode = sampleDecoder();
      decode(sampleLine({ track: METADATA }));
      expect(decode(sampleLine({ id: AD_ID }))).toMatchObject({ sample: { reason: 'ad' } });
      expect(decode(sampleLine({ position: 13 }))).toMatchObject({
        sample: { kind: 'track', position: 13, track: { uri: TRACK_ID } },
      });
    });

    it('needs the next track’s metadata after an ad between two tracks', () => {
      const decode = sampleDecoder();
      decode(sampleLine({ track: METADATA }));
      decode(sampleLine({ id: AD_ID }));
      expect(decode(sampleLine({ id: OTHER_TRACK_ID }))).toEqual({ dropped: 'no-metadata' });
      expect(
        decode(sampleLine({ id: OTHER_TRACK_ID, track: { ...METADATA, name: 'Second Song' } })),
      ).toMatchObject({ sample: { track: { uri: OTHER_TRACK_ID, name: 'Second Song' } } });
    });
  });

  it('reports a podcast episode as idle', () => {
    expect(sampleDecoder()(sampleLine({ id: EPISODE_ID, state: 'paused', at: 5 }))).toEqual({
      sample: { kind: 'idle', reason: 'episode', state: 'paused', at: 5 },
    });
  });

  it('reports no current track as idle, with the player state, once it has lasted', () => {
    const decode = sampleDecoder();
    expect(decode(sampleLine({ id: null, state: 'stopped', at: 6_000 }))).toEqual({
      dropped: 'unconfirmed',
    });
    expect(decode(sampleLine({ id: null, state: 'stopped', at: 7_000 }))).toEqual({
      sample: { kind: 'idle', reason: 'no-track', state: 'stopped', at: 7_000 },
    });
  });

  describe('no track', () => {
    // Spotify says "stopped, no track" for a moment while it quits and while it starts
    // (measured live in M1: 124 to 280 ms). No track is reported only once a run of such
    // readings has lasted NO_TRACK_CONFIRM_MS. Times are ms after T, as the helper would date them.
    const T = 1_000_000;
    const noTrack = (after: number): SampleMessage =>
      sampleLine({ id: null, state: 'stopped', at: T + after });
    const song = (fields: Record<string, unknown> = {}): SampleMessage => sampleLine(fields);
    const firstSong = (): SampleMessage => song({ track: METADATA });

    it('reports nothing for the no-track reading of a quitting Spotify', () => {
      expect(decodeLines(firstSong(), song(), noTrack(0), otherLine('not-running'))).toEqual([
        'track',
        'track',
        'dropped:unconfirmed',
      ]);
    });

    it('reports nothing for a starting Spotify, even when a notification asks again at once', () => {
      // Measured: Spotify posts its "Stopped" notification as it starts, and the reading that
      // pollNow() asks for comes a few ms after the first. The track came 236 ms later.
      expect(
        decodeLines(
          otherLine('not-running'),
          otherLine('connecting'),
          noTrack(0),
          noTrack(5),
          song({ track: METADATA, at: T + 236 }),
        ),
      ).toEqual(['dropped:unconfirmed', 'dropped:unconfirmed', 'track']);
    });

    it('does not let a quit and a relaunch confirm each other’s no-track readings', () => {
      expect(
        decodeLines(
          firstSong(),
          noTrack(0),
          otherLine('not-running'),
          otherLine('connecting'),
          noTrack(2000),
          noTrack(2005),
          firstSong(),
        ),
      ).toEqual([
        'track',
        'dropped:unconfirmed',
        'dropped:unconfirmed',
        'dropped:unconfirmed',
        'track',
      ]);
    });

    it('reports a genuine no track at the next ordinary reading, and for as long as it lasts', () => {
      expect(decodeLines(noTrack(0), noTrack(5), noTrack(1000), noTrack(2000))).toEqual([
        'dropped:unconfirmed',
        'dropped:unconfirmed',
        'idle:no-track',
        'idle:no-track',
      ]);
    });

    it('confirms from NO_TRACK_CONFIRM_MS after the first reading of the run, not before', () => {
      expect(
        decodeLines(noTrack(0), noTrack(NO_TRACK_CONFIRM_MS - 1), noTrack(NO_TRACK_CONFIRM_MS)),
      ).toEqual(['dropped:unconfirmed', 'dropped:unconfirmed', 'idle:no-track']);
      // Well below the helper's idle pace, so its next ordinary reading can confirm.
      expect(NO_TRACK_CONFIRM_MS).toBeLessThanOrEqual(HELPER_CONFIG.idleMs - 200);
    });

    it('is not confirmed by a reading dated at or before the first', () => {
      expect(
        decodeLines(noTrack(0), noTrack(0), noTrack(-5000), noTrack(NO_TRACK_CONFIRM_MS)),
      ).toEqual([
        'dropped:unconfirmed',
        'dropped:unconfirmed',
        'dropped:unconfirmed',
        'idle:no-track',
      ]);
    });

    it('drops a no-track reading between two readings of a song', () => {
      expect(decodeLines(firstSong(), noTrack(0), song())).toEqual([
        'track',
        'dropped:unconfirmed',
        'track',
      ]);
    });

    it('starts the time over after any other line, or any other reading', () => {
      for (const between of [
        otherLine('error'),
        otherLine('connecting'),
        otherLine('hello'),
        otherLine('not-running'),
        sampleLine({ id: AD_ID }),
        sampleLine({ position: 9999 }),
      ]) {
        const decoded = decodeLines(
          firstSong(),
          noTrack(0),
          between,
          noTrack(1000),
          noTrack(1000 + NO_TRACK_CONFIRM_MS - 1),
          noTrack(1000 + NO_TRACK_CONFIRM_MS),
        );
        expect(decoded.slice(-3), JSON.stringify(between)).toEqual([
          'dropped:unconfirmed',
          'dropped:unconfirmed',
          'idle:no-track',
        ]);
      }
    });

    it('still reports ads, episodes and ids it does not know at once', () => {
      expect(
        decodeLines(
          noTrack(0),
          sampleLine({ id: AD_ID }),
          noTrack(1000),
          sampleLine({ id: EPISODE_ID }),
          noTrack(2000),
          noTrack(3000),
          sampleLine({ id: 'spotify:chapter:0000000000000000000004' }),
        ),
      ).toEqual([
        'dropped:unconfirmed',
        'idle:ad',
        'dropped:unconfirmed',
        'idle:episode',
        'dropped:unconfirmed',
        'idle:no-track',
        'idle:unsupported',
      ]);
    });

    it('has nothing to say about lines that are not readings', () => {
      const decode = sampleDecoder();
      for (const type of ['hello', 'connecting', 'not-running', 'error'] as const) {
        expect(decode(otherLine(type))).toBeNull();
      }
    });
  });

  it('reports an id it does not know as unsupported, without needing metadata', () => {
    const decode = sampleDecoder();
    expect(decode(sampleLine({ id: 'spotify:chapter:0000000000000000000004', at: 7 }))).toEqual({
      sample: { kind: 'idle', reason: 'unsupported', state: 'playing', at: 7 },
    });
  });

  describe('a duration it cannot believe', () => {
    it('reports the track as unsupported, with a note of what Spotify gave', () => {
      expect(sampleDecoder()(sampleLine({ track: { ...METADATA, duration: null } }))).toEqual({
        sample: { kind: 'idle', reason: 'unsupported', state: 'playing', at: 1_000_008 },
        note: { reason: 'bad-duration', id: TRACK_ID, duration: null },
      });
      // As if Spotify started reporting seconds, as its dictionary says.
      expect(
        sampleDecoder()(sampleLine({ state: 'paused', track: { ...METADATA, duration: 215 } })),
      ).toEqual({
        sample: { kind: 'idle', reason: 'unsupported', state: 'paused', at: 1_000_008 },
        note: { reason: 'bad-duration', id: TRACK_ID, duration: 215 },
      });
    });

    it('says so for every reading of the track, whatever its position', () => {
      const decode = sampleDecoder();
      decode(sampleLine({ track: { ...METADATA, duration: 215 } }));
      for (const position of [13, null, -1, 99_999]) {
        expect(decode(sampleLine({ position, at: 2_000 })), String(position)).toEqual({
          sample: { kind: 'idle', reason: 'unsupported', state: 'playing', at: 2_000 },
          note: { reason: 'bad-duration', id: TRACK_ID, duration: 215 },
        });
      }
    });

    it('follows the track once newer metadata gives a duration it can believe', () => {
      const decode = sampleDecoder();
      decode(sampleLine({ track: { ...METADATA, duration: null } }));
      const result = decode(sampleLine({ track: METADATA }));
      expect(result).toMatchObject({ sample: { kind: 'track', position: 12.5 } });
      expect(result).not.toHaveProperty('note');
    });

    it('does not hold it against the next track', () => {
      const decode = sampleDecoder();
      decode(sampleLine({ track: { ...METADATA, duration: null } }));
      expect(decode(sampleLine({ id: OTHER_TRACK_ID, track: METADATA }))).toMatchObject({
        sample: { kind: 'track', track: { uri: OTHER_TRACK_ID } },
      });
      expect(decode(sampleLine({ id: OTHER_TRACK_ID }))).not.toHaveProperty('note');
    });
  });

  it('notes nothing about any other sample', () => {
    const decode = sampleDecoder();
    for (const fields of [
      { track: METADATA },
      {},
      { id: AD_ID },
      { id: EPISODE_ID },
      { id: null },
      { id: 'spotify:chapter:0000000000000000000004' },
    ]) {
      // No track is reported only once it has lasted: start the run earlier.
      if ('id' in fields && fields.id === null) {
        decode(sampleLine({ ...fields, at: 1_000_008 - NO_TRACK_CONFIRM_MS }));
      }
      const result = decode(sampleLine(fields));
      expect(result, JSON.stringify(fields)).toHaveProperty('sample');
      expect(result, JSON.stringify(fields)).not.toHaveProperty('note');
    }
  });

  it('drops a position too far past the end of the track', () => {
    const decode = sampleDecoder();
    decode(sampleLine({ track: METADATA }));
    expect(decode(sampleLine({ position: 215 }))).toMatchObject({ sample: { position: 215 } });
    expect(decode(sampleLine({ position: 215 + POSITION_MARGIN_SECONDS }))).toMatchObject({
      sample: { kind: 'track' },
    });
    expect(decode(sampleLine({ position: 215 + POSITION_MARGIN_SECONDS + 0.01 }))).toEqual({
      dropped: 'position-past-end',
    });
    // A position in milliseconds, which Spotify has been known to report.
    expect(decode(sampleLine({ position: 12_500 }))).toEqual({ dropped: 'position-past-end' });
  });

  it('drops a missing or negative position, and a clock that ran backwards', () => {
    const decode = sampleDecoder();
    decode(sampleLine({ track: METADATA }));
    expect(decode(sampleLine({ position: null }))).toEqual({ dropped: 'bad-position' });
    expect(decode(sampleLine({ position: -0.5 }))).toEqual({ dropped: 'bad-position' });
    expect(decode(sampleLine({ t0: 1_000_010, t1: 1_000_000 }))).toEqual({
      dropped: 'bad-position',
    });
  });

  it('drops a position whose read took too long to say when it was true', () => {
    const decode = sampleDecoder();
    decode(sampleLine({ track: METADATA }));
    expect(decode(sampleLine({ t1: 1_000_000 + MAX_POSITION_READ_MS }))).toMatchObject({
      sample: { kind: 'track' },
    });
    expect(decode(sampleLine({ t1: 1_000_000 + MAX_POSITION_READ_MS + 1 }))).toEqual({
      dropped: 'slow-read',
    });
  });

  it('passes on only https artwork URLs', () => {
    const artworkOf = (artworkUrl: unknown): unknown => {
      const result = sampleDecoder()(sampleLine({ track: { ...METADATA, artworkUrl } }));
      return 'sample' in result && result.sample.kind === 'track'
        ? result.sample.track.artworkUrl
        : 'dropped';
    };
    expect(artworkOf(ARTWORK)).toBe(ARTWORK);
    expect(artworkOf('http://i.scdn.co/image/1')).toBeNull();
    expect(artworkOf('file:///etc/passwd')).toBeNull();
    expect(artworkOf('javascript:alert(1)')).toBeNull();
    expect(artworkOf('not a url')).toBeNull();
    expect(artworkOf('')).toBeNull();
  });
});
