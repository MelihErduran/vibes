/**
 * Which cover the window is coloured by, as songs come and go: pure, so that any order of songs and
 * slow covers can be tried. Reading a cover is useCoverColours.ts.
 */
import { PLAIN_COLOURS, type CoverColours } from './cover-colours';

/** A cover whose colours are known, or no cover. */
export interface CoverTint {
  url: string | null;
  colours: CoverColours;
}

export const NO_COVER: CoverTint = { url: null, colours: PLAIN_COLOURS };

/**
 * Takes the cover of every song, or null for a song without one and for a break between songs (an
 * ad, an episode, nothing), and hands on what to colour the window by.
 *
 * - From one cover to the next, the last one stays until the new one's colours are known, so that
 *   no cover shows in another's colours.
 * - Null is plain at once, and forgets the last cover: the song after it starts from plain.
 * - Only the cover asked for last counts, however late another one is read.
 */
export function createCoverFollower(
  read: (url: string) => Promise<CoverColours>,
  show: (tint: CoverTint) => void,
): (url: string | null) => void {
  let latest = 0;
  return (url) => {
    latest += 1;
    const asked = latest;
    if (url === null) {
      show(NO_COVER);
      return;
    }
    const known = (colours: CoverColours) => {
      if (asked === latest) show({ url, colours });
    };
    read(url).then(known, () => {
      // It did not load, or may not be read.
      known(PLAIN_COLOURS);
    });
  };
}
