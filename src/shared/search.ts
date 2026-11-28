// 検索だけで使う比較用の値。重複判定（toNameKey）と違い、ひらがなとカタカナの違いも無視する。
// 重複判定まで仮名を同一視すると、既に別々に登録された品物の扱いが変わるため分けている。
export const toSearchKey = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

export const splitTerms = (query: string): string[] => toSearchKey(query).split(/\s+/).filter(Boolean);

/** 空白で区切った語が、すべて品名かお店のどちらかに含まれていれば一致 */
export const matchesQuery = (item: { name: string; store: string | null }, query: string): boolean => {
  const terms = splitTerms(query);
  if (!terms.length) return true;
  const fields = [toSearchKey(item.name), toSearchKey(item.store ?? '')];
  return terms.every((t) => fields.some((f) => f.includes(t)));
};
