/**
 * The now-playing strip: album art, track, artist and album, the song clock, whether Spotify is
 * playing, and at its foot a thin progress line. The line has no knob: vibes shows Spotify's place
 * in the song and never moves it. When there is no song the strip says why instead.
 *
 * It sits in its own row under the player stage. In full screen it comes and goes, and lies over
 * the foot of the player where there is no other place for it (layout/strip-place.ts, D-074).
 * vibes only reflects what Spotify does, so nothing here controls playback; the buttons at its
 * end (`children`) are about vibes's own window. In the mini player the strip is also what the
 * window is dragged by (styles.css).
 */
import type { ReactNode } from 'react';
import type { ClockAnchor, Playback, TrackInfo } from '@shared/now-playing';
import { Artwork } from '../art/Artwork';
import { describeEmptyState } from './empty-state';
import { displayPosition, progressFraction } from './song-position';
import { formatClock } from './time-format';
import { useNow } from './useNow';

/**
 * How often the clock is redrawn while a song plays. The text changes once a second; the
 * progress line glides between redraws with a CSS transition of the same length.
 */
const CLOCK_TICK_MS = 250;

export interface NowPlayingProps {
  playback: Playback;
  /** A development build: the macOS permission message points at the terminal instead. */
  devBuild: boolean;
  /** A word beside the song's name, such as the demo's; null for none. */
  tag: string | null;
  children: ReactNode;
}

export function NowPlaying({ playback, devBuild, tag, children }: NowPlayingProps) {
  if (playback.status === 'track') {
    // Keyed by track so a new song starts with a fresh clock and its progress line does not
    // sweep back from where the last one ended.
    return (
      <TrackStrip
        key={playback.track.uri}
        track={playback.track}
        anchor={playback.anchor}
        tag={tag}
      >
        {children}
      </TrackStrip>
    );
  }
  const text = describeEmptyState(playback, { devBuild });
  return (
    <section className="now-playing" data-empty="true" data-attention={text.needsAction}>
      <Artwork url={null} className="np-art" />
      <div className="np-text">
        <p className="np-title">
          <span className="np-name">{text.title}</span>
        </p>
        <p className="np-detail" title={text.detail}>
          {text.detail}
        </p>
      </div>
      {children}
      <div className="np-progress" aria-hidden="true" />
    </section>
  );
}

interface TrackStripProps {
  track: TrackInfo;
  anchor: ClockAnchor;
  tag: string | null;
  children: ReactNode;
}

/** Only mounted while there is a song, so no clock runs without one; none runs while paused. */
function TrackStrip({ track, anchor, tag, children }: TrackStripProps) {
  const now = useNow(anchor.playing, CLOCK_TICK_MS);
  const position = displayPosition(anchor, track.durationSeconds, now);
  const fraction = progressFraction(position, track.durationSeconds);
  const byline = [track.artist, track.album].filter((part) => part !== '').join(' · ');

  return (
    <section className="now-playing" data-playing={anchor.playing}>
      <Artwork url={track.artworkUrl} className="np-art" />
      <div className="np-text">
        <p className="np-title">
          <span className="np-name" title={track.name}>
            {track.name}
          </span>
          {track.kind === 'local' && <span className="np-tag">local file</span>}
          {tag !== null && <span className="np-tag">{tag}</span>}
        </p>
        <p className="np-detail" title={byline}>
          {track.artist}
          {/* On its own, so that the smaller strips can do without it (styles.css). */}
          {track.album !== '' && (
            <span className="np-album">
              {track.artist === '' ? track.album : ` · ${track.album}`}
            </span>
          )}
        </p>
      </div>
      <div className="np-clock">
        <span className="np-time">
          {formatClock(position)} / {formatClock(track.durationSeconds)}
        </span>
        <span className="np-state">{anchor.playing ? 'Playing' : 'Paused'}</span>
      </div>
      {children}
      <div className="np-progress" aria-hidden="true">
        <div className="np-progress-fill" style={{ transform: `scaleX(${fraction})` }} />
      </div>
    </section>
  );
}
