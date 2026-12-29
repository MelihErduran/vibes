/**
 * The window's colours for a song, worked out from the pixels of its cover: pure, so that any
 * cover can be tried. Reading the pixels is useCoverColours.ts.
 *
 * The rules keep the window readable whatever the cover is (D-077): the accent and the base have
 * a fixed lightness and take only their hue, and some of their colour, from the cover, and a pale
 * cover is dimmed until it is as dark as the others.
 */

export interface CoverColours {
  /** For state: a pressed button, the progress line. A CSS colour. */
  accent: string;
  /** What the window is filled with, under the blurred cover. A CSS colour. */
  base: string;
  /** What the blurred cover's brightness is multiplied by, 0 to 1. */
  dimBy: number;
}

/** Without a cover, or where its pixels cannot be read. The first two are also in styles.css. */
export const PLAIN_COLOURS: CoverColours = {
  accent: 'oklch(0.86 0 0)',
  base: 'oklch(0.2 0.004 285)',
  dimBy: 0.3,
};

/** The cover is read at this many pixels a side. */
export const COVER_SAMPLE_SIZE = 48;

const HUE_BINS = 24;
/** The cover's brightest part is looked for among this many patches a side. */
const PATCHES = 6;
/** Below this chroma a pixel is a grey, and says nothing about the hue. */
const GREY_CHROMA = 0.03;
/** Below this much colour over the whole cover, it has none to take an accent from. */
const COLOURFUL = 0.004;

const ACCENT_LIGHTNESS = 0.81;
const ACCENT_CHROMA = { min: 0.07, max: 0.125 } as const;
const BASE_LIGHTNESS = 0.225;
const BASE_MAX_CHROMA = 0.035;
/** How bright the brightest patch may be once dimmed, as an sRGB value from 0 to 1. */
const BRIGHTEST = 0.36;
const DISPLAY_GAMMA = 2.2;

/** A channel of sRGB, 0 to 255, as light, 0 to 1. */
function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** WCAG's relative luminance, 0 to 1. */
function luminance(r: number, g: number, b: number): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Chroma, and the hue in degrees, of an sRGB colour in OKLCH. */
function chromaAndHue(r: number, g: number, b: number): { chroma: number; hue: number } {
  const [x, y, z] = [linear(r), linear(g), linear(b)];
  const long = Math.cbrt(0.4122 * x + 0.5363 * y + 0.0514 * z);
  const medium = Math.cbrt(0.2119 * x + 0.6807 * y + 0.1074 * z);
  const short = Math.cbrt(0.0883 * x + 0.2817 * y + 0.63 * z);
  const greenRed = 1.978 * long - 2.4286 * medium + 0.4506 * short;
  const blueYellow = 0.0259 * long + 0.7828 * medium - 0.8087 * short;
  return { chroma: Math.hypot(greenRed, blueYellow), hue: degrees(blueYellow, greenRed) };
}

/** The angle of a direction, 0 to 360. */
function degrees(y: number, x: number): number {
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const within = (value: number, { min, max }: { min: number; max: number }): number =>
  Math.min(max, Math.max(min, value));

/**
 * - Accent: the hue with the most colour in the cover, as light for a black cover as for a white
 *   one. A light grey for a cover without colour.
 * - Base: the hue of the cover's mean colour, dark, and nearly grey.
 * - Dim: what brings the cover's brightest patch down to a fixed brightness.
 *
 * `pixels` is a square of `COVER_SAMPLE_SIZE`, four bytes a pixel (red, green, blue, opacity).
 */
export function coverColours(pixels: Uint8ClampedArray): CoverColours {
  const size = COVER_SAMPLE_SIZE;
  const count = size * size;
  const patchSize = size / PATCHES;
  const bins = Array.from({ length: HUE_BINS }, () => ({ weight: 0, x: 0, y: 0, chroma: 0 }));
  const patches = Array.from({ length: PATCHES * PATCHES }, () => 0);
  const mean = { r: 0, g: 0, b: 0 };

  for (let index = 0; index < count; index += 1) {
    const [r = 0, g = 0, b = 0] = pixels.subarray(index * 4, index * 4 + 3);
    mean.r += r / count;
    mean.g += g / count;
    mean.b += b / count;

    const row = Math.floor(Math.floor(index / size) / patchSize);
    const patch = row * PATCHES + Math.floor((index % size) / patchSize);
    patches[patch] = (patches[patch] ?? 0) + luminance(r, g, b) / patchSize ** 2;

    const { chroma, hue } = chromaAndHue(r, g, b);
    const bin = bins[Math.floor((hue / 360) * HUE_BINS) % HUE_BINS];
    if (chroma <= GREY_CHROMA || bin === undefined) continue;
    const angle = (hue * Math.PI) / 180;
    bin.weight += chroma;
    bin.chroma += chroma * chroma;
    bin.x += chroma * Math.cos(angle);
    bin.y += chroma * Math.sin(angle);
  }

  const top = bins.reduce((best, bin) => (bin.weight > best.weight ? bin : best));
  const colourful = top.weight / count > COLOURFUL;
  const accentChroma = within((top.chroma / top.weight) * 1.15, ACCENT_CHROMA);
  const base = chromaAndHue(mean.r, mean.g, mean.b);
  const baseChroma = Math.min(BASE_MAX_CHROMA, base.chroma);
  const brightest = Math.max(0.01, ...patches) ** (1 / DISPLAY_GAMMA);
  return {
    accent: colourful
      ? oklch(ACCENT_LIGHTNESS, accentChroma, degrees(top.y, top.x))
      : PLAIN_COLOURS.accent,
    base: oklch(BASE_LIGHTNESS, baseChroma, base.hue),
    dimBy: Number(Math.min(1, BRIGHTEST / brightest).toFixed(3)),
  };
}

function oklch(lightness: number, chroma: number, hue: number): string {
  return `oklch(${String(lightness)} ${chroma.toFixed(3)} ${hue.toFixed(1)})`;
}
