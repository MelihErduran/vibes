import { describe, expect, it } from 'vitest';
import { THEME_NAMES, type Theme } from '@shared/theme';
import styles from '../styles.css?raw';
import { contrast, fromHex, toOklch, toRgb, type Rgb } from './colour';
import { COVER_SAMPLE_SIZE, coverColours } from './cover-colours';
import { themeColours, type ThemeColours } from './theme-colours';

const FIXED = THEME_NAMES.filter((name) => name !== 'album-art' && name !== 'own');

/** The hard ones by name, and every hue at three strengths and three lightnesses. */
const OWN = [
  '#000000',
  '#ffffff',
  '#808080',
  '#ffff00',
  '#0000ff',
  '#00ff00',
  '#ff0000',
  '#ff00ff',
  '#00ffff',
  '#000080',
  '#010100',
  '#fffffe',
  ...Array.from({ length: 24 }, (_, index) => index * 15).flatMap((hue) =>
    [0.02, 0.1, 0.3].flatMap((chroma) =>
      [0.2, 0.55, 0.9].map((lightness) => hex(toRgb({ lightness, chroma, hue }))),
    ),
  ),
];

function hex(colour: Rgb): string {
  return `#${colour.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

/** A theme that has colours of its own. */
function coloursOf(theme: Theme): ThemeColours {
  const colours = themeColours(theme);
  if (colours === null) throw new Error(`${theme.name} has no colours`);
  return colours;
}
const own = (colour: string): ThemeColours => coloursOf({ name: 'own', own: colour });
const fixed = (name: Theme['name']): ThemeColours => coloursOf({ name, own: '#000000' });

function rgb(colour: string): Rgb {
  const parsed = fromHex(colour);
  if (parsed === null) throw new Error(`not a colour: ${colour}`);
  return parsed;
}

// ---- The surfaces of a window, from the values in styles.css ----

/** The strongest white or black there is in a value of `:root`: see-through colours only. */
function alpha(name: string): number {
  const value = new RegExp(`--${name}: ([^;]+);`).exec(styles)?.[1] ?? '';
  const alphas = [...value.matchAll(/rgb\((?:255 255 255|0 0 0) \/ ([\d.]+)\)/g)];
  if (alphas.length === 0) throw new Error(`--${name} has no see-through colour`);
  return Math.max(...alphas.map(([, share]) => Number(share)));
}
function solid(name: string): Rgb {
  return rgb(new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(styles)?.[1] ?? '');
}

const WHITE: Rgb = [255, 255, 255];
const over = (top: Rgb, share: number, below: Rgb): Rgb => [
  top[0] * share + below[0] * (1 - share),
  top[1] * share + below[1] * (1 - share),
  top[2] * share + below[2] * (1 - share),
];

/** The contrast of everything that is read, and of every mark, on the lightest spot of a window. */
function measure(lightest: Rgb, accent: Rgb): { text: number[]; marks: number[] } {
  const ink = (name: string, below: Rgb): number =>
    contrast(over(WHITE, alpha(name), below), below);
  const panel = over(WHITE, alpha('glass'), lightest);
  const lifted = over(WHITE, alpha('lift'), panel);
  const hovered = over(WHITE, alpha('lift-more'), panel);
  // A pressed button: the accent's fill under an icon in the accent, or under a word.
  const pressed = over(accent, 0.2, panel);
  return {
    text: [
      ink('ink', panel),
      ink('ink-2', panel),
      contrast(solid('warn'), panel),
      contrast(solid('wrong'), panel),
      ink('ink-2', lifted),
      ink('ink', hovered),
      ink('ink', pressed),
      // On the accent itself: "Sync is right", the setup's button.
      contrast(solid('on-accent'), accent),
      // A line of the lyrics that is over.
      contrast(over(WHITE, 0.62, panel), panel),
    ],
    marks: [
      contrast(accent, panel),
      // The progress line, on its track.
      contrast(accent, over(WHITE, 0.14, panel)),
      contrast(accent, pressed),
    ],
  };
}

const TEXT = 4.5;
const MARK = 3;

describe('the colours of a theme', () => {
  it('are the cover’s for the album art, so there are none here', () => {
    expect(themeColours({ name: 'album-art', own: '#ff0000' })).toBeNull();
  });

  it('are different for every theme', () => {
    const accents = FIXED.map((name) => fixed(name).accent);
    expect(new Set(accents).size).toBe(FIXED.length);
  });

  it('keep the hue that was picked', () => {
    for (const picked of ['#c0392b', '#2e86de', '#27ae60', '#8e44ad', '#0000ff', '#ffff00']) {
      const { accent, base, glow } = own(picked);
      for (const colour of [accent, base, glow]) {
        const turn = Math.abs(toOklch(rgb(colour)).hue - toOklch(rgb(picked)).hue);
        expect(Math.min(turn, 360 - turn)).toBeLessThan(6);
      }
    }
  });

  it('leave a light colour as light as it was picked, and lift a dark one', () => {
    const lightness = (colour: string): number => toOklch(rgb(colour)).lightness;
    expect(lightness(own('#a8d8ff').accent)).toBeCloseTo(lightness('#a8d8ff'), 2);
    for (const dark of ['#000000', '#0000ff', '#400000'])
      expect(lightness(own(dark).accent)).toBeCloseTo(0.81, 2);
  });

  it('are greys for a grey', () => {
    for (const grey of ['#000000', '#808080', '#ffffff'])
      for (const colour of Object.values(own(grey)) as string[])
        expect(toOklch(rgb(colour)).chroma).toBeLessThan(0.005);
  });

  it('are the graphite ones where the colour cannot be read', () => {
    expect(own('nonsense')).toEqual(fixed('graphite'));
  });
});

describe('what stays readable', () => {
  it.each(FIXED)('is all of it in %s', (name) => {
    const { accent, glow, base } = fixed(name);
    for (const behind of [glow, base]) {
      const { text, marks } = measure(rgb(behind), rgb(accent));
      expect(Math.min(...text)).toBeGreaterThanOrEqual(TEXT);
      expect(Math.min(...marks)).toBeGreaterThanOrEqual(MARK);
    }
  });

  it('is all of it in any colour of one’s own', () => {
    for (const picked of OWN) {
      const { accent, glow, base } = own(picked);
      for (const behind of [glow, base]) {
        const { text, marks } = measure(rgb(behind), rgb(accent));
        expect(Math.min(...text), picked).toBeGreaterThanOrEqual(TEXT);
        expect(Math.min(...marks), picked).toBeGreaterThanOrEqual(MARK);
      }
    }
  });

  it('is all of it over a cover, however pale or loud', () => {
    const covers: Rgb[] = [
      WHITE,
      [0, 0, 0],
      [255, 253, 208],
      [255, 255, 0],
      [0, 255, 255],
      [0, 255, 0],
      [255, 0, 255],
      [255, 0, 0],
      [0, 0, 255],
    ];
    for (const cover of covers) {
      const pixels = new Uint8ClampedArray(COVER_SAMPLE_SIZE ** 2 * 4);
      for (let index = 0; index < pixels.length; index += 4) pixels.set([...cover, 255], index);
      const { accent, base, dimBy } = coverColours(pixels);
      const oklch = (colour: string): Rgb => {
        const [lightness = 0, chroma = 0, hue = 0] = (colour.match(/[\d.]+/g) ?? []).map(Number);
        return toRgb({ lightness, chroma, hue });
      };
      // As `.backdrop-cover` shows it: less colourful, dimmed, and a third of the way through.
      const grey = 0.2126 * cover[0] + 0.7152 * cover[1] + 0.0722 * cover[2];
      const dimmed = over(cover, 0.85, [grey, grey, grey]).map((channel) => channel * dimBy);
      const [r = 0, g = 0, b = 0] = dimmed;
      const { text, marks } = measure(over([r, g, b], 0.32, oklch(base)), oklch(accent));
      expect(Math.min(...text), cover.join()).toBeGreaterThanOrEqual(TEXT);
      expect(Math.min(...marks), cover.join()).toBeGreaterThanOrEqual(MARK);
    }
  });
});
