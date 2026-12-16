/**
 * What the stage shows, and when the resolver hears that a video cannot play: the decisions
 * behind PlayerStage and App, kept out of React so they can be tested (stage-plan.test.ts).
 *
 * What the player is told, and when, is the sync lock's business alone
 * (src/renderer/src/sync/sync-engine.ts). It keeps the rules of CLAUDE.md: a video is loaded or
 * played only while the player is on screen, off screen it is paused, and with no video to show
 * it is stopped, so that nothing can go on playing or be resumed. Here it is only decided what
 * the stage shows in the meantime.
 */
import type { Match } from '@shared/match';
import { isVideoUnplayable } from '@shared/player-protocol';
import type { SyncView } from '../sync/sync-driver';

/** The video to show for a match. Only a matched track has one. */
export function videoToShow(match: Match): string | null {
  return match.status === 'matched' ? match.video.videoId : null;
}

/**
 * What the stage shows: the player, or a message in its place, never both.
 *
 * - `player`: there is a video, and the song is within it.
 * - `video-over`: the song has gone past the end of its video. The lock has stopped the player
 *   before YouTube's end screen; the song goes on without it.
 * - `no-video`: the song has no video (or there is no song): the match says why.
 *
 * The lock's phase counts only for the video it is about: a new video does not inherit the end
 * of the one before.
 */
export type StageContent = 'player' | 'video-over' | 'no-video';

export function stageContent(
  videoId: string | null,
  lock: Pick<SyncView, 'phase' | 'videoId'>,
): StageContent {
  if (videoId === null) return 'no-video';
  return lock.phase === 'over' && lock.videoId === videoId ? 'video-over' : 'player';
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
