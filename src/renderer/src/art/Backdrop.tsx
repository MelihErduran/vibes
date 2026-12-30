/**
 * The window's background: a dark fill in the cover's hue, and on it a blurred, dimmed copy of
 * the album art that drifts slowly, so the space around the video (or the cover, when there is no
 * video) takes the song's colours. It is quiet: no spot in it is brighter than the panels.
 *
 * With a theme (src/shared/theme.ts) there is no cover here, and a soft light in the theme's colour
 * takes its place.
 *
 * It is the bottom layer of the whole window and everything else is drawn on top of it, the
 * player included: nothing here can ever cover the player (a YouTube requirement).
 *
 * The image is laid out small, blurred at that size and only then scaled up, and the drift is a
 * transform: the compositor does all the work, whatever the size of the display (styles.css,
 * `.backdrop`). With "reduce motion" on in macOS it stands still.
 */
import { useState, type CSSProperties } from 'react';
import type { CoverTint } from './cover-follower';

export interface BackdropProps {
  /**
   * The album art of the song, or none for a plain background. It comes with its colours, so a
   * pale cover is dimmed from the first moment it shows.
   */
  cover: CoverTint;
  /** The colour of the theme's light, or null without a theme. */
  glow: string | null;
}

interface Layer {
  url: string;
  dimBy: number;
}

export function Backdrop({ cover, glow }: BackdropProps) {
  // The cover before this one stays underneath while the new one fades in over it, and goes after
  // that (styles.css). Songs of one album share a cover: no fade at all.
  const [layers, setLayers] = useState<readonly Layer[]>([]);
  const { url, colours } = cover;
  const top = layers.at(-1);
  if (url === null) {
    if (top !== undefined) setLayers([]);
  } else if (url !== top?.url) {
    const next = { url, dimBy: colours.dimBy };
    setLayers(top === undefined ? [next] : [top, next]);
  }

  return (
    <div className="backdrop" aria-hidden="true">
      <div className="backdrop-glow" style={{ backgroundColor: glow ?? 'transparent' }} />
      <div className="backdrop-cover">
        {layers.map((layer) => (
          <img
            key={layer.url}
            className="backdrop-image"
            // On the image and not on the window: each cover keeps its own while both show.
            style={{ '--dim-by': layer.dimBy } as CSSProperties}
            src={layer.url}
            alt=""
            referrerPolicy="no-referrer"
            decoding="async"
            draggable={false}
          />
        ))}
      </div>
    </div>
  );
}
