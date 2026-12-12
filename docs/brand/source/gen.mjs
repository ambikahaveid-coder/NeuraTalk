// Generates the NeuraTalk mark: a blue ribbon "N" over two silver pills, with voice bars.
// node gen.mjs <out.svg> [variant: color|mono-white|mono-dark]
import fs from 'fs';
const [out, variant = 'color'] = process.argv.slice(2);
const L = 40, R = 472, MID = 184, A = 106, T = 188;
const top = (x) => MID - A * Math.sin((2 * Math.PI * (x - L)) / (R - L));
const f = (n) => n.toFixed(1);
const RT = Number(process.env.RT || 64), RS = 18; // outer corner radius, seam corner radius
const k = 0.62; // arc length -> x step on the steep part of the curve
const N = 120;
const xs = (a, b) => Array.from({ length: N + 1 }, (_, i) => a + ((b - a) * i) / N);
// top edge from just after the rounded top-left corner to just before the top-right seam corner
const topPts = xs(L + RT * k, R - RS * k).map((x) => [x, top(x)]);
const botPts = xs(R - RT * k, L + RS * k).map((x) => [x, top(x) + T]);
let d = `M${f(L)} ${f(top(L) + T - RS)} L${f(L)} ${f(top(L) + RT)} Q${f(L)} ${f(top(L))} ${f(topPts[0][0])} ${f(topPts[0][1])}`;
for (const [x, y] of topPts.slice(1)) d += ` L${f(x)} ${f(y)}`;
d += ` Q${f(R)} ${f(top(R))} ${f(R)} ${f(top(R) + RS)} L${f(R)} ${f(top(R) + T - RT)} Q${f(R)} ${f(top(R) + T)} ${f(botPts[0][0])} ${f(botPts[0][1])}`;
for (const [x, y] of botPts.slice(1)) d += ` L${f(x)} ${f(y)}`;
d += ` Q${f(L)} ${f(top(L) + T)} ${f(L)} ${f(top(L) + T - RS)} Z`;

const W = 136; const CT = Number(process.env.CT || 96), CB = Number(process.env.CB || 448);
const mono = variant !== 'color';
const monoFill = variant === 'mono-white' ? '#FFFFFF' : '#26364B';
const blue = mono ? monoFill : 'url(#ntBlue)';
const silverL = mono ? monoFill : 'url(#ntSilverL)';
const silverR = mono ? monoFill : 'url(#ntSilverR)';
const bar = mono ? (variant === 'mono-white' ? '#2788F5' : '#FFFFFF') : '#FFFFFF';
const pillOpacity = mono ? ' opacity="0.45"' : '';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="ntBlue" gradientUnits="userSpaceOnUse" x1="60" y1="70" x2="440" y2="470">
      <stop offset="0" stop-color="#62B8FF"/>
      <stop offset="0.5" stop-color="#2788F5"/>
      <stop offset="1" stop-color="#1667D8"/>
    </linearGradient>
    <linearGradient id="ntSilverL" gradientUnits="userSpaceOnUse" x1="40" y1="230" x2="170" y2="480">
      <stop offset="0" stop-color="#BAC4D1"/>
      <stop offset="0.5" stop-color="#E2E7EE"/>
      <stop offset="1" stop-color="#F7F9FC"/>
    </linearGradient>
    <linearGradient id="ntSilverR" gradientUnits="userSpaceOnUse" x1="340" y1="30" x2="470" y2="290">
      <stop offset="0" stop-color="#F7F9FC"/>
      <stop offset="0.5" stop-color="#E0E5EC"/>
      <stop offset="1" stop-color="#B4BFCD"/>
    </linearGradient>
    <filter id="ntShade" x="-15%" y="-15%" width="130%" height="140%">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#173A6B" flood-opacity="${mono ? 0 : 0.28}"/>
    </filter>
  </defs>
  <g transform="translate(256 256) skewX(-9) translate(-256 -256)">
    <rect x="${106 - W / 2}" y="210" width="${W}" height="${474 - 210}" rx="${W / 2}" fill="${silverL}"${pillOpacity}/>
    <rect x="${406 - W / 2}" y="34" width="${W}" height="${300 - 34}" rx="${W / 2}" fill="${silverR}"${pillOpacity}/>
    <g filter="url(#ntShade)"><path d="${d}" fill="${blue}" /></g>
  </g>
  <g fill="${bar}">
    <rect x="197" y="270" width="14" height="20" rx="7"/>
    <rect x="219" y="250" width="14" height="60" rx="7"/>
    <rect x="241" y="224" width="14" height="112" rx="7"/>
    <rect x="263" y="250" width="14" height="60" rx="7"/>
    <rect x="285" y="270" width="14" height="20" rx="7"/>
  </g>
</svg>
`;
fs.writeFileSync(out, svg);
