/** Reads a cover's pixels, and hands on the colours they make (cover-colours.ts). */
import { useEffect, useState } from 'react';
import { COVER_SAMPLE_SIZE, coverColours, PLAIN_COLOURS, type CoverColours } from './cover-colours';
import { createCoverFollower, NO_COVER, type CoverTint } from './cover-follower';

/** The cover the window is coloured by: cover-follower.ts has the rules. */
export function useCoverColours(url: string | null): CoverTint {
  const [tint, setTint] = useState(NO_COVER);
  const [follow] = useState(() => createCoverFollower(readColours, setTint));

  useEffect(() => {
    follow(url);
  }, [follow, url]);

  // Plain in the same frame, and not in the one after the effect.
  return url === null ? NO_COVER : tint;
}

/**
 * The image is loaded twice: as every other image of it on the page, and then from the cache with
 * `crossOrigin`, without which the browser does not hand out another host's pixels. Spotify's
 * image server allows that for its public covers, and the page's CSP needs no change (D-077).
 * Rejects when it does not load, or may not be read.
 */
async function readColours(url: string): Promise<CoverColours> {
  await loadImage(url, null);
  const image = await loadImage(url, 'anonymous');
  const canvas = document.createElement('canvas');
  canvas.width = COVER_SAMPLE_SIZE;
  canvas.height = COVER_SAMPLE_SIZE;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  if (pen === null) return PLAIN_COLOURS;
  pen.drawImage(image, 0, 0, COVER_SAMPLE_SIZE, COVER_SAMPLE_SIZE);
  return coverColours(pen.getImageData(0, 0, COVER_SAMPLE_SIZE, COVER_SAMPLE_SIZE).data);
}

async function loadImage(url: string, crossOrigin: 'anonymous' | null): Promise<HTMLImageElement> {
  const image = new Image();
  image.referrerPolicy = 'no-referrer';
  image.crossOrigin = crossOrigin;
  image.src = url;
  await image.decode();
  return image;
}
