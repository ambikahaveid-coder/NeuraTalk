// Builds every NeuraTalk brand asset from the one mark (gen.mjs) into ./out.
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
const require = createRequire('C:/Users/kiran/Downloads/Neura-Talk (1)/Neura-Talk/tmp/e2e-env/package.json');
const { chromium } = require('playwright');

const OUT = path.resolve('out');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const v of ['color', 'mono-white', 'mono-dark']) execFileSync('node', ['gen.mjs', path.join(OUT, `mark-${v}.svg`), v]);
const inner = (v) => fs.readFileSync(path.join(OUT, `mark-${v}.svg`), 'utf8').replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
// Nested <svg> keeps the mark's own viewBox; ids are prefixed so two marks on one page don't clash.
const mark = (x, y, size, v = 'color', p = 'm') =>
  `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 512 512">${inner(v).replace(/\bnt([A-Z])/g, `${p}nt$1`)}</svg>`;

const ICE_BG = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EAF5FF"/></linearGradient>`;
const badge = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#2788F5" stroke="#FFFFFF" stroke-width="${r * 0.16}"/>
  <text x="${cx}" y="${cy + r * 0.36}" text-anchor="middle" font-family="Inter" font-weight="800" font-size="${r * 1.05}" fill="#FFFFFF">B</text>`;

// size = canvas px; everything is drawn on a 1024 grid.
const svgs = {
  // Legacy launcher icon / web app icon: rounded white tile.
  icon: (b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>${ICE_BG}</defs>
    <rect x="0" y="0" width="1024" height="1024" rx="228" fill="url(#bg)"/>${mark(112, 112, 800)}${b ? badge(790, 790, 150) : ''}</svg>`,
  // Full-bleed square (Play Store listing, PWA maskable, og:image).
  square: (b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>${ICE_BG}</defs>
    <rect width="1024" height="1024" fill="url(#bg)"/>${mark(172, 172, 680)}${b ? badge(770, 770, 130) : ''}</svg>`,
  // Adaptive icon foreground (108dp canvas, 66dp safe circle).
  fg: (b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${mark(222, 222, 580)}${b ? badge(712, 712, 104) : ''}</svg>`,
  mark: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${mark(0, 0, 1024)}</svg>`,
  markWhite: () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${mark(0, 0, 1024, 'mono-white')}</svg>`,
  // Horizontal lockup: mark + "NeuraTalk" (light = slate text, dark = white text).
  lockup: (dark) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 400">${mark(10, 10, 380)}
    <text x="410" y="262" font-family="Inter" font-weight="800" font-size="196" letter-spacing="-6"><tspan fill="${dark ? '#FFFFFF' : '#26364B'}">Neura</tspan><tspan fill="${dark ? '#6CB6FF' : '#2788F5'}">Talk</tspan></text></svg>`,
};

const FONT = 'C:/Users/kiran/Downloads/Neura-Talk (1)/Neura-Talk/flutter_app/assets/fonts/Inter-ExtraBold.ttf';
const fontCss = `@font-face{font-family:Inter;font-weight:800;src:url(data:font/ttf;base64,${fs.readFileSync(FONT).toString('base64')})}`;

const browser = await chromium.launch();
const page = await browser.newPage();
async function png(svg, file, w, h = w) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><head><style>${fontCss}html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${svg.replace('<svg ', `<svg width="${w}" height="${h}" `)}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  const full = path.join(OUT, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  await page.screenshot({ path: full, omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
}

const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [flavor, b] of [['main', false], ['business', true]]) {
  for (const [d, k] of Object.entries(dens)) {
    await png(svgs.icon(b), `android/${flavor}/mipmap-${d}/ic_launcher.png`, 48 * k);
    await png(svgs.fg(b), `android/${flavor}/mipmap-${d}/ic_launcher_foreground.png`, 108 * k);
  }
  await png(svgs.square(b), `store/${flavor}-play-icon-512.png`, 512);
}
await png(svgs.mark(), 'android/main/launch_logo.png', 288);
await png(svgs.mark(), 'brand/neuratalk-mark-1024.png', 1024);
await png(svgs.markWhite(), 'brand/neuratalk-mark-white-1024.png', 1024);
await png(svgs.lockup(false), 'brand/neuratalk-logo-light.png', 1600, 400);
await png(svgs.lockup(true), 'brand/neuratalk-logo-dark.png', 1600, 400);
await png(svgs.icon(false), 'brand/neuratalk-app-icon-1024.png', 1024);
await png(svgs.mark(), 'app/logo_mark.png', 512);
await png(svgs.icon(false), 'web/favicon.png', 64);
for (const s of [72, 96, 128, 144, 152, 192, 384, 512]) await png(svgs.square(false), `web/icons/icon-${s}x${s}.png`, s);
fs.writeFileSync(path.join(OUT, 'brand/neuratalk-logo-light.svg'), svgs.lockup(false));
fs.writeFileSync(path.join(OUT, 'brand/neuratalk-logo-dark.svg'), svgs.lockup(true));
await browser.close();
console.log('done');
