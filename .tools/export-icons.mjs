// アプリのアイコン（カモメの絵）の SVG を作り、そこからホーム画面用・ファビコン用の PNG を書き出す。
// 使い方: node .tools/export-icons.mjs（絵を差し替えたら、先に .tools/trace-drawings.mjs で src/web/characterPaths.ts を作り直す）
import { readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const src = readFileSync('src/web/characterPaths.ts', 'utf8');
const paths = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));
const kamome = paths.kamome;

// 画像として単独で読み込まれるので、外のファイルを参照せず、このファイルの中だけで描けるようにする
const iconSvg = (size, { rx, scale, outline }) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">
  <rect width="100" height="100"${rx ? ` rx="${rx}"` : ''} fill="#f4eedf"/>
  <path transform="translate(50 50) scale(${scale}) translate(-50 -50)" d="${kamome.d}" fill="#4b4b4b" fill-rule="evenodd" stroke="#4b4b4b" stroke-width="${outline}" stroke-linejoin="round"/>
</svg>
`;
writeFileSync('public/icons/icon.svg', iconSvg(512, { scale: 0.84, outline: kamome.outline + 0.6 }));
// 32px では細い線が消えるので、線を太くして大きめに描く
writeFileSync('public/icons/favicon.svg', iconSvg(32, { rx: 22, scale: 0.98, outline: kamome.outline + 3 }));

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
