/**
 * Where now-playing data comes from. Nothing here is specific to macOS or to Spotify's
 * AppleScript interface: the macOS adapter is one implementation, and Windows (SMTC), Linux
 * (MPRIS) or the Spotify Web API can be others without the song clock changing.
 */
import type { IdleReason, TrackInfo, UnavailableReason } from '@shared/now-playing';

export type PlayerState = 'playing' | 'paused' | 'stopped';

/**
 * One reading of the player. `at` is when it was taken, in epoch milliseconds; for a `track`
 * sample it is the moment `position` was true, as closely as the source can tell. It must be
 * wall-clock time (`Date.now()`), not a monotonic clock: the UI extrapolates from it with its
 * own `Date.now()`, and a monotonic clock stops while the Mac sleeps.
 *
 * A source never reports a reading it does not trust (for example one taken across a track
 * boundary): it drops it and reports the next one.
 */
export type NowPlayingSample =
  | { kind: 'unavailable'; reason: Exclude<UnavailableReason, 'starting'>; at: number }
  /** The player is running with nothing to show a video for: no track, an ad, a podcast. */
  | { kind: 'idle'; reason: IdleReason; state: PlayerState; at: number }
  | {
      kind: 'track';
      track: TrackInfo;
      state: PlayerState;
      /** Seconds into the track. */
      position: number;
      at: number;
    };

export interface NowPlayingSource {
  /** Starts reading. `onSample` is called for every reading until `stop`. */
  start(onSample: (sample: NowPlayingSample) => void): void;
  /** Stops reading and releases everything the source holds (processes, timers). */
  stop(): void;
  /**
   * Asks for a reading as soon as possible, because something is known to have changed. A
   * hint: a source that cannot hurry may ignore it.
   */
  pollNow(): void;
}
