/**
 * The sync of the video with the song, in a row of its own under the match controls, never on
 * top of the player: the offset in force, nudges, "Song starts now", then for a loose clip a
 * "plays freely" tag, for a guess an
 * "unconfirmed sync" badge and "Sync is right", or "Reset" for the user's own offset, and at the
 * far end the output latency.
 *
 * These act on the video only. vibes sends Spotify nothing (D-020), so nothing here touches
 * playback. What to show and what each control sends is decided in sync-actions.ts; the words
 * are in sync-text.ts. A new offset comes back as a new match snapshot, a new latency as new sync
 * settings, and the lock follows either (useSyncLock).
 */
import { useId, useState } from 'react';
import type { Match } from '@shared/match';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type { HostStatus } from '@shared/player-protocol';
import type { SyncPhase } from '@shared/sync';
import {
  MAX_LATENCY_MS,
  NUDGES,
  latencyEntry,
  latencyText,
  songStartsNowOffset,
  syncActions,
} from './sync-actions';
import { SYNC_TEXT, formatOffset, nudgeLabel, nudgeTitle } from './sync-text';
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

  return (
    <section className="controls" aria-label={SYNC_TEXT.region}>
      {actions.shown && (
        <>
          <span className="controls-label" title={SYNC_TEXT.offset.title}>
            {SYNC_TEXT.offset.label}
          </span>
          <span className="controls-value" title={SYNC_TEXT.offset.title}>
            {video === null || actions.loose
              ? SYNC_TEXT.offset.none
              : formatOffset(video.offset.seconds)}
          </span>
          <span className="controls-group" role="group" aria-label={SYNC_TEXT.nudges}>
            {NUDGES.map((delta) => (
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
            ))}
          </span>
          <button
            type="button"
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
           * move under the pointer: the first nudge of a guess makes it the user's, and the
           * badge and "Sync is right" give way to "Reset".
           */}
          {actions.loose && (
            <span className="controls-tag" title={SYNC_TEXT.loose.title}>
              {SYNC_TEXT.loose.label}
            </span>
          )}
          {actions.unconfirmed && (
            <span className="controls-tag" title={SYNC_TEXT.unconfirmed.title}>
              {SYNC_TEXT.unconfirmed.label}
            </span>
          )}
          {confirm && (
            <button
              type="button"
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
      <LatencyForm seconds={latency} />
    </section>
  );
}

interface LatencyFormProps {
  /** The output latency in force. */
  seconds: number;
}

/**
 * The output latency, in milliseconds, for the whole app. What is typed is carried out on Return
 * or on leaving the field; something that is not a latency vibes takes is refused, marked and
 * not sent, and Escape puts back the value in force. The new latency arrives as new settings.
 */
function LatencyForm({ seconds }: LatencyFormProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => latencyText(seconds));
  const [invalid, setInvalid] = useState(false);
  // When the latency in force changes (the main process kept a new one), the field shows it.
  const [shown, setShown] = useState(seconds);
  if (shown !== seconds) {
    setShown(seconds);
    setDraft(latencyText(seconds));
    setInvalid(false);
  }

  const commit = (): void => {
    const entry = latencyEntry(draft, seconds);
    if (entry.kind === 'invalid') {
      setInvalid(true);
      return;
    }
    setDraft(String(entry.ms));
    setInvalid(false);
    if (entry.kind === 'set') window.vibes.setOutputLatency(entry.seconds);
  };

  return (
    <form
      className="controls-form controls-latency"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      {invalid && (
        <span className="controls-note" data-bad="true" role="status">
          {SYNC_TEXT.latency.invalid}
        </span>
      )}
      <label className="controls-label" htmlFor={id} title={SYNC_TEXT.latency.title}>
        {SYNC_TEXT.latency.label}
      </label>
      <input
        id={id}
        type="number"
        className="controls-number"
        min={0}
        max={MAX_LATENCY_MS}
        step={1}
        inputMode="numeric"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          setDraft(latencyText(seconds));
          setInvalid(false);
        }}
        aria-invalid={invalid}
        title={SYNC_TEXT.latency.title}
        autoComplete="off"
      />
      <span className="controls-label">{SYNC_TEXT.latency.unit}</span>
    </form>
  );
}
