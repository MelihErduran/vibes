/**
 * Spotify's own "something changed" announcement on macOS: the distributed notification
 * `com.spotify.client.PlaybackStateChanged` (docs/DECISIONS.md, D-011). In M0 it arrived on
 * every track change, up to 250 ms before a 4 Hz poll noticed. Whether it also comes on pause
 * and on seek has not been seen yet; the trace logs every one so a live test can find out.
 *
 * It is a trigger only. Its payload carries the track, the state and the position, but the
 * song clock never sees any of it: the app answers a notification by asking the source for a
 * reading now, so there is one source of truth, read the same way every time. What is parsed
 * here is for the trace.
 *
 * Electron's `systemPreferences` comes in as the two methods used, so this is tested without
 * Electron.
 */

export const SPOTIFY_PLAYBACK_CHANGED = 'com.spotify.client.PlaybackStateChanged';

/** The part of Electron's `systemPreferences` (macOS only) this needs. */
export interface DistributedNotifications {
  /** Returns an id for `unsubscribeNotification`. */
  subscribeNotification(
    event: string,
    callback: (event: string, userInfo: unknown, object: string) => void,
  ): number;
  unsubscribeNotification(id: number): void;
}

/** What is read from a notification. Each field is null when missing or not of the expected type. */
export interface SpotifyNotice {
  /** As Spotify spells it, for example "Playing", "Paused" or "Stopped". */
  state: string | null;
  /** Seconds into the track, as Spotify reports it. */
  position: number | null;
  /** `spotify:track:...`. */
  trackId: string | null;
}

/** A player state longer than this is not one; it is cut rather than trusted. */
const MAX_STATE_LENGTH = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pulls the player state, position and track id out of a notification's `userInfo`, which is
 * taken as unknown: it is another app's data. Everything else in it (name, artist, album,
 * duration) is ignored.
 */
export function parseSpotifyNotice(userInfo: unknown): SpotifyNotice {
  if (!isRecord(userInfo)) return { state: null, position: null, trackId: null };
  const state = userInfo['Player State'];
  const position = userInfo['Playback Position'];
  const trackId = userInfo['Track ID'];
  return {
    state: typeof state === 'string' ? state.slice(0, MAX_STATE_LENGTH) : null,
    position: typeof position === 'number' && Number.isFinite(position) ? position : null,
    trackId: typeof trackId === 'string' && trackId !== '' ? trackId : null,
  };
}

/**
 * Calls `onNotice` for every PlaybackStateChanged notification until the returned function is
 * called. macOS only: elsewhere Electron has no `subscribeNotification`.
 */
export function subscribeSpotifyPlaybackChanged(
  notifications: DistributedNotifications,
  onNotice: (notice: SpotifyNotice) => void,
): () => void {
  let subscribed = true;
  const id = notifications.subscribeNotification(SPOTIFY_PLAYBACK_CHANGED, (_event, userInfo) => {
    if (subscribed) onNotice(parseSpotifyNotice(userInfo));
  });
  return () => {
    if (!subscribed) return;
    subscribed = false;
    notifications.unsubscribeNotification(id);
  };
}
