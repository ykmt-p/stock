// アイコンの SVG から、ホーム画面用・ファビコン用の PNG を書き出す。
// 使い方: node .tools/export-icons.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const targets = [
  ['public/icons/icon.svg', 'public/icons/apple-touch-icon.png', 180],
  ['public/icons/icon.svg', 'public/icons/icon-192.png', 192],
  ['public/icons/icon.svg', 'public/icons/icon-512.png', 512],
  ['public/icons/favicon.svg', 'public/icons/favicon-32.png', 32],
];
for (const [src, out, size] of targets) {
  const png = new Resvg(readFileSync(src), { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(out, png);
  console.log(`${out} (${size}px)`);
}
