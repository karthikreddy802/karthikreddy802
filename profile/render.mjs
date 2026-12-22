// Draws every card twice (light and dark) into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const config = JSON.parse(await readFile(new URL('profile/config.json', root), 'utf8'));

/* ---------------------------------------------------------------- helpers */

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const sha = (s) => createHash('sha1').update(s).digest('hex');
const n = (v) => String(Math.round(v * 100) / 100);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const CHAR = 0.6; // JetBrains Mono letters are 0.6 em wide

// Seeded, so the same config always draws the same squares and the workflow only commits real changes.
function random(seed) {
  let a = parseInt(sha(seed).slice(0, 8), 16);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix(stops, t) {
  const i = clamp(Math.floor(t), 0, stops.length - 2);
  const rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
  const [a, b] = [rgb(stops[i]), rgb(stops[i + 1])];
  return '#' + a.map((v, k) => Math.round(v + (b[k] - v) * (t - i)).toString(16).padStart(2, '0')).join('');
}

function wrap(text, max) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const line = lines.at(-1);
    if (line && line.length + 1 + word.length > max) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines;
}

const fontFiles = {
  400: await readFile(require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(require.resolve('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2')),
};
const fontCache = new Map();
async function fontData(weight, chars) {
  const key = weight + chars;
  if (!fontCache.has(key)) {
    const buf = await subsetFont(fontFiles[weight], chars, { targetFormat: 'woff2' });
    fontCache.set(key, buf.toString('base64'));
  }
  return fontCache.get(key);
}

/* ------------------------------------------------------------------- card */

// The timeline is one loop: build, hold, clear. Every moving part gets its own keyframes for
// when it appears. Nothing is hidden outside the animation, so the resting state is the finished card.
class Card {
  constructor(theme, width, height, { loop = 12, build = 3, title }) {
    Object.assign(this, { theme, width, height, loop, build, title });
    this.c = config.colours[theme];
    this.body = [];
    this.defs = [];
    this.moves = new Map();
    this.extraCss = '';
    this.chars = { 400: new Set(), 700: new Set() };
  }

  add(...parts) {
    this.body.push(...parts);
  }

  // kind: pop, fade, drop, flip, wipe (grow from the left), gone (visible first, then hidden)
  move(kind, at) {
    const step = Math.round(clamp(at, 0, this.build) / 0.05);
    const name = `${kind}${step}`;
    if (!this.moves.has(name)) {
      const pc = (s) => `${n((s / this.loop) * 100)}%`;
      const t = step * 0.05;
      const out = this.loop - 1.3 + (t / this.build) * 0.8;
      const hidden = {
        pop: 'opacity:0;transform:scale(0)',
        fade: 'opacity:0',
        drop: 'opacity:0;transform:translateY(-46px)',
        flip: 'opacity:0;transform:scaleX(0)',
        wipe: 'transform:scaleX(0)',
      }[kind];
      const shown = { pop: 'opacity:1;transform:scale(1)', fade: 'opacity:1', drop: 'opacity:1;transform:none', flip: 'opacity:1;transform:scaleX(1)', wipe: 'transform:scaleX(1)' }[kind];
      const css =
        kind === 'gone'
          ? `0%,${pc(t)}{opacity:1}${pc(t + 0.3)},${pc(this.loop - 0.6)}{opacity:0}100%{opacity:1}`
          : `0%,${pc(t)}{${hidden}}` +
            (kind === 'pop' ? `${pc(t + 0.25)}{opacity:1;transform:scale(1.18)}` : '') +
            `${pc(t + 0.4)},${pc(out)}{${shown}}${pc(out + 0.4)},100%{${hidden}}`;
      this.moves.set(name, css);
    }
    return name;
  }

  square(x, y, size, fill, move, extra = '') {
    return `<rect x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" rx="${n(size * 0.22)}" fill="${fill}"${move ? ` class="${move}"` : ''}${extra}/>`;
  }

  text(x, y, value, { size = 18, weight = 400, fill = this.c.text, anchor, move, max } = {}) {
    value = String(value);
    if (max) size = Math.min(size, max / (value.length * CHAR));
    for (const ch of value) this.chars[weight].add(ch);
    return `<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}"${weight === 700 ? ' font-weight="700"' : ''} fill="${fill}"${anchor ? ` text-anchor="${anchor}"` : ''}${move ? ` class="${move}"` : ''}>${esc(value)}</text>`;
  }

  sampleLabel(x = this.width - 30, y = 44) {
    this.add(this.text(x, y, 'Sample data', { size: 17, fill: this.c.secondary, anchor: 'end' }));
  }

  async svg() {
    let css = '';
    for (const weight of [400, 700]) {
      const chars = [...this.chars[weight]].sort().join('');
      if (chars) css += `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${await fontData(weight, chars)}) format("woff2")}`;
    }
    css += 'text{font-family:JBM,ui-monospace,Menlo,Consolas,monospace;font-variant-ligatures:none;white-space:pre}';
    let motion = '[class]{transform-box:fill-box;transform-origin:center}[class^=wipe]{transform-origin:left}';
    for (const [name, frames] of this.moves) motion += `.${name}{animation:${name} ${this.loop}s infinite}@keyframes ${name}{${frames}}`;
    css += `@media (prefers-reduced-motion:no-preference){${motion}${this.extraCss}}`;
    const { width: w, height: h } = this;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(this.title)}">` +
      `<title>${esc(this.title)}</title><style>${css}</style>${this.defs.length ? `<defs>${this.defs.join('')}</defs>` : ''}` +
      `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="16" fill="${this.c.card}" stroke="${this.c.border}" stroke-width="2"/>` +
      `${this.body.join('')}</svg>\n`
    );
  }
}

/* ------------------------------------------------------------------ icons */

// Simple line icons for logos that simple-icons does not have.
const lineIcons = {
  cloud: '<path d="M7 18.5h10.2a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.3 9.6 4.5 4.5 0 0 0 7 18.5z"/>',
  mail: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M3 7l9 6.5L21 7"/>',
  globe: '<circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5c3 2.8 4 6 4 9.5s-1 6.7-4 9.5c-3-2.8-4-6-4-9.5s1-6.7 4-9.5z"/>',
  briefcase: '<rect x="2.5" y="7" width="19" height="13" rx="2"/><path d="M8.5 7V4.5h7V7M2.5 12.5h19M12 11v3"/>',
  code: '<rect x="2.5" y="3.5" width="19" height="17" rx="2"/><path d="M9.5 9L6.5 12l3 3M14.5 9l3 3-3 3"/>',
};
function icon(slug, x, y, size, fill) {
  const at = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`;
  const brand = simpleIcons['si' + slug[0].toUpperCase() + slug.slice(1)];
  if (brand && !lineIcons[slug]) return `<path ${at} fill="${fill}" d="${brand.path}"/>`;
  return `<g ${at} fill="none" stroke="${fill}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${lineIcons[slug] ?? lineIcons.code}</g>`;
}

/* ------------------------------------------------------------------- data */

function sampleData() {
  const rnd = random('sample');
  const days = [];
  const start = Date.UTC(2025, 0, 5);
  for (let i = 0; i < 364; i++) {
    const level = rnd() < 0.45 ? 0 : 1 + Math.floor(rnd() * 4);
    days.push({ date: new Date(start + i * 864e5).toISOString().slice(0, 10), count: level * 2, level });
  }
  return {
    commits: 420, pullRequests: 36, issues: 12, stars: 8, repos: 15,
    languages: { JavaScript: 48, Python: 30, CSS: 14, HTML: 8 },
    calendar: { total: days.reduce((s, d) => s + d.count, 0), days },
  };
}

let data;
let sample = false;
try {
  data = JSON.parse(await readFile(new URL('profile/data/github.json', root), 'utf8'));
  if (data.username !== config.username) throw Object.assign(new Error('other user'), { code: 'ENOENT' });
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
  sample = true;
  data = sampleData();
}

function streaks(days) {
  let run = [];
  let longest = [];
  const runs = [];
  for (const d of days) {
    if (d.count > 0) run.push(d);
    else if (run.length) { runs.push(run); run = []; }
  }
  const open = run;
  if (run.length) runs.push(run);
  for (const r of runs) if (r.length > longest.length) longest = r;
  // Today may still be empty, so a run that ended yesterday is still current.
  const last = runs.at(-1) ?? [];
  const current = open.length ? open : last.at(-1)?.date === days.at(-2)?.date ? last : [];
  return { longest, current };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso, year = false) => `${+iso.slice(8)} ${MONTHS[+iso.slice(5, 7) - 1]}${year ? ` ${iso.slice(0, 4)}` : ''}`;
const range = (list) => (!list.length ? 'No active days' : list.length === 1 ? day(list[0].date, true) : `${day(list[0].date, list[0].date.slice(0, 4) !== list.at(-1).date.slice(0, 4))} - ${day(list.at(-1).date, true)}`);
const plural = (v, word) => `${v} ${word}${v === 1 ? '' : 's'}`;

// Languages as whole squares that always add up to 100 (largest remainder).
function languageShares() {
  const all = Object.entries(data.languages).sort((a, b) => b[1] - a[1]);
  const total = all.reduce((s, [, v]) => s + v, 0);
  if (!total) return [];
  const top = all.slice(0, 4);
  const rest = all.slice(4).reduce((s, [, v]) => s + v, 0);
  if (rest) top.push(['Other', rest]);
  const parts = top.map(([name, v]) => ({ name, exact: (v / total) * 100 }));
  parts.forEach((p) => (p.squares = Math.floor(p.exact)));
  let left = 100 - parts.reduce((s, p) => s + p.squares, 0);
  for (const p of [...parts].sort((a, b) => (b.exact % 1) - (a.exact % 1))) if (left-- > 0) p.squares++;
  return parts.filter((p) => p.squares);
}

/* ------------------------------------------------------------------ photo */

const FACE = 40;
async function readFace() {
  const file = new URL(config.photo, root);
  const { width, height } = await sharp(await readFile(file)).metadata();
  const { x, y, size } = config.photoCrop;
  const side = Math.floor(Math.min(width, height) * size);
  const left = clamp(Math.round(x * width), 0, width - side);
  const top = clamp(Math.round(y * height), 0, height - side);
  const S = FACE * 4;
  const { data: px } = await sharp(await readFile(file))
    .extract({ left, top, width: side, height: side })
    .resize(S, S).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (i) => [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];

  // Background: flood in from the top and sides while the colour stays close to its neighbour and to the corners.
  const ref = [0, S - 1].map(at);
  const lum = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
  const chroma = ([r, , b]) => r - b;
  const isWall = (i) => {
    const c = at(i);
    return ref.some((k) => lum(c) > lum(k) - 55 && Math.abs(chroma(c) - chroma(k)) < 45);
  };
  const wall = new Uint8Array(S * S);
  const queue = [];
  const push = (i) => { if (!wall[i] && isWall(i)) { wall[i] = 1; queue.push(i); } };
  for (let k = 0; k < S; k++) { push(k); if (k < S * 0.8) { push(k * S); push(k * S + S - 1); } }
  while (queue.length) {
    const i = queue.pop();
    if (i % S) push(i - 1);
    if (i % S < S - 1) push(i + 1);
    if (i >= S) push(i - S);
    if (i < S * (S - 1)) push(i + S);
  }

  const cells = [];
  for (let cy = 0; cy < FACE; cy++)
    for (let cx = 0; cx < FACE; cx++) {
      let sum = 0;
      let count = 0;
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 4; dx++) {
          const i = (cy * 4 + dy) * S + cx * 4 + dx;
          if (!wall[i]) { sum += lum(at(i)); count++; }
        }
      if (count >= 8) cells.push({ x: cx, y: cy, v: sum / count });
    }
  // Lift local contrast, so small dark details (eyes, brows, lips) stand out from the skin around them.
  const raw = new Map(cells.map((c) => [c.y * FACE + c.x, c.v]));
  const around = (c, reach) => {
    let sum = 0;
    let count = 0;
    for (let dy = -reach; dy <= reach; dy++)
      for (let dx = -reach; dx <= reach; dx++) {
        const v = c.x + dx >= 0 && c.x + dx < FACE ? raw.get((c.y + dy) * FACE + c.x + dx) : undefined;
        if (v !== undefined) { sum += v; count++; }
      }
    return sum / count;
  };
  for (const c of cells) {
    const v = raw.get(c.y * FACE + c.x);
    c.v = v + 0.3 * (v - around(c, 8)) + 5 * clamp(v - around(c, 1), -14, 14);
  }
  // Spread the tones: mostly by brightness, partly by rank, so all 7 shades are used.
  const sorted = cells.map((c) => c.v).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)];
  const hi = sorted[Math.floor(sorted.length * 0.96)];
  for (const c of cells) {
    const rank = sorted.findIndex((v) => v >= c.v) / sorted.length;
    const linear = clamp((c.v - lo) / (hi - lo), 0, 1);
    c.tone = clamp(Math.floor((rank * 0.2 + linear * 0.8) * 7), 0, 6); // 0 darkest, 6 brightest
  }
  return cells;
}
const face = await readFace();

/* ------------------------------------------------------------ pixel font */

const GLYPHS = Object.fromEntries(
  `A 0E11111F111111|B 1E11111E11111E|C 0E11101010110E|D 1E11111111111E|E 1F10101E10101F|F 1F10101E101010|G 0E11101713110F|H 1111111F111111|I 0E04040404040E|J 0702020202120C|K 11121418141211|L 1010101010101F|M 111B1515111111|N 11191513111111|O 0E11111111110E|P 1E11111E101010|Q 0E11111115120D|R 1E11111E141211|S 0F10100E01011E|T 1F040404040404|U 1111111111110E|V 11111111110A04|W 11111115151B11|X 11110A040A1111|Y 11110A04040404|Z 1F01020408101F|0 0E11131519110E|1 040C040404040E|2 0E11010204081F|3 1F02040201110E|4 02060A121F0202|5 1F101E0101110E|6 0608101E11110E|7 1F010204080808|8 0E11110E11110E|9 0E11110F01020C|- 0000001F000000|_ 0000000000001F|. 00000000000C0C`
    .split('|').map((g) => [g[0], g.slice(2).match(/../g).map((h) => parseInt(h, 16))]),
);

/* ------------------------------------------------------------------ cards */

function header(theme) {
  const name = config.headerName.toUpperCase().slice(0, 8);
  const k = new Card(theme, 1280, 420, { loop: 14, build: 3.8, title: `${name}. ${config.role}. ${config.location}.` });
  const sq = k.c.squares;
  const shade = Array.from({ length: 7 }, (_, i) => mix(sq.slice(1), i / 2));
  const rnd = random(config.username);

  const px = 9;
  const [fx, fy] = [32, 30];
  let empty = '';
  const filled = new Map(face.map((c) => [c.y * FACE + c.x, c]));
  for (let i = 0; i < FACE * FACE; i++) {
    const [x, y] = [i % FACE, Math.floor(i / FACE)];
    empty += `M${fx + x * px + 1} ${fy + y * px}h6l1 1v6l-1 1h-6l-1-1v-6z`;
    const cell = filled.get(i);
    if (!cell) continue;
    // Dark tones are deep red on a light card; on a dark card the order flips, so light always stays light.
    const fill = theme === 'light' ? shade[6 - cell.tone] : shade[cell.tone];
    k.add(k.square(fx + x * px, fy + y * px, 8, fill, k.move('pop', (x + y) * 0.026 + rnd() * 0.4)));
  }
  k.body.unshift(`<path d="${empty}" fill="${sq[0]}"/>`);

  const p = 16;
  const cols = 51;
  const rows = 11;
  const [gx, gy] = [430, 70];
  const start = Math.floor((cols - (name.length * 6 - 1)) / 2);
  const lit = new Set();
  [...name].forEach((ch, i) => (GLYPHS[ch] ?? GLYPHS['-']).forEach((bits, r) => {
    for (let b = 0; b < 5; b++) if (bits & (16 >> b)) lit.add((r + 2) * cols + start + i * 6 + b);
  }));
  let clip = '';
  const nameFill = theme === 'light' ? sq[3] : sq[4];
  for (let i = 0; i < rows * cols; i++) {
    const [x, y] = [gx + (i % cols) * p, gy + Math.floor(i / cols) * p];
    const wave = 0.8 + (i % cols) * 0.044;
    k.add(k.square(x, y, 13, sq[0]));
    const r = rnd();
    if (r > 0.42) k.add(k.square(x, y, 13, sq[r > 0.9 ? 3 : r > 0.72 ? 2 : 1], k.move('gone', wave), ' opacity="0"'));
    if (lit.has(i)) {
      k.add(k.square(x, y, 13, nameFill, k.move('pop', wave + 0.15 + rnd() * 0.12)));
      clip += `<rect x="${x}" y="${y}" width="13" height="13" rx="2.9"/>`;
    }
  }
  k.defs.push(
    `<clipPath id="n">${clip}</clipPath>`,
    `<linearGradient id="g"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
  );
  k.add(`<g clip-path="url(#n)"><rect class="sweep" x="${gx - 200}" y="${gy}" width="200" height="${rows * p}" fill="url(#g)" opacity="0"/></g>`);
  const pc = (s) => `${n((s / k.loop) * 100)}%`;
  const go = (a, b) => `${pc(a)}{opacity:1;transform:translateX(0)}${pc(b)}{opacity:1;transform:translateX(1050px)}`;
  k.extraCss = `.sweep{animation:sweep ${k.loop}s linear infinite}@keyframes sweep{0%{opacity:0;transform:none}${go(3.7, 5.6)}${pc(5.61)}{opacity:0;transform:translateX(0)}${pc(8.4)}{opacity:0;transform:none}${go(8.41, 10.3)}${pc(10.31)},100%{opacity:0;transform:none}}`;

  k.add(k.text(gx, 308, config.role, { size: 24, weight: 700, max: cols * p, move: k.move('fade', 1.6) }));
  const pin = k.move('pop', 2.1);
  k.add(k.square(gx, 336, 14, sq[3], pin), k.text(gx + 26, 350, config.location, { size: 20, fill: k.c.secondary, move: k.move('fade', 2.1) }));
  return k;
}

function about(theme) {
  const rows = config.about;
  const gap = 60;
  const k = new Card(theme, 1280, 92 + rows.length * gap, { build: 3, title: `About: ${rows.map((r) => `${r.message} (${r.date})`).join('. ')}.` });
  const sq = k.c.squares;
  k.add(k.text(36, 52, '$ git log --graph', { size: 22, weight: 700 }));
  const y0 = 104;
  rows.forEach((row, i) => {
    const y = y0 + i * gap;
    const t = 0.3 + i * 0.7;
    if (i < rows.length - 1)
      for (let s = 0; s < 4; s++) k.add(k.square(45, y + 17 + s * 9.2, 6, sq[2], k.move('pop', t + 0.2 + s * 0.12)));
    k.add(k.square(38, y - 10, 20, i ? sq[3] : sq[4], k.move('pop', t)));
    const move = k.move('fade', t + 0.1);
    const size = 20;
    const w = size * CHAR;
    const hash = sha(row.message + row.date).slice(0, 7);
    k.add(k.text(84, y + 7, hash, { size, fill: k.c.secondary, move }));
    let x = 84 + 8 * w;
    if (!i) {
      k.add(k.text(x, y + 7, '(HEAD -> main)', { size, weight: 700, fill: theme === 'light' ? sq[3] : sq[4], move }));
      x += 15 * w;
    }
    k.add(k.text(x, y + 7, row.message, { size, move, max: 1244 - row.date.length * w - 30 - x }));
    k.add(k.text(1244, y + 7, row.date, { size, fill: k.c.secondary, anchor: 'end', move }));
  });
  return k;
}

function stack(theme) {
  const tools = config.stack.slice(0, 16);
  const [tw, th, gap] = [139, 124, 14];
  const rows = Math.ceil(tools.length / 8);
  const k = new Card(theme, 1280, 88 + rows * (th + gap) + 8, { build: 2.6, title: `Stack: ${tools.map((t) => t.name).join(', ')}.` });
  const sq = k.c.squares;
  k.add(k.text(36, 52, 'Stack', { size: 22, weight: 700 }));
  tools.forEach((tool, i) => {
    const x = 35 + (i % 8) * (tw + gap);
    const y = 80 + Math.floor(i / 8) * (th + gap);
    k.add(`<rect x="${x}" y="${y}" width="${tw}" height="${th}" rx="12" fill="none" stroke="${k.c.border}" stroke-width="2"/>`);
    k.add(
      `<g class="${k.move('flip', 0.1 + (i % 8) * 0.13 + Math.floor(i / 8) * 0.6)}"><rect x="${x}" y="${y}" width="${tw}" height="${th}" rx="12" fill="${sq[0]}"/>` +
        icon(tool.icon, x + tw / 2 - 23, y + 22, 46, theme === 'light' ? sq[3] : sq[4]) +
        k.text(x + tw / 2, y + 100, tool.name, { size: 17, anchor: 'middle', max: tw - 12 }) + '</g>',
    );
  });
  return k;
}

function stats(theme) {
  const items = [['Commits', data.commits], ['PRs', data.pullRequests], ['Issues', data.issues], ['Stars', data.stars], ['Repos', data.repos]];
  const k = new Card(theme, 630, 380, { build: 3, title: `${sample ? 'Sample data. ' : ''}GitHub stats: ${items.map(([l, v]) => `${v} ${l.toLowerCase()}`).join(', ')}.` });
  const sq = k.c.squares;
  k.add(k.text(30, 46, 'Stats', { size: 22, weight: 700 }));
  if (sample) k.sampleLabel();
  const [size, pitch, levels, floor] = [22, 25, 8, 312];
  const top = Math.max(10, ...items.map(([, v]) => v));
  items.forEach(([label, value], i) => {
    const cx = 75 + i * 120;
    // Log scale: 1 is one block, the largest number is a full tower, and 0 is no blocks.
    const height = value ? 1 + Math.round((Math.log(value) / Math.log(top)) * (levels - 1)) : 0;
    for (let c = 0; c < 3; c++) k.add(k.square(cx - 36 + c * pitch, floor - size, size, sq[0]));
    for (let r = 0; r < height; r++)
      for (let c = 0; c < 3; c++) {
        const fill = sq[clamp(1 + Math.floor((r / levels) * 4), 1, 4)];
        k.add(k.square(cx - 36 + c * pitch, floor - size - r * pitch, size, fill, k.move('drop', 0.1 + i * 0.22 + r * 0.17 + c * 0.05)));
      }
    const ny = floor - Math.max(1, height) * pitch - 8;
    k.add(k.text(cx, ny, value.toLocaleString('en-US'), { size: 26, weight: 700, anchor: 'middle', move: k.move('fade', 0.35 + i * 0.22 + height * 0.17) }));
    k.add(k.text(cx, 346, label, { size: 18, fill: k.c.secondary, anchor: 'middle' }));
  });
  return k;
}

function languages(theme) {
  const parts = languageShares();
  const label = (p) => `${Math.round(p.exact) || '<1'}%`;
  const k = new Card(theme, 630, 380, { build: 3, title: `${sample ? 'Sample data. ' : ''}Languages: ${parts.map((p) => `${p.name} ${label(p)}`).join(', ') || 'none yet'}.` });
  const sq = k.c.squares;
  const fills = [sq[3], sq[4], sq[2], sq[1], k.c.secondary];
  k.add(k.text(30, 46, 'Languages', { size: 22, weight: 700 }));
  if (sample) k.sampleLabel();
  const owner = parts.flatMap((p, i) => Array(p.squares).fill(i));
  for (let i = 0; i < 100; i++) {
    const [x, y] = [32 + (i % 10) * 27.5, 74 + Math.floor(i / 10) * 27.5];
    k.add(k.square(x, y, 24, sq[0]));
    if (owner[i] !== undefined) k.add(k.square(x, y, 24, fills[owner[i]], k.move('pop', 0.1 + i * 0.026)));
  }
  let seen = 0;
  parts.forEach((p, i) => {
    const y = 104 + i * 50;
    const move = k.move('fade', 0.1 + seen * 0.026);
    seen += p.squares;
    k.add(k.square(344, y - 16, 20, fills[i], move), k.text(376, y, p.name, { size: 19, move, max: 150 }), k.text(598, y, label(p), { size: 19, weight: 700, anchor: 'end', move }));
  });
  if (!parts.length) k.add(k.text(344, 104, 'No code yet', { size: 19, fill: k.c.secondary }));
  return k;
}

function streak(theme) {
  const { days, total } = data.calendar;
  const { longest, current } = streaks(days);
  const info = [
    ['Contributions, past year', total.toLocaleString('en-US'), range(days)],
    ['Current streak', plural(current.length, 'day'), range(current)],
    ['Longest streak', plural(longest.length, 'day'), range(longest)],
  ];
  const k = new Card(theme, 1280, 310, { loop: 14, build: 4.6, title: `${sample ? 'Sample data. ' : ''}${info.map((i) => `${i[0]}: ${i[1]} (${i[2]})`).join('. ')}.` });
  const sq = k.c.squares;
  k.add(k.text(36, 52, 'Streak', { size: 22, weight: 700 }));
  if (sample) k.sampleLabel(918);
  const p = 16.4;
  const s = 13.6;
  const [gx, gy] = [36, 112];
  const first = new Date(days[0].date + 'T00:00:00Z').getUTCDay();
  const hot = new Map(longest.map((d, i) => [d.date, i]));
  const pace = Math.min(0.2, 1.8 / Math.max(1, longest.length));
  const top = [];
  let lastLabel = -9;
  days.forEach((d, i) => {
    const w = Math.floor((i + first) / 7);
    const r = (i + first) % 7;
    const [x, y] = [gx + w * p, gy + r * p];
    if (d.date.endsWith('-01') && w - lastLabel > 2 && w < 52) {
      k.add(k.text(x, gy - 12, MONTHS[+d.date.slice(5, 7) - 1], { size: 16, fill: k.c.secondary }));
      lastLabel = w;
    }
    k.add(k.square(x, y, s, sq[0]));
    if (d.level) k.add(k.square(x, y, s, sq[d.level], k.move('pop', 0.05 + w * 0.04 + r * 0.03)));
    if (hot.has(d.date)) {
      const move = k.move('pop', 2.7 + hot.get(d.date) * pace);
      top.push(`<g class="${move}">${k.square(x - 1.5, y - 1.5, s + 3, k.c.text)}${k.square(x + 2, y + 2, s - 4, theme === 'light' ? sq[3] : sq[4])}</g>`);
    }
  });
  k.add(...top);
  const ly = 266;
  k.add(k.text(gx, ly, 'Less', { size: 16, fill: k.c.secondary }));
  sq.forEach((f, i) => k.add(k.square(gx + 50 + i * p, ly - 12.5, s, f)));
  k.add(k.text(gx + 140, ly, 'More', { size: 16, fill: k.c.secondary }));
  k.add(k.square(gx + 214, ly - 14, s + 3, k.c.text), k.square(gx + 217.5, ly - 10.5, s - 4, theme === 'light' ? sq[3] : sq[4]));
  k.add(k.text(gx + 240, ly, 'Longest streak', { size: 16, fill: k.c.secondary }));
  info.forEach(([label, value, dates], i) => {
    const y = 48 + i * 88;
    const move = k.move('fade', [1, 1.6, 2.7][i]);
    k.add(k.text(964, y, label, { size: 17, fill: k.c.secondary, max: 285 }));
    k.add(k.text(964, y + 32, value, { size: 30, weight: 700, move }), k.text(964, y + 54, dates, { size: 16, fill: k.c.secondary, move, max: 285 }));
  });
  return k;
}

function projectsHeading(theme) {
  const k = new Card(theme, 1280, 84, { build: 2.6, title: 'Projects' });
  const rnd = random(config.username + 'projects');
  k.add(k.text(36, 50, 'Projects', { size: 22, weight: 700 }));
  for (let i = 0; i < 126; i++) {
    const [c, r] = [Math.floor(i / 2), i % 2];
    const [x, y] = [190 + c * 16.8, 26 + r * 16.8];
    k.add(k.square(x, y, 14, k.c.squares[0]));
    const v = rnd();
    if (v > 0.35) k.add(k.square(x, y, 14, k.c.squares[1 + Math.floor(((v - 0.35) / 0.65) * 3.99)], k.move('pop', 0.05 + c * 0.036 + r * 0.06)));
  }
  return k;
}

const LANGUAGE_COLOURS = { JavaScript: '#F1E05A', TypeScript: '#3178C6', Python: '#3572A5', HTML: '#E34C26', CSS: '#663399', Java: '#B07219', 'C++': '#F34B7D', C: '#555555', 'C#': '#178600', Go: '#00ADD8', Rust: '#DEA584', PHP: '#4F5D95', Ruby: '#701516', Shell: '#89E051', Vue: '#41B883', Kotlin: '#A97BFF', Swift: '#F05138', Dart: '#00B4AB', 'Jupyter Notebook': '#DA5B0B' };

function project(theme, item) {
  const k = new Card(theme, 630, 236, { build: 2.2, title: `${item.name}: ${item.description} ${item.language}. ${item.tags.join(', ')}.` });
  const sq = k.c.squares;
  k.add(k.text(30, 52, item.name, { size: 23, weight: 700, max: 450, move: k.move('fade', 0.1) }));
  wrap(item.description, 40).slice(0, 3).forEach((line, i) => k.add(k.text(30, 88 + i * 27, line, { size: 18, fill: k.c.secondary, move: k.move('fade', 0.4 + i * 0.2) })));

  // A small square mark made from the repo name, mirrored left to right.
  const bits = parseInt(sha(item.name).slice(0, 8), 16);
  for (let i = 0; i < 25; i++) {
    const [c, r] = [i % 5, Math.floor(i / 5)];
    const m = Math.min(c, 4 - c) * 5 + r;
    const [x, y] = [510 + c * 18.4, 28 + r * 18.4];
    k.add(k.square(x, y, 15.4, sq[0]));
    if ((bits >>> m) & 1) k.add(k.square(x, y, 15.4, sq[2 + (m % 3)], k.move('pop', 0.2 + (c + r) * 0.16)));
  }

  const y = 192;
  k.add(k.square(30, y - 3, 16, LANGUAGE_COLOURS[item.language] ?? k.c.secondary, k.move('pop', 1.2)));
  k.add(k.text(54, y + 11, item.language, { size: 17, move: k.move('fade', 1.2) }));
  let x = 54 + item.language.length * 17 * CHAR + 24;
  item.tags.slice(0, 3).forEach((tag, i) => {
    const w = tag.length * 16 * CHAR + 24;
    if (x + w > 602) return;
    k.add(`<g class="${k.move('pop', 1.4 + i * 0.2)}"><rect x="${n(x)}" y="${y - 11}" width="${n(w)}" height="32" rx="7" fill="${sq[0]}"/>${k.text(x + w / 2, y + 10.5, tag, { size: 16, anchor: 'middle' })}</g>`);
    x += w + 10;
  });
  return k;
}

function link(theme, item) {
  const k = new Card(theme, 300, 84, { build: 1.6, title: item.name });
  const sq = k.c.squares;
  const w = 40 + 16 + item.name.length * 22 * CHAR;
  const x = (300 - w) / 2;
  k.add(`<g class="${k.move('pop', 0.3)}">${icon(item.icon, x, 24, 36, theme === 'light' ? sq[3] : sq[4])}</g>`);
  k.add(k.text(x + 54, 50, item.name, { size: 22, weight: 700, move: k.move('fade', 0.6) }));
  for (const [i, dx] of [0, 1, 2].entries()) {
    k.add(k.square(12 + dx * 9, 12, 7, sq[1 + i], k.move('pop', 0.1 + i * 0.15)));
    k.add(k.square(281 - dx * 9, 65, 7, sq[1 + i], k.move('pop', 0.7 + i * 0.15)));
  }
  return k;
}

function footer(theme) {
  const k = new Card(theme, 1280, 176, { build: 4, title: 'git push origin main. Everything up-to-date.' });
  const sq = k.c.squares;
  const command = '$ git push origin main';
  [...command].forEach((ch, i) => { if (ch !== ' ') k.add(k.text(36 + i * 22 * CHAR, 50, ch, { size: 22, weight: 700, move: k.move('fade', 0.1 + i * 0.045) })); });
  const count = 63;
  for (let i = 0; i < count; i++) {
    const x = 36 + i * 19.2;
    k.add(k.square(x, 78, 16, sq[0]), k.square(x, 78, 16, mix(sq.slice(1), (i / (count - 1)) * 3), k.move('pop', 1.2 + i * 0.036)));
  }
  k.add(k.text(36, 138, 'Everything up-to-date', { size: 20, fill: k.c.secondary, move: k.move('fade', 3.7) }));
  return k;
}

/* ----------------------------------------------------------------- output */

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const projects = config.projects.slice(0, 4);
const links = config.links.slice(0, 4);
const cards = [
  { file: 'header', draw: header, width: '100%' },
  { file: 'about', draw: about, width: '100%' },
  { file: 'stack', draw: stack, width: '100%' },
  { row: [{ file: 'stats', draw: stats, width: '49%' }, { file: 'languages', draw: languages, width: '49%' }] },
  { file: 'streak', draw: streak, width: '100%' },
  { file: 'projects', draw: projectsHeading, width: '100%' },
  ...[0, 2].map((i) => ({ row: projects.slice(i, i + 2).map((p) => ({ file: `project-${slug(p.name)}`, draw: (t) => project(t, p), width: '49%', href: p.url })) })),
  { row: links.map((l) => ({ file: `link-${slug(l.name)}`, draw: (t) => link(t, l), width: '23%', href: l.url })) },
  { file: 'footer', draw: footer, width: '100%' },
].filter((c) => !c.row || c.row.length);

const out = new URL('profile/cards/', root);
await mkdir(out, { recursive: true });
const written = new Set();
let bytes = 0;

async function save(card) {
  let alt;
  for (const theme of ['light', 'dark']) {
    const drawn = card.draw(theme);
    alt = drawn.title;
    const svg = await drawn.svg();
    const name = `${card.file}-${theme}.svg`;
    await writeFile(new URL(name, out), svg);
    written.add(name);
    bytes += svg.length;
  }
  const src = (t) => `./profile/cards/${card.file}-${t}.svg`;
  const picture = `<picture><source media="(prefers-color-scheme: dark)" srcset="${src('dark')}"><source media="(prefers-color-scheme: light)" srcset="${src('light')}"><img src="${src('light')}" width="${card.width}" alt="${esc(alt)}"></picture>`;
  return card.href ? `<a href="${esc(card.href)}">${picture}</a>` : picture;
}

const blocks = [];
for (const c of cards) {
  const html = [];
  for (const card of c.row ?? [c]) html.push(await save(card));
  blocks.push(`<p align="center">\n${html.map((h) => `  ${h}`).join('\n')}\n</p>`);
}
for (const f of await readdir(out)) if (f.endsWith('.svg') && !written.has(f)) await rm(new URL(f, out));
await writeFile(new URL('README.md', root), `<!-- Written by profile/render.mjs. Edit profile/config.json instead. -->\n${blocks.join('\n')}\n`);
console.log(`Drew ${written.size} cards (${Math.round(bytes / 1024)} KB) from ${sample ? 'sample data' : 'your GitHub data'} and wrote README.md.`);
