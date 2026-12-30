/**
 * The windows' colours for a theme that is not the album art (src/shared/theme.ts, D-079): pure.
 *
 * Every theme is one colour, a fixed one or the user's own, and all three below are made from it
 * by the same rule. As with a cover (cover-colours.ts), their lightness is held where text and
 * state stay readable, whatever the colour is. The test measures that on the values of styles.css.
 */
import type { Theme, ThemeName } from '@shared/theme';
import { fromHex, toHex, toOklch, toRgb, type Oklch } from './colour';
import { ACCENT_LIGHTNESS, BASE_LIGHTNESS, BASE_MAX_CHROMA } from './cover-colours';

/** CSS colours, all `#rrggbb`. */
export interface ThemeColours {
  /** For state: a pressed button, the progress line. */
  accent: string;
  /** What the window is filled with. */
  base: string;
  /** A soft light on the base, in the place of the blurred cover. */
  glow: string;
}

const THEMES: Readonly<Record<Exclude<ThemeName, 'album-art' | 'own'>, Oklch>> = {
  graphite: { lightness: 0.86, chroma: 0.006, hue: 285 },
  blue: { lightness: 0.81, chroma: 0.12, hue: 252 },
  green: { lightness: 0.81, chroma: 0.12, hue: 158 },
  amber: { lightness: 0.81, chroma: 0.12, hue: 75 },
  rose: { lightness: 0.81, chroma: 0.12, hue: 8 },
};

/** Darker than this it does not stand out from its own pressed button. */
const LEAST_LIGHTNESS = ACCENT_LIGHTNESS;
/** Lighter than this it is white, whatever was picked. */
const MOST_LIGHTNESS = 0.93;
/** The lightest a window gets behind its panels. */
const GLOW_LIGHTNESS = 0.28;
const GLOW_MAX_CHROMA = 0.075;

/** Null for the album art, whose colours are the cover's. */
export function themeColours({ name, own }: Theme): ThemeColours | null {
  if (name === 'album-art') return null;
  if (name !== 'own') return coloursFrom(THEMES[name]);
  const picked = fromHex(own);
  return coloursFrom(picked === null ? THEMES.graphite : toOklch(picked));
}

function coloursFrom({ lightness, chroma, hue }: Oklch): ThemeColours {
  const css = (colour: Oklch): string => toHex(toRgb(colour));
  return {
    accent: css({
      lightness: Math.min(MOST_LIGHTNESS, Math.max(LEAST_LIGHTNESS, lightness)),
      chroma,
      hue,
    }),
    base: css({ lightness: BASE_LIGHTNESS, chroma: Math.min(BASE_MAX_CHROMA, chroma), hue }),
    glow: css({ lightness: GLOW_LIGHTNESS, chroma: Math.min(GLOW_MAX_CHROMA, chroma), hue }),
  };
}
