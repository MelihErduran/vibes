import type { RefObject } from 'react';
import { PLAYER_HOST_URL } from '@shared/app-identity';
import type { MatchMessage } from '../match/match-text';

export interface PlayerStageProps {
  /** `PlayerHost.frameRef`: the frame the player host page runs in. */
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** Show the player (stage-plan.ts, `stageContent`); otherwise the message takes its place. */
  showPlayer: boolean;
  /** What to say in place of the player; null leaves the stage empty. */
  message: MatchMessage | null;
}

/**
 * The area the video lives in. The player is letterboxed to the largest 16:9 rectangle that
 * fits and is never cropped. Nothing may be drawn over it (a YouTube requirement): anything
 * else on screen belongs outside this component's `.player` box.
 *
 * When the song has no video, or has gone past the end of its video, the player is hidden and
 * the message takes its place: the two are never on screen together. The player stays in the
 * page meanwhile, so the host keeps its state and the next video loads without starting over.
 * This component only shows things: what the player is told, and when, is the sync lock's
 * business (src/renderer/src/sync/useSyncLock.ts), and it has stopped the player by then.
 */
export function PlayerStage({ frameRef, showPlayer, message }: PlayerStageProps) {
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
