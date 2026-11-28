import { describe, expect, it } from 'vitest';
import { matchesQuery, toSearchKey } from '../src/shared/search';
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
