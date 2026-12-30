/**
 * Colour arithmetic for the windows' colours: pure. sRGB in and out, OKLCH in between, because
 * there a lightness looks equally light in every hue.
 */

/** Red, green and blue, 0 to 255. */
export type Rgb = readonly [number, number, number];

export interface Oklch {
  /** 0 to 1. */
  lightness: number;
  /** 0 for a grey, about 0.3 for the purest colours a display has. */
  chroma: number;
  /** Degrees, 0 to 360. */
  hue: number;
}

/** A channel of sRGB, 0 to 255, as light, 0 to 1. */
export function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** The way back from `linear`. */
export function encoded(light: number): number {
  return 255 * (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055);
}

/** WCAG's relative luminance, 0 to 1. */
export function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG's contrast between two opaque colours, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [one, other] = [luminance(a), luminance(b)];
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);
}

/** The angle of a direction, 0 to 360. */
export function degrees(y: number, x: number): number {
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function toOklch([r, g, b]: Rgb): Oklch {
  const [x, y, z] = [linear(r), linear(g), linear(b)];
  const long = Math.cbrt(0.4122 * x + 0.5363 * y + 0.0514 * z);
  const medium = Math.cbrt(0.2119 * x + 0.6807 * y + 0.1074 * z);
  const short = Math.cbrt(0.0883 * x + 0.2817 * y + 0.63 * z);
  const greenRed = 1.978 * long - 2.4286 * medium + 0.4506 * short;
  const blueYellow = 0.0259 * long + 0.7828 * medium - 0.8087 * short;
  return {
    lightness: 0.2105 * long + 0.7936 * medium - 0.0041 * short,
    chroma: Math.hypot(greenRed, blueYellow),
    hue: degrees(blueYellow, greenRed),
  };
}

/** As light, 0 to 1 a channel. Outside that where sRGB has no such colour. */
function toLight({ lightness, chroma, hue }: Oklch): Rgb {
  const angle = (hue * Math.PI) / 180;
  const [a, b] = [chroma * Math.cos(angle), chroma * Math.sin(angle)];
  const long = (lightness + 0.3963 * a + 0.2158 * b) ** 3;
  const medium = (lightness - 0.1056 * a - 0.0639 * b) ** 3;
  const short = (lightness - 0.0895 * a - 1.2915 * b) ** 3;
  return [
    4.0767 * long - 3.3077 * medium + 0.231 * short,
    -1.2684 * long + 2.6098 * medium - 0.3413 * short,
    -0.0042 * long - 0.7034 * medium + 1.7076 * short,
  ];
}

/**
 * The colour in sRGB. One that sRGB does not have gives up some of its chroma until it does, and
 * keeps its lightness and its hue: cutting the channels off instead would change both.
 */
export function toRgb({ lightness, chroma, hue }: Oklch): Rgb {
  /** A little past the ends is rounding, not another colour. */
  const fits = (share: number): boolean =>
    toLight({ lightness, chroma: chroma * share, hue }).every(
      (light) => light > -0.0005 && light < 1.0005,
    );
  let [low, high] = [0, 1];
  if (fits(1)) low = 1;
  else
    for (let step = 0; step < 12; step += 1) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
  const [r, g, b] = toLight({ lightness, chroma: chroma * low, hue });
  const channel = (light: number): number => Math.round(encoded(Math.min(1, Math.max(0, light))));
  return [channel(r), channel(g), channel(b)];
}

/** `#rrggbb` as a colour; null for anything else. */
export function fromHex(text: string): Rgb | null {
  const [, r, g, b] = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text) ?? [];
  if (r === undefined || g === undefined || b === undefined) return null;
  return [parseInt(r, 16), parseInt(g, 16), parseInt(b, 16)];
}

export function toHex(colour: Rgb): string {
  return `#${colour.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}
