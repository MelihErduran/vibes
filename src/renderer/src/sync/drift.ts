/**
 * Where the song is, where the video is, and how far apart they are, read straight from the last
 * status: the numbers the debug panel shows.
 *
 *   drift = video time - (song position + offset - output latency)
 *
 * in milliseconds; positive means the video is ahead. `offset` is the number of seconds into
 * the video where the song's 0:00 lands, and the output latency how long the listener hears the
 * song after Spotify plays it (src/shared/sync.ts). This is the raw reading of one status; the
 * sync lock judges its own drift from several, and only from statuses it believes
 * (sync-observe.ts), so the two differ while it settles.
 *
 * Pure, with the time passed in (drift.test.ts). Neither clock is polled for this: the song
 * comes as a clock anchor and the video as the player host's last status report, and both
 * are extrapolated to the same instant.
 */
import type { ClockAnchor } from '@shared/now-playing';
import type { HostStatus } from '@shared/player-protocol';
import { videoPositionFor } from '@shared/sync';
import { displayPosition } from '../now-playing/song-position';

/**
 * Seconds into the video at `nowMs`. The player host reports `videoTime` together with the
 * moment it read it (`sampledAt`, epoch ms); while the player is playing, the video advances
 * with the wall clock from there (measured in M0 within about 1.5 ms: docs/DECISIONS.md,
 * D-012). In any other state it stands still.
 */
export function videoTimeAt(status: HostStatus, nowMs: number): number {
  if (status.state !== 'playing') return status.videoTime;
  const time = Math.max(0, status.videoTime + (nowMs - status.sampledAt) / 1000);
  return status.duration > 0 ? Math.min(time, status.duration) : time;
}

export interface SyncInput {
  /** The song Spotify is playing, or null when it is playing nothing vibes follows. */
  song: { anchor: ClockAnchor; durationSeconds: number } | null;
  /** The player's last status report, or null when there is no video (or it failed). */
  video: HostStatus | null;
  offsetSeconds: number;
  outputLatencySeconds: number;
  /** The caller's idea of now, in epoch ms. It may be a little stale: see below. */
  nowMs: number;
}

export interface SyncReadout {
  /** Seconds into the song, or null with no song. */
  songTime: number | null;
  /** Seconds into the video, or null with no video. */
  videoTime: number | null;
  /** Whole milliseconds; null unless there is both a song and a video. */
  driftMs: number | null;
}

/**
 * Reads both clocks at one instant: `nowMs`, or the newer of the two samples if either is
 * more recent than that (the caller's clock ticks a few times a second, so a sample can be
 * newer). While both play, both advance at the same rate and the drift does not depend on the
 * instant, as long as it is the same one for both; while only one plays, the latest instant
 * known is the best guess at now. Either way neither clock is ever read backwards.
 */
export function readSync({
  song,
  video,
  offsetSeconds,
  outputLatencySeconds,
  nowMs,
}: SyncInput): SyncReadout {
  const instant = Math.max(
    nowMs,
    song?.anchor.at ?? Number.NEGATIVE_INFINITY,
    video?.sampledAt ?? Number.NEGATIVE_INFINITY,
  );
  const songTime = song ? displayPosition(song.anchor, song.durationSeconds, instant) : null;
  const videoTime = video ? videoTimeAt(video, instant) : null;
  if (songTime === null || videoTime === null) return { songTime, videoTime, driftMs: null };
  const should = videoPositionFor(songTime, offsetSeconds, outputLatencySeconds);
  const driftMs = Math.round((videoTime - should) * 1000);
  // Float noise can round to -0, which would print as a signed zero.
  return { songTime, videoTime, driftMs: driftMs === 0 ? 0 : driftMs };
}
