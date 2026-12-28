#!/usr/bin/env node
// Makes the menu bar icon from its drawing: `npm run icons`, after changing it. The app's icon
// needs no making: electron-builder takes build/icons/vibes-icon.icns as it is (D-076).
//
//   build/icons/vibes-mark-black.svg  ->  src/main/menu-bar-icon.ts   18 and 36 px, black on
//                                         nothing: a template image, which macOS colours for
//                                         the menu bar
//
// It is kept as text in a source file, because the main process then needs no file of its own
// next to it, in development or packaged. macOS draws the SVG (NSImage), so there is nothing to
// install; it knows gradients, but no filters (no blur).

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Clear space round the drawing, in points, which makes the V 13 of the icon's 18 points high.
 * Whole points only: macOS blurs an SVG that does not start on a whole pixel.
 */
const MARGIN = 2;

const RENDER = `
ObjC.import('AppKit');
function run([svg, out, size, margin]) {
  const pixels = Number(size);
  const inset = Number(margin);
  const image = $.NSImage.alloc.initWithContentsOfFile(svg);
  if (image.isNil()) throw new Error('not a drawing macOS can read: ' + svg);
  const bitmap = $.NSBitmapImageRep.alloc
    .initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null, pixels, pixels, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap));
  image.drawInRectFromRectOperationFraction(
    $.NSMakeRect(inset, inset, pixels - 2 * inset, pixels - 2 * inset),
    $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  // The mark is a very dark grey, and a template image is black: keep its shape only.
  $.NSColor.blackColor.set;
  $.NSRectFillUsingOperation($.NSMakeRect(0, 0, pixels, pixels), $.NSCompositingOperationSourceIn);
  $.NSGraphicsContext.restoreGraphicsState;
  const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  if (!png.writeToFileAtomically(out, true)) throw new Error('could not write ' + out);
}`;

/** Draws `svg` in black into a square PNG of `size` pixels, `margin` pixels in from its edges. */
function renderSvg(svg, out, size, margin) {
  const args = [svg, out, String(size), String(margin)];
  execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', RENDER, ...args]);
}

function makeMenuBarIcon() {
  const dir = mkdtempSync(join(tmpdir(), 'vibes-icons-'));
  try {
    const [small, large] = [18, 36].map((size) => {
      const file = join(dir, `${size}.png`);
      const margin = (MARGIN * size) / 18;
      renderSvg(join(root, 'build/icons/vibes-mark-black.svg'), file, size, margin);
      return `data:image/png;base64,${readFileSync(file).toString('base64')}`;
    });
    writeFileSync(
      join(root, 'src/main/menu-bar-icon.ts'),
      `/** Made by \`npm run icons\` from build/icons/vibes-mark-black.svg: do not edit. */
export const MENU_BAR_ICON = {
  /** 18 px, and 36 px for Retina displays. */
  x1: '${small}',
  x2: '${large}',
} as const;
`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  makeMenuBarIcon();
  execFileSync('npx', ['prettier', '--write', 'src/main/menu-bar-icon.ts'], { cwd: root });
  console.log('Made the menu bar icon.');
}
