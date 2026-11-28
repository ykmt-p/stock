import { describe, expect, it } from 'vitest';
import { NO_STORE_LABEL, groupByStore, storeColorIndex } from '../src/shared/groupByStore';

let seq = 0;
const it_ = (name: string, store: string | null = null, s?: number) => ({ name, store, seq: s ?? ++seq });
const names = (gs: ReturnType<typeof groupByStore<{ name: string; store: string | null; seq: number }>>) =>
  gs.map((g) => `${g.name}:${g.items.map((x) => x.name).join(',')}`);

describe('お店ごとにまとめる', () => {
  it('品物の多い順。同じ数なら表示名の日本語の文字列比較順。「お店の指定なし」は同数の中で最後', () => {
    const gs = groupByStore([
      it_('卵', 'スーパー', 10), it_('豆腐', 'スーパー', 9), it_('牛乳', null, 8), it_('紙', null, 7),
      it_('オートミール', 'カルディ', 6), it_('コーヒー豆', '焙煎屋', 5), it_('パン', 'あさひ堂', 4), it_('ペン', 'Bookstore', 3),
    ]);
    expect(names(gs)).toEqual([
      'スーパー:卵,豆腐',
      `${NO_STORE_LABEL}:牛乳,紙`,
      // 1件どうしは Intl.Collator('ja') の順（英字→ひらがな→カタカナ→漢字）。漢字の読みの順ではない
      'Bookstore:ペン',
      'あさひ堂:パン',
      'カルディ:オートミール',
      '焙煎屋:コーヒー豆',
    ]);
  });

  it('全角半角・大文字小文字・前後の空白の違うお店は1つにまとめ、表示名はいちばん新しい品物の書き方', () => {
    const gs = groupByStore([it_('チャイ', 'ｶﾙﾃﾞｨ', 1), it_('オートミール', ' カルディ ', 5), it_('ペン', 'ＬＯＦＴ', 2), it_('紙', 'loft', 3)]);
    expect(names(gs)).toEqual(['loft:紙,ペン', 'カルディ:オートミール,チャイ']);
  });

  it('まとまりの中は最後に操作したものが上', () => {
    const gs = groupByStore([it_('A', 'S', 1), it_('B', 'S', 3), it_('C', 'S', 2)]);
    expect(gs[0]!.items.map((x) => x.name)).toEqual(['B', 'C', 'A']);
  });

  it('「お店の指定なし」という名前のお店は、お店を入れていない品物と混ざらない', () => {
    const gs = groupByStore([it_('A', NO_STORE_LABEL, 2), it_('B', null, 1), it_('C', '   ', 3)]);
    expect(gs.map((g) => [g.key, g.name, g.items.map((x) => x.name).join(',')])).toEqual([
      [null, NO_STORE_LABEL, 'C,B'],
      [NO_STORE_LABEL, NO_STORE_LABEL, 'A'],
    ]);
  });

  it('品物0件なら空。全部お店なしなら1つのまとまり', () => {
    expect(groupByStore([])).toEqual([]);
    const gs = groupByStore([it_('A'), it_('B')]);
    expect(gs).toHaveLength(1);
    expect(gs[0]!.key).toBeNull();
  });
});

describe('お店の色', () => {
  it('同じ比較用の値ならいつも同じ色、0〜count-1 の範囲', () => {
    const a = storeColorIndex('かるでぃ', 3);
    expect(storeColorIndex('かるでぃ', 3)).toBe(a);
    for (const k of ['スーパー', 'loft', 'a', 'あさひ堂']) {
      const i = storeColorIndex(k, 3);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(3);
    }
  });

  it('表記ゆれのお店は、まとめた後の比較用の値で色が決まるので同じ色になる', () => {
    const [g1] = groupByStore([it_('A', 'ｶﾙﾃﾞｨ')]);
    const [g2] = groupByStore([it_('B', 'カルディ')]);
    expect(storeColorIndex(g1!.key!, 3)).toBe(storeColorIndex(g2!.key!, 3));
  });
});
