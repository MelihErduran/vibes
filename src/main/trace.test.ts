import { describe, expect, it } from 'vitest';
import type { NowPlayingSnapshot, TrackInfo } from '@shared/now-playing';
import type { SyncReport } from '@shared/sync';
import { createHelperRunner, type HelperChild } from './now-playing/macos/helper-runner';
import type { ClockEvent } from './now-playing/song-clock';
import type { NowPlayingSample } from './now-playing/source';
import {
  MAX_MESSAGE_LENGTH,
  NO_TRACE,
  clockFields,
  createTracer,
  notificationFields,
  playerFields,
  pushFields,
  redactMessage,
  resolverFields,
  sampleFields,
  syncFields,
  traceLevelOf,
  traceLine,
  trackOrdinals,
  tracerFromEnvironment,
  MAX_RESOLVER_CODE_LENGTH,
  type TraceLevel,
} from './trace';

const T0 = Date.UTC(2026, 11, 13, 20);

/** Every string in it is one that must never reach the trace. */
const SECRET: TrackInfo = {
  uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
  kind: 'track',
  name: 'Never Gonna Trace You Up',
  artist: 'Privacy Artist',
  album: 'Secret Album',
  albumArtist: 'Secret Album Artist',
  durationSeconds: 213.5,
  artworkUrl: 'https://i.scdn.co/image/ab67616d0000b273secret',
};
const OTHER: TrackInfo = {
  ...SECRET,
  uri: 'spotify:local:Local+Artist:Local+Album:Local+Song:180',
  kind: 'local',
  name: 'Local Song',
  artist: 'Local Artist',
  album: 'Local Album',
  albumArtist: 'Local Artist',
  durationSeconds: 180,
  artworkUrl: null,
};
const SECRET_STRINGS = [
  SECRET.uri,
  SECRET.name,
  SECRET.artist,
  SECRET.album,
  SECRET.albumArtist,
  'ab67616d0000b273secret',
  '4uLU6hMCjMI75M1A2tKUQC',
  OTHER.uri,
  'Local Song',
  'Local Artist',
  'Local Album',
];

/** Gives each URI the number in this table, so the formatters can be tested on their own. */
const FIXED: (uri: string) => number = (uri) => (uri === SECRET.uri ? 1 : 2);

describe('traceLevelOf', () => {
  it('turns tracing on for 1 and 2 only', () => {
    expect(traceLevelOf('1')).toBe(1);
    expect(traceLevelOf('2')).toBe(2);
    for (const value of [undefined, '', '0', '3', 'true', ' 1'])
      expect(traceLevelOf(value)).toBe(0);
  });
});

describe('trackOrdinals', () => {
  it('numbers URIs in the order first seen, and keeps a number when a URI comes back', () => {
    const ordinal = trackOrdinals();
    expect(ordinal('spotify:track:a')).toBe(1);
    expect(ordinal('spotify:track:b')).toBe(2);
    expect(ordinal('spotify:track:a')).toBe(1);
    expect(ordinal('spotify:local:c')).toBe(3);
    expect(trackOrdinals()('spotify:track:b')).toBe(1);
  });
});

describe('traceLine', () => {
  it('writes one JSON line that starts with the kind and the time', () => {
    const line = traceLine('window', T0, { shown: true });
    expect(line).toBe(`{"trace":"window","t":${T0},"shown":true}\n`);
    expect(line.indexOf('\n')).toBe(line.length - 1);
  });
});

describe('clockFields', () => {
  it('gives each event its payload', () => {
    const cases: [ClockEvent, object][] = [
      [
        { type: 'found', at: T0 },
        { event: 'found', at: T0 },
      ],
      [
        { type: 'lost', at: T0, reason: 'not-running' },
        { event: 'lost', at: T0, reason: 'not-running' },
      ],
      [
        { type: 'play', at: T0, position: 1.5 },
        { event: 'play', at: T0, position: 1.5 },
      ],
      [
        { type: 'pause', at: T0, position: 2.5 },
        { event: 'pause', at: T0, position: 2.5 },
      ],
      [
        { type: 'seek', at: T0, from: 10, to: 60 },
        { event: 'seek', at: T0, from: 10, to: 60 },
      ],
    ];
    for (const [event, fields] of cases) expect(clockFields(event, FIXED)).toEqual(fields);
  });

  it('gives a track change as numbers, kind and duration', () => {
    expect(
      clockFields({ type: 'track', at: T0, track: OTHER, previousUri: SECRET.uri }, FIXED),
    ).toEqual({
      event: 'track',
      at: T0,
      track: 2,
      previous: 1,
      kind: 'local',
      durationSeconds: 180,
    });
    expect(clockFields({ type: 'track', at: T0, track: null, previousUri: null }, FIXED)).toEqual({
      event: 'track',
      at: T0,
      track: null,
      previous: null,
      kind: null,
      durationSeconds: null,
    });
  });
});

describe('pushFields', () => {
  it('gives the status and reason of a snapshot with no track', () => {
    const snapshot: NowPlayingSnapshot = {
      playback: { status: 'unavailable', reason: 'source-failed' },
      lastEvent: { type: 'lost', at: T0 },
    };
    expect(pushFields(snapshot, FIXED)).toEqual({
      status: 'unavailable',
      reason: 'source-failed',
      lastEvent: { type: 'lost', at: T0 },
    });
    expect(
      pushFields({ playback: { status: 'idle', reason: 'ad' }, lastEvent: null }, FIXED),
    ).toEqual({ status: 'idle', reason: 'ad', lastEvent: null });
  });

  it('gives a track as its number, with the anchor', () => {
    const snapshot: NowPlayingSnapshot = {
      playback: {
        status: 'track',
        track: SECRET,
        anchor: { position: 12.25, at: T0, playing: true },
      },
      lastEvent: { type: 'seek', at: T0 },
    };
    expect(pushFields(snapshot, FIXED)).toEqual({
      status: 'track',
      track: 1,
      anchor: { position: 12.25, at: T0, playing: true },
      lastEvent: { type: 'seek', at: T0 },
    });
  });
});

describe('sampleFields', () => {
  it('gives each kind of reading what applies to it', () => {
    expect(sampleFields({ kind: 'unavailable', reason: 'not-authorized', at: T0 }, FIXED)).toEqual({
      kind: 'unavailable',
      reason: 'not-authorized',
      at: T0,
    });
    expect(
      sampleFields({ kind: 'idle', reason: 'episode', state: 'playing', at: T0 }, FIXED),
    ).toEqual({ kind: 'idle', reason: 'episode', state: 'playing', at: T0 });
    expect(
      sampleFields(
        { kind: 'track', track: SECRET, state: 'paused', position: 33.3, at: T0 },
        FIXED,
      ),
    ).toEqual({ kind: 'track', state: 'paused', position: 33.3, at: T0, track: 1 });
  });
});

describe('notificationFields', () => {
  it('gives the state, the position and the track as its number', () => {
    expect(
      notificationFields({ state: 'Playing', position: 4.5, trackId: SECRET.uri }, FIXED),
    ).toEqual({ state: 'Playing', position: 4.5, track: 1 });
    expect(notificationFields({ state: null, position: null, trackId: null }, FIXED)).toEqual({
      state: null,
      position: null,
      track: null,
    });
  });
});

describe('redactMessage', () => {
  const redact = (message: string, secrets: string[] = []): string =>
    redactMessage(message, FIXED, secrets);

  it('leaves an ordinary message alone', () => {
    for (const message of [
      'now-playing: the helper exited (exit code 1)',
      'now-playing: the helper printed nothing for 20 s',
      'now-playing: dropped a reading: slow-read',
      'now-playing: Spotify answered error -1743: Not authorized to send Apple events to Spotify.',
      'now-playing: helper: Spotify: something went wrong',
    ]) {
      expect(redact(message)).toBe(message);
    }
  });

  it('keeps only the words and the length of an unreadable helper line', () => {
    const line = '{"type":"sample","id":"spotify:track:x","track":{"name":"Unseen Song by Nobody';
    const redacted = redact(`now-playing: unreadable line from the helper: ${line}`);
    expect(redacted).toBe(
      `now-playing: unreadable line from the helper: <${line.length} characters left out>`,
    );
    expect(redact('now-playing: unreadable line from the helper: Unseen Song')).toBe(
      'now-playing: unreadable line from the helper: <11 characters left out>',
    );
  });

  it('gives a Spotify URI as its scheme and its number in the trace', () => {
    expect(
      redact(
        `now-playing: reported ${SECRET.uri} as unsupported (bad-duration): Spotify gave its duration as 215`,
      ),
    ).toBe(
      'now-playing: reported spotify:track:#1 as unsupported (bad-duration): Spotify gave its duration as 215',
    );
    expect(redact(`was ${OTHER.uri}, then (${SECRET.uri}).`)).toBe(
      'was spotify:local:#2, then (spotify:track:#1).',
    );
    expect(redact('SPOTIFY:TRACK:abc')).toBe('spotify:TRACK:#2');
  });

  it('gives anything else after "spotify:" as redacted', () => {
    // A colon at the end is the sentence's, as any punctuation there would be.
    expect(redact('id spotify:abc123 and spotify:track: and spotify:t:x:y')).toBe(
      'id spotify:<redacted> and spotify:<redacted>: and spotify:t:#2',
    );
    expect(redact('id spotify:%E2%9C%93:abc')).toBe('id spotify:<redacted>');
  });

  it('numbers a URI in a message like every other line of the same run', () => {
    const ordinal = trackOrdinals();
    expect(ordinal(OTHER.uri)).toBe(1);
    expect(redactMessage(`a ${SECRET.uri} b ${OTHER.uri}`, ordinal, [])).toBe(
      'a spotify:track:#2 b spotify:local:#1',
    );
    expect(ordinal(SECRET.uri)).toBe(2);
  });

  it('takes out every private string it has been given', () => {
    expect(redact(`helper: cannot read Never Gonna Trace You Up`, [SECRET.name])).toBe(
      'helper: cannot read …',
    );
  });

  it('takes out the longest string first, so no part of one is left behind', () => {
    expect(redact('by Secret Album Artist', ['Secret Album', 'Secret Album Artist'])).toBe('by …');
  });

  it('cuts JSON, quotes and web addresses', () => {
    expect(redact('helper: got {"name":"Unseen Song"} back')).toBe('helper: got {…}');
    expect(redact('helper: Can’t get “Unseen Song”.')).toBe('helper: Can’t get “…”.');
    expect(redact('helper: bad "Unseen Song')).toBe('helper: bad "…"');
    expect(redact('helper: art https://i.scdn.co/image/abc failed')).toBe(
      'helper: art <url> failed',
    );
  });

  it('caps the length', () => {
    expect(redact('x'.repeat(5_000))).toHaveLength(MAX_MESSAGE_LENGTH);
  });
});

/** A tracer writing into an array, at a fixed clock. */
function recorder(level: TraceLevel) {
  const lines: string[] = [];
  let now = T0;
  const tracer = createTracer({
    level,
    write: (line) => lines.push(line),
    now: () => (now += 1),
  });
  return { tracer, lines, parsed: () => lines.map((line) => JSON.parse(line) as object) };
}

/** Everything a run could trace, with both secret tracks in it. */
function traceEverything(tracer: ReturnType<typeof createTracer>): void {
  const reading: NowPlayingSample = {
    kind: 'track',
    track: SECRET,
    state: 'playing',
    position: 1,
    at: T0,
  };
  tracer.app('ready', { packaged: false, pid: 123 });
  tracer.window(true);
  tracer.sample(reading);
  tracer.clock({ type: 'found', at: T0 });
  tracer.clock({ type: 'track', at: T0, track: SECRET, previousUri: null });
  tracer.push({
    playback: { status: 'track', track: SECRET, anchor: { position: 1, at: T0, playing: true } },
    lastEvent: { type: 'track', at: T0 },
  });
  tracer.notification({ state: 'Playing', position: 0, trackId: OTHER.uri });
  tracer.sample({ ...reading, track: OTHER, position: 0, at: T0 + 250 });
  tracer.clock({ type: 'track', at: T0 + 250, track: OTHER, previousUri: SECRET.uri });
  tracer.source(`now-playing: helper: ${SECRET.name} by ${SECRET.artist} on ${SECRET.album}`);
  tracer.source(`now-playing: helper: ${OTHER.name} (${OTHER.artist}, ${OTHER.album})`);
  tracer.source(`now-playing: unreadable line from the helper: ${JSON.stringify(SECRET)}`);
  tracer.source(`now-playing: artwork ${SECRET.artworkUrl ?? ''} and ${SECRET.uri}`);
  tracer.source(`now-playing: reported ${OTHER.uri} as unsupported (bad-duration): no duration`);
  tracer.window(false);
  tracer.app('quit', { packaged: false, pid: 123 });
}

describe('createTracer', () => {
  it('writes nothing at all when tracing is off', () => {
    const { tracer, lines } = recorder(0);
    traceEverything(tracer);
    expect(lines).toEqual([]);
    expect(tracer).toBe(NO_TRACE);
  });

  it('writes every kind of line but readings at level 1', () => {
    const { tracer, parsed } = recorder(1);
    traceEverything(tracer);
    expect(parsed()).toEqual([
      { trace: 'app', t: T0 + 1, event: 'ready', packaged: false, pid: 123 },
      { trace: 'window', t: T0 + 2, shown: true },
      { trace: 'clock', t: T0 + 3, event: 'found', at: T0 },
      {
        trace: 'clock',
        t: T0 + 4,
        event: 'track',
        at: T0,
        track: 1,
        previous: null,
        kind: 'track',
        durationSeconds: 213.5,
      },
      {
        trace: 'push',
        t: T0 + 5,
        status: 'track',
        track: 1,
        anchor: { position: 1, at: T0, playing: true },
        lastEvent: { type: 'track', at: T0 },
      },
      { trace: 'notification', t: T0 + 6, state: 'Playing', position: 0, track: 2 },
      {
        trace: 'clock',
        t: T0 + 7,
        event: 'track',
        at: T0 + 250,
        track: 2,
        previous: 1,
        kind: 'local',
        durationSeconds: 180,
      },
      { trace: 'source', t: T0 + 8, message: 'now-playing: helper: … by … on …' },
      { trace: 'source', t: T0 + 9, message: 'now-playing: helper: … (…, …)' },
      {
        trace: 'source',
        t: T0 + 10,
        message: `now-playing: unreadable line from the helper: <${JSON.stringify(SECRET).length} characters left out>`,
      },
      { trace: 'source', t: T0 + 11, message: 'now-playing: artwork … and spotify:track:#1' },
      {
        trace: 'source',
        t: T0 + 12,
        message:
          'now-playing: reported spotify:local:#2 as unsupported (bad-duration): no duration',
      },
      { trace: 'window', t: T0 + 13, shown: false },
      { trace: 'app', t: T0 + 14, event: 'quit', packaged: false, pid: 123 },
    ]);
  });

  it('adds every reading at level 2, numbered like the rest', () => {
    const { tracer, parsed } = recorder(2);
    traceEverything(tracer);
    const samples = parsed().filter((line) => 'trace' in line && line.trace === 'sample');
    expect(samples).toEqual([
      {
        trace: 'sample',
        t: T0 + 3,
        kind: 'track',
        state: 'playing',
        position: 1,
        at: T0,
        track: 1,
      },
      {
        trace: 'sample',
        t: T0 + 8,
        kind: 'track',
        state: 'playing',
        position: 0,
        at: T0 + 250,
        track: 2,
      },
    ]);
  });

  it.each([1, 2] as const)(
    'never writes a name, artist, album, artwork or URI (level %i)',
    (level) => {
      const { tracer, lines } = recorder(level);
      traceEverything(tracer);
      const text = lines.join('');
      expect(text.length).toBeGreaterThan(0);
      for (const secret of SECRET_STRINGS) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/https?:/);
      // The only Spotify URIs left are numbered ones.
      expect(text.match(/spotify:[^\s"]*/g)).toEqual(['spotify:track:#1', 'spotify:local:#2']);
    },
  );
});

describe('resolverFields', () => {
  it('gives the step, the track as its number, and the details nested', () => {
    expect(
      resolverFields(
        { step: 'search', trackUri: SECRET.uri, detail: { query: 1, hits: 5, complete: true } },
        FIXED,
      ),
    ).toEqual({ step: 'search', track: 1, detail: { query: 1, hits: 5, complete: true } });
    expect(resolverFields({ step: 'new-day', trackUri: null }, FIXED)).toEqual({
      step: 'new-day',
      track: null,
    });
  });

  it('cannot be made to overwrite the kind, the time or the track', () => {
    const line = traceLine(
      'resolver',
      T0,
      resolverFields(
        { step: 'x', trackUri: OTHER.uri, detail: { trace: 'app', t: 1, track: 9 } },
        FIXED,
      ),
    );
    expect(JSON.parse(line)).toEqual({
      trace: 'resolver',
      t: T0,
      step: 'x',
      track: 2,
      detail: { trace: 'app', t: 1, track: 9 },
    });
  });

  it('redacts and shortens strings that should have been short codes, and drops the rest', () => {
    const fields = resolverFields(
      {
        step: 'oops',
        trackUri: SECRET.uri,
        detail: {
          reason: `${SECRET.name} by ${SECRET.artist}`,
          uri: SECRET.uri,
          huge: 'y'.repeat(500),
          count: Number.NaN,
        },
      },
      FIXED,
      [SECRET.name, SECRET.artist],
    );
    expect(fields.detail).toEqual({
      reason: '… by …',
      uri: 'spotify:track:#1',
      huge: 'y'.repeat(MAX_RESOLVER_CODE_LENGTH),
    });
  });
});

describe('the resolver line', () => {
  it('is written at level 1, numbered like the rest of the run, and not at all when off', () => {
    const { tracer, parsed } = recorder(1);
    tracer.clock({ type: 'track', at: T0, track: SECRET, previousUri: null });
    tracer.resolver({ step: 'cache-hit', trackUri: SECRET.uri, detail: { index: 0, count: 2 } });
    tracer.resolver({ step: 'search', trackUri: OTHER.uri, detail: { query: 2, hits: 0 } });
    expect(parsed().slice(1)).toEqual([
      { trace: 'resolver', t: T0 + 2, step: 'cache-hit', track: 1, detail: { index: 0, count: 2 } },
      { trace: 'resolver', t: T0 + 3, step: 'search', track: 2, detail: { query: 2, hits: 0 } },
    ]);

    const off = recorder(0);
    off.tracer.resolver({ step: 'search', trackUri: SECRET.uri });
    expect(off.lines).toEqual([]);
    expect(() => {
      NO_TRACE.resolver({ step: 'search', trackUri: SECRET.uri });
    }).not.toThrow();
  });

  it('never writes a name or a URI, even when given one by mistake', () => {
    const { tracer, lines } = recorder(1);
    tracer.push({
      playback: { status: 'track', track: SECRET, anchor: { position: 1, at: T0, playing: true } },
      lastEvent: { type: 'track', at: T0 },
    });
    tracer.resolver({
      step: 'no-match',
      trackUri: SECRET.uri,
      detail: { reason: SECRET.name, album: SECRET.album, uri: OTHER.uri },
    });
    const text = lines.join('');
    for (const secret of SECRET_STRINGS) expect(text).not.toContain(secret);
  });
});

/** A made-up video id: it must not reach the trace either. */
const VIDEO_ID = 'AAAAAAAAAA1';

const LOCKED: SyncReport = {
  at: T0,
  phase: 'locked',
  driftMs: -12,
  offsetMs: 4_500,
  latencyMs: 200,
  command: null,
};

describe('playerFields', () => {
  it('gives a status as its number, state and times', () => {
    const status = {
      seq: 3,
      state: 'playing' as const,
      videoTime: 12.5,
      duration: 213,
      muted: true,
      sampledAt: T0,
    };
    expect(playerFields({ kind: 'status', status })).toEqual({
      kind: 'status',
      seq: 3,
      state: 'playing',
      videoTime: 12.5,
      duration: 213,
      sampledAt: T0,
    });
  });

  it("gives an error as its code alone, without the page's message", () => {
    expect(
      playerFields({ kind: 'error', code: 150, message: `${VIDEO_ID} is not allowed` }),
    ).toEqual({
      kind: 'error',
      code: 150,
    });
  });
});

describe('syncFields', () => {
  it('gives the phase and the numbers, with no command', () => {
    expect(syncFields(LOCKED)).toEqual({
      at: T0,
      phase: 'locked',
      driftMs: -12,
      offsetMs: 4_500,
      latencyMs: 200,
      command: null,
    });
  });

  it('gives a command as its number, type, reason and time, and nothing else it was given', () => {
    const report = {
      ...LOCKED,
      phase: 'loading' as const,
      driftMs: null,
      command: { seq: 1, type: 'load' as const, reason: 'load' as const, seconds: 10.85 },
    };
    // Fields beyond the contract, as a page could send them, do not come through.
    const padded = {
      ...report,
      videoId: VIDEO_ID,
      command: { ...report.command, videoId: VIDEO_ID },
    };
    expect(syncFields(padded)).toEqual({
      at: T0,
      phase: 'loading',
      driftMs: null,
      offsetMs: 4_500,
      latencyMs: 200,
      command: { seq: 1, type: 'load', reason: 'load', seconds: 10.85 },
    });
  });
});

describe('the player and sync lines', () => {
  it('are written at level 1, and not at all when off', () => {
    const status = {
      seq: 1,
      state: 'buffering' as const,
      videoTime: 10,
      duration: 0,
      muted: true,
      sampledAt: T0,
    };
    const { tracer, parsed, lines } = recorder(1);
    tracer.player({ kind: 'status', status });
    tracer.player({ kind: 'error', code: 153, message: 'missing Referer' });
    tracer.sync(LOCKED);
    expect(parsed()).toEqual([
      { trace: 'player', t: T0 + 1, ...playerFields({ kind: 'status', status }) },
      { trace: 'player', t: T0 + 2, kind: 'error', code: 153 },
      { trace: 'sync', t: T0 + 3, ...syncFields(LOCKED) },
    ]);
    expect(lines.join('')).not.toContain('Referer');

    const off = recorder(0);
    off.tracer.player({ kind: 'status', status });
    off.tracer.sync(LOCKED);
    expect(off.lines).toEqual([]);
    expect(() => {
      NO_TRACE.player({ kind: 'error', code: 2, message: 'x' });
      NO_TRACE.sync(LOCKED);
    }).not.toThrow();
  });
});

/** A helper process that prints what the test tells it to, for a real runner. */
function fakeHelper() {
  let print: (text: string) => void = () => undefined;
  const child: HelperChild = {
    onStdout: (listener) => {
      print = listener;
    },
    onStderr: () => undefined,
    onExit: () => undefined,
    write: () => undefined,
    kill: () => undefined,
  };
  return {
    child,
    print: (text: string): void => {
      print(text);
    },
  };
}

describe('the trace of what the real helper runner logs', () => {
  it('holds neither the URI nor the raw line', () => {
    const { tracer, parsed, lines } = recorder(1);
    const helper = fakeHelper();
    const logged: string[] = [];
    const runner = createHelperRunner({
      spawn: () => helper.child,
      log: (message) => {
        logged.push(message);
        tracer.source(message);
      },
    });
    runner.start(() => undefined);

    // A reading of a song whose duration cannot be believed (215 ms), then a line cut short.
    const at = T0;
    const metadata = {
      name: SECRET.name,
      artist: SECRET.artist,
      album: SECRET.album,
      albumArtist: SECRET.albumArtist,
      duration: 215,
      artworkUrl: SECRET.artworkUrl,
    };
    const reading = { type: 'sample', state: 'playing', id: SECRET.uri, position: 1 };
    const cutShort = `{"type":"sample","track":{"name":"${SECRET.name}","artist":"${SECRET.artist}`;
    helper.print(`${JSON.stringify({ ...reading, t0: at, t1: at, at, track: metadata })}\n`);
    helper.print(`${cutShort}\n`);
    runner.stop();

    // The console keeps the whole message; the trace does not.
    expect(logged.some((message) => message.includes(SECRET.uri))).toBe(true);
    expect(logged.some((message) => message.includes(SECRET.name))).toBe(true);
    expect(parsed()).toEqual([
      {
        trace: 'source',
        t: T0 + 1,
        message:
          'now-playing: reported spotify:track:#1 as unsupported (bad-duration): Spotify gave its duration as 215',
      },
      {
        trace: 'source',
        t: T0 + 2,
        message: `now-playing: unreadable line from the helper: <${cutShort.length} characters left out>`,
      },
    ]);
    const text = lines.join('');
    for (const secret of [...SECRET_STRINGS, cutShort]) expect(text).not.toContain(secret);
  });
});

describe('tracerFromEnvironment', () => {
  it('is off unless VIBES_TRACE asks for it', () => {
    expect(tracerFromEnvironment({})).toBe(NO_TRACE);
    expect(tracerFromEnvironment({ VIBES_TRACE: '0' })).toBe(NO_TRACE);
    expect(tracerFromEnvironment({ VIBES_TRACE: '2' }).level).toBe(2);
  });
});
