/**
 * The sync of the video with the song, the first row of the drawer over the strip, never on top of
 * the player: the offset in force, which can be typed, between its nudges, "Song starts now", then
 * for a loose clip "plays freely", for a guess "unconfirmed sync" and "Sync is right", or "Reset"
 * for the user's own offset. The output latency, which is the app's and not the video's, is in the
 * settings window.
 *
 * These act on the video only. vibes sends Spotify nothing (D-020), so nothing here touches
 * playback. What to show and what each control sends is decided in sync-actions.ts; the words
 * are in sync-text.ts. A new offset comes back as a new match snapshot, a new latency as new sync
 * settings, and the lock follows either (useSyncLock).
 */
import type { Match } from '@shared/match';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type { HostStatus } from '@shared/player-protocol';
import { isOffsetSeconds, type SyncPhase } from '@shared/sync';
import { NUDGES, songStartsNowOffset, syncActions } from './sync-actions';
import { SecondsField } from './SecondsField';
import { SYNC_TEXT, nudgeLabel, nudgeTitle } from './sync-text';
import type { SyncSettingsState } from './useSyncSettings';

export interface SyncControlsProps {
  match: Match;
  /** What the lock is doing: "Song starts now" needs a frame on screen. */
  phase: SyncPhase;
  /** The player's last status, for the frame on screen. */
  status: HostStatus | null;
  nowPlaying: NowPlayingSnapshot;
  settings: SyncSettingsState;
}

export function SyncControls({ match, phase, status, nowPlaying, settings }: SyncControlsProps) {
  const actions = syncActions(match, phase);
  const { video, confirm, reset } = actions;
  const { playback } = nowPlaying;
  const latency = settings.settings.outputLatencySeconds;

  const nudges = (deltas: readonly number[]) =>
    deltas.map((delta) => (
      <button
        key={delta}
        type="button"
        disabled={!actions.nudges}
        title={nudgeTitle(delta)}
        aria-label={nudgeTitle(delta)}
        onClick={() => {
          if (video) window.vibes.nudgeOffset(video.trackUri, video.videoId, delta);
        }}
      >
        {nudgeLabel(delta)}
      </button>
    ));

  return (
    <section className="drawer-row" aria-label={SYNC_TEXT.region} hidden={!actions.shown}>
      {actions.shown && (
        <>
          {/* Keyed, so that what is being typed for one video is never kept for the next. */}
          <SecondsField
            key={video === null ? 'none' : `${video.trackUri} ${video.videoId}`}
            label={SYNC_TEXT.offset.label}
            title={SYNC_TEXT.offset.title}
            invalidTitle={SYNC_TEXT.offset.invalid}
            isAllowed={isOffsetSeconds}
            seconds={video === null || actions.loose ? null : video.offset.seconds}
            disabled={video === null}
            stepper={{
              name: SYNC_TEXT.nudges,
              before: nudges(NUDGES.filter((delta) => delta < 0)),
              after: nudges(NUDGES.filter((delta) => delta > 0)),
            }}
            onSet={(seconds) => {
              if (video) window.vibes.setOffset(video.trackUri, video.videoId, seconds);
            }}
          />
          <button
            type="button"
            className="text-button"
            disabled={!actions.songStartsNow}
            title={SYNC_TEXT.songStartsNow.title}
            onClick={() => {
              if (!video) return;
              const seconds = songStartsNowOffset({
                status,
                // Where the song is says nothing about where a loose clip is.
                anchor: playback.status === 'track' && !actions.loose ? playback.anchor : null,
                offsetSeconds: video.offset.seconds,
                outputLatencySeconds: latency,
                nowMs: Date.now(),
              });
              if (seconds !== null) window.vibes.setOffset(video.trackUri, video.videoId, seconds);
            }}
          >
            {SYNC_TEXT.songStartsNow.label}
          </button>
          {/*
           * What comes and goes stays after the nudges and "Song starts now", so that they never
           * move under the pointer: the first nudge of a guess makes it the user's, and
           * "unconfirmed sync" and "Sync is right" give way to "Reset".
           */}
          {actions.loose && (
            <span className="sync-state" data-quiet="true" title={SYNC_TEXT.loose.title}>
              {SYNC_TEXT.loose.label}
            </span>
          )}
          {actions.unconfirmed && (
            <span className="sync-state" title={SYNC_TEXT.unconfirmed.title}>
              {SYNC_TEXT.unconfirmed.label}
            </span>
          )}
          {confirm && (
            <button
              type="button"
              className="text-button text-button-main"
              title={SYNC_TEXT.confirm.title}
              onClick={() => {
                window.vibes.confirmOffset(confirm.trackUri, confirm.videoId);
              }}
            >
              {SYNC_TEXT.confirm.label}
            </button>
          )}
          {reset && (
            <button
              type="button"
              className="text-button"
              title={SYNC_TEXT.reset.title}
              onClick={() => {
                window.vibes.resetOffset(reset.trackUri, reset.videoId);
              }}
            >
              {SYNC_TEXT.reset.label}
            </button>
          )}
        </>
      )}
    </section>
  );
}
