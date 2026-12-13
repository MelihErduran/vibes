import { useEffect, useRef } from 'react';
import { PLAYER_HOST_URL } from '@shared/app-identity';
import type { PlayerHost } from './usePlayerHost';

export interface PlayerStageProps {
  host: PlayerHost;
  /** The video to show, or null for none. */
  videoId: string | null;
  /** Is the player on screen (see usePlayerVisibility)? It plays only while it is. */
  onScreen: boolean;
}

/**
 * The area the video lives in. The player is letterboxed to the largest 16:9 rectangle that
 * fits and is never cropped. Nothing may be drawn over it (a YouTube requirement): anything
 * else on screen belongs outside this component's `.player` box.
 */
export function PlayerStage({ host, videoId, onScreen }: PlayerStageProps) {
  const { frameRef, ready, send, status } = host;
  const loadedVideo = useRef<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    if (!onScreen) {
      // No background playback: off screen means paused, and nothing new is loaded.
      send({ type: 'pause' });
      return;
    }
    if (videoId !== null && loadedVideo.current !== videoId) {
      loadedVideo.current = videoId;
      send({ type: 'load', videoId, startSeconds: 0 });
    } else {
      send({ type: 'play' });
    }
  }, [ready, onScreen, videoId, send]);

  // The same rule, enforced on what the player is doing rather than on what it was told: if
  // it is ever found playing off screen, whatever started it, it is paused again.
  const playerState = status?.state;
  useEffect(() => {
    if (ready && !onScreen && (playerState === 'playing' || playerState === 'buffering')) {
      send({ type: 'pause' });
    }
  }, [ready, onScreen, playerState, send]);

  return (
    <div className="stage">
      <div className="player">
        <iframe
          ref={frameRef}
          src={PLAYER_HOST_URL}
          title="Video player"
          allow="autoplay; encrypted-media; picture-in-picture"
        />
      </div>
    </div>
  );
}
