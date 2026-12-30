import { describe, expect, it } from 'vitest';
import { contrast, fromHex, toHex, toOklch, toRgb } from './colour';

describe('colours', () => {
  it('have the contrasts WCAG gives them', () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrast([255, 255, 255], [118, 118, 118])).toBeCloseTo(4.54, 2);
    expect(contrast([7, 8, 9], [7, 8, 9])).toBe(1);
  });

  it('go to OKLCH and back', () => {
    // CSS Color 4's own example: `red` is oklch(0.628 0.2577 29.23).
    const red = toOklch([255, 0, 0]);
    expect(red.lightness).toBeCloseTo(0.628, 2);
    expect(red.chroma).toBeCloseTo(0.2577, 2);
    expect(red.hue).toBeCloseTo(29.2, 0);
    for (let r = 0; r <= 255; r += 51)
      for (let g = 0; g <= 255; g += 51)
        for (let b = 0; b <= 255; b += 51) {
          const back = toRgb(toOklch([r, g, b]));
          for (const [index, channel] of [r, g, b].entries())
            expect(Math.abs((back[index] ?? NaN) - channel)).toBeLessThanOrEqual(3);
        }
  });

  it('give up chroma, and not lightness, where sRGB has no such colour', () => {
    for (let hue = 0; hue < 360; hue += 10) {
      const got = toOklch(toRgb({ lightness: 0.81, chroma: 0.4, hue }));
      expect(got.lightness).toBeCloseTo(0.81, 2);
      expect(got.chroma).toBeLessThan(0.32);
      expect(got.chroma).toBeGreaterThan(0.08);
    }
  });

  it('are read and written as six digits', () => {
    expect(fromHex('#0a1B2c')).toEqual([10, 27, 44]);
    expect(toHex([10, 27, 44])).toBe('#0a1b2c');
    for (const bad of ['', 'red', '#123', '#12345', '#1234567', '#12345g', '123456', ' #123456'])
      expect(fromHex(bad)).toBeNull();
  });
});
