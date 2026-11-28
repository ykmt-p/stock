import { describe, expect, it } from 'vitest';
import type { Item } from '../src/shared/types';
import { OLD_AFTER_MS, applyOps, dropOp, hasOldOp, newTempId, remapTempId, retryDelay, type Op } from '../src/web/outbox';

const item = (id: number, name: string, status: Item['status'], seq: number, store: string | null = null): Item => ({
  id, name, store, status, seq, updatedAt: '2026-01-01T00:00:00.000Z',
});
const base = [item(1, '卵', 'buy', 3, 'ドンキ'), item(2, '牛乳', 'stock', 2), item(3, 'わさび', 'buy', 1)];
const st = (opId: string, id: number, to: Item['status'], createdAt = 0): Op => ({ kind: 'status', opId, id, name: '', to, createdAt });
const cr = (opId: string, tempId: number, name: string, status: Item['status'], store: string | null = null): Op => ({
  kind: 'create', opId, tempId, name, store, status, createdAt: 0,
});

describe('送れていない操作を重ねる', () => {
  it('状態の変更は、その品物の状態を変えて、いちばん上に出す', () => {
    const items = applyOps(base, [st('a', 3, 'stock')]);
    expect(items[0]).toMatchObject({ id: 3, status: 'stock' });
    expect(base[2]!.status).toBe('buy');
  });

  it('操作した順に重ね、最後の操作の状態になる', () => {
    const items = applyOps(base, [st('a', 1, 'stock'), st('b', 1, 'buy')]);
    expect(items.find((x) => x.id === 1)!.status).toBe('buy');
  });

  it('新しい品名の追加は、仮の番号の品物として出す', () => {
    const items = applyOps(base, [cr('a', -10, '豆腐', 'buy', 'スーパー')]);
    expect(items[0]).toMatchObject({ id: -10, name: '豆腐', store: 'スーパー', status: 'buy' });
  });

  it('同じ品名（全角半角などの違いを含む）が既にあれば、その品物を動かし、お店は入力があるときだけ替える', () => {
    const items = applyOps(base, [cr('a', -10, '卵', 'stock'), cr('b', -11, 'わさび', 'stock', 'スーパー')]);
    expect(items).toHaveLength(3);
    expect(items.find((x) => x.id === 1)).toMatchObject({ status: 'stock', store: 'ドンキ' });
    expect(items.find((x) => x.id === 3)).toMatchObject({ status: 'stock', store: 'スーパー' });
  });

  it('仮の番号の品物への状態の変更も重なる', () => {
    const items = applyOps(base, [cr('a', -10, '豆腐', 'buy'), st('b', -10, 'stock')]);
    expect(items.find((x) => x.id === -10)!.status).toBe('stock');
  });

  it('もう無い品物への変更は無視する', () => {
    expect(applyOps(base, [st('a', 99, 'stock')])).toHaveLength(3);
  });
});

describe('列の付け替えと取り除き', () => {
  it('追加が送れたら、仮の番号を指す後の操作を本当の id に付け替える', () => {
    const ops = remapTempId([cr('a', -10, '豆腐', 'buy'), st('b', -10, 'stock'), st('c', 1, 'stock')], -10, 42);
    expect(ops.map((o) => (o.kind === 'status' ? o.id : o.tempId))).toEqual([-10, 42, 1]);
  });

  it('作れなかった追加を外すと、その品物への後の操作も外れる', () => {
    const ops = dropOp([cr('a', -10, '豆腐', 'buy'), st('b', -10, 'stock'), st('c', 1, 'stock')], 'a');
    expect(ops.map((o) => o.opId)).toEqual(['c']);
  });

  it('状態の変更を外しても、ほかの操作は残る', () => {
    expect(dropOp([st('a', 1, 'stock'), st('b', 1, 'buy')], 'a').map((o) => o.opId)).toEqual(['b']);
  });
});

describe('送り直しと古い操作', () => {
  it('失敗が続くほど間を空け、60秒で打ち止め', () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelay)).toEqual([5_000, 15_000, 30_000, 60_000, 60_000, 60_000]);
  });

  it('1日以上送れていない操作があるか', () => {
    expect(hasOldOp([st('a', 1, 'stock', 1000)], 1000 + OLD_AFTER_MS - 1)).toBe(false);
    expect(hasOldOp([st('a', 1, 'stock', 1000)], 1000 + OLD_AFTER_MS)).toBe(true);
  });

  it('仮の番号は負の数で、列にある番号と重ならない', () => {
    const ops = [cr('a', -9_999_999_999_999, '豆腐', 'buy')];
    const t = newTempId(ops);
    expect(t).toBeLessThan(-9_999_999_999_999);
    expect(newTempId([])).toBeLessThan(0);
  });
});
