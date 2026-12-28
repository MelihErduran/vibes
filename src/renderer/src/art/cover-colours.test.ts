import { describe, expect, it } from 'vitest';
import { COVER_SAMPLE_SIZE, coverColours, PLAIN_COLOURS } from './cover-colours';

type Rgb = readonly [number, number, number];

/** A cover drawn by a rule: the colour at a place, both 0 to 1 from the top left corner. */
function cover(colourAt: (x: number, y: number) => Rgb): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(COVER_SAMPLE_SIZE ** 2 * 4);
  for (let index = 0; index < COVER_SAMPLE_SIZE ** 2; index += 1) {
    const x = (index % COVER_SAMPLE_SIZE) / COVER_SAMPLE_SIZE;
    const y = Math.floor(index / COVER_SAMPLE_SIZE) / COVER_SAMPLE_SIZE;
    pixels.set([...colourAt(x, y), 255], index * 4);
  }
  return pixels;
}
const plain = (colour: Rgb) => cover(() => colour);

/** The four covers the look was drawn with, in a few strokes. */
const TIDE = cover((x, y) => {
  if (Math.hypot(x - 0.7, y - 0.23) < 0.08) return [226, 104, 63];
  return y > 0.4 && Math.floor(y * 24) % 2 === 0 ? [79, 163, 154] : [12, 36, 41];
});
const LINEN = cover((x, y) => {
  if (y > 0.7) return [223, 216, 196];
  return Math.hypot(x - 0.42, y - 0.47) < 0.29 ? [236, 185, 160] : [241, 233, 221];
});
const TRAM = cover((x, y) => (y > 0.73 - 0.22 * x ? [22, 9, 11] : [180, 34, 43]));
const STATIC = cover((x, y) =>
  Math.hypot(x - 0.6, y - 0.36) < 0.3 ? [233, 233, 231] : [19, 19, 20],
);

function parts(colour: string): { lightness: number; chroma: number; hue: number } {
  const [lightness = NaN, chroma = NaN, hue = NaN] = (colour.match(/[\d.]+/g) ?? []).map(Number);
  return { lightness, chroma, hue };
}

describe('the colours of a cover', () => {
  it('take the accent from the hue with the most colour, always as light', () => {
    for (const [pixels, from, to] of [
      // Teal, although the sun is the brighter colour; peach; red.
      [TIDE, 170, 205],
      [LINEN, 40, 65],
      [TRAM, 10, 35],
    ] as const) {
      const { lightness, chroma, hue } = parts(coverColours(pixels).accent);
      expect(lightness).toBe(0.81);
      expect(chroma).toBeGreaterThanOrEqual(0.07);
      expect(chroma).toBeLessThanOrEqual(0.125);
      expect(hue).toBeGreaterThan(from);
      expect(hue).toBeLessThan(to);
    }
  });

  it('are a light grey accent for a cover without colour', () => {
    for (const pixels of [STATIC, plain([0, 0, 0]), plain([255, 255, 255]), plain([128, 128, 128])])
      expect(coverColours(pixels).accent).toBe(PLAIN_COLOURS.accent);
  });

  it('do not take a few coloured pixels for the colour of a grey cover', () => {
    const speck = cover((x, y) => (x < 0.03 && y < 0.03 ? [255, 0, 0] : [19, 19, 20]));
    expect(coverColours(speck).accent).toBe(PLAIN_COLOURS.accent);
  });

  it('keep the base dark and nearly grey', () => {
    const vivid = [plain([255, 255, 0]), plain([0, 0, 255]), plain([255, 0, 255])];
    for (const pixels of [TIDE, LINEN, TRAM, STATIC, ...vivid]) {
      const { lightness, chroma } = parts(coverColours(pixels).base);
      expect(lightness).toBe(0.225);
      expect(chroma).toBeLessThanOrEqual(0.035);
    }
    expect(parts(coverColours(TRAM).base).hue).toBeCloseTo(24, -1);
  });

  it('dim a pale cover until it is as dark as the others, and leave a black one alone', () => {
    expect(coverColours(plain([255, 255, 255])).dimBy).toBe(0.36);
    expect(coverColours(plain([0, 0, 0])).dimBy).toBe(1);
    expect(coverColours(LINEN).dimBy).toBeLessThan(0.42);
    // By its brightest part: this one is black but for its circle.
    expect(coverColours(STATIC).dimBy).toBeLessThan(0.42);
    expect(coverColours(TRAM).dimBy).toBeGreaterThan(coverColours(LINEN).dimBy);
  });

  it('are colours for every cover there can be', () => {
    for (let hue = 0; hue < 360; hue += 7) {
      const at = (shift: number) => 127 + 127 * Math.cos(((hue + shift) * Math.PI) / 180);
      const { accent, base, dimBy } = coverColours(plain([at(0), at(120), at(240)]));
      for (const colour of [accent, base])
        expect(colour).toMatch(/^oklch\([\d.]+ [\d.]+ [\d.]+\)$/);
      expect(dimBy).toBeGreaterThan(0);
      expect(dimBy).toBeLessThanOrEqual(1);
    }
  });
});
