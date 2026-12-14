/**
 * What scripts/fixtures-capture.mjs makes of the now-playing helper's lines: which songs to
 * record as resolver fixtures, and what to tell the owner while he plays them.
 *
 * It judges the lines with the app's own code (helper-protocol.ts): the same parser, the same
 * sample decoder, so the same id classification, the same duration conversion (Spotify reports
 * milliseconds) and the same empty strings for metadata Spotify did not give. A fixture's
 * `track` is therefore exactly the `TrackQuery` the app would hand the resolver for that song.
 *
 * Rules on top of the decoder's:
 * - A song is recorded the first time it is seen playing, not merely paused, so that whatever
 *   was paused when the capture started is not recorded by accident. Each URI is recorded once.
 * - Ads, podcast episodes and ids that are not songs are mentioned once each and skipped. So
 *   is a song whose duration cannot be believed; if Spotify later gives it a believable one
 *   while it plays (the helper reads it again), it is recorded then.
 * - Problems reaching Spotify (not running, permission refused, other errors) are said once per
 *   spell, and the end of the spell once.
 *
 * Pure: no I/O, no clock. Loaded by the script through Node's type stripping, so the import
 * rules in fixtures.ts apply here too.
 */
import {
  parseHelperMessage,
  sampleDecoder,
  unavailableReasonFor,
  type RawTrack,
  type SampleMessage,
} from '../../now-playing/macos/helper-protocol';
import type { TrackQuery } from '../types';

export const AUTOMATION_SETTINGS = 'System Settings > Privacy & Security > Automation';

/** Apps that run shells, by bundle id, named as macOS lists them under Automation. */
const APPS_BY_BUNDLE_ID: Readonly<Record<string, string>> = {
  'com.apple.Terminal': 'Terminal',
  'com.googlecode.iterm2': 'iTerm',
  'com.mitchellh.ghostty': 'Ghostty',
  'com.cmuxterm.app': 'cmux',
  'com.microsoft.VSCode': 'Visual Studio Code',
  'com.todesktop.230313mzl4w4u92': 'Cursor',
  'dev.warp.Warp-Stable': 'Warp',
  'com.github.wez.wezterm': 'WezTerm',
  'net.kovidgoyal.kitty': 'kitty',
  'org.alacritty': 'Alacritty',
  'dev.zed.Zed': 'Zed',
};

/** The same, by `TERM_PROGRAM`, for when the bundle id is not in the environment. */
const APPS_BY_TERM_PROGRAM: Readonly<Record<string, string>> = {
  Apple_Terminal: 'Terminal',
  'iTerm.app': 'iTerm',
  ghostty: 'Ghostty',
  vscode: 'Visual Studio Code',
  WarpTerminal: 'Warp',
  WezTerm: 'WezTerm',
  zed: 'Zed',
};

/**
 * The app that macOS asks about "control Spotify" for this run: the one whose window the shell
 * runs in. macOS puts that app's bundle id in its environment (`__CFBundleIdentifier`), which is
 * better evidence than `TERM_PROGRAM`: a terminal built on Ghostty, say, says `ghostty` there.
 */
export function automationAppName(env: Readonly<Record<string, string | undefined>>): string {
  const bundleId = env.__CFBundleIdentifier;
  if (bundleId !== undefined && bundleId !== '') {
    return (
      APPS_BY_BUNDLE_ID[bundleId] ?? `the app you are running this from (bundle id ${bundleId})`
    );
  }
  const program = env.TERM_PROGRAM;
  const named = program === undefined ? undefined : APPS_BY_TERM_PROGRAM[program];
  return named ?? 'the terminal app you are running this from';
}

/** `3:21`, or `1:02:03` from an hour up. Whole seconds, rounded down. */
export function formatLength(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

function artistAndTitle(artist: string, name: string): string {
  return `${artist === '' ? '(no artist)' : artist} - ${name === '' ? '(no title)' : name}`;
}

/** `Artist - Title · Album · 3:21`, the album left out when there is none. */
export function describeTrack(track: TrackQuery): string {
  const parts = [artistAndTitle(track.artist, track.name)];
  if (track.album !== '') parts.push(track.album);
  parts.push(formatLength(track.durationSeconds));
  return parts.join(' · ');
}

export interface CaptureOptions {
  /** Ids of the entries the fixture file has already, by track URI. */
  known: ReadonlyMap<string, string>;
  /** The app to allow under Automation, as `automationAppName` gives it. */
  app: string;
}

export interface Capture {
  /** Takes one line of the helper's output and returns what to tell the owner, line by line. */
  take(line: string): string[];
  /** The songs recorded so far, in the order they were first played. */
  tracks(): TrackQuery[];
}

type Status = 'starting' | 'connected' | 'not-running' | 'not-authorized' | `error ${string}`;

const LONGEST_SHOWN_LINE = 120;

export function createCapture(options: CaptureOptions): Capture {
  const decode = sampleDecoder();
  const recorded: TrackQuery[] = [];
  /** URI to the song's number in the list, from 1. */
  const numbers = new Map<string, number>();
  /** Ids of things already said to be skipped. */
  const mentioned = new Set<string>();
  /** The last metadata the helper sent, for naming a song whose duration was refused. */
  let metadata: { id: string; raw: RawTrack } | null = null;
  /** The id of the last thing seen playing, to tell a song coming back from one going on. */
  let playing: string | null = null;
  let status: Status = 'starting';
  let connectedBefore = false;

  function enter(next: Status, say: () => string[]): string[] {
    if (next === status) return [];
    status = next;
    return say();
  }

  function connected(): string[] {
    return enter('connected', () => {
      const again = connectedBefore;
      connectedBefore = true;
      return [again ? 'Connected to Spotify again.' : 'Connected to Spotify.'];
    });
  }

  function notRunning(): string[] {
    return enter('not-running', () => ['Spotify is not running. Open it: this waits for it.']);
  }

  function notAuthorized(): string[] {
    return enter('not-authorized', () => [
      `macOS has not allowed ${options.app} to control Spotify, so Spotify cannot be read.`,
      `To allow it: ${AUTOMATION_SETTINGS}, then turn on Spotify under ${options.app}. This tries again every few seconds.`,
    ]);
  }

  function failed(number: number | null, message: string): string[] {
    return enter(`error ${String(number)}`, () => [
      `Spotify did not answer (${number === null ? '' : `error ${number}: `}${message}). Still trying.`,
    ]);
  }

  /** Says once per id that something was skipped. */
  function skip(id: string, say: () => string): string[] {
    if (mentioned.has(id)) return [];
    mentioned.add(id);
    return [say()];
  }

  function notASong(id: string): string {
    const parts = id.split(':');
    return parts.length > 2 && parts[0]?.toLowerCase() === 'spotify'
      ? `Skipped something that is not a song (${parts[0]}:${parts[1] ?? ''}).`
      : 'Skipped something that is not a Spotify song.';
  }

  function onSample(message: SampleMessage): string[] {
    const out = connected();
    const { id } = message;
    if (id !== null && message.track !== null) metadata = { id, raw: message.track };
    const decoded = decode(message);
    // A dropped reading changes nothing: the next one says whether a song came back.
    if ('dropped' in decoded) return out;
    const cameBack = id !== null && message.state === 'playing' && id !== playing;
    if (id !== null && message.state === 'playing') playing = id;

    const { sample, note } = decoded;
    if (sample.kind === 'idle') {
      if (id === null) return out;
      if (note !== undefined) {
        const raw = metadata?.id === note.id ? metadata.raw : null;
        const what = raw === null ? 'a song' : artistAndTitle(raw.artist ?? '', raw.name ?? '');
        const given =
          note.duration === null
            ? 'gives no length for it'
            : `gives its length as ${note.duration}`;
        return [
          ...out,
          ...skip(id, () => `Skipped ${what}: Spotify ${given}, which cannot be right.`),
        ];
      }
      switch (sample.reason) {
        case 'ad':
          return [...out, ...skip(id, () => 'Skipped an ad.')];
        case 'episode':
          return [...out, ...skip(id, () => 'Skipped a podcast episode.')];
        case 'unsupported':
          return [...out, ...skip(id, () => notASong(id))];
        case 'no-track':
          return out;
      }
    }
    if (sample.kind !== 'track' || sample.state !== 'playing') return out;

    const { uri, kind, name, artist, album, albumArtist, durationSeconds } = sample.track;
    const track: TrackQuery = { uri, kind, name, artist, album, albumArtist, durationSeconds };
    const number = numbers.get(uri);
    if (number !== undefined) {
      return cameBack
        ? [...out, `Played again, recorded once: ${number}. ${artistAndTitle(artist, name)}`]
        : out;
    }
    recorded.push(track);
    numbers.set(uri, recorded.length);
    const local = kind === 'local' ? ' (local file)' : '';
    const knownId = options.known.get(uri);
    const known = knownId === undefined ? '' : `  [already in the file as "${knownId}"]`;
    return [...out, `${recorded.length}. ${describeTrack(track)}${local}${known}`];
  }

  return {
    take(line) {
      const message = parseHelperMessage(line);
      if (message === null) {
        const shown =
          line.length > LONGEST_SHOWN_LINE ? `${line.slice(0, LONGEST_SHOWN_LINE)}...` : line;
        return [`Ignored a line the helper should not print: ${shown}`];
      }
      if (message.type === 'sample') return onSample(message);
      // The decoder is shown every line, as it asks to be.
      decode(message);
      switch (message.type) {
        case 'hello':
        case 'connecting':
          return [];
        case 'not-running':
          return notRunning();
        case 'error':
          switch (unavailableReasonFor(message.number)) {
            case 'not-authorized':
              return notAuthorized();
            case 'not-running':
              return notRunning();
            case null:
              return failed(message.number, message.message);
          }
      }
    },
    tracks() {
      return [...recorded];
    },
  };
}
