/**
 * The window's background: a blurred, darkened copy of the album art that drifts slowly, so the
 * space around the video (or the cover, when there is no video) takes the song's colours.
 *
 * It is the bottom layer of the whole window and everything else is drawn on top of it, the
 * player included: nothing here can ever cover the player (a YouTube requirement).
 *
 * The image is laid out small, blurred at that size and only then scaled up, and the drift is a
 * transform: the compositor does all the work, whatever the size of the display (styles.css,
 * `.backdrop`). With "reduce motion" on in macOS it stands still.
 */
import { useState } from 'react';

export interface BackdropProps {
  /** The album art of the song, or null for a plain background. */
  url: string | null;
}

export function Backdrop({ url }: BackdropProps) {
  // The cover before this one stays underneath while the new one fades in over it, so that a
  // track change never flashes through black. Songs of one album share a cover: no fade at all.
  const [layers, setLayers] = useState<readonly string[]>([]);
  const top = layers.at(-1) ?? null;
  if (url !== top && url !== null) setLayers(top === null ? [url] : [top, url]);
  if (url === null && layers.length > 0) setLayers([]);

  return (
    <div className="backdrop" aria-hidden="true">
      {layers.map((layer) => (
        <img
          key={layer}
          className="backdrop-image"
          src={layer}
          alt=""
          referrerPolicy="no-referrer"
          decoding="async"
          draggable={false}
        />
      ))}
      <div className="backdrop-shade" />
    </div>
  );
}
