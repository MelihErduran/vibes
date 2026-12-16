#!/usr/bin/env node
// Makes the icons from their drawings: `npm run icons`, after changing one of them. Other
// drawings to choose from are in build/icons/options/ (D-057).
//
//   build/icons/menu-bar.svg  ->  src/main/menu-bar-icon.ts   18 and 36 px, black on nothing: a
//                                 template image, which macOS colours for the menu bar
//   build/icons/app.svg       ->  build/icon.png              1024 px; electron-builder makes
//                                 the app's .icns of it
//
// The menu bar's is kept as text in a source file, because the main process then needs no file
// of its own next to it, in development or packaged. macOS draws the SVGs (NSImage), so there is
// nothing to install; it knows gradients, but no filters (no blur).

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const RENDER = `
ObjC.import('AppKit');
function run([svg, out, size]) {
  const pixels = Number(size);
  const image = $.NSImage.alloc.initWithContentsOfFile(svg);
  if (image.isNil()) throw new Error('not a drawing macOS can read: ' + svg);
  const bitmap = $.NSBitmapImageRep.alloc
    .initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null, pixels, pixels, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap));
  image.drawInRectFromRectOperationFraction(
    $.NSMakeRect(0, 0, pixels, pixels), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1);
  $.NSGraphicsContext.restoreGraphicsState;
  const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  if (!png.writeToFileAtomically(out, true)) throw new Error('could not write ' + out);
}`;

/** Draws `svg` into a square PNG of `size` pixels. */
export function renderSvg(svg, out, size) {
  execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', RENDER, svg, out, String(size)]);
}

function makeMenuBarIcon() {
  const dir = mkdtempSync(join(tmpdir(), 'vibes-icons-'));
  try {
    const [small, large] = [18, 36].map((size) => {
      const file = join(dir, `${size}.png`);
      renderSvg(join(root, 'build/icons/menu-bar.svg'), file, size);
      return `data:image/png;base64,${readFileSync(file).toString('base64')}`;
    });
    writeFileSync(
      join(root, 'src/main/menu-bar-icon.ts'),
      `/** Made by \`npm run icons\` from build/icons/menu-bar.svg: do not edit. */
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
  const app = join(root, 'build/icons/app.svg');
  if (existsSync(app)) renderSvg(app, join(root, 'build/icon.png'), 1024);
  execFileSync('npx', ['prettier', '--write', 'src/main/menu-bar-icon.ts'], { cwd: root });
  console.log('Made the icons.');
}
