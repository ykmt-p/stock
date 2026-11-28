import { describe, expect, it } from 'vitest';
import { groupByStore } from '../src/shared/groupByStore';
import { STORE_CHARACTERS, drawCharacter, storeCharacter } from '../src/web/characters';

describe('お店の印の絵', () => {
  it('同じお店はいつも同じ子で、決められた子の中から選ぶ', () => {
    for (const k of ['すーぱー', 'かるでぃ', 'loft', '近所の焙煎屋', 'a']) {
      expect(storeCharacter(k)).toBe(storeCharacter(k));
      expect(STORE_CHARACTERS).toContain(storeCharacter(k));
    }
  });

  it('表記ゆれのお店は、まとめた後の比較用の値で決まるので同じ子になる', () => {
    const [g1] = groupByStore([{ name: 'A', store: 'ｶﾙﾃﾞｨ', seq: 1 }]);
    const [g2] = groupByStore([{ name: 'B', store: ' カルディ ', seq: 2 }]);
    expect(storeCharacter(g1!.key!)).toBe(storeCharacter(g2!.key!));
  });
});

describe('絵の描き方', () => {
  it('飾りとして読み上げない', () => {
    expect(drawCharacter('neko')).toContain('aria-hidden="true"');
  });

  it('後ろの丸は指定したときだけ付く', () => {
    expect(drawCharacter('kuma')).not.toContain('class="acc"');
    expect(drawCharacter('kuma', { back: 'red' })).toContain('class="acc"');
  });
});
