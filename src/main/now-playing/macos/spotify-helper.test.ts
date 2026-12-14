/**
 * Runs the real helper script (spotify-helper.jxa.js) in a Node `vm` context with a fake JXA
 * world: a fake `$` bridge, a fake Spotify behind `Application(pid)`, and a fake clock that moves
 * only while the helper waits. osascript and Spotify are not involved, so this covers the
 * helper's rules on any machine; the live behaviour is in docs/DECISIONS.md.
 */
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { HELPER_CONFIG, parseHelperMessage, sampleDecoder } from './helper-protocol';
import helperScript from './spotify-helper.jxa.js?raw';

const TRACK_A = 'spotify:track:0000000000000000000001';
const TRACK_B = 'spotify:track:0000000000000000000002';
const AD_ID = 'spotify:ad:00000000000000000000000000000abc';
const EPISODE_ID = 'spotify:episode:0000000000000000000003';
/** The fake clock's time when the helper starts. It moves only while the helper waits. */
const START = 1_800_000_000_000;
const METADATA_EVENTS = ['name', 'artist', 'album', 'albumArtist', 'duration', 'artworkUrl'];

/** An Apple event error as JXA throws it. */
function appleEventError(errorNumber: number, message = 'Apple event failed'): Error {
  return Object.assign(new Error(message), { errorNumber });
}

/** A value the fake Spotify throws instead of returning. */
class Throws {
  constructor(readonly error: Error) {}
}

type StdinEvent = 'nothing' | 'byte' | 'eof';

interface Hooks {
  /** Runs before each Apple event, by name: changes the world in the middle of a reading. */
  beforeEvent: (name: string) => void;
  /** Runs between readings, with the index of the wait. */
  between: (index: number) => void;
  /** What arrives on stdin during each wait. */
  stdin: (index: number) => StdinEvent;
}

interface WorldOptions {
  /** How many readings to allow before the fake parent goes away. */
  readings?: number;
  /** The helper's command-line arguments. Default: HELPER_CONFIG, as the app passes it. */
  argv?: string[];
  /** Make `ObjC.bindFunction('poll', ...)` fail. */
  noPoll?: boolean;
}

function world(options: WorldOptions = {}) {
  const readings = options.readings ?? 3;
  const spotify = {
    running: true,
    pid: 4242,
    state: 'playing',
    /** What `currentTrack.id()` answers; a function is asked on every read. */
    id: TRACK_A as string | null | Throws | (() => string | null | Throws),
    position: 12.5 as number | Throws,
    metadata: {
      name: 'Test Song',
      artist: 'Test Artist',
      album: 'Test Album',
      albumArtist: 'Test Album Artist',
      duration: 215_000,
      artworkUrl: 'https://i.scdn.co/image/0000000000000000000000000000000000000001',
    } as Record<string, unknown>,
    /** Thrown by every Apple event while set. */
    failure: null as Error | null,
  };
  const hooks: Hooks = {
    beforeEvent: () => undefined,
    between: () => undefined,
    stdin: () => 'nothing',
  };
  const record = {
    lines: [] as Record<string, unknown>[],
    /** Every wait the helper asked for, in ms. */
    waits: [] as number[],
    events: [] as string[],
    /** What `Application()` was called with. */
    addressed: [] as unknown[],
    lookups: [] as string[],
    sleeps: [] as number[],
  };

  let clock = START;
  let parent = 500;
  let pendingStdin: StdinEvent = 'nothing';
  const pollBound = options.noPoll !== true;

  /** The helper waits: time passes, the world may change, and the run may end. */
  const waited = (timeoutMs: number): StdinEvent => {
    record.waits.push(timeoutMs);
    const index = record.waits.length - 1;
    if (index + 1 >= readings) {
      parent = 1;
      return 'nothing';
    }
    hooks.between(index);
    const stdin = hooks.stdin(index);
    clock += stdin === 'nothing' ? timeoutMs : 1;
    return stdin;
  };

  const appleEvent = (name: string, read: () => unknown): unknown => {
    record.events.push(name);
    hooks.beforeEvent(name);
    if (spotify.failure !== null) throw spotify.failure;
    const value = read();
    if (value instanceof Throws) throw value.error;
    return value;
  };

  const metadata = (name: string) => () => appleEvent(name, () => spotify.metadata[name]);
  const app = {
    playerState: () => appleEvent('playerState', () => spotify.state),
    playerPosition: () => appleEvent('playerPosition', () => spotify.position),
    currentTrack: {
      id: () =>
        appleEvent('id', () => (typeof spotify.id === 'function' ? spotify.id() : spotify.id)),
      name: metadata('name'),
      artist: metadata('artist'),
      album: metadata('album'),
      albumArtist: metadata('albumArtist'),
      duration: metadata('duration'),
      artworkUrl: metadata('artworkUrl'),
    },
  };

  const $ = Object.assign((text: string) => ({ dataUsingEncoding: () => text }), {
    NSUTF8StringEncoding: 4,
    NSFileHandle: {
      fileHandleWithStandardOutput: {
        writeData: (text: string) => {
          record.lines.push(JSON.parse(text) as Record<string, unknown>);
        },
      },
      fileHandleWithStandardInput: {
        get availableData() {
          const eof = pendingStdin === 'eof';
          pendingStdin = 'nothing';
          // JXA bridges NSUInteger as a string.
          return { length: eof ? '0' : '1' };
        },
      },
    },
    NSRunningApplication: {
      runningApplicationsWithBundleIdentifier: (bundleId: string) => {
        record.lookups.push(bundleId);
        const apps = spotify.running ? [{ processIdentifier: spotify.pid, terminated: false }] : [];
        return { count: String(apps.length), objectAtIndex: (i: number) => apps[i] };
      },
    },
    NSMutableData: {
      alloc: { initWithBase64EncodedStringOptions: () => ({ mutableBytes: {} }) },
    },
    NSThread: {
      sleepForTimeInterval: (seconds: number) => {
        record.sleeps.push(seconds);
        if (!pollBound) waited(seconds * 1000);
      },
    },
    getppid: () => parent,
    poll: (_fds: unknown, _count: number, timeoutMs: number) => {
      pendingStdin = waited(timeoutMs);
      return pendingStdin === 'nothing' ? 0 : 1;
    },
  });
  const ObjC = {
    import: () => undefined,
    bindFunction: (name: string) => {
      if (name === 'poll' && !pollBound) throw new Error('cannot bind poll');
    },
  };
  const Application = (target: unknown) => {
    record.addressed.push(target);
    return app;
  };

  const loaded: unknown = runInNewContext(`${helperScript}\n;({ run, DEFAULT_CONFIG })`, {
    ObjC,
    $,
    Application,
    Date: { now: () => clock },
  });
  const helper = loaded as { run: (argv: string[]) => unknown; DEFAULT_CONFIG: unknown };

  return {
    spotify,
    hooks,
    ...record,
    defaults: helper.DEFAULT_CONFIG,
    run: () => helper.run(options.argv ?? [JSON.stringify(HELPER_CONFIG)]),
    /** Moves the fake clock, as a slow Apple event would. */
    advance: (ms: number) => {
      clock += ms;
    },
    /** The lines, without hello, reduced to what a test compares. */
    types: () => record.lines.map((line) => line.type).filter((type) => type !== 'hello'),
    samples: () => record.lines.filter((line) => line.type === 'sample'),
  };
}

/** The duration a sample line carried, or 'not sent' when it carried no metadata. */
function sentDuration(line: Record<string, unknown>): unknown {
  const { track } = line;
  return typeof track === 'object' && track !== null && 'duration' in track
    ? track.duration
    : 'not sent';
}

/** What the main process makes of the lines: 'track', 'idle:<reason>' or 'dropped:<reason>'. */
function decodeAll(lines: Record<string, unknown>[]): string[] {
  const decode = sampleDecoder();
  return lines.flatMap((line) => {
    const message = parseHelperMessage(JSON.stringify(line));
    if (message?.type !== 'sample') return [];
    const decoded = decode(message);
    if ('dropped' in decoded) return [`dropped:${decoded.dropped}`];
    return [decoded.sample.kind === 'idle' ? `idle:${decoded.sample.reason}` : decoded.sample.kind];
  });
}

describe('spotify-helper.jxa.js', () => {
  it('keeps the same defaults as the config the app passes', () => {
    expect(JSON.parse(JSON.stringify(world().defaults))).toEqual(HELPER_CONFIG);
  });

  it('prints only lines the app can read', () => {
    const w = world({ readings: 6 });
    w.hooks.between = (i) => {
      if (i === 1) w.spotify.failure = appleEventError(-1712, 'AppleEvent timed out.');
      if (i === 2) w.spotify.failure = null;
      if (i === 3) w.spotify.id = null;
      if (i === 4) w.spotify.running = false;
    };
    w.run();
    expect(w.types()).toEqual([
      'connecting',
      'sample',
      'sample',
      'error',
      'sample',
      'sample',
      'not-running',
    ]);
    for (const line of w.lines) expect(parseHelperMessage(JSON.stringify(line))).not.toBeNull();
  });

  describe('finding Spotify', () => {
    it('never sends an Apple event while Spotify is not running, and looks again every 2 s', () => {
      const w = world();
      w.spotify.running = false;
      w.run();
      expect(w.types()).toEqual(['not-running', 'not-running', 'not-running']);
      expect(w.waits).toEqual([2000, 2000, 2000]);
      expect(w.addressed).toEqual([]);
      expect(w.events).toEqual([]);
    });

    it('addresses Spotify only by the pid the system reports, never by name', () => {
      const w = world({ readings: 5 });
      w.hooks.between = (i) => {
        if (i === 1) w.spotify.pid = 5151;
      };
      w.run();
      expect(new Set(w.lookups)).toEqual(new Set(['com.spotify.client']));
      expect(w.addressed).toEqual([4242, 5151]);
    });

    it('announces the first Apple event to each Spotify process, which may wait on a prompt', () => {
      const w = world({ readings: 5 });
      w.hooks.between = (i) => {
        if (i === 1) w.spotify.running = false;
        if (i === 2) {
          w.spotify.running = true;
          w.spotify.pid = 5151;
        }
      };
      w.run();
      expect(w.types()).toEqual([
        'connecting',
        'sample',
        'sample',
        'not-running',
        'connecting',
        'sample',
        'sample',
      ]);
      // Metadata again for the new process, even though the track is the same.
      expect(w.samples().map((line) => 'track' in line)).toEqual([true, false, true, false]);
    });
  });

  describe('reading', () => {
    it('reads state, id, position and id again, and the metadata only when the id changes', () => {
      const w = world({ readings: 3 });
      w.hooks.between = (i) => {
        if (i === 1) w.spotify.id = TRACK_B;
      };
      w.run();
      const reading = ['playerState', 'id', 'playerPosition', 'id'];
      expect(w.events).toEqual([
        ...reading,
        ...METADATA_EVENTS,
        'id',
        ...reading,
        ...reading,
        ...METADATA_EVENTS,
        'id',
      ]);
      const [first, second, third] = w.samples();
      expect(first).toEqual({
        type: 'sample',
        state: 'playing',
        id: TRACK_A,
        position: 12.5,
        t0: START,
        t1: START,
        at: START,
        track: {
          name: 'Test Song',
          artist: 'Test Artist',
          album: 'Test Album',
          albumArtist: 'Test Album Artist',
          // Passed on as Spotify gave it: helper-protocol.ts converts it.
          duration: 215_000,
          artworkUrl: 'https://i.scdn.co/image/0000000000000000000000000000000000000001',
        },
      });
      expect(second).not.toHaveProperty('track');
      expect(third).toMatchObject({ id: TRACK_B, track: { name: 'Test Song' } });
    });

    it('reads the metadata again after a while, in case a line was lost', () => {
      const w = world({ readings: 3, argv: [JSON.stringify({ metadataRefreshMs: 400 })] });
      w.run();
      // 250 ms between readings: the third comes 500 ms after the metadata was sent.
      expect(w.samples().map((line) => 'track' in line)).toEqual([true, false, true]);
    });

    it('reads what metadata it can: a missing property does not lose the others', () => {
      const w = world({ readings: 1 });
      w.spotify.metadata.artworkUrl = new Throws(appleEventError(-1728, 'Can’t get object.'));
      w.spotify.metadata.album = undefined;
      w.spotify.metadata.albumArtist = null;
      w.run();
      expect(w.samples()[0]?.track).toEqual({
        name: 'Test Song',
        artist: 'Test Artist',
        album: null,
        albumArtist: null,
        duration: 215_000,
        artworkUrl: null,
      });
    });

    it('drops a reading that straddles a track change, and reads again promptly', () => {
      const w = world({ readings: 3 });
      let changed = false;
      w.hooks.beforeEvent = (name) => {
        if (name === 'playerPosition' && !changed) {
          changed = true;
          w.spotify.id = TRACK_B;
        }
      };
      w.run();
      expect(w.waits).toEqual([50, 250, 250]);
      expect(w.samples().map((line) => line.id)).toEqual([TRACK_B, TRACK_B]);
      expect(w.samples()[0]).toHaveProperty('track');
    });

    it('drops metadata read across a track change', () => {
      const w = world({ readings: 2 });
      let changed = false;
      w.hooks.beforeEvent = (name) => {
        if (name === 'artworkUrl' && !changed) {
          changed = true;
          w.spotify.id = TRACK_B;
        }
      };
      w.run();
      expect(w.waits[0]).toBe(50);
      expect(w.samples().map((line) => [line.id, 'track' in line])).toEqual([[TRACK_B, true]]);
    });

    it('stops retrying fast when the id never holds still', () => {
      const w = world({ readings: 6 });
      let n = 0;
      w.spotify.id = () => `spotify:track:${String(n++).padStart(22, '0')}`;
      w.run();
      // Three quick retries, then the normal pace until a reading holds.
      expect(w.waits).toEqual([50, 50, 50, 250, 250, 250]);
      expect(w.samples()).toEqual([]);
    });

    it('reports no current track, without reading a position', () => {
      const w = world({ readings: 3 });
      w.spotify.state = 'stopped';
      w.spotify.id = null;
      w.hooks.between = (i) => {
        if (i === 0) w.spotify.id = '';
        if (i === 1) w.spotify.id = new Throws(appleEventError(-1728, 'Can’t get object.'));
      };
      w.run();
      expect(w.samples()).toEqual(
        [START, START + 1000, START + 2000].map((at) => ({
          type: 'sample',
          state: 'stopped',
          id: null,
          at,
        })),
      );
      expect(w.events).not.toContain('playerPosition');
      expect(w.waits).toEqual([1000, 1000, 1000]);
    });

    it('does not read metadata for ads or podcast episodes, and polls them slowly', () => {
      const w = world({ readings: 2 });
      w.spotify.id = AD_ID;
      w.hooks.between = () => {
        w.spotify.id = EPISODE_ID;
      };
      w.run();
      expect(w.samples().map((line) => [line.id, 'track' in line])).toEqual([
        [AD_ID, false],
        [EPISODE_ID, false],
      ]);
      expect(w.events.filter((name) => METADATA_EVENTS.includes(name))).toEqual([]);
      expect(w.waits).toEqual([1000, 1000]);
    });
  });

  describe('metadata without a duration', () => {
    const durationReads = (events: string[]): number =>
      events.filter((name) => name === 'duration').length;

    it('reads it all again at the next poll, and the track then appears normally', () => {
      const w = world({ readings: 3 });
      w.spotify.metadata.duration = new Throws(appleEventError(-1728, 'Can’t get object.'));
      w.hooks.between = (i) => {
        if (i === 0) w.spotify.metadata.duration = 215_000;
      };
      w.run();
      expect(w.samples().map(sentDuration)).toEqual([null, 215_000, 'not sent']);
      // What was read is still sent the first time.
      expect(w.samples()[0]).toMatchObject({ track: { name: 'Test Song' } });
      expect(decodeAll(w.lines)).toEqual(['idle:unsupported', 'track', 'track']);
    });

    it('keeps reading it while the duration never reads, without dying', () => {
      const w = world({ readings: 5 });
      w.spotify.metadata.duration = null;
      expect(w.run()).toBeUndefined();
      expect(w.samples().map(sentDuration)).toEqual([null, null, null, null, null]);
      expect(w.events.filter((name) => METADATA_EVENTS.includes(name))).toHaveLength(5 * 6);
      expect(w.waits).toEqual([250, 250, 250, 250, 250]);
      expect(decodeAll(w.lines)).toEqual(Array<string>(5).fill('idle:unsupported'));
    });

    it('counts a duration that is not a number as not read', () => {
      const w = world({ readings: 2 });
      w.spotify.metadata.duration = '215000';
      w.run();
      expect(durationReads(w.events)).toBe(2);
    });

    it('reads a normal track once, then only when the refresh is due', () => {
      const w = world({ readings: 5, argv: [JSON.stringify({ metadataRefreshMs: 600 })] });
      w.run();
      // Readings 250 ms apart: the fourth comes 750 ms after the metadata was sent.
      expect(w.samples().map((line) => 'track' in line)).toEqual([true, false, false, true, false]);
      expect(durationReads(w.events)).toBe(2);
    });

    it('sends nothing when a refresh cannot read the duration, and tries again at the next poll', () => {
      const w = world({ readings: 4, argv: [JSON.stringify({ metadataRefreshMs: 400 })] });
      w.hooks.between = (i) => {
        if (i === 1) {
          w.spotify.metadata.duration = new Throws(appleEventError(-1712, 'AppleEvent timed out.'));
        }
        if (i === 2) w.spotify.metadata.duration = 215_000;
      };
      w.run();
      expect(w.samples().map(sentDuration)).toEqual([215_000, 'not sent', 'not sent', 215_000]);
      expect(durationReads(w.events)).toBe(3);
      // The main process keeps the metadata it had: the track never looks unsupported.
      expect(decodeAll(w.lines)).toEqual(['track', 'track', 'track', 'track']);
    });

    it('sends a track’s metadata again after a track whose duration did not read', () => {
      const w = world({ readings: 3 });
      w.hooks.between = (i) => {
        if (i === 0) {
          w.spotify.id = TRACK_B;
          w.spotify.metadata.duration = null;
        }
        if (i === 1) {
          w.spotify.id = TRACK_A;
          w.spotify.metadata.duration = 215_000;
        }
      };
      w.run();
      expect(w.samples().map((line) => [line.id, sentDuration(line)])).toEqual([
        [TRACK_A, 215_000],
        [TRACK_B, null],
        [TRACK_A, 215_000],
      ]);
      expect(decodeAll(w.lines)).toEqual(['track', 'idle:unsupported', 'track']);
    });
  });

  describe('pace', () => {
    it('reads 4 times a second while playing and twice a second while paused', () => {
      const w = world({ readings: 4 });
      w.hooks.between = (i) => {
        if (i === 1) w.spotify.state = 'paused';
        if (i === 2) w.spotify.state = 'stopped';
      };
      w.run();
      expect(w.waits).toEqual([250, 250, 500, 500]);
    });

    it('uses the pace it is given on the command line', () => {
      const w = world({ readings: 2, argv: [JSON.stringify({ playingMs: 100 })] });
      w.run();
      expect(w.waits).toEqual([100, 100]);
    });

    it('subtracts the time a reading took from the wait that follows it', () => {
      const w = world({ readings: 3 });
      w.hooks.beforeEvent = (name) => {
        if (name === 'playerState' && w.waits.length === 0) w.advance(100);
        if (name === 'playerState' && w.waits.length === 1) w.advance(5000);
      };
      w.run();
      expect(w.waits).toEqual([150, 0, 250]);
    });
  });

  describe('errors', () => {
    it('reports a refused permission and asks again every 5 s, announcing each attempt', () => {
      const w = world({ readings: 3 });
      w.spotify.failure = appleEventError(-1743, 'Not authorized to send Apple events to Spotify.');
      w.run();
      expect(w.types()).toEqual([
        'connecting',
        'error',
        'connecting',
        'error',
        'connecting',
        'error',
      ]);
      expect(w.lines.find((line) => line.type === 'error')).toMatchObject({
        number: -1743,
        message: 'Not authorized to send Apple events to Spotify.',
      });
      expect(w.waits).toEqual([5000, 5000, 5000]);
    });

    it('reports other errors with their number and tries again after 1 s', () => {
      const w = world({ readings: 3 });
      w.hooks.between = (i) => {
        if (i === 0) w.spotify.failure = appleEventError(-1712, 'AppleEvent timed out.');
      };
      w.run();
      expect(w.types()).toEqual(['connecting', 'sample', 'error', 'error']);
      expect(w.lines.at(-1)).toMatchObject({ number: -1712, message: 'AppleEvent timed out.' });
      expect(w.waits).toEqual([250, 1000, 1000]);
    });

    it('announces every attempt until Spotify has answered once', () => {
      // A first event that timed out may have been waiting on the permission prompt.
      const w = world({ readings: 2 });
      w.spotify.failure = appleEventError(-1712, 'AppleEvent timed out.');
      w.run();
      expect(w.types()).toEqual(['connecting', 'error', 'connecting', 'error']);
    });

    it('treats an error from a Spotify that has just quit as not running, not as a failure', () => {
      const w = world({ readings: 2 });
      w.hooks.beforeEvent = (name) => {
        if (name === 'playerPosition') {
          w.spotify.running = false;
          w.spotify.failure = appleEventError(-609, 'Connection is invalid.');
        }
      };
      w.run();
      expect(w.types()).toEqual(['connecting', 'not-running']);
      expect(w.waits).toEqual([0, 2000]);
    });

    it('reports a script error without a number', () => {
      const w = world({ readings: 1 });
      w.spotify.position = new Throws(new TypeError('undefined is not an object'));
      w.run();
      expect(w.lines.at(-1)).toMatchObject({
        type: 'error',
        number: null,
        message: 'undefined is not an object',
      });
    });
  });

  describe('waking and exiting', () => {
    it('reads again at once when a byte arrives on stdin', () => {
      const w = world({ readings: 3 });
      w.spotify.state = 'paused';
      w.hooks.stdin = (i) => (i === 0 ? 'byte' : 'nothing');
      w.run();
      expect(w.samples()).toHaveLength(3);
      const [first, second] = w.samples();
      expect(Number(second?.at) - Number(first?.at)).toBe(1);
    });

    it('exits when stdin closes', () => {
      const w = world({ readings: 100 });
      w.hooks.stdin = (i) => (i === 1 ? 'eof' : 'nothing');
      expect(w.run()).toBeUndefined();
      expect(w.samples()).toHaveLength(2);
    });

    it('exits when its parent process changes', () => {
      const w = world({ readings: 2 });
      w.run();
      expect(w.samples()).toHaveLength(2);
    });

    it('still runs, without early wake-ups, if poll(2) cannot be bound', () => {
      const w = world({ readings: 2, noPoll: true });
      w.run();
      expect(w.samples()).toHaveLength(2);
      expect(w.sleeps).toEqual([0.25, 0.25]);
    });
  });
});
