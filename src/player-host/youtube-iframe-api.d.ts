/**
 * The part of the YouTube IFrame Player API this app uses, typed by hand from
 * https://developers.google.com/youtube/iframe_api_reference and
 * https://developers.google.com/youtube/player_parameters
 *
 * This file doubles as an allowlist. The rule is "documented parameters and methods only,
 * always muted", so:
 *   - only documented player parameters are listed (`mute` is not one, so it is absent);
 *   - `unMute()` and `setVolume()` are deliberately not declared: calling them is a type error.
 * Add a member only after checking that the reference documents it.
 */
declare namespace YT {
  interface PlayerVars {
    autoplay?: 0 | 1;
    controls?: 0 | 1;
    disablekb?: 0 | 1;
    enablejsapi?: 0 | 1;
    end?: number;
    fs?: 0 | 1;
    hl?: string;
    iv_load_policy?: 1 | 3;
    /** The embedding page's own origin. The reference says to always set it with the JS API. */
    origin?: string;
    playsinline?: 0 | 1;
    rel?: 0 | 1;
    start?: number;
  }

  interface PlayerEvent {
    target: Player;
  }

  /** `data` is a player state: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued. */
  interface OnStateChangeEvent extends PlayerEvent {
    data: number;
  }

  /** `data` is an error code: 2, 5, 100, 101, 150, or 153. */
  interface OnErrorEvent extends PlayerEvent {
    data: number;
  }

  /** `data` is the quality's name, such as `hd720`. */
  interface OnPlaybackQualityChangeEvent extends PlayerEvent {
    data: string;
  }

  /** `data` is the new speed, 1 for normal. */
  interface OnPlaybackRateChangeEvent extends PlayerEvent {
    data: number;
  }

  interface PlayerOptions {
    width?: number | string;
    height?: number | string;
    videoId?: string;
    playerVars?: PlayerVars;
    events?: {
      onReady?: (event: PlayerEvent) => void;
      onStateChange?: (event: OnStateChangeEvent) => void;
      onPlaybackQualityChange?: (event: OnPlaybackQualityChangeEvent) => void;
      onPlaybackRateChange?: (event: OnPlaybackRateChangeEvent) => void;
      onError?: (event: OnErrorEvent) => void;
    };
  }

  interface VideoByIdOptions {
    videoId: string;
    startSeconds?: number;
    endSeconds?: number;
  }

  class Player {
    constructor(element: string | HTMLElement, options: PlayerOptions);

    loadVideoById(options: VideoByIdOptions): void;
    cueVideoById(options: VideoByIdOptions): void;

    playVideo(): void;
    pauseVideo(): void;
    stopVideo(): void;
    seekTo(seconds: number, allowSeekAhead: boolean): void;

    mute(): void;
    isMuted(): boolean;

    getPlayerState(): number;
    getCurrentTime(): number;
    getDuration(): number;
    getAvailablePlaybackRates(): number[];
    getPlaybackRate(): number;
    setPlaybackRate(suggestedRate: number): void;

    destroy(): void;
  }
}

interface Window {
  /** Called by the IFrame API script once `YT.Player` exists. */
  onYouTubeIframeAPIReady?: () => void;
}
