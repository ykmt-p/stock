// 鉛筆で描いた絵の写真から、線の形をそのまま拾って SVG のパスにする。
// 使い方: node .tools/trace-drawings.mjs <設定の JSON> <出力の JSON> [選んだ案の JSON]
//   設定: [{ "key": "neko", "file": "元の絵/neko.jpg", "crop": [左, 上, 右, 下] }]（crop は 0〜1 の割合。名前の文字を外すのに使う）
//   選んだ案: { "neko": 4, ... }（VARIANTS の番号）か、{ "neko": { "base": 4, "stroke": 0.8 } }（番号＋変えた値）。
//   渡すと、その案を元に少しずつ変えた案を出す（1回目の選択には refine、2回目以降の選択には refineMore、
//   "mode": "clean" を付けると汚れの消し方を変えた refineClean）。選んだ案に無い子は出さない
//   出力の名前が .ts のときは、選んだ案をそのまま1つずつ線にして、アプリが読む TypeScript を書き出す
//     例: node .tools/trace-drawings.mjs docs/02_デザイン/元の絵/切り抜き.json src/web/characterPaths.ts docs/02_デザイン/元の絵/選んだ案_決定.json
// 画像の読み込みは macOS の sips で BMP に変えて行う（追加の部品を入れずに済むため）。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const readBmp = (file) => {
  const out = join(mkdtempSync(join(tmpdir(), 'trace-')), 'a.bmp');
  execFileSync('sips', ['-s', 'format', 'bmp', file, '--out', out], { stdio: 'ignore' });
  const b = readFileSync(out);
  const off = b.readUInt32LE(10), w = b.readInt32LE(18), hRaw = b.readInt32LE(22), bpp = b.readUInt16LE(28);
  const h = Math.abs(hRaw), step = bpp / 8, row = Math.ceil((w * step) / 4) * 4;
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = hRaw > 0 ? h - 1 - y : y;
    for (let x = 0; x < w; x++) {
      const i = off + sy * row + x * step;
      g[y * w + x] = (0.114 * b[i] + 0.587 * b[i + 1] + 0.299 * b[i + 2]) / 255;
    }
  }
  return { w, h, g };
};

// 紙の明るさのむら（影・照明）を、広い範囲の平均で割って取り除く
const inkMap = ({ w, h, g }) => {
  const r = Math.max(8, Math.round(Math.min(w, h) / 10));
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    I[(y + 1) * (w + 1) + x + 1] = g[y * w + x] + I[y * (w + 1) + x + 1] + I[(y + 1) * (w + 1) + x] - I[y * (w + 1) + x];
  const ink = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
    const bg = s / ((x1 - x0) * (y1 - y0));
    ink[y * w + x] = Math.max(0, 1 - g[y * w + x] / Math.max(bg, 1e-3));
  }
  return ink;
};

const morph = (bin, w, h, grow) => {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = grow ? 0 : 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      const p = xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : bin[yy * w + xx];
      if (grow && p) v = 1;
      if (!grow && !p) v = 0;
    }
    out[y * w + x] = v;
  }
  return out;
};

// 小さな点（紙のしみ・ごみ）を消す
const dropSmall = (bin, w, h, minArea) => {
  const seen = new Int32Array(w * h).fill(-1);
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    if (!bin[i] || seen[i] >= 0) continue;
    const comp = [];
    stack.push(i); seen[i] = i;
    while (stack.length) {
      const p = stack.pop(); comp.push(p);
      const x = p % w, y = (p / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy, q = yy * w + xx;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && bin[q] && seen[q] < 0) { seen[q] = i; stack.push(q); }
      }
    }
    if (comp.length < minArea) for (const p of comp) bin[p] = 0;
  }
};

// いちばん大きな線のかたまり（輪郭）の外にある、離れた汚れを消す。輪郭の内側にある目やひげは残る
const dropOutside = (bin, w, h) => {
  const seen = new Int32Array(w * h).fill(-1);
  const comps = [];
  for (let i = 0; i < w * h; i++) {
    if (!bin[i] || seen[i] >= 0) continue;
    const pix = [i];
    seen[i] = comps.length;
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (let k = 0; k < pix.length; k++) {
      const p = pix[k], x = p % w, y = (p / w) | 0;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy, q = yy * w + xx;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && bin[q] && seen[q] < 0) { seen[q] = comps.length; pix.push(q); }
      }
    }
    comps.push({ pix, x0, y0, x1, y1 });
  }
  const main = comps.reduce((a, b) => (b.pix.length > a.pix.length ? b : a), comps[0]);
  if (!main) return;
  for (const c of comps) {
    const inside = c.x0 >= main.x0 && c.x1 <= main.x1 && c.y0 >= main.y0 && c.y1 <= main.y1;
    if (!inside) for (const p of c.pix) bin[p] = 0;
  }
};

// 黒い画素の境目をたどって輪郭の線にする（外側も内側の穴も。塗りは evenodd で穴になる）
const contours = (bin, w, h) => {
  const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? bin[y * w + x] : 0);
  const next = new Map();
  const add = (x1, y1, x2, y2) => next.set(`${x1},${y1}`, [...(next.get(`${x1},${y1}`) ?? []), [x2, y2]]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!at(x, y)) continue;
    if (!at(x, y - 1)) add(x, y, x + 1, y);
    if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
    if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
    if (!at(x - 1, y)) add(x, y + 1, x, y);
  }
  const loops = [];
  for (const [k] of next) {
    while ((next.get(k) ?? []).length) {
      const [sx, sy] = k.split(',').map(Number);
      const loop = [[sx, sy]];
      let cur = k;
      for (;;) {
        const list = next.get(cur);
        if (!list?.length) break;
        const [nx, ny] = list.shift();
        cur = `${nx},${ny}`;
        if (nx === sx && ny === sy) break;
        loop.push([nx, ny]);
      }
      if (loop.length > 6) loops.push(loop);
    }
  }
  return loops;
};

const simplify = (pts, eps) => {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = 0, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = Math.abs((b[1] - a[1]) * p[0] - (b[0] - a[0]) * p[1] + b[0] * a[1] - b[1] * a[0]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
};

const toPath = (loops, eps, smooth, tf) => loops.map((loop) => {
  const half = Math.floor(loop.length / 2);
  const pts = [...simplify(loop.slice(0, half + 1), eps).slice(0, -1), ...simplify([...loop.slice(half), loop[0]], eps).slice(0, -1)].map(tf);
  if (pts.length < 3) return '';
  const f = (p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
  if (!smooth) return `M${pts.map(f).join('L')}Z`;
  // 点と点の中間を通る2次曲線にして、ぎざぎざをなめらかにする
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  let d = `M${f(mid(pts[pts.length - 1], pts[0]))}`;
  for (let i = 0; i < pts.length; i++) d += `Q${f(pts[i])} ${f(mid(pts[i], pts[(i + 1) % pts.length]))}`;
  return `${d}Z`;
}).join('');

export const VARIANTS = [
  { id: 1, label: '標準', t: 0.2, eps: 0.8, smooth: false },
  { id: 2, label: '標準・なめらか', t: 0.2, eps: 1.2, smooth: true },
  { id: 3, label: '薄い線も拾う', t: 0.13, eps: 0.8, smooth: false },
  { id: 4, label: '薄い線も拾う・なめらか', t: 0.13, eps: 1.2, smooth: true },
  { id: 5, label: '濃い線だけ', t: 0.3, eps: 0.8, smooth: false },
  { id: 6, label: '濃い線だけ・なめらか', t: 0.3, eps: 1.2, smooth: true },
  { id: 7, label: '線を太く', t: 0.2, eps: 1, smooth: false, grow: true },
  { id: 8, label: '線を太く・なめらか', t: 0.2, eps: 1.2, smooth: true, grow: true },
  { id: 9, label: '線を細く', t: 0.16, eps: 1, smooth: true, shrink: true },
];

// 選んだ案を元に、1か所ずつ変えた案。stroke は描くときに輪郭へ足す線の太さ（線を少し太く見せる）
export const refine = (base) => [
  { ...base, id: 1, label: '選んだ案（そのまま）' },
  { ...base, id: 2, label: 'もっと薄い線まで拾う', t: base.t - 0.03 },
  { ...base, id: 3, label: '少し濃い線だけ', t: base.t + 0.03 },
  base.smooth
    ? { ...base, id: 4, label: 'もっとなめらか', eps: 1.8 }
    : { ...base, id: 4, label: 'もっと細かく（ぎざぎざを残す）', eps: 0.5 },
  { ...base, id: 5, label: '小さな点・汚れを消す', minScale: 4 },
  { ...base, id: 6, label: '線を少し太く', stroke: 0.8 },
];

// 線を太くした案が選ばれた後の、太さと細部の詰め
export const refineMore = (base) => {
  const s = base.stroke ?? 0;
  return [
    { ...base, id: 1, label: '選んだ案（そのまま）' },
    { ...base, id: 2, label: '線をもう少し太く', stroke: s + 0.5 },
    { ...base, id: 3, label: '線をかなり太く', stroke: s + 1 },
    { ...base, id: 4, label: base.smooth ? 'もっとなめらか' : 'もっと細かく（ぎざぎざを残す）', eps: base.smooth ? base.eps + 0.6 : 0.5 },
    { ...base, id: 5, label: '小さな点・汚れを消す', minScale: (base.minScale ?? 1) * 4 },
    { ...base, id: 6, label: 'もっと薄い線まで拾う', t: base.t - 0.03 },
  ];
};

// 線の周りの小さな点や汚れの消し方を変えた案
// 汚れを大きさで消すと目のような小さな線から消えるので、輪郭の外にあるかどうかで消す
export const refineClean = (base) => [
  { ...base, id: 1, label: '選んだ案（そのまま）' },
  { ...base, id: 2, label: '輪の外の汚れを消す', outside: true },
  { ...base, id: 3, label: '輪の外の汚れと、小さな点を消す', outside: true, minScale: 4 },
  { ...base, id: 4, label: '輪の外の汚れを消して、線を少し太く', outside: true, minScale: 4, stroke: (base.stroke ?? 0) + 0.5 },
  { ...base, id: 5, label: '輪の外の汚れを消して、なめらかに', outside: true, minScale: 4, eps: base.eps + 0.6 },
  { ...base, id: 6, label: '輪の外の汚れを消して、薄い線は拾わない', outside: true, t: base.t + 0.03 },
];

const trace = (img, ink, crop, v) => {
  const { w, h } = img;
  const [cl, ct, cr, cb] = [crop[0] * w, crop[1] * h, crop[2] * w, crop[3] * h].map(Math.round);
  const cw = cr - cl, ch = cb - ct;
  let bin = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) bin[y * cw + x] = ink[(y + ct) * w + x + cl] > v.t ? 1 : 0;
  if (v.grow) bin = morph(bin, cw, ch, true);
  if (v.shrink) bin = morph(bin, cw, ch, false);
  dropSmall(bin, cw, ch, Math.max(12, Math.round((cw * ch) / 4000)) * (v.minScale ?? 1));
  if (v.outside) dropOutside(bin, cw, ch);
  // 線のある範囲だけを、余白を残して 100×100 に収める
  let x0 = cw, y0 = ch, x1 = 0, y1 = 0;
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (bin[y * cw + x]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
  const s = 92 / Math.max(x1 - x0, y1 - y0, 1);
  const ox = 50 - ((x0 + x1) / 2) * s, oy = 50 - ((y0 + y1) / 2) * s;
  return toPath(contours(bin, cw, ch), v.eps, v.smooth, ([x, y]) => [x * s + ox, y * s + oy]);
};

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const [conf, out, pickedFile] = process.argv.slice(2);
  const picked = pickedFile ? JSON.parse(readFileSync(pickedFile, 'utf8')) : null;
  const base = dirname(resolve(conf));
  const result = {};
  const final = out.endsWith('.ts');
  for (const c of JSON.parse(readFileSync(conf, 'utf8'))) {
    const img = readBmp(join(base, c.file));
    const ink = inkMap(img);
    const p = picked?.[c.key];
    if (picked && p === undefined) continue;
    if (final) {
      const v = { ...VARIANTS.find((x) => x.id === p.base), ...p };
      result[c.key] = { d: trace(img, ink, c.crop ?? [0, 0, 1, 1], v), outline: v.stroke ?? 0 };
      console.log(c.key, result[c.key].d.length);
      continue;
    }
    const list = p === undefined ? VARIANTS
      : p.mode === 'clean' ? refineClean({ ...VARIANTS.find((v) => v.id === p.base), ...p })
      : typeof p === 'number' ? refine(VARIANTS.find((v) => v.id === p))
      : refineMore({ ...VARIANTS.find((v) => v.id === p.base), ...p });
    result[c.key] = list.map((v) => ({ id: v.id, label: v.label, stroke: v.stroke ?? 0, d: trace(img, ink, c.crop ?? [0, 0, 1, 1], v) }));
    console.log(c.key, result[c.key].map((r) => r.d.length).join(' '));
  }
  writeFileSync(out, final
    ? `// .tools/trace-drawings.mjs が、元の絵の写真から書き出したもの。手で書き換えない\n// d: 鉛筆の線の形（塗りつぶす輪郭、100×100）、outline: 線を少し太く見せるために輪郭へ足す線の太さ\nexport const CHARACTER_PATHS = ${JSON.stringify(result, null, 1)} as const;\n`
    : JSON.stringify(result));
}
