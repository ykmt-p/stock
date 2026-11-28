import { toNameKey } from './types';

export const NO_STORE_LABEL = 'お店の指定なし';

export interface StoreGroup<T> {
  /** まとめるための比較用の値。お店を入れていない品物は null（「お店の指定なし」という名前のお店とは区別する） */
  key: string | null;
  /** 画面に出す名前。まとまりの中でいちばん最近操作した品物のお店の書き方 */
  name: string;
  items: T[];
}

const collator = new Intl.Collator('ja');

/**
 * 品物をお店ごとにまとめる。
 * 並びは品物の多い順。同じ数なら表示名の日本語の文字列比較順（漢字の読みは持っていないので、読みの五十音順にはならない）。
 * 「お店の指定なし」は同じ数のまとまりの中で最後。まとまりの中は、最後に操作したものが上。
 */
export const groupByStore = <T extends { store: string | null; seq: number }>(items: T[]): StoreGroup<T>[] => {
  const groups = new Map<string | null, StoreGroup<T>>();
  for (const item of [...items].sort((a, b) => b.seq - a.seq)) {
    const raw = item.store?.trim() ?? '';
    const key = raw ? toNameKey(raw) : null;
    let g = groups.get(key);
    if (!g) {
      g = { key, name: key === null ? NO_STORE_LABEL : raw, items: [] };
      groups.set(key, g);
    }
    g.items.push(item);
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.items.length - a.items.length ||
      Number(a.key === null) - Number(b.key === null) ||
      collator.compare(a.name, b.name),
  );
};

/** お店の比較用の値から色の番号（0〜count-1）を決める。同じお店はいつも同じ色になる */
export const storeColorIndex = (key: string, count: number): number =>
  [...key].reduce((h, ch) => (h * 31 + ch.codePointAt(0)!) >>> 0, 7) % count;
