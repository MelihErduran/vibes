/**
 * What colours a window: the cover of the song that is playing, or the theme (src/shared/theme.ts).
 * With a theme the cover is not read, and not used behind the window, so that the two cannot clash.
 */
import { useMemo } from 'react';
import type { Theme } from '@shared/theme';
import { NO_COVER, type CoverTint } from './cover-follower';
import { themeColours } from './theme-colours';
import { useCoverColours } from './useCoverColours';

/** CSS colours, but for the cover. */
export interface WindowColours {
  accent: string;
  base: string;
  /** The cover to blur behind the window; `NO_COVER` with a theme. */
  cover: CoverTint;
  /** The theme's soft light in the place of a cover, or null. */
  glow: string | null;
}

export function useWindowColours(artworkUrl: string | null, theme: Theme): WindowColours {
  const themed = useMemo(() => themeColours(theme), [theme]);
  const cover = useCoverColours(themed === null ? artworkUrl : null);
  if (themed !== null) return { ...themed, cover: NO_COVER };
  const { accent, base } = cover.colours;
  return { accent, base, cover, glow: null };
}
