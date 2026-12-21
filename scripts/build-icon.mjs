// Renders design-system/assets/Logo/app-icon.svg into build/icon.png, build/icon.ico and the MSIX tiles in build/appx/.
// Run with Electron (ELECTRON_RUN_AS_NODE unset): npx electron scripts/build-icon.mjs
// The ICO writer is pure and importable without Electron; Electron is loaded only when this file runs as the main script.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Buffer } from 'node:buffer';
import { setTimeout, clearTimeout } from 'node:timers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APPX_TILES, UNPLATED_SIZES } from './store-package.mjs';

const SIZES = [256, 48, 32, 16];
// Share of the tile's shorter side the icon fills: the small icons fill their tile, the Start tiles get a margin.
const TILE_FILL = {
  'StoreLogo.png': 1,
  'Square44x44Logo.png': 1,
  'Square150x150Logo.png': 0.66,
  'Wide310x150Logo.png': 0.66,
};
const TILE_SCALES = [100, 200];

/** File name of a tile at a scale: the scale-100 file keeps the manifest's name. */
export function tileFileName(name, scale) {
  return scale === 100 ? name : name.replace(/\.png$/, `.scale-${scale}.png`);
}

export function icoFromPngs(pngs) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach((p, i) => {
    const o = i * 16;
    dir[o] = p.size >= 256 ? 0 : p.size;
    dir[o + 1] = p.size >= 256 ? 0 : p.size;
    dir[o + 2] = 0;
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(p.data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += p.data.length;
  });
  return Buffer.concat([head, dir, ...pngs.map((p) => p.data)]);
}

async function capture(BrowserWindow, svg, width, height, iconPx) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden;width:${width}px;height:${height}px;display:flex;align-items:center;justify-content:center}svg{display:block;width:${iconPx}px;height:${iconPx}px}</style></head><body>${svg}</body></html>`;
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, zoomFactor: 1 },
  });
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise((r) => setTimeout(r, 300));
    let img = await win.webContents.capturePage({ x: 0, y: 0, width, height });
    if (img.isEmpty()) throw new Error('capture is empty');
    let size = img.getSize();
    if (size.width !== width || size.height !== height) img = img.resize({ width, height, quality: 'best' });
    size = img.getSize();
    if (size.width !== width || size.height !== height)
      throw new Error(`capture is ${size.width}x${size.height}, not ${width}x${height}`);
    return img;
  } finally {
    win.destroy();
  }
}

async function render(root) {
  const { app, BrowserWindow } = await import('electron');
  app.on('window-all-closed', () => {}); // each capture closes its window; the app quits when rendering ends
  await app.whenReady();
  const svg = readFileSync(join(root, 'design-system', 'assets', 'Logo', 'app-icon.svg'), 'utf8');
  const img = await capture(BrowserWindow, svg, 256, 256, 256);
  const bmp = img.toBitmap(); // BGRA
  const alpha = (x, y) => bmp[(y * 256 + x) * 4 + 3];
  const corner = alpha(0, 0);
  const centre = alpha(128, 128);
  console.log(`corner alpha ${corner}, centre alpha ${centre}`);
  if (corner !== 0 || centre !== 255)
    throw new Error(`icon is not transparent outside the tile (corner ${corner}, centre ${centre})`);
  const outDir = join(root, 'build');
  mkdirSync(outDir, { recursive: true });
  const png256 = img.toPNG();
  writeFileSync(join(outDir, 'icon.png'), png256);
  const pngs = SIZES.map((size) => ({
    size,
    data: size === 256 ? png256 : img.resize({ width: size, height: size, quality: 'best' }).toPNG(),
  }));
  writeFileSync(join(outDir, 'icon.ico'), icoFromPngs(pngs));
  const appxDir = join(outDir, 'appx');
  mkdirSync(appxDir, { recursive: true });
  for (const [name, { width, height }] of Object.entries(APPX_TILES)) {
    for (const scale of TILE_SCALES) {
      const w = (width * scale) / 100;
      const h = (height * scale) / 100;
      const tile = await capture(BrowserWindow, svg, w, h, Math.round(Math.min(w, h) * TILE_FILL[name]));
      writeFileSync(join(appxDir, tileFileName(name, scale)), tile.toPNG());
    }
  }
  for (const size of UNPLATED_SIZES) {
    const png = (await capture(BrowserWindow, svg, size, size, size)).toPNG();
    for (const form of ['unplated', 'lightunplated'])
      writeFileSync(join(appxDir, `Square44x44Logo.targetsize-${size}_altform-${form}.png`), png);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const timer = setTimeout(() => {
    console.error('build-icon: timed out after 30 seconds');
    process.exit(1);
  }, 30000);
  render(root)
    .then(async () => {
      clearTimeout(timer);
      const { app } = await import('electron');
      app.quit();
    })
    .catch(async (e) => {
      console.error('build-icon failed:', e instanceof Error ? e.message : e);
      process.exitCode = 1;
      clearTimeout(timer);
      try {
        const { app } = await import('electron');
        app.exit(1);
      } catch {
        // not running under Electron
      }
    });
}
