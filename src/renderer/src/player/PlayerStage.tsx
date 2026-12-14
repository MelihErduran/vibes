import { useEffect } from 'react';
import { PLAYER_HOST_URL } from '@shared/app-identity';
import type { MatchMessage } from '../match/match-text';
import { correctPlayer, planPlayer } from './stage-plan';
import type { PlayerHost } from './usePlayerHost';

export interface PlayerStageProps {
  host: PlayerHost;
  /** The video to show, or null for none. */
  videoId: string | null;
  /** Is the player on screen (see usePlayerVisibility)? It plays only while it is. */
  onScreen: boolean;
  /** What to say in place of the player while there is no video; null leaves the stage empty. */
  message: MatchMessage | null;
}

/**
 * The area the video lives in. The player is letterboxed to the largest 16:9 rectangle that
 * fits and is never cropped. Nothing may be drawn over it (a YouTube requirement): anything
 * else on screen belongs outside this component's `.player` box.
 *
 * With no video to show, the player is stopped and hidden, and the message takes its place:
 * the two are never on screen together. The player stays in the page meanwhile, so the host
 * keeps its state and the next video loads without starting over. What the player is told and
 * when is decided in stage-plan.ts.
 */
export function PlayerStage({ host, videoId, onScreen, message }: PlayerStageProps) {
  const { frameRef, ready, send, status, loadedVideo } = host;

  useEffect(() => {
    const command = planPlayer({ ready, onScreen, videoId, loaded: loadedVideo() });
    if (command) send(command);
  }, [ready, onScreen, videoId, send, loadedVideo]);

  // The same rules, enforced on what the player is doing rather than on what it was told: if
  // it is ever found playing off screen, or with no video to show, whatever started it, it is
  // paused or stopped again.
  const state = status?.state;
  useEffect(() => {
    const command = correctPlayer({ ready, onScreen, videoId, state });
    if (command) send(command);
  }, [ready, onScreen, videoId, state, send]);

  const showPlayer = videoId !== null;
  return (
    <div className="stage">
      <div className="player" hidden={!showPlayer}>
        <iframe
          ref={frameRef}
          src={PLAYER_HOST_URL}
          title="Video player"
          allow="autoplay; encrypted-media; picture-in-picture"
        />
      </div>
      {!showPlayer && message && (
        <div className="stage-message" data-attention={message.needsAction} role="status">
          <p className="stage-message-title">{message.title}</p>
          <p className="stage-message-detail">{message.detail}</p>
        </div>
      )}
    </div>
  );
}
