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
 * `load` plays the video once it has loaded. `stop` is for when there is no video to show: the
 * player stops and drops the current video (and any it was about to load), so nothing can
 * resume it; the next video comes with a new `load`.
 */
export type HostCommand =
  | { type: 'hello' }
  | { type: 'load'; videoId: string; startSeconds: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'stop' }
  | { type: 'seek'; seconds: number };

export interface HostStatus {
  state: PlayerState;
  /** Seconds into the video, from getCurrentTime(). */
  videoTime: number;
  /** Seconds; 0 until the video's metadata is known. */
  duration: number;
  muted: boolean;
  /** When `videoTime` was read: epoch milliseconds with sub-millisecond precision. */
  sampledAt: number;
}

/** Host -> UI. */
export type HostEvent =
  { type: 'ready' } | { type: 'status'; status: HostStatus } | { type: 'error'; code: number };

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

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

/** Wraps a message for postMessage. */
export function envelope<T extends HostCommand | HostEvent>(
  message: T,
): T & { channel: typeof PLAYER_CHANNEL } {
  return { ...message, channel: PLAYER_CHANNEL };
}

function unwrap(data: unknown): Record<string, unknown> | null {
  if (!isRecord(data) || data.channel !== PLAYER_CHANNEL || typeof data.type !== 'string') {
    return null;
  }
  return data;
}

export function parseHostCommand(data: unknown): HostCommand | null {
  const message = unwrap(data);
  if (!message) return null;
  switch (message.type) {
    case 'hello':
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
  const { state, videoTime, duration, muted, sampledAt } = value;
  if (
    typeof state !== 'string' ||
    !PLAYER_STATES.includes(state as PlayerState) ||
    !isSeconds(videoTime) ||
    !isSeconds(duration) ||
    typeof muted !== 'boolean' ||
    !isFiniteNumber(sampledAt)
  ) {
    return null;
  }
  return { state: state as PlayerState, videoTime, duration, muted, sampledAt };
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
