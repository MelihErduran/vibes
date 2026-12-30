import { describe, expect, it } from 'vitest';
import { THEME_NAMES, type Theme } from '@shared/theme';
import styles from '../styles.css?raw';
import { contrast, encoded, fromHex, linear, toOklch, toRgb, type Rgb } from './colour';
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

// ---- What is read and seen in the windows, and on what, from the rules of styles.css ----
//
// Not here: a button that is disabled, the debug panel, whose colours are its own, and the strip
// over a video in full screen (D-077).

const WHITE: Rgb = [255, 255, 255];
type Blend = (top: Rgb, share: number, below: Rgb) => Rgb;

/** A see-through colour on another, mixed as values that `to` makes of light and `from` turns back. */
const blend =
  (to: (light: number) => number, from: (value: number) => number): Blend =>
  (top, share, below) => {
    const mix = (one: number, other: number): number =>
      encoded(from(to(linear(one)) * share + to(linear(other)) * (1 - share)));
    return [mix(top[0], below[0]), mix(top[1], below[1]), mix(top[2], below[2])];
  };

/**
 * Chromium mixes colours in the display's own colour space, so the same stylesheet is lighter on
 * one display than on another. These are the two that were seen on macOS. On the second, white over
 * a dark window comes out up to 6 levels of 255 lighter.
 */
const DISPLAYS: readonly [string, Blend][] = [
  ['a display with sRGB’s curve', blend(encoded, (value) => linear(value))],
  [
    'one with a gamma of 1.961',
    blend(
      (light) => light ** (1 / 1.961),
      (value) => value ** 1.961,
    ),
  ],
];

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Every rule without its nesting: its selectors, and its declarations as text. */
const RULES = [...styles.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
  ([, selectors = '', body = '']) => ({
    // Only a comma outside brackets ends a selector.
    selectors: selectors.split(/,(?![^(]*\))/).map(plain),
    body: `;${body}`,
  }),
);

/** What the last rule with exactly this selector says about a property. */
function declared(selector: string, property: string): string {
  const value = RULES.filter(({ selectors }) => selectors.includes(selector))
    .map(({ body }) => new RegExp(`;\\s*${property}:([^;]+)`).exec(body)?.[1])
    .findLast((found) => found !== undefined);
  if (value === undefined) throw new Error(`${selector} has no ${property} of its own`);
  return plain(value);
}

/** A colour of the stylesheet as one paint: how much of it there is, and which. */
function paint(value: string, accent: Rgb): { colour: Rgb; share: number } {
  const token = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (token === '--accent') return { colour: accent, share: 1 };
  if (token !== undefined) return paint(declared(':root', token), accent);
  const tinted = /^color-mix\(in oklab, var\(--accent\) (\d+)%, transparent\)$/.exec(value)?.[1];
  if (tinted !== undefined) return { colour: accent, share: Number(tinted) / 100 };
  const [, mixed, part] =
    /^color-mix\(in oklab, (var\(--[\w-]+\)) (\d+)%, white\)$/.exec(value) ?? [];
  if (mixed !== undefined) {
    const share = Number(part) / 100;
    const { lightness, chroma, hue } = toOklch(paint(mixed, accent).colour);
    const lighter = { lightness: 1 - share * (1 - lightness), chroma: share * chroma, hue };
    return { colour: toRgb(lighter), share: 1 };
  }
  if (value === '#fff') return { colour: WHITE, share: 1 };
  if (value.startsWith('#')) return { colour: rgb(value), share: 1 };
  // See-through white or black, or a gradient of it: at its strongest.
  const shares = [...value.matchAll(/rgb\((255 255 255|0 0 0) \/ ([\d.]+)\)/g)];
  if (shares.length === 0) throw new Error(`not a paint: ${value}`);
  return {
    colour: shares[0]?.[1] === '0 0 0' ? [0, 0, 0] : WHITE,
    share: Math.max(...shares.map(([, , share]) => Number(share))),
  };
}

/** Something to read or to see: the rule with its colour, and those that fill what it is on. */
interface Shown {
  what: string;
  /** From the window up. The panel, if it is on one, is among them. */
  on: readonly string[];
}

const PANEL = '.panel';
const OPEN = ".library-song[data-open='true']";
const HOVERED = '.library-row:hover';
/** A row of the Library in each of its states. An open row fills its panel too. */
const ROWS = [[PANEL], [PANEL, HOVERED], [PANEL, OPEN], [PANEL, OPEN, HOVERED]];
/** The two sheets that text and controls are on. */
const SHEETS = [[PANEL], [PANEL, OPEN]];

const shown = (on: readonly string[], ...what: string[]): Shown[] =>
  what.map((one) => ({ what: one, on }));
/** With a fill of its own, which is the rule that gives its colour. */
const filled = (on: readonly string[], ...what: string[]): Shown[] =>
  what.map((one) => ({ what: one, on: [...on, one] }));

const READ: readonly Shown[] = [
  // The Library's rows.
  ...ROWS.flatMap((row) => [
    ...shown(row, '.library-row', '.library-status', ".library-status[data-tone='missing']"),
    ...filled(row, '.library-tag'),
  ]),
  // What is on a sheet, and in an open row.
  ...SHEETS.flatMap((sheet) => [
    ...shown(sheet, ".field-note[data-bad='true']", '.field-note', '.library .controls-label'),
    ...shown(sheet, '.library-video-facts'),
    ...filled(sheet, '.text-button', '.field'),
    { what: '.text-button', on: [...sheet, '.text-button:hover'] },
    { what: '.text-button-main', on: [...sheet, '.text-button-main:hover'] },
    { what: '.field::placeholder', on: [...sheet, '.field'] },
    {
      what: '.library .controls-seconds::placeholder',
      on: [...sheet, '.library .controls-seconds'],
    },
  ]),
  // Settings, About and the setup.
  ...shown([PANEL], '.window', '.field-help', '.field-status', '.link', '.theme'),
  ...shown([PANEL], ".field-status[data-status='rejected']", '.key-guide li::before'),
  ...shown([PANEL], ".setup-status[data-state='bad'] p:first-child"),
  ...shown([PANEL], ".setup-status[data-state='waiting'] p:first-child"),
  ...shown([PANEL], '.setup-status p:last-child', '.library-empty'),
  ...shown([PANEL], ".library-empty [data-bad='true']"),
  ...filled([PANEL], ".hotkey[data-recording='true']", '.text-button-main'),
  // On the window itself, with no panel.
  ...shown([], '.window', '.field-note', '.library-foot'),
  ...filled([], '.field'),
  ...shown(['.library-filters'], '.library-filters button'),
  ...filled(
    ['.library-filters'],
    '.library-filters button:hover',
    ".library-filters button[aria-pressed='true']",
  ),
  // The main window's strip, drawer and lyrics.
  ...shown([PANEL], '.np-detail', '.np-state', ".now-playing[data-attention='true'] .np-title"),
  ...shown([PANEL], '.pin-note', ".pin-note[data-bad='true']", '.stepper-pair .controls-label'),
  ...filled([PANEL], '.np-tag'),
  ...shown([PANEL, '.stepper'], '.stepper button'),
  ...filled([PANEL, '.stepper'], '.stepper button:hover', '.stepper input'),
  ...shown([PANEL], '.lyrics-line', ".lyrics-line[data-past='true']"),
  ...shown([PANEL], ".lyrics-line[aria-current='true']"),
];

const PRESSED = ".icon:is([aria-pressed='true'], [aria-expanded='true'])";
/** Under the mouse: on more of the accent, and so in a lighter one (D-082). */
const PRESSED_HOVERED = `${PRESSED}:hover`;

/** The contrast of everything that is read, and of every mark, on the lightest spot of a window. */
function measure(
  lightest: Rgb,
  accent: Rgb,
  over: Blend,
): { text: Map<string, number>; marks: number[] } {
  const surface = (on: readonly string[]): Rgb =>
    on.reduce((below, rule) => {
      const { colour, share } = paint(declared(rule, 'background'), accent);
      return over(colour, share, below);
    }, lightest);
  const text = new Map<string, number>();
  for (const { what, on } of READ) {
    const below = surface(on);
    const { colour, share } = paint(declared(what, 'color'), accent);
    text.set(`${what} on ${on.join(' + ')}`, contrast(over(colour, share, below), below));
  }
  return {
    text,
    marks: [
      // The ring of the focus, a ticked box and the dot, on each surface they are on.
      ...ROWS.map((row) => contrast(accent, surface(row))),
      // A pressed button: the accent's fill under an icon in the accent, or in its ring.
      contrast(accent, surface([PANEL, PRESSED])),
      contrast(
        paint(declared(PRESSED_HOVERED, 'color'), accent).colour,
        surface([PANEL, PRESSED_HOVERED]),
      ),
      contrast(accent, surface(['.library-filters'])),
      // The progress line, on its track.
      contrast(accent, surface([PANEL, '.np-progress'])),
    ],
  };
}

/** What is under the contrast it needs, by name: nothing, or the test says what and by how much. */
function unreadable(lightest: Rgb, accent: Rgb, over: Blend): string[] {
  const { text, marks } = measure(lightest, accent, over);
  return [
    ...[...text]
      .filter(([, found]) => found < TEXT)
      .map(([what, found]) => `${what}: ${found.toFixed(2)}`),
    ...marks.filter((found) => found < MARK).map((found) => `a mark: ${found.toFixed(2)}`),
  ];
}

const TEXT = 4.5;
const MARK = 3;

/** Pale, loud and black: covers of one plain colour. */
const COVERS: readonly Rgb[] = [
  WHITE,
  [0, 0, 0],
  [255, 253, 208],
  [245, 245, 220],
  [255, 255, 0],
  [0, 255, 255],
  [0, 255, 0],
  [255, 0, 255],
  [255, 0, 0],
  [0, 0, 255],
];
/** The strip's tag ("local file") over a pale cover, on the second display: D-079, open. */
const KNOWN = /^\.np-tag on .*: 4\.[2-4]\d$/;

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

it('gives the dot on a pressed icon under the mouse the colour of the icon', () => {
  expect(declared(`${PRESSED_HOVERED} .icon-dot`, 'background')).toBe('currentcolor');
});

describe.each(DISPLAYS)('what stays readable on %s', (_display, over) => {
  it.each(FIXED)('is all of it in %s', (name) => {
    const { accent, glow, base } = fixed(name);
    for (const behind of [glow, base]) {
      expect(unreadable(rgb(behind), rgb(accent), over)).toEqual([]);
    }
  });

  it('is all of it in any colour of one’s own', () => {
    for (const picked of OWN) {
      const { accent, glow, base } = own(picked);
      for (const behind of [glow, base]) {
        expect(unreadable(rgb(behind), rgb(accent), over), picked).toEqual([]);
      }
    }
  });

  it.each(COVERS)('is all of it over a cover of rgb(%i %i %i)', (...cover) => {
    const pixels = new Uint8ClampedArray(COVER_SAMPLE_SIZE ** 2 * 4);
    for (let index = 0; index < pixels.length; index += 4) pixels.set([...cover, 255], index);
    const { accent, base, dimBy } = coverColours(pixels);
    const oklch = (colour: string): Rgb => {
      const [lightness = 0, chroma = 0, hue = 0] = (colour.match(/[\d.]+/g) ?? []).map(Number);
      return toRgb({ lightness, chroma, hue });
    };
    // As `.backdrop-cover` shows it: less colourful, dimmed, and a third of the way through.
    const grey = 0.2126 * cover[0] + 0.7152 * cover[1] + 0.0722 * cover[2];
    const dimmed = (channel: number): number => (channel * 0.85 + grey * 0.15) * dimBy;
    const seen: Rgb = [dimmed(cover[0]), dimmed(cover[1]), dimmed(cover[2])];
    const lightest = over(seen, 0.32, oklch(base));
    const found = unreadable(lightest, oklch(accent), over);
    expect(found.filter((line) => !KNOWN.test(line))).toEqual([]);
  });
});
