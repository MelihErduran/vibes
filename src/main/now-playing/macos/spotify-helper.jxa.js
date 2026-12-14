/**
 * The app's now-playing helper for macOS, in JXA (JavaScript for Automation). The main process
 * runs it as `/usr/bin/osascript -l JavaScript -e <this text> '<config JSON>'` and reads one
 * JSON line per reading from its stdout (macos-source.ts).
 *
 * Why one long-lived process: starting osascript for every poll costs about 200 ms and a
 * quarter of a core at 4 Hz; one process that loops costs about 2% of a core
 * (docs/DECISIONS.md, D-011). It stays dumb on purpose: it reports what Spotify said, raw, and
 * helper-protocol.ts decides what that means, where it can be unit-tested.
 *
 * Rules it keeps:
 * - It never launches Spotify. It looks the process up with NSRunningApplication and sends
 *   Apple events to that pid only; an event sent to a pid cannot launch anything.
 * - Per poll: player state, track id, position, track id again. If the two ids differ the
 *   reading straddled a track change and is dropped (D-011). The clock is read just before and
 *   after the position so the main process can date it to the midpoint.
 * - Track metadata is read only when the track id changes (and refreshed now and then), one
 *   property at a time: `currentTrack.properties()` fails, and a missing property (local files
 *   often have no artwork) must not lose the rest. Metadata without a duration does not count
 *   as read: it is read again at the next poll.
 * - It sleeps by waiting on stdin with poll(2). Any byte wakes it for a reading now (the main
 *   process writes one when Spotify announces a change); end of file means the main process
 *   has gone, and it exits. It also exits if its parent process changes.
 *
 * Lines it prints (the main process validates every field; see helper-protocol.ts):
 *   {"type":"hello","at":ms}
 *   {"type":"not-running","at":ms}
 *   {"type":"connecting","at":ms}      the next Apple event may wait for the user to answer
 *                                      macOS's "control Spotify" prompt
 *   {"type":"sample","state":"playing","id":"spotify:track:...","position":s,"t0":ms,"t1":ms,
 *    "at":ms,"track":{...}}            "track" only when the metadata was (re)read
 *   {"type":"sample","state":"stopped","id":null,"at":ms}
 *   {"type":"error","number":-1743,"message":"...","at":ms}
 *
 * To watch it by hand: osascript -l JavaScript src/main/now-playing/macos/spotify-helper.jxa.js
 * (Return asks for a reading now, Ctrl-D stops it). Read-only: it never changes playback.
 */

/* global ObjC, $, Application */

ObjC.import('AppKit');
ObjC.bindFunction('getppid', ['int', []]);

const BUNDLE_ID = 'com.spotify.client';

/**
 * For running it by hand. The app always passes HELPER_CONFIG from helper-protocol.ts, and a
 * test checks that the two agree.
 */
const DEFAULT_CONFIG = {
  playingMs: 250,
  pausedMs: 500,
  idleMs: 1000,
  notRunningMs: 2000,
  notAuthorizedMs: 5000,
  errorMs: 1000,
  retryMs: 50,
  maxRetries: 3,
  metadataRefreshMs: 30000,
  videoSchemes: ['track', 'local'],
};

/** macOS refused "control Spotify", or would have to ask (errAEEventNotPermitted, -1744). */
const NOT_AUTHORIZED = [-1743, -1744];

/**
 * Errors that mean "no such object" when asking for the current track's id (errAENoSuchObject,
 * errAEIllegalIndex, errAECoercionFail). Not yet seen from Spotify, which always had a track in
 * M0; an empty or missing id is taken as no track as well.
 */
const NO_TRACK = [-1728, -1719, -1700];

function emit(message) {
  const line = $(JSON.stringify(message) + '\n');
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(
    line.dataUsingEncoding($.NSUTF8StringEncoding),
  );
}

function readConfig(arg) {
  const config = Object.assign({}, DEFAULT_CONFIG);
  if (typeof arg === 'string' && arg !== '') {
    const given = JSON.parse(arg);
    for (const key of Object.keys(config)) {
      if (given[key] !== undefined) config[key] = given[key];
    }
  }
  return config;
}

/** Spotify's pid, or null when it is not running. Asks the system, never Spotify. */
function findSpotifyPid() {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(BUNDLE_ID);
  // JXA bridges NSUInteger counts as strings.
  const count = Number(apps.count);
  for (let i = 0; i < count; i++) {
    const app = apps.objectAtIndex(i);
    if (!app.terminated) return Number(app.processIdentifier);
  }
  return null;
}

function errorNumberOf(error) {
  return error !== null && typeof error === 'object' && typeof error.errorNumber === 'number'
    ? error.errorNumber
    : null;
}

/** `track` for `spotify:track:...`; the same reading as classifyTrackId in helper-protocol.ts. */
function schemeOf(id) {
  const parts = id.split(':');
  return parts.length > 2 && parts[0].toLowerCase() === 'spotify' ? parts[1].toLowerCase() : '';
}

/** The current track's id, or null when there is none. Other errors are thrown. */
function readTrackId(spotify) {
  let id;
  try {
    id = spotify.currentTrack.id();
  } catch (error) {
    if (NO_TRACK.indexOf(errorNumberOf(error)) >= 0) return null;
    throw error;
  }
  return typeof id === 'string' && id !== '' ? id : null;
}

function readProperty(read) {
  try {
    const value = read();
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

/** Raw metadata, one Apple event per property. `duration` is passed on unconverted. */
function readTrack(spotify) {
  const track = spotify.currentTrack;
  return {
    name: readProperty(() => track.name()),
    artist: readProperty(() => track.artist()),
    album: readProperty(() => track.album()),
    albumArtist: readProperty(() => track.albumArtist()),
    duration: readProperty(() => track.duration()),
    artworkUrl: readProperty(() => track.artworkUrl()),
  };
}

/**
 * Returns a function that waits up to `ms` for a byte on stdin and says whether to go on.
 * Falls back to a plain sleep (no early wake-up) if poll(2) cannot be bound.
 */
function makeWaiter(parent) {
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  let pollfd = null;
  try {
    ObjC.bindFunction('poll', ['int', ['void *', 'unsigned int', 'int']]);
    // struct pollfd { int fd = 0; short events = POLLIN; short revents = 0; }, little-endian.
    pollfd = $.NSMutableData.alloc.initWithBase64EncodedStringOptions('AAAAAAEAAAA=', 0);
  } catch {
    pollfd = null;
  }

  return function wait(ms) {
    if ($.getppid() !== parent) return false;
    const timeout = Math.max(0, Math.round(ms));
    if (pollfd === null) {
      $.NSThread.sleepForTimeInterval(timeout / 1000);
    } else {
      const ready = $.poll(pollfd.mutableBytes, 1, timeout);
      if (ready > 0) {
        // Data means "read now"; nothing at all means stdin was closed: the parent is gone.
        let data;
        try {
          data = stdin.availableData;
        } catch {
          return false;
        }
        if (Number(data.length) === 0) return false;
      } else if (ready < 0) {
        $.NSThread.sleepForTimeInterval(timeout / 1000);
      }
    }
    return $.getppid() === parent;
  };
}

function forget(session) {
  session.pid = null;
  session.spotify = null;
  session.connected = false;
  session.sentTrackId = null;
}

/** Retry soon after a dropped reading, but not forever at that pace. */
function retry(session, config) {
  session.retries += 1;
  return session.retries <= config.maxRetries ? config.retryMs : config.playingMs;
}

/** Takes one reading, prints what it found, and returns how long to wait before the next. */
function readOnce(session, config) {
  const found = findSpotifyPid();
  if (found === null) {
    forget(session);
    emit({ type: 'not-running', at: Date.now() });
    return config.notRunningMs;
  }
  if (found !== session.pid) {
    forget(session);
    session.pid = found;
  }
  if (!session.connected) emit({ type: 'connecting', at: Date.now() });

  try {
    if (session.spotify === null) session.spotify = Application(session.pid);
    const spotify = session.spotify;
    const state = spotify.playerState();
    session.connected = true;

    const id = readTrackId(spotify);
    if (id === null) {
      session.retries = 0;
      emit({ type: 'sample', state, id: null, at: Date.now() });
      return config.idleMs;
    }

    const t0 = Date.now();
    const position = spotify.playerPosition();
    const t1 = Date.now();
    if (readTrackId(spotify) !== id) return retry(session, config);

    const sample = { type: 'sample', state, id, position, t0, t1, at: t1 };
    const forVideo = config.videoSchemes.indexOf(schemeOf(id)) >= 0;
    const stale = Date.now() - session.sentTrackAt >= config.metadataRefreshMs;
    if (forVideo && (id !== session.sentTrackId || stale)) {
      const track = readTrack(spotify);
      if (readTrackId(spotify) !== id) return retry(session, config);
      // Without a duration the main process cannot sync to the track and calls it unsupported,
      // so metadata whose duration did not read is never recorded as sent: the next poll reads
      // it all again. That costs six Apple events a poll for as long as the duration stays
      // unreadable, which is rare and acceptable. (Whether a duration is believable is for
      // helper-protocol.ts to judge; here it only has to be a number.)
      if (typeof track.duration === 'number' && Number.isFinite(track.duration)) {
        sample.track = track;
        session.sentTrackId = id;
        session.sentTrackAt = Date.now();
      } else if (id !== session.sentTrackId) {
        // A new track: send what was read, and forget that anything was sent, so the next
        // poll reads this track again (and so does any track that comes after it).
        sample.track = track;
        session.sentTrackId = null;
      }
      // A refresh of a track already sent whole sends nothing: the main process keeps the
      // metadata it has, and the refresh is still due at the next poll.
    }
    session.retries = 0;
    emit(sample);
    if (!forVideo) return config.idleMs;
    return state === 'playing' ? config.playingMs : config.pausedMs;
  } catch (error) {
    session.retries = 0;
    // Spotify quitting mid-poll looks like an error (-600, -609, -2700): look again first.
    if (findSpotifyPid() !== session.pid) return 0;
    const number = errorNumberOf(error);
    const message = error !== null && typeof error === 'object' ? error.message : error;
    emit({ type: 'error', number, message: String(message), at: Date.now() });
    if (NOT_AUTHORIZED.indexOf(number) >= 0) {
      // Ask again slowly. The next attempt may show the prompt again (after a reset in System
      // Settings), so it is announced like the first one.
      session.connected = false;
      return config.notAuthorizedMs;
    }
    return config.errorMs;
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- osascript calls run(argv) with the arguments after the script
function run(argv) {
  const config = readConfig(argv[0]);
  const wait = makeWaiter($.getppid());
  const session = {
    pid: null,
    spotify: null,
    connected: false,
    sentTrackId: null,
    sentTrackAt: 0,
    retries: 0,
  };
  emit({ type: 'hello', at: Date.now() });
  for (;;) {
    const started = Date.now();
    const delay = readOnce(session, config);
    if (!wait(delay - (Date.now() - started))) return;
  }
}
