/**
 * What the window says about the sync lock: the message in place of the player once the video
 * has ended, and every label and explanation of the sync controls. All in one place, neutral and
 * short, because the wording is Melih's to change (as the match's is, in match-text.ts). Pure
 * (sync-text.test.ts).
 */
import { MAX_OFFSET_SECONDS, MAX_OUTPUT_LATENCY_SECONDS } from '@shared/sync';
import type { MatchMessage } from '../match/match-text';

/** In place of the player when the song has gone past the end of its video. */
export const VIDEO_OVER: MatchMessage = {
  title: 'The video has ended',
  detail: 'The song plays on in Spotify.',
  needsAction: false,
};

export const SYNC_TEXT = {
  /** The button that opens the drawer with these controls and the match's. */
  drawer: {
    label: 'Video and sync',
    title: 'Wrong video, a link to pin, the offset and the lyrics’ times',
  },
  /** The controls row, for assistive technology. */
  region: 'Sync of the video with the song',
  offset: {
    label: 'Offset',
    title: 'How far into the video the song’s 0:00 lands, in seconds. Type one, or use the buttons',
    /** While the song has no video, or one that plays freely. */
    none: '—',
    /** In place of the title when what was typed is not an offset vibes takes. */
    invalid: `Enter a number of seconds, up to ${String(MAX_OFFSET_SECONDS)} either way`,
  },
  loose: {
    label: 'plays freely',
    title:
      'A live or studio clip is another performance of the song, so it is not kept in time. ' +
      '“Song starts now” keeps it in time all the same.',
  },
  unconfirmed: {
    label: 'unconfirmed sync',
    title: 'vibes guessed where the song starts in this video',
  },
  nudges: 'Move the video against the song',
  songStartsNow: {
    label: 'Song starts now',
    title: 'Press when you see the song begin in the video: that frame becomes the song’s 0:00',
  },
  confirm: { label: 'Sync is right', title: 'Keep this offset for this video' },
  reset: { label: 'Reset', title: 'Forget your offset and go back to vibes’s own' },
  latency: {
    label: 'Output latency',
    unit: 'ms',
    title:
      'How long after Spotify plays a sound you hear it: 0 for wired, more for Bluetooth or ' +
      'AirPlay. The video waits this long.',
    /** Next to the field when what was typed is not a latency vibes takes. */
    invalid: `Enter a number from 0 to ${String(MAX_OUTPUT_LATENCY_SECONDS * 1000)}`,
  },
} as const;

/** The minus sign, not a hyphen. */
const MINUS = '−';

/** Seconds as a nudge's label: `+0.1 s`, `−1 s`. */
export function nudgeLabel(deltaSeconds: number): string {
  return `${deltaSeconds < 0 ? MINUS : '+'}${String(Math.abs(deltaSeconds))} s`;
}

/**
 * What a nudge does, in words, for its title and its accessible name. Plus moves the video
 * ahead: it shows a later moment of itself at the same moment of the song.
 */
export function nudgeTitle(deltaSeconds: number): string {
  const amount = `${String(Math.abs(deltaSeconds))} s`;
  return deltaSeconds < 0
    ? `Video is early: move it back by ${amount}`
    : `Video is late: move it ahead by ${amount}`;
}

/**
 * The offset in force as signed seconds, to the millisecond, without trailing zeros:
 * `+12.345 s`, `+1.2 s`, `−0.5 s`, `0.0 s`.
 */
export function formatOffset(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  if (ms === 0) return '0.0 s';
  const whole = Math.floor(Math.abs(ms) / 1000);
  const fraction = String(Math.abs(ms) % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${ms < 0 ? MINUS : '+'}${String(whole)}.${fraction === '' ? '0' : fraction} s`;
}
