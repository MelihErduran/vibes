import type { RefObject } from 'react';
import { PLAYER_HOST_URL } from '@shared/app-identity';
import { Artwork } from '../art/Artwork';
import { VIDEO_SOURCE, type MatchMessage } from '../match/match-text';

export interface PlayerStageProps {
  /** `PlayerHost.frameRef`: the frame the player host page runs in. */
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** Show the player (stage-plan.ts, `stageContent`); otherwise the album art takes its place. */
  showPlayer: boolean;
  /** Cover the whole stage, with the player's edges cut off (player-box.ts). */
  fills: boolean;
  /** Leave room at the foot for the strip: one that stays, or one under the cover (strip-place.ts). */
  makeRoom: boolean;
  /** The player's frame takes the mouse, and YouTube answers it (strip-presence.ts). */
  takesMouse: boolean;
  /** Name YouTube under the player, as the video's source (D-068). */
  namesSource: boolean;
  /** There is a song: its cover, or null when Spotify gives none. Without a song, undefined. */
  artworkUrl: string | null | undefined;
  /** Why there is no video, under the cover; null for nothing to say. */
  message: MatchMessage | null;
}

/**
 * The area the video lives in. The player is letterboxed to the largest 16:9 rectangle that
 * fits and is never cropped, unless the user chose to fill a display that is taller (D-075).
 * Nothing may be drawn over it (a YouTube requirement): anything else on screen belongs outside
 * this component's `.player` box. The one exception is the strip in full screen, where there is no
 * other place for it (strip-place.ts, D-074).
 *
 * When the song has no video, or has gone past the end of its video, the player is hidden and
 * the album art takes its place, with a line under it that says why: cover and player are never
 * on screen together. The player stays in the
 * page meanwhile, so the host keeps its state and the next video loads without starting over.
 * This component only shows things: what the player is told, and when, is the sync lock's
 * business (src/renderer/src/sync/useSyncLock.ts), and it has stopped the player by then.
 */
export function PlayerStage({
  frameRef,
  showPlayer,
  fills,
  makeRoom,
  takesMouse,
  namesSource,
  artworkUrl,
  message,
}: PlayerStageProps) {
  return (
    <div
      className="stage"
      data-fills={fills}
      data-make-room={makeRoom}
      data-takes-mouse={takesMouse}
    >
      <div className="player" hidden={!showPlayer}>
        <iframe
          ref={frameRef}
          src={PLAYER_HOST_URL}
          title="Video player"
          allow="autoplay; encrypted-media; picture-in-picture"
        />
      </div>
      {showPlayer && namesSource && <p className="player-source">{VIDEO_SOURCE}</p>}
      {!showPlayer && artworkUrl !== undefined && (
        <div className="cover-stage">
          <Artwork url={artworkUrl} className="cover" />
          {message && (
            <div className="stage-message" data-attention={message.needsAction} role="status">
              <p className="stage-message-title">{message.title}</p>
              <p className="stage-message-detail">{message.detail}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
