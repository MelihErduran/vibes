/** Reads a cover's pixels, and hands on the colours they make (cover-colours.ts). */
import { useEffect, useState } from 'react';
import { COVER_SAMPLE_SIZE, coverColours, PLAIN_COLOURS, type CoverColours } from './cover-colours';

/** A cover whose colours are known, or no cover. */
export interface CoverTint {
  url: string | null;
  colours: CoverColours;
}

const NO_COVER: CoverTint = { url: null, colours: PLAIN_COLOURS };

/**
 * The cover the window is coloured by. After a change of song it is still the last one, until the
 * new one's colours are known, so that no cover shows in another's colours.
 */
export function useCoverColours(url: string | null): CoverTint {
  const [known, setKnown] = useState(NO_COVER);

  useEffect(() => {
    if (url === null) return;
    let wanted = true;
    void readColours(url).then((colours) => {
      if (wanted) setKnown({ url, colours });
    });
    return () => {
      wanted = false;
    };
  }, [url]);

  return url === null ? NO_COVER : known;
}

/**
 * The image is loaded twice: as every other image of it on the page, and then from the cache with
 * `crossOrigin`, without which the browser does not hand out another host's pixels. Spotify's
 * image server allows that for its public covers, and the page's CSP needs no change (D-077).
 */
async function readColours(url: string): Promise<CoverColours> {
  try {
    await loadImage(url, null);
    const image = await loadImage(url, 'anonymous');
    const canvas = document.createElement('canvas');
    canvas.width = COVER_SAMPLE_SIZE;
    canvas.height = COVER_SAMPLE_SIZE;
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    if (pen === null) return PLAIN_COLOURS;
    pen.drawImage(image, 0, 0, COVER_SAMPLE_SIZE, COVER_SAMPLE_SIZE);
    return coverColours(pen.getImageData(0, 0, COVER_SAMPLE_SIZE, COVER_SAMPLE_SIZE).data);
  } catch {
    // It did not load, or may not be read.
    return PLAIN_COLOURS;
  }
}

async function loadImage(url: string, crossOrigin: 'anonymous' | null): Promise<HTMLImageElement> {
  const image = new Image();
  image.referrerPolicy = 'no-referrer';
  image.crossOrigin = crossOrigin;
  image.src = url;
  await image.decode();
  return image;
}
