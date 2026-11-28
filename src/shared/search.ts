// 検索だけで使う比較用の値。重複判定（toNameKey）と違い、ひらがなとカタカナの違いも無視する。
// 重複判定まで仮名を同一視すると、既に別々に登録された品物の扱いが変わるため分けている。
export const toSearchKey = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

export const splitTerms = (query: string): string[] => toSearchKey(query).split(/\s+/).filter(Boolean);

/** どこを探すか。追加欄の品名の欄は品名だけ（お店はお店の候補で探す）、一覧表の検索欄は品名とお店 */
export type SearchFields = 'name' | 'nameAndStore';

/** 空白で区切った語が、すべて探す対象（品名、または品名かお店）に含まれていれば一致 */
export const matchesQuery = (
  item: { name: string; store: string | null },
  query: string,
  fields: SearchFields = 'nameAndStore',
): boolean => {
  const terms = splitTerms(query);
  if (!terms.length) return true;
  const targets = fields === 'name' ? [toSearchKey(item.name)] : [toSearchKey(item.name), toSearchKey(item.store ?? '')];
  return terms.every((t) => targets.some((f) => f.includes(t)));
};

export const SUGGEST_MAX = 5;

/** 一致する品物を、渡された並びのまま先頭 limit 件と、残りの件数で返す */
export const pickSuggestions = <T extends { name: string; store: string | null }>(
  items: T[],
  query: string,
  limit = SUGGEST_MAX,
  fields: SearchFields = 'nameAndStore',
): { shown: T[]; more: number } => {
  if (!splitTerms(query).length) return { shown: [], more: 0 };
  const hit = items.filter((x) => matchesQuery(x, query, fields));
  return { shown: hit.slice(0, limit), more: Math.max(0, hit.length - limit) };
};
