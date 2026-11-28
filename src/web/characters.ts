import { storeColorIndex } from '../shared/groupByStore';
import { CHARACTER_PATHS } from './characterPaths';

// 子どもが鉛筆で描いた動物の絵。写真から鉛筆の線の形をそのまま拾ったもの（.tools/trace-drawings.mjs）。
// 同じ絵を画面のあちこちに何度も出すので、形は <symbol> として1回だけ文書に置き、各所からは <use> で参照する
export type CharacterKey = keyof typeof CHARACTER_PATHS;

const SYMBOL_ID = (key: CharacterKey) => `ch-${key}`;

// 起動時に1回だけ呼ぶ。線の色は参照する側の color、太さは参照する側の stroke-width を受け継ぐ
export const installCharacterSymbols = (): void => {
  if (document.getElementById(SYMBOL_ID('neko'))) return;
  const symbols = (Object.keys(CHARACTER_PATHS) as CharacterKey[])
    .map((key) => `<symbol id="${SYMBOL_ID(key)}" viewBox="0 0 100 100"><path d="${CHARACTER_PATHS[key].d}" fill="currentColor" fill-rule="evenodd" stroke="currentColor" stroke-linejoin="round"/></symbol>`)
    .join('');
  document.body.insertAdjacentHTML('afterbegin', `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">${symbols}</svg>`);
};

type DrawOptions = {
  // 線を太くする量（100×100 の中の太さ）。小さく出す場所ほど足さないと、鉛筆の細い線がかすれて見えなくなる
  bold?: number;
  // 暗い地（知らせの帯）の上に出すとき
  white?: boolean;
  // 絵の後ろの丸。タブで「選んでいる画面」を示すのに使う（表示の切り替えは CSS の .acc で行う）
  back?: string;
  className?: string;
};

// 絵はすべて飾りなので読み上げない
export const drawCharacter = (key: CharacterKey, opts: DrawOptions = {}): string => {
  const color = opts.white ? '#fff' : 'var(--pencil)';
  const width = CHARACTER_PATHS[key].outline + (opts.bold ?? 0);
  const back = opts.back ? `<circle class="acc" cx="64" cy="34" r="26" fill="${opts.back}" stroke="none"/>` : '';
  return `<svg class="ch${opts.className ? ` ${opts.className}` : ''}" viewBox="0 0 100 100" aria-hidden="true" focusable="false">${back}<use href="#${SYMBOL_ID(key)}" color="${color}" stroke-width="${width}"/></svg>`;
};

// お店の印に使う子。おに（うまくいかないときの担当）と、タブ・ロゴ・知らせの子は、意味が混ざらないよう使わない
export const STORE_CHARACTERS: readonly CharacterKey[] = ['niwatori', 'hitode', 'iruka', 'raion', 'kappa'];

// お店の比較用の値から決めるので、同じお店（表記ゆれを含む）はいつも同じ子になり、並び順が変わっても入れ替わらない
export const storeCharacter = (storeKey: string): CharacterKey =>
  STORE_CHARACTERS[storeColorIndex(storeKey, STORE_CHARACTERS.length)]!;

// ホームのいちばん下に並べる子。スマートフォンの幅で1行に収まる8ひき
export const PARADE: readonly CharacterKey[] = ['niwatori', 'neko', 'kirin', 'kappa', 'rakko', 'iruka', 'hitode', 'kamome'];
