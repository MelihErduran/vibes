/**
 * What the player is told and when, and when the resolver hears that a video cannot play: the
 * decisions behind PlayerStage and App, kept out of React so they can be tested
 * (stage-plan.test.ts).
 *
 * The rules they carry out (CLAUDE.md, YouTube):
 *
 * - A video is loaded, which starts it, only while the player is on screen
 *   (`usePlayerVisibility`). Off screen the player is paused and nothing new is loaded.
 * - With no video to show, the player is stopped, on screen or off, so that nothing can go on
 *   playing or be resumed. The stage then hides the player and says why in its place; the
 *   next video is loaded afresh.
 * - The same rules hold for what the player is found doing, whatever started it.
 */
import type { Match } from '@shared/match';
import { isVideoUnplayable, type HostCommand, type PlayerState } from '@shared/player-protocol';

/** The video to show for a match. Only a matched track has one. */
export function videoToShow(match: Match): string | null {
  return match.status === 'matched' ? match.video.videoId : null;
}

export interface PlayerPlanInput {
  /** The host page is running and listening. */
  ready: boolean;
  /** `usePlayerVisibility().onScreen`: the only state in which the player may play. */
  onScreen: boolean;
  /** The video to show, or null for none. */
  videoId: string | null;
  /** The video the host was last told to load; null before the first load and after a stop. */
  loaded: string | null;
}

/** The command that brings the player in line with what should be on screen, or null for none. */
export function planPlayer({
  ready,
  onScreen,
  videoId,
  loaded,
}: PlayerPlanInput): HostCommand | null {
  if (!ready) return null;
  if (videoId === null) return loaded === null ? null : { type: 'stop' };
  if (!onScreen) return { type: 'pause' };
  if (loaded !== videoId) return { type: 'load', videoId, startSeconds: 0 };
  return { type: 'play' };
}

export interface PlayerCheckInput {
  ready: boolean;
  onScreen: boolean;
  videoId: string | null;
  /** The state the player last reported, if it has reported one. */
  state: PlayerState | undefined;
}

/**
 * The correction for a player found playing (or buffering, about to play) when it should not
 * be: stopped if there is no video to show, paused if it is off screen. Null when all is well.
 */
export function correctPlayer({
  ready,
  onScreen,
  videoId,
  state,
}: PlayerCheckInput): HostCommand | null {
  if (!ready || (state !== 'playing' && state !== 'buffering')) return null;
  if (videoId === null) return { type: 'stop' };
  if (!onScreen) return { type: 'pause' };
  return null;
}

/**
 * A player error, as far as these decisions need it. The host's error event does not say which
 * video failed, so `usePlayerHost` pins each error on the video it had last told the host to
 * load (null if none).
 */
export interface PlayerFault {
  code: number;
  videoId: string | null;
}

/**
 * Whether an error should go to the resolver as "this video cannot play here", and as what.
 * Only errors that are the video's fault count (`isVideoUnplayable`; never 153, which is ours),
 * and only for the matched video that was loaded when the error came.
 */
export function unplayableReport(
  error: PlayerFault | null,
  match: Match,
): { videoId: string; code: number } | null {
  const videoId = error?.videoId ?? null;
  if (error === null || videoId === null || !isVideoUnplayable(error.code)) return null;
  if (match.status !== 'matched' || match.video.videoId !== videoId) return null;
  return { videoId, code: error.code };
}

/**
 * Wraps `report` so that the resolver hears about each failing video once. Call it with the
 * latest error and match whenever either changes.
 *
 * - Each error is judged once, against the match at the moment it arrived: called again with
 *   the same error (because the match changed since), it does nothing. Errors are told apart
 *   by identity, since every error the host reports is a new object.
 * - The same error for the same video again (the player can report one failure more than
 *   once) is not passed on while that video stays the match. Once the match has moved on, the
 *   video failing again is news, and is reported.
 */
export function createUnplayableReporter(
  report: (videoId: string, code: number) => void,
): (error: PlayerFault | null, match: Match) => void {
  let handled: PlayerFault | null = null;
  let reported: { videoId: string; code: number } | null = null;
  return (error, match) => {
    if (reported !== null && videoToShow(match) !== reported.videoId) reported = null;
    if (error === null || error === handled) return;
    handled = error;
    const unplayable = unplayableReport(error, match);
    if (unplayable === null) return;
    if (reported?.videoId === unplayable.videoId && reported.code === unplayable.code) return;
    reported = unplayable;
    report(unplayable.videoId, unplayable.code);
  };
}
