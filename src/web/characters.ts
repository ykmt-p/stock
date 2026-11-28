import { storeColorIndex } from '../shared/groupByStore';

// 子どもが鉛筆で描いた動物の絵を、写真を見ながら SVG に描き写したもの（100×100）。
// 口の「8」の形が、どの子にも共通する元の絵の特徴。元の絵を取り込んだ SVG に差し替えるときは、この表だけを替える
type Character = { name: string; body: string; head: string; face: string };

const M = (x: number, y: number, s = 1) => `<ellipse cx="${x}" cy="${y}" rx="${3.2 * s}" ry="${2.5 * s}"/><ellipse cx="${x}" cy="${y + 4.6 * s}" rx="${3.8 * s}" ry="${2.8 * s}"/>`;
const SPOT = 'fill="currentColor" stroke="none" opacity=".75"';
const CHARACTERS = {
  neko: { name: 'ねこ', body: 'M58 58C66 57 76 56 82 54L84 36C84 31 90 31 89 36L88 56C89 65 87 72 82 71C78 70 80 63 76 63C71 63 67 64 63 66L61 73C59 77 53 75 53 71L55 62',
    head: 'M16 50C12 38 16 29 22 26L21 12C26 14 30 18 34 22C40 20 48 20 54 22C58 17 62 13 67 12C69 18 69 24 66 30C72 40 68 54 58 60C46 68 22 64 16 50Z', face: `<path d="M24 25l1-7M63 23l1-6M30 39v4M52 38v4"/>${M(36, 48, 1.1)}` },
  kuma: { name: 'くま', body: 'M57 57C64 53 72 54 78 56C82 52 90 54 88 60C87 64 82 64 80 62L80 70C80 74 74 74 74 70C74 64 68 64 66 70C64 74 58 74 58 68L58 62',
    head: 'M18 46C16 36 20 30 24 30C20 22 30 18 32 26C38 23 46 23 50 25C52 18 62 20 58 29C64 35 64 50 56 58C46 66 22 62 18 46Z', face: `<path d="M27 37l6 3M50 37l-6 3M30 42v3M47 42v3"/>${M(39, 49, 1.1)}` },
  oni: { name: 'おに', body: '',
    head: 'M18 50C16 38 20 30 27 27C24 19 25 11 30 8C36 10 40 16 42 22C48 21 54 21 60 22C62 14 67 8 73 10C76 16 75 22 72 28C80 34 82 48 74 58C66 68 30 70 18 50Z', face: `<path d="M30 14l7 4M29 19l8 3M71 14l-7 4M72 19l-8 3M31 40l8 2M67 36l2 1"/>${M(52, 46, 1.2)}` },
  niwatori: { name: 'ニワトリ', body: 'M42 44C38 54 36 66 38 74C40 82 46 85 52 85C58 85 62 78 62 70C62 60 58 50 56 44M40 56C36 60 36 66 38 70M58 58C62 62 62 68 58 72M60 68C66 64 72 58 76 54C80 58 79 66 73 70C70 74 66 76 60 78M47 85v6M55 85v6',
    head: 'M36 34C34 26 40 22 48 22C56 22 60 28 58 36C56 44 40 46 36 34ZM44 23C42 16 44 10 46 6C48 2 53 3 53 8C55 12 52 16 54 21', face: `<circle cx="52" cy="30" r="1.3"/>${M(42, 33, .8)}` },
  hitode: { name: 'ヒトデ', body: '',
    head: 'M34 8C40 6 44 18 50 26C58 28 80 26 84 32C88 38 70 46 66 52C66 60 76 78 72 84C68 90 56 76 50 72C44 74 36 92 30 88C24 84 30 70 30 62C24 56 8 52 8 46C8 40 24 38 30 34C32 26 28 10 34 8Z', face: `<path d="M47 40v3M55 40v3"/>${M(50, 53, .9)}` },
  iruka: { name: 'いるか', body: '',
    head: 'M14 46C12 40 20 38 26 40C34 36 44 36 52 38L60 24C62 30 62 36 62 40C70 44 76 52 80 58L90 58L84 66L82 74C78 70 76 66 72 64C64 60 58 56 52 54L46 66C42 62 42 56 42 52C34 52 26 52 20 50C16 50 14 48 14 46Z', face: '<path d="M30 42v2"/>' },
  raion: { name: 'ライオン', body: 'M60 50C66 46 76 48 80 50L88 40M80 50C84 56 84 64 80 66C76 68 74 62 70 62C66 64 62 70 56 66C52 64 50 60 52 58',
    head: 'M36 8L40 17L46 12L48 20L57 15L54 25L62 25L58 32L68 34L59 40L66 45L58 48L64 56L54 55L55 63L48 60L47 70L40 63L36 70L32 63L25 70L24 60L17 63L18 55L8 56L14 48L6 45L13 40L4 34L14 32L10 25L18 25L15 15L25 20L26 12L32 17Z', face: `<circle cx="36" cy="40" r="15"/><ellipse cx="36" cy="40" rx="7" ry="9"/><path d="M33 36l-1 6M37 35l-1 8M40 37l-1 5"/>` },
  kirin: { name: 'きりん', body: 'M36 39C38 52 42 62 44 72M48 39C50 50 54 60 58 66C66 64 74 64 78 66L83 54M81 52l4 3M44 72C42 80 44 88 50 88C54 88 54 82 56 80C60 80 66 80 70 82C70 88 74 92 78 90C82 86 80 76 78 66',
    head: 'M28 26C28 16 34 12 42 12C50 12 56 18 56 26C56 34 50 40 42 40C34 40 28 34 28 26ZM32 16L24 5C22 1 28 0 30 4L36 13M50 13L54 3C56 0 61 2 59 6L53 16', face: `<path d="M36 21v3M48 21v3"/><ellipse cx="42" cy="31" rx="6" ry="4.5"/><path d="M38 32c2 2 6 2 8 0"/><ellipse cx="41" cy="50" rx="3" ry="4" ${SPOT}/><ellipse cx="48" cy="58" rx="3" ry="3.5" ${SPOT}/><ellipse cx="44" cy="66" rx="2.5" ry="3" ${SPOT}/><ellipse cx="62" cy="72" rx="3" ry="2.5" ${SPOT}/><ellipse cx="72" cy="70" rx="2.5" ry="2.5" ${SPOT}/><ellipse cx="54" cy="78" rx="2" ry="2" ${SPOT}/>` },
  kamome: { name: 'カモメ', body: 'M36 46C30 38 22 34 12 38L4 52L14 48L10 58C18 54 26 52 34 54M64 46C70 38 78 30 88 30L96 40L88 42L94 48C84 50 76 52 66 54',
    head: 'M34 50C34 38 42 32 50 32C60 32 68 40 66 52C64 64 54 70 48 68C38 66 34 60 34 50Z', face: `<path d="M45 44v2M55 44v2"/>${M(50, 51)}` },
  kappa: { name: 'かっぱ', body: '',
    head: 'M50 26C66 26 78 38 78 54C78 70 66 80 50 80C34 80 22 70 22 54C22 38 34 26 50 26ZM42 26C40 18 46 14 52 14C58 14 62 18 60 24', face: `<path d="M40 46v2M60 46v2M28 56h6M66 56h6"/>${M(50, 52, 1.1)}` },
  rakko: { name: 'ラッコ', body: 'M52 40C40 46 24 56 14 62C6 64 4 70 10 72C14 74 20 70 26 70C40 72 56 70 66 64C74 60 80 54 84 46M50 52c-2 4 0 8 4 6M56 54c2-3 6-1 5 3c-1 3-5 2-4-1',
    head: 'M48 32C48 16 62 7 76 10C88 14 93 30 86 42M54 34C52 22 60 15 70 16C80 18 84 28 80 38C76 48 64 52 58 46M66 10C64 3 72 1 74 7M86 22L94 17L90 30', face: `<path d="M64 24l1 3M74 28l-1 3"/>${M(62, 36, .8)}` },
} satisfies Record<string, Character>;


export type CharacterKey = keyof typeof CHARACTERS;

type DrawOptions = {
  // 線の太さ。小さく出す場所ほど太くしないと、鉛筆の細い線がかすれて見えなくなる
  stroke?: number;
  // 暗い地（知らせの帯）の上に出すとき
  white?: boolean;
  // 絵の後ろの丸。タブで「選んでいる画面」を示すのに使う（表示の切り替えは CSS の .acc で行う）
  back?: string;
  className?: string;
};

// 絵はすべて飾りなので読み上げない。鉛筆の線のゆらぎは index.html に1つだけ置いたフィルター（#pencil）で出す
export const drawCharacter = (key: CharacterKey, opts: DrawOptions = {}): string => {
  const c: Character = CHARACTERS[key];
  const color = opts.white ? '#fff' : 'var(--pencil)';
  const back = opts.back ? `<circle class="acc" cx="64" cy="34" r="26" fill="${opts.back}" stroke="none"/>` : '';
  return `<svg class="ch${opts.className ? ` ${opts.className}` : ''}" viewBox="0 0 100 100" aria-hidden="true" focusable="false">${back}<g fill="none" color="${color}" stroke="${color}" stroke-width="${opts.stroke ?? 2.3}" stroke-linecap="round" stroke-linejoin="round" filter="url(#pencil)">${c.body ? `<path d="${c.body}"/>` : ''}<path d="${c.head}"/>${c.face}</g></svg>`;
};

// お店の印に使う子。おに（うまくいかないときの担当）と、タブ・ロゴ・知らせの子は、意味が混ざらないよう使わない
export const STORE_CHARACTERS: readonly CharacterKey[] = ['niwatori', 'hitode', 'iruka', 'raion', 'kappa'];

// お店の比較用の値から決めるので、同じお店（表記ゆれを含む）はいつも同じ子になり、並び順が変わっても入れ替わらない
export const storeCharacter = (storeKey: string): CharacterKey =>
  STORE_CHARACTERS[storeColorIndex(storeKey, STORE_CHARACTERS.length)]!;

// ホームのいちばん下に並べる子（おに以外の全員）
export const PARADE: readonly CharacterKey[] = ['niwatori', 'neko', 'kuma', 'raion', 'kirin', 'kappa', 'rakko', 'iruka', 'hitode', 'kamome'];
