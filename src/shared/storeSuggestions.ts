import { SUGGEST_MAX, splitTerms, toSearchKey } from './search';
import { toNameKey } from './types';

export interface StoreEntry {
  /** 比較用の値（NFKC・小文字・前後の空白を除く）。表記ゆれは同じ値になる */
  key: string;
  /** いちばん最近操作した品物のお店の書き方 */
  name: string;
  /** そのお店の品物の数（お買い物リストとストックリストの合計） */
  count: number;
}

const collator = new Intl.Collator('ja');

/** 品物から、使っているお店の一覧を作る。お店が空の品物は含めない */
export const listStores = (items: { store: string | null; seq: number }[]): StoreEntry[] => {
  const stores = new Map<string, StoreEntry>();
  for (const item of [...items].sort((a, b) => b.seq - a.seq)) {
    const raw = item.store?.trim() ?? '';
    if (!raw) continue;
    const key = toNameKey(raw);
    const entry = stores.get(key);
    if (entry) entry.count++;
    else stores.set(key, { key, name: raw, count: 1 });
  }
  return [...stores.values()];
};

/**
 * お店の欄の入力に合うお店を選ぶ。一致の規則は品名の候補と同じ（全角半角・大文字小文字・ひらがなカタカナを無視した部分一致）。
 * 入力と文字どおり同じ書き方のお店は出さない（選び直す意味がないため）。表記ゆれだけ違うお店は、既存の書き方に置き換えられるよう出す。
 */
export const pickStoreSuggestions = (
  items: { store: string | null; seq: number }[],
  query: string,
  limit = SUGGEST_MAX,
): { shown: StoreEntry[]; more: number } => {
  const terms = splitTerms(query);
  if (!terms.length) return { shown: [], more: 0 };
  const typed = query.trim();
  const hit = listStores(items)
    .filter((s) => s.name !== typed && terms.every((t) => toSearchKey(s.name).includes(t)))
    .sort((a, b) => b.count - a.count || collator.compare(a.name, b.name));
  return { shown: hit.slice(0, limit), more: Math.max(0, hit.length - limit) };
};
