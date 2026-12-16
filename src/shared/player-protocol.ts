/**
 * Messages between the UI (vibes://app) and the player host (vibes://player).
 *
 * The player host is the only page that runs YouTube's script, so the UI treats everything
 * coming from it as untrusted input: `parseHostEvent` accepts exactly the shapes below and
 * nothing else. The host validates commands the same way.
 */

export const PLAYER_CHANNEL = 'vibes-player';

/** Player states of the IFrame API, by name. */
export type PlayerState = 'unstarted' | 'ended' | 'playing' | 'paused' | 'buffering' | 'cued';

const PLAYER_STATES: readonly PlayerState[] = [
  'unstarted',
  'ended',
  'playing',
  'paused',
  'buffering',
  'cued',
];

/** IFrame API state numbers (the `data` of onStateChange). */
const STATE_BY_CODE: Readonly<Record<number, PlayerState>> = {
  [-1]: 'unstarted',
  0: 'ended',
  1: 'playing',
  2: 'paused',
  3: 'buffering',
  5: 'cued',
};

export function playerStateFromCode(code: number): PlayerState {
  return STATE_BY_CODE[code] ?? 'unstarted';
}

/**
 * UI -> host.
 *
 * `speed` plays at another speed for a moment and then at the normal one again, which moves the
 * video a little without the title YouTube shows after a seek (D-064). The host ends it by itself,
 * and at once when any other command comes, so nothing can leave the video at the wrong speed.
 *
 * `hello` comes first, and says whether the player shows YouTube's own controls. That is fixed when
 * the player is created, so it holds for as long as the page does.
 *
 * `load` plays the video once it has loaded. `stop` is for when there is no video to show: the
 * player stops and drops the current video (and any it was about to load), so nothing can
 * resume it; the next video comes with a new `load`.
 */
export type HostCommand =
  | { type: 'hello'; controls: boolean }
  | { type: 'load'; videoId: string; startSeconds: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'stop' }
  | { type: 'seek'; seconds: number }
  | { type: 'speed'; rate: OtherSpeed; durationMs: number };

/** The speeds beside the normal one that the lock uses: the nearest ones YouTube offers. */
export type OtherSpeed = 0.75 | 1.25;

/** The longest the video may play at another speed in one go. */
export const MAX_SPEED_MS = 2_000;

/**
 * A command as it travels: numbered by the sender, 1, 2, 3 and so on. Every status says which
 * number it comes after (`HostStatus.seq`), so the UI can tell a report about the player as it
 * was before a command from one about what the command did. `hello` is a handshake, not a
 * command to the player, and is numbered 0.
 */
export interface NumberedCommand {
  seq: number;
  command: HostCommand;
}

export interface HostStatus {
  /**
   * The number of the last command given to YouTube's player before this was read; 0 before the
   * first. The player acts on a command a little later, so the first status with a new number
   * may still show the player as it was.
   */
  seq: number;
  state: PlayerState;
  /** Seconds into the video, from getCurrentTime(). */
  videoTime: number;
  /** Seconds; 0 until the video's metadata is known. */
  duration: number;
  muted: boolean;
  /**
   * When `videoTime` was read: epoch milliseconds by the wall clock (`Date.now()`), the clock the
   * song's anchors use. Not `performance.now()`: that one may stop while the Mac sleeps, and the
   * two clocks would then disagree by the length of the nap.
   */
  sampledAt: number;
}

/** Host -> UI. */
export type HostEvent =
  | { type: 'ready' }
  | { type: 'status'; status: HostStatus }
  /** The quality YouTube has chosen, in its own words (`hd720`). Nobody can ask for another. */
  | { type: 'quality'; quality: string }
  | { type: 'error'; code: number };

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const QUALITY = /^[a-z0-9]{1,16}$/;

export function isVideoId(value: unknown): value is string {
  return typeof value === 'string' && VIDEO_ID.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A time in seconds that a video could plausibly have: finite, not negative, under 24 h. */
function isSeconds(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value < 86_400;
}

/** The number of a command: a whole number from 0. */
function isSeq(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** Wraps an event for postMessage. */
export function envelope(message: HostEvent): HostEvent & { channel: typeof PLAYER_CHANNEL } {
  return { ...message, channel: PLAYER_CHANNEL };
}

/** Wraps a numbered command for postMessage. */
export function commandEnvelope({
  seq,
  command,
}: NumberedCommand): HostCommand & { seq: number; channel: typeof PLAYER_CHANNEL } {
  return { ...command, seq, channel: PLAYER_CHANNEL };
}

function unwrap(data: unknown): Record<string, unknown> | null {
  if (!isRecord(data) || data.channel !== PLAYER_CHANNEL || typeof data.type !== 'string') {
    return null;
  }
  return data;
}

export function parseHostCommand(data: unknown): NumberedCommand | null {
  const message = unwrap(data);
  if (!message || !isSeq(message.seq)) return null;
  const command = parseCommand(message);
  return command && { seq: message.seq, command };
}

function parseCommand(message: Record<string, unknown>): HostCommand | null {
  switch (message.type) {
    case 'hello':
      return typeof message.controls === 'boolean'
        ? { type: 'hello', controls: message.controls }
        : null;
    case 'play':
    case 'pause':
    case 'stop':
      return { type: message.type };
    case 'load':
      return isVideoId(message.videoId) && isSeconds(message.startSeconds)
        ? { type: 'load', videoId: message.videoId, startSeconds: message.startSeconds }
        : null;
    case 'seek':
      return isSeconds(message.seconds) ? { type: 'seek', seconds: message.seconds } : null;
    case 'speed': {
      const { rate, durationMs } = message;
      if (rate !== 0.75 && rate !== 1.25) return null;
      return isFiniteNumber(durationMs) && durationMs > 0 && durationMs <= MAX_SPEED_MS
        ? { type: 'speed', rate, durationMs }
        : null;
    }
    default:
      return null;
  }
}

export function parseHostEvent(data: unknown): HostEvent | null {
  const message = unwrap(data);
  if (!message) return null;
  switch (message.type) {
    case 'ready':
      return { type: 'ready' };
    case 'error':
      return Number.isInteger(message.code)
        ? { type: 'error', code: message.code as number }
        : null;
    case 'quality':
      return typeof message.quality === 'string' && QUALITY.test(message.quality)
        ? { type: 'quality', quality: message.quality }
        : null;
    case 'status': {
      const status = parseHostStatus(message.status);
      return status ? { type: 'status', status } : null;
    }
    default:
      return null;
  }
}

/** Validates the fields of a status report, ignoring any others. */
export function parseHostStatus(value: unknown): HostStatus | null {
  if (!isRecord(value)) return null;
  const { seq, state, videoTime, duration, muted, sampledAt } = value;
  if (
    !isSeq(seq) ||
    typeof state !== 'string' ||
    !PLAYER_STATES.includes(state as PlayerState) ||
    !isSeconds(videoTime) ||
    !isSeconds(duration) ||
    typeof muted !== 'boolean' ||
    !isFiniteNumber(sampledAt)
  ) {
    return null;
  }
  return { seq, state: state as PlayerState, videoTime, duration, muted, sampledAt };
}

/** What the IFrame API's onError codes mean, in the words of its documentation. */
export function describePlayerError(code: number): string {
  switch (code) {
    case 2:
      return 'invalid parameter (bad video id?)';
    case 5:
      return 'the video cannot be played in an HTML5 player';
    case 100:
      return 'video not found (removed or private)';
    case 101:
    case 150:
      return 'the owner does not allow this video in embedded players';
    case 153:
      return 'missing Referer / API client identification';
    default:
      return `unknown player error ${code}`;
  }
}

/** Errors that mean "this video will never play here": step to the next candidate. */
export function isVideoUnplayable(code: number): boolean {
  return code === 2 || code === 5 || code === 100 || code === 101 || code === 150;
}
