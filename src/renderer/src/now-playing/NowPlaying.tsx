/**
 * The now-playing strip: album art, track, artist and album, whether Spotify is playing, and
 * the song clock with a thin progress line. When there is no song it says why instead.
 *
 * It sits in its own row under the player stage and never overlaps the player (YouTube's
 * rule: nothing may overlay or obscure it; CLAUDE.md). vibes only reflects what Spotify does,
 * so nothing here is a control: no buttons, nothing clickable.
 */
import { useState } from 'react';
import type { ClockAnchor, Playback, TrackInfo } from '@shared/now-playing';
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
}

export function NowPlaying({ playback, devBuild }: NowPlayingProps) {
  if (playback.status === 'track') {
    // Keyed by track so a new song starts with a fresh clock and its progress line does not
    // sweep back from where the last one ended.
    return <TrackStrip key={playback.track.uri} track={playback.track} anchor={playback.anchor} />;
  }
  const text = describeEmptyState(playback, { devBuild });
  return (
    <section className="now-playing" data-empty="true" data-attention={text.needsAction}>
      <div className="np-progress" aria-hidden="true" />
      <Artwork url={null} />
      <div className="np-text">
        <p className="np-title">
          <span className="np-name">{text.title}</span>
        </p>
        <p className="np-detail" title={text.detail}>
          {text.detail}
        </p>
      </div>
    </section>
  );
}

interface TrackStripProps {
  track: TrackInfo;
  anchor: ClockAnchor;
}

/** Only mounted while there is a song, so no clock runs without one; none runs while paused. */
function TrackStrip({ track, anchor }: TrackStripProps) {
  const now = useNow(anchor.playing, CLOCK_TICK_MS);
  const position = displayPosition(anchor, track.durationSeconds, now);
  const fraction = progressFraction(position, track.durationSeconds);
  const byline = [track.artist, track.album].filter((part) => part !== '').join(' · ');

  return (
    <section className="now-playing" data-playing={anchor.playing}>
      <div className="np-progress" aria-hidden="true">
        <div className="np-progress-fill" style={{ transform: `scaleX(${fraction})` }} />
      </div>
      <Artwork url={track.artworkUrl} />
      <div className="np-text">
        <p className="np-title">
          <span className="np-name" title={track.name}>
            {track.name}
          </span>
          {track.kind === 'local' && <span className="np-tag">local file</span>}
        </p>
        <p className="np-detail" title={byline}>
          {byline}
        </p>
      </div>
      <div className="np-clock">
        <span className="np-state">{anchor.playing ? 'Playing' : 'Paused'}</span>
        <span className="np-time">
          {formatClock(position)} / {formatClock(track.durationSeconds)}
        </span>
      </div>
    </section>
  );
}

interface ArtworkProps {
  url: string | null;
}

/**
 * Album art from Spotify's CDN (the only image host the UI's CSP allows: src/main/security/
 * csp.ts), or a neutral square when there is none or it fails to load. Sent without a Referer:
 * the CDN has no need to know which app asked.
 */
function Artwork({ url }: ArtworkProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url === null || url === failedUrl) {
    return <div className="np-art np-art-placeholder" aria-hidden="true" />;
  }
  return (
    <img
      key={url}
      className="np-art"
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      decoding="async"
      draggable={false}
      onError={() => {
        setFailedUrl(url);
      }}
    />
  );
}
