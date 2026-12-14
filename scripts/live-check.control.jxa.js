/**
 * Operates the Spotify desktop app for scripts/live-check.mjs, which runs it as
 * `/usr/bin/osascript -l JavaScript scripts/live-check.control.jxa.js` and keeps it running for
 * the whole check: starting osascript for every command would cost about 200 ms each.
 *
 * It reads one command per line on stdin and prints one JSON line per command on stdout. For a
 * command that changes playback, `t0` and `t1` are the clock read immediately before and after
 * its Apple event, so the moment it reached Spotify is known to a few milliseconds.
 *
 *   <id> find               is Spotify running, and for how long (asks the system, not Spotify)
 *   <id> remember           keeps the current track's id in memory, as "the original track"
 *   <id> original           is the current track the original one? (true, false or null)
 *   <id> read               player state, position, sound volume, and `original`
 *   <id> play | pause       `play`, `pause`
 *   <id> next | previous    `next track`, `previous track`; `positionBefore` is read first
 *   <id> seek <seconds>     sets `player position`; `from` is read first
 *   <id> seekBy <seconds>   the same, relative to the position read first
 *   <id> volume <0-100>     sets `sound volume`, then reads it back
 *   <id> quit               `quit`
 *   <id> exit               ends this process (so does end of file on stdin)
 *
 * Every answer carries the command's `id` and `verb`, `ok`, and on failure `error` (and the
 * Apple event error `number` when there is one). It prints `{"id":0,"verb":"hello"}` once ready.
 *
 * Rules it keeps:
 * - It never launches Spotify. Like the app's helper (spotify-helper.jxa.js) it looks the
 *   process up with NSRunningApplication and sends Apple events to that pid only, which cannot
 *   launch anything. When Spotify is not running, a command that needs it answers
 *   `{"ok":false,"error":"not-running"}` without sending anything.
 * - It sends nothing to a Spotify that started less than MIN_UPTIME_MS ago: it answers
 *   `{"ok":false,"error":"starting"}`, and the caller asks again later.
 * - What is playing is private. It never prints a track id, name or anything else about the
 *   track: the original track's id stays in this process's memory, and only the answer to "is
 *   it the original one" leaves it.
 * - It sends only the commands listed above.
 */

/* global ObjC, $, Application */

ObjC.import('AppKit');

const BUNDLE_ID = 'com.spotify.client';

/** A Spotify that started more recently than this may not answer yet, and is left alone. */
const MIN_UPTIME_MS = 3000;

const session = { pid: null, spotify: null, originalId: null };

function emit(message) {
  const line = $(JSON.stringify(message) + '\n');
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(
    line.dataUsingEncoding($.NSUTF8StringEncoding),
  );
}

/** Spotify's pid and launch time (epoch ms, or null), or null when it is not running. */
function findSpotify() {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(BUNDLE_ID);
  // JXA bridges NSUInteger counts as strings.
  const count = Number(apps.count);
  for (let i = 0; i < count; i++) {
    const app = apps.objectAtIndex(i);
    if (app.terminated) continue;
    const launched = app.launchDate;
    const launchedAt = launched.isNil()
      ? null
      : Math.round(Number(launched.timeIntervalSince1970) * 1000);
    return { pid: Number(app.processIdentifier), launchedAt };
  }
  return null;
}

function upFor(found) {
  return found.launchedAt === null ? null : Date.now() - found.launchedAt;
}

/** A command the caller should not have sent now, answered without an Apple event. */
function refusal(error, details) {
  return Object.assign({ ok: false, error }, details);
}

/** The Spotify to send Apple events to, or a refusal when there is none to send them to. */
function connect() {
  const found = findSpotify();
  if (found === null) {
    session.pid = null;
    session.spotify = null;
    return refusal('not-running');
  }
  const uptime = upFor(found);
  if (uptime !== null && uptime < MIN_UPTIME_MS) return refusal('starting', { upForMs: uptime });
  if (found.pid !== session.pid) {
    session.pid = found.pid;
    session.spotify = Application(found.pid);
  }
  return { ok: true, spotify: session.spotify };
}

function readTrackId(spotify) {
  const id = spotify.currentTrack.id();
  return typeof id === 'string' && id !== '' ? id : null;
}

function isOriginal(spotify) {
  if (session.originalId === null) return null;
  return readTrackId(spotify) === session.originalId;
}

/** Sends one Apple event and reads the clock on either side of it. */
function timed(send) {
  const t0 = Date.now();
  send();
  const t1 = Date.now();
  return { t0, t1 };
}

function numberArgument(arg) {
  const value = Number(arg);
  if (arg === undefined || !Number.isFinite(value)) throw new Error('needs a number');
  return value;
}

function setPosition(spotify, to) {
  return timed(() => {
    spotify.playerPosition = to;
  });
}

/** The commands that send Apple events. Each gets the Spotify to send them to. */
const SPOTIFY_COMMANDS = {
  remember(spotify) {
    session.originalId = readTrackId(spotify);
    return { remembered: session.originalId !== null };
  },
  original(spotify) {
    return { original: isOriginal(spotify) };
  },
  read(spotify) {
    const state = spotify.playerState();
    const position = spotify.playerPosition();
    const volume = spotify.soundVolume();
    return { state, position, volume, original: isOriginal(spotify) };
  },
  play: (spotify) => timed(() => spotify.play()),
  pause: (spotify) => timed(() => spotify.pause()),
  next(spotify) {
    const positionBefore = spotify.playerPosition();
    return Object.assign(
      { positionBefore },
      timed(() => spotify.nextTrack()),
    );
  },
  previous(spotify) {
    const positionBefore = spotify.playerPosition();
    return Object.assign(
      { positionBefore },
      timed(() => spotify.previousTrack()),
    );
  },
  seek(spotify, arg) {
    const to = Math.max(0, numberArgument(arg));
    const from = spotify.playerPosition();
    return Object.assign({ from, to }, setPosition(spotify, to));
  },
  seekBy(spotify, arg) {
    const by = numberArgument(arg);
    const from = spotify.playerPosition();
    const to = Math.max(0, from + by);
    return Object.assign({ from, to }, setPosition(spotify, to));
  },
  volume(spotify, arg) {
    const target = Math.round(numberArgument(arg));
    const sent = timed(() => {
      spotify.soundVolume = target;
    });
    return Object.assign({ target, volume: spotify.soundVolume() }, sent);
  },
  quit: (spotify) => timed(() => spotify.quit()),
};

function errorDetails(error) {
  const number =
    error !== null && typeof error === 'object' && typeof error.errorNumber === 'number'
      ? error.errorNumber
      : null;
  const message = error !== null && typeof error === 'object' ? error.message : error;
  return { ok: false, error: String(message).slice(0, 200), number };
}

/** Runs one command line. Returns false when this process should end. */
function handle(line) {
  const [idText, verb, arg] = line.split(/\s+/);
  const id = Number(idText);
  const head = { id: Number.isFinite(id) ? id : null, verb: verb ?? null };
  if (verb === 'exit') {
    emit(Object.assign(head, { ok: true }));
    return false;
  }
  if (verb === 'find') {
    const found = findSpotify();
    const answer =
      found === null
        ? { ok: true, running: false }
        : { ok: true, running: true, pid: found.pid, upForMs: upFor(found) };
    emit(Object.assign(head, answer));
    return true;
  }
  const command = Object.hasOwn(SPOTIFY_COMMANDS, verb) ? SPOTIFY_COMMANDS[verb] : null;
  if (command === null) {
    emit(Object.assign(head, refusal('unknown command')));
    return true;
  }
  const connection = connect();
  if (!connection.ok) {
    emit(Object.assign(head, connection));
    return true;
  }
  const started = Date.now();
  let answer;
  try {
    answer = Object.assign({ ok: true }, command(connection.spotify, arg));
  } catch (error) {
    answer = errorDetails(error);
  }
  emit(Object.assign(head, answer, { ms: Date.now() - started }));
  return true;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- osascript calls run(argv)
function run() {
  const stdin = $.NSFileHandle.fileHandleWithStandardInput;
  let pending = '';
  emit({ id: 0, verb: 'hello', ok: true, at: Date.now() });
  for (;;) {
    // Waits for input; no data at all means end of file: the caller has gone.
    const data = stdin.availableData;
    if (Number(data.length) === 0) return;
    pending += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (line !== '' && !handle(line)) return;
    }
  }
}
