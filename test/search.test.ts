import { describe, expect, it } from 'vitest';
import { matchesQuery, pickSuggestions, toSearchKey } from '../src/shared/search';
import { toNameKey } from '../src/shared/types';

const item = (name: string, store: string | null = null) => ({ name, store });

describe('検索の一致判定', () => {
  it('部分一致', () => {
    expect(matchesQuery(item('トイレットペーパー'), 'ペーパー')).toBe(true);
    expect(matchesQuery(item('トイレットペーパー'), 'ティッシュ')).toBe(false);
  });

  it('全角半角・大文字小文字・ひらがなカタカナの違いを無視する', () => {
    expect(matchesQuery(item('ﾐﾙｸ'), 'みるく')).toBe(true);
    expect(matchesQuery(item('COFFEE豆'), 'coffee')).toBe(true);
    expect(matchesQuery(item('ＡＢＣ'), 'abc')).toBe(true);
    expect(matchesQuery(item('コーヒー豆'), 'こーひー')).toBe(true);
    expect(matchesQuery(item('ヴィネガー'), 'ゔぃ')).toBe(true);
  });

  it('お店でも一致する。お店の無い品物でも落ちない', () => {
    expect(matchesQuery(item('オートミール', 'カルディ'), 'かるでぃ')).toBe(true);
    expect(matchesQuery(item('オートミール'), 'カルディ')).toBe(false);
  });

  it('空白区切りの語はすべて含むものだけ。全角の空白でも区切る', () => {
    const x = item('コーヒー豆', 'カルディ');
    expect(matchesQuery(x, 'カルディ コーヒー')).toBe(true);
    expect(matchesQuery(x, 'カルディ　コーヒー')).toBe(true);
    expect(matchesQuery(x, 'カルディ 紅茶')).toBe(false);
  });

  it('空白だけの検索語では絞り込まない', () => {
    expect(matchesQuery(item('牛乳'), '   ')).toBe(true);
    expect(matchesQuery(item('牛乳'), '　')).toBe(true);
  });

  it('漢字の読みでは一致しない（見送り）', () => {
    expect(matchesQuery(item('牛乳'), 'ぎゅうにゅう')).toBe(false);
  });

  it('検索は仮名を同一視するが、重複判定は区別する', () => {
    expect(toSearchKey('ギュウニュウ')).toBe(toSearchKey('ぎゅうにゅう'));
    expect(toNameKey('ギュウニュウ')).not.toBe(toNameKey('ぎゅうにゅう'));
  });
});

describe('候補の選び方', () => {
  const items = ['りんご1', 'みかん', 'りんご2', 'りんご3', 'りんご4', 'りんご5', 'りんご6'].map((n) => item(n));

  it('渡された並びのまま先頭5件と、残りの件数', () => {
    const r = pickSuggestions(items, 'りんご');
    expect(r.shown.map((x) => x.name)).toEqual(['りんご1', 'りんご2', 'りんご3', 'りんご4', 'りんご5']);
    expect(r.more).toBe(1);
  });

  it('5件以下なら残りは 0', () => {
    expect(pickSuggestions(items, 'みかん')).toEqual({ shown: [item('みかん')], more: 0 });
  });

  it('一致なし・空白だけの検索語は候補なし', () => {
    expect(pickSuggestions(items, 'ぶどう')).toEqual({ shown: [], more: 0 });
    expect(pickSuggestions(items, '  ')).toEqual({ shown: [], more: 0 });
  });
});

describe('探す対象の指定', () => {
  it('品名だけで探す指定では、お店にだけ一致する品物は出ない。品名・お店で探す指定では出る', () => {
    const egg = { name: '卵', store: 'スーパー' };
    expect(matchesQuery(egg, 'す', 'name')).toBe(false);
    expect(matchesQuery(egg, 'す', 'nameAndStore')).toBe(true);
    expect(matchesQuery(egg, 'す')).toBe(true);
    expect(pickSuggestions([egg], 'す', 5, 'name').shown).toEqual([]);
    expect(pickSuggestions([egg], 'たま', 5, 'name').shown).toEqual([]);
    expect(pickSuggestions([egg], '卵', 5, 'name').shown).toEqual([egg]);
  });
});
