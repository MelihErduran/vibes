/**
 * What colours vibes's windows (D-078): the cover of the song that is playing, one of a few fixed
 * colours, or one the user picked. Chosen in Settings, owned by the main process
 * (src/main/app-settings.ts), and drawn by every window (src/renderer/src/art/theme-colours.ts,
 * which has the colours themselves).
 */

export const THEME_NAMES = [
  'album-art',
  'graphite',
  'blue',
  'green',
  'amber',
  'rose',
  'own',
] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

export interface Theme {
  name: ThemeName;
  /** The colour the user picked, `#rrggbb`. Kept while another theme is in use. */
  own: string;
}

export const DEFAULT_THEME: Theme = { name: 'album-art', own: '#9b7bff' };

function isThemeName(value: unknown): value is ThemeName {
  return THEME_NAMES.some((name) => name === value);
}

/** Six digits: what a colour field of the browser gives. */
function isColour(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

/** Checks a theme that crossed the process boundary, and rebuilds it from the known fields. */
export function parseTheme(value: unknown): Theme | null {
  if (typeof value !== 'object' || value === null) return null;
  const { name, own } = value as Record<string, unknown>;
  return isThemeName(name) && isColour(own) ? { name, own } : null;
}

/**
 * The theme to use for what is stored: the album art where nothing is, or something this version
 * does not know. A colour that cannot be read costs only the colour, unless it is the theme.
 */
export function themeFrom(stored: unknown): Theme {
  if (typeof stored !== 'object' || stored === null) return DEFAULT_THEME;
  const { name, own } = stored as Record<string, unknown>;
  if (!isThemeName(name)) return { ...DEFAULT_THEME, ...(isColour(own) && { own }) };
  if (isColour(own)) return { name, own };
  return name === 'own' ? DEFAULT_THEME : { ...DEFAULT_THEME, name };
}

export function isSameTheme(a: Theme, b: Theme): boolean {
  return a.name === b.name && a.own === b.own;
}
