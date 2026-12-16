/**
 * A machine-readable trace of what the main process saw, for testing the app against the real
 * Spotify from a terminal with nobody reading the window.
 *
 *   VIBES_TRACE=1 npm run dev    clock events, snapshots sent, Spotify's notifications, the
 *                                window's shown state, the source's log, the resolver's steps,
 *                                the player's reports, the sync lock's, start and quit
 *   VIBES_TRACE=2 npm run dev    all of that, and every reading (about 4 a second)
 *
 * One JSON object per line on stdout, each starting with `"trace"` (what kind of line) and `"t"`
 * (epoch milliseconds when it was written). Without VIBES_TRACE nothing at all is written.
 *
 * Privacy, a hard rule: what the owner listens to is private, and traces get pasted into bug
 * reports and test logs. No line ever holds a track name, artist, album, artwork URL or Spotify
 * URI. A track appears only as a number counted per run (1 for the first URI seen, 2 for the
 * next, the same number when one comes back), with its kind and duration. The source's log is
 * free text, so it is redacted before it is written (see `redactMessage`). The player's and the
 * sync lock's lines hold numbers and fixed words only: not even the video's id.
 *
 * The functions that turn events into lines are pure and tested; the tracer that writes them is
 * a thin object made once at start-up.
 */
import type { PlayerEventReport } from '@shared/ipc';
import type { NowPlayingSnapshot, Playback, TrackInfo } from '@shared/now-playing';
import type { SyncReport } from '@shared/sync';
import type { SpotifyNotice } from './now-playing/macos/spotify-notification';
import type { ResolverTraceEvent } from './resolver/controller';
import type { ClockEvent } from './now-playing/song-clock';
import type { NowPlayingSample } from './now-playing/source';

/** 0: off. 1: everything but readings. 2: readings too. */
export type TraceLevel = 0 | 1 | 2;

export function traceLevelOf(value: string | undefined): TraceLevel {
  if (value === '1') return 1;
  if (value === '2') return 2;
  return 0;
}

export type TraceKind =
  | 'app'
  | 'window'
  | 'source'
  | 'notification'
  | 'sample'
  | 'clock'
  | 'push'
  | 'resolver'
  | 'player'
  | 'sync';

/** A line's fields after `trace` and `t`. JSON values only. */
export type TraceFields = Record<string, unknown>;

/** A track's number in this run, from its URI. */
export type TrackOrdinal = (uri: string) => number;

/** Numbers URIs 1, 2, 3... in the order they are first seen; a URI seen again keeps its number. */
export function trackOrdinals(): TrackOrdinal {
  const numbers = new Map<string, number>();
  return (uri) => {
    let number = numbers.get(uri);
    if (number === undefined) {
      number = numbers.size + 1;
      numbers.set(uri, number);
    }
    return number;
  };
}

/** One line of trace, newline included. `trace` and `t` come first. */
export function traceLine(kind: TraceKind, t: number, fields: TraceFields): string {
  return `${JSON.stringify({ trace: kind, t, ...fields })}\n`;
}

export function clockFields(event: ClockEvent, ordinal: TrackOrdinal): TraceFields {
  const head = { event: event.type, at: event.at };
  switch (event.type) {
    case 'found':
      return head;
    case 'lost':
      return { ...head, reason: event.reason };
    case 'play':
    case 'pause':
      return { ...head, position: event.position };
    case 'seek':
      return { ...head, from: event.from, to: event.to };
    case 'track':
      return {
        ...head,
        track: event.track === null ? null : ordinal(event.track.uri),
        previous: event.previousUri === null ? null : ordinal(event.previousUri),
        kind: event.track?.kind ?? null,
        durationSeconds: event.track?.durationSeconds ?? null,
      };
  }
}

function playbackFields(playback: Playback, ordinal: TrackOrdinal): TraceFields {
  switch (playback.status) {
    case 'unavailable':
    case 'idle':
      return { status: playback.status, reason: playback.reason };
    case 'track': {
      const { position, at, playing } = playback.anchor;
      return {
        status: playback.status,
        track: ordinal(playback.track.uri),
        anchor: { position, at, playing },
      };
    }
  }
}

export function pushFields(snapshot: NowPlayingSnapshot, ordinal: TrackOrdinal): TraceFields {
  const { lastEvent } = snapshot;
  return {
    ...playbackFields(snapshot.playback, ordinal),
    lastEvent: lastEvent === null ? null : { type: lastEvent.type, at: lastEvent.at },
  };
}

export function sampleFields(sample: NowPlayingSample, ordinal: TrackOrdinal): TraceFields {
  switch (sample.kind) {
    case 'unavailable':
      return { kind: sample.kind, reason: sample.reason, at: sample.at };
    case 'idle':
      return { kind: sample.kind, reason: sample.reason, state: sample.state, at: sample.at };
    case 'track':
      return {
        kind: sample.kind,
        state: sample.state,
        position: sample.position,
        at: sample.at,
        track: ordinal(sample.track.uri),
      };
  }
}

export function notificationFields(notice: SpotifyNotice, ordinal: TrackOrdinal): TraceFields {
  return {
    state: notice.state,
    position: notice.position,
    track: notice.trackId === null ? null : ordinal(notice.trackId),
  };
}

/** The longest step name or string value a `resolver` line carries: they are short codes. */
export const MAX_RESOLVER_CODE_LENGTH = 40;

/**
 * A resolver event as a line: its step, its track as a number, and its details. The details
 * are numbers, booleans and short codes by contract (`ResolverTraceEvent`); as a second line of
 * defence, a string is redacted like a log message and cut to MAX_RESOLVER_CODE_LENGTH, and any
 * other kind of value is left out. The details are nested, so no key in them can stand in for
 * `trace`, `t` or `track`.
 */
export function resolverFields(
  event: ResolverTraceEvent,
  ordinal: TrackOrdinal,
  secrets: Iterable<string> = [],
): TraceFields {
  const known = [...secrets];
  const code = (text: string): string =>
    redactMessage(text, ordinal, known).slice(0, MAX_RESOLVER_CODE_LENGTH);
  const fields: TraceFields = {
    step: code(event.step),
    track: event.trackUri === null ? null : ordinal(event.trackUri),
  };
  if (event.detail !== undefined) {
    const detail: TraceFields = {};
    for (const [key, value] of Object.entries(event.detail)) {
      if (typeof value === 'string') detail[code(key)] = code(value);
      else if (value === null || typeof value === 'boolean') detail[code(key)] = value;
      else if (Number.isFinite(value)) detail[code(key)] = value;
    }
    fields.detail = detail;
  }
  return fields;
}

/**
 * A report of the player as it arrived: its state and times, or an error's code. Not the
 * error's message, which is free text from the page.
 */
export function playerFields(report: PlayerEventReport): TraceFields {
  if (report.kind === 'error') return { kind: report.kind, code: report.code };
  const { seq, state, videoTime, duration, sampledAt } = report.status;
  return { kind: report.kind, seq, state, videoTime, duration, sampledAt };
}

/**
 * A report of the sync lock: numbers and fixed words, rebuilt field by field so that nothing
 * the page might add comes through. It holds no video id by contract (`SyncReport`).
 */
export function syncFields(report: SyncReport): TraceFields {
  const { at, phase, driftMs, offsetMs, latencyMs, command } = report;
  return {
    at,
    phase,
    driftMs,
    offsetMs,
    latencyMs,
    command:
      command === null
        ? null
        : {
            seq: command.seq,
            type: command.type,
            reason: command.reason,
            seconds: command.seconds,
          },
  };
}

/** The longest message a `source` line carries. */
export const MAX_MESSAGE_LENGTH = 300;

/** Shorter strings are not looked for: redacting every "a" or "1" would garble the message. */
const MIN_SECRET_LENGTH = 2;

/**
 * Takes out of a log message anything that may say what is playing. The source's messages are
 * about the helper (exits, errors, silences), but some name the track they are about by its
 * URI, and one quotes a line the helper printed that could not be read, which may be a reading
 * with its track in it. In order:
 *
 * 1. An unreadable helper line keeps only the message's own words and how many characters of
 *    the line were left out (helper-runner.ts writes "unreadable line from the helper: <line>").
 * 2. A Spotify URI becomes `spotify:<scheme>:#<number>`, numbered like every other line of the
 *    trace, or `spotify:<redacted>` if it does not look like one.
 * 3. Every private string seen in this run (each track's name, artist, album, album artist and
 *    artwork URL), wherever it appears, longest first.
 * 4. Everything from the first `{` on, since the helper's lines are JSON objects.
 * 5. Anything in double quotes, straight or curly, and anything that looks like a web address.
 *
 * Then the result is cut to MAX_MESSAGE_LENGTH. The console keeps the full message: that stays
 * in the owner's terminal, while a trace is made to be passed around.
 */
export function redactMessage(
  message: string,
  ordinal: TrackOrdinal,
  secrets: Iterable<string>,
): string {
  let text = message;
  const marker = text.indexOf(UNREADABLE_LINE);
  if (marker >= 0) {
    const end = marker + UNREADABLE_LINE.length;
    text = `${text.slice(0, end)}<${text.length - end} characters left out>`;
  }
  text = text.replace(/spotify:\S+/gi, (match) => redactUri(match, ordinal));
  // Longest first, so that an album called "X" cannot take a bite out of "X Deluxe" and leave
  // the rest behind.
  const longestFirst = [...secrets].sort((a, b) => b.length - a.length);
  for (const secret of longestFirst) {
    if (secret.length >= MIN_SECRET_LENGTH) text = text.split(secret).join('…');
  }
  const brace = text.indexOf('{');
  if (brace >= 0) text = `${text.slice(0, brace)}{…}`;
  return text
    .replace(/"[^"]*("|$)/g, '"…"')
    .replace(/“[^”]*(”|$)/g, '“…”')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, '<url>')
    .slice(0, MAX_MESSAGE_LENGTH);
}

/** What helper-runner.ts puts before a line it could not read. */
const UNREADABLE_LINE = 'unreadable line from the helper: ';

/**
 * `spotify:track:abc` becomes `spotify:track:#3`. Punctuation at the end belongs to the sentence
 * around the URI, not to it (an id ends in a letter or digit), so it is kept outside.
 */
function redactUri(match: string, ordinal: TrackOrdinal): string {
  const uri = match.replace(/[.,;:!?)\]}"'”’]+$/, '');
  const after = match.slice(uri.length);
  const scheme = /^spotify:([a-z]{1,20}):./i.exec(uri)?.[1];
  return `${scheme === undefined ? 'spotify:<redacted>' : `spotify:${scheme}:#${ordinal(uri)}`}${after}`;
}

export interface Tracer {
  readonly level: TraceLevel;
  app(event: 'ready' | 'quit', details: { packaged: boolean; pid: number }): void;
  /** The window-shown answer sent to the UI changed. */
  window(shown: boolean): void;
  /** Something the now-playing source logged. */
  source(message: string): void;
  /** A reading as handed to the clock. Written at level 2 only. */
  sample(sample: NowPlayingSample): void;
  clock(event: ClockEvent): void;
  /** A snapshot sent to the UI. */
  push(snapshot: NowPlayingSnapshot): void;
  notification(notice: SpotifyNotice): void;
  /** A step of the resolver service, its track given as a number (src/main/resolver/). */
  resolver(event: ResolverTraceEvent): void;
  /** A status or an error the UI reported from the player, as it arrived. */
  player(report: PlayerEventReport): void;
  /** What the sync lock reported doing (src/renderer/src/sync/). */
  sync(report: SyncReport): void;
}

const ignore = (): void => undefined;

/** The tracer when tracing is off: does nothing, keeps nothing. */
export const NO_TRACE: Tracer = {
  level: 0,
  app: ignore,
  window: ignore,
  source: ignore,
  sample: ignore,
  clock: ignore,
  push: ignore,
  notification: ignore,
  resolver: ignore,
  player: ignore,
  sync: ignore,
};

export interface TracerOptions {
  level: TraceLevel;
  /** Writes one line, newline included. */
  write: (line: string) => void;
  /** Epoch milliseconds. */
  now: () => number;
}

export function createTracer({ level, write, now }: TracerOptions): Tracer {
  if (level === 0) return NO_TRACE;
  const ordinal = trackOrdinals();
  /**
   * The words about each track seen that must not be written, for `redactMessage`. URIs are not
   * among them: those it replaces by their number wherever they appear.
   */
  const secrets = new Set<string>();
  const remember = (track: TrackInfo): void => {
    for (const value of [
      track.name,
      track.artist,
      track.album,
      track.albumArtist,
      track.artworkUrl,
    ]) {
      if (value !== null && value !== '') secrets.add(value);
    }
  };
  const emit = (kind: TraceKind, fields: TraceFields): void => {
    write(traceLine(kind, now(), fields));
  };

  return {
    level,
    app(event, { packaged, pid }) {
      emit('app', { event, packaged, pid });
    },
    window(shown) {
      emit('window', { shown });
    },
    source(message) {
      emit('source', { message: redactMessage(message, ordinal, secrets) });
    },
    sample(sample) {
      // Remembered at every level, so the source's log is redacted at level 1 as well.
      if (sample.kind === 'track') remember(sample.track);
      if (level >= 2) emit('sample', sampleFields(sample, ordinal));
    },
    clock(event) {
      if (event.type === 'track' && event.track !== null) remember(event.track);
      emit('clock', clockFields(event, ordinal));
    },
    push(snapshot) {
      if (snapshot.playback.status === 'track') remember(snapshot.playback.track);
      emit('push', pushFields(snapshot, ordinal));
    },
    notification(notice) {
      emit('notification', notificationFields(notice, ordinal));
    },
    resolver(event) {
      emit('resolver', resolverFields(event, ordinal, secrets));
    },
    player(report) {
      emit('player', playerFields(report));
    },
    sync(report) {
      emit('sync', syncFields(report));
    },
  };
}

/**
 * The tracer VIBES_TRACE asks for, writing to stdout. A reader that goes away (a test script
 * that has seen enough) must not take the app down with it: the stream's error is caught, and
 * nothing more is written.
 */
export function tracerFromEnvironment(env: NodeJS.ProcessEnv = process.env): Tracer {
  const level = traceLevelOf(env.VIBES_TRACE);
  if (level === 0) return NO_TRACE;
  let broken = false;
  process.stdout.on('error', () => {
    broken = true;
  });
  return createTracer({
    level,
    write: (line) => {
      if (!broken) process.stdout.write(line);
    },
    now: () => Date.now(),
  });
}
