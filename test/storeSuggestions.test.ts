import { describe, expect, it } from 'vitest';
import { listStores, pickStoreSuggestions } from '../src/shared/storeSuggestions';

const items = [
  { store: 'スーパー', seq: 20 }, { store: 'スーパー', seq: 19 }, { store: 'スーパー', seq: 18 },
  { store: 'カルディ', seq: 30 }, { store: 'ｶﾙﾃﾞｨ', seq: 5 }, { store: ' カルディ ', seq: 6 },
  { store: 'スーパーマルエツ', seq: 9 }, { store: 'スーパーマルエツ', seq: 4 },
  { store: 'ベーカリー', seq: 8 }, { store: 'ドラッグストア', seq: 3 }, { store: 'ドラッグストア', seq: 2 },
  { store: '100円ショップ', seq: 1 }, { store: null, seq: 10 }, { store: '   ', seq: 11 },
];
const names = (r: { shown: { name: string; count: number }[]; more: number }) => r.shown.map((s) => `${s.name}:${s.count}`);

describe('使っているお店の一覧', () => {
  it('お店が空の品物は含めず、表記ゆれは1つにまとめ、表示名は最新の書き方・件数は合計', () => {
    const list = listStores(items);
    expect(list.find((s) => s.key === 'カルディ')).toEqual({ key: 'カルディ', name: 'カルディ', count: 3 });
    expect(list.some((s) => s.name.trim() === '')).toBe(false);
    expect(list).toHaveLength(6);
  });

  it('表記ゆれの最新が全角以外なら、その書き方が表示名になる', () => {
    expect(listStores([{ store: 'カルディ', seq: 1 }, { store: 'ｶﾙﾃﾞｨ', seq: 2 }])[0]!.name).toBe('ｶﾙﾃﾞｨ');
  });
});

describe('お店の候補', () => {
  it('全角半角・大文字小文字・ひらがなカタカナを無視した部分一致。品物の多い順', () => {
    expect(names(pickStoreSuggestions(items, 'すー'))).toEqual(['スーパー:3', 'スーパーマルエツ:2']);
    expect(names(pickStoreSuggestions(items, 'ｶﾙ'))).toEqual(['カルディ:3']);
    expect(names(pickStoreSuggestions(items, 'ﾍﾞｰｶ'))).toEqual(['ベーカリー:1']);
    expect(names(pickStoreSuggestions(items, '１００'))).toEqual(['100円ショップ:1']);
  });

  it('空白区切りの語はすべて含むものだけ', () => {
    expect(names(pickStoreSuggestions(items, 'すーぱー まる'))).toEqual(['スーパーマルエツ:2']);
  });

  it('入力と文字どおり同じお店は出さず、表記ゆれだけ違うお店は出す', () => {
    expect(names(pickStoreSuggestions(items, 'カルディ'))).toEqual([]);
    expect(names(pickStoreSuggestions(items, ' カルディ '))).toEqual([]);
    expect(names(pickStoreSuggestions(items, 'ｶﾙﾃﾞｨ'))).toEqual(['カルディ:3']);
  });

  it('同じ数なら表示名の日本語の文字列比較順。5件まで＋残りの件数', () => {
    const many = ['え店', 'あ店', 'う店', 'い店', 'お店', 'か店'].map((s, i) => ({ store: s, seq: i }));
    const r = pickStoreSuggestions(many, '店');
    expect(r.shown.map((s) => s.name)).toEqual(['あ店', 'い店', 'う店', 'え店', 'お店']);
    expect(r.more).toBe(1);
  });

  it('入力が空・空白だけなら候補なし。一致なしも空', () => {
    expect(pickStoreSuggestions(items, '')).toEqual({ shown: [], more: 0 });
    expect(pickStoreSuggestions(items, '　 ')).toEqual({ shown: [], more: 0 });
    expect(pickStoreSuggestions(items, 'ぶどう屋')).toEqual({ shown: [], more: 0 });
  });
});
