import { toNameKey, type Item, type Status } from '../shared/types';

interface ItemRow {
  id: number;
  name: string;
  store: string | null;
  status: Status;
  seq: number;
  updated_at: string;
}

const COLUMNS = 'id, name, store, status, seq, updated_at';

// Workers では1回のリクエストの中で時刻が進まず、同じミリ秒の操作が並ぶため、並び順は時刻ではなく
// 世帯内の連番で決める。D1 は書き込みを1つずつ処理するので、この採番が重複することはない。
const NEXT_SEQ = '(SELECT COALESCE(MAX(seq), 0) + 1 FROM items WHERE household_id = ?1)';

const toItem = (r: ItemRow): Item => ({
  id: r.id,
  name: r.name,
  store: r.store,
  status: r.status,
  seq: r.seq,
  updatedAt: r.updated_at,
});

const now = () => new Date().toISOString();

export const listItems = async (db: D1Database, householdId: number): Promise<Item[]> => {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM items WHERE household_id = ? ORDER BY seq DESC`)
    .bind(householdId)
    .all<ItemRow>();
  return results.map(toItem);
};

export const upsertItem = async (
  db: D1Database,
  householdId: number,
  email: string,
  input: { name: string; store: string | null; status: Status },
): Promise<{ item: Item; created: boolean }> => {
  const key = toNameKey(input.name);
  const existing = await db
    .prepare('SELECT id FROM items WHERE household_id = ? AND name_key = ?')
    .bind(householdId, key)
    .first<{ id: number }>();

  // 既にある品物は、表示名はそのまま、お店は入力があるときだけ上書きする
  const row = await db
    .prepare(
      `INSERT INTO items (household_id, name, name_key, store, status, seq, updated_at, updated_by)
       VALUES (?1, ?2, ?3, ?4, ?5, ${NEXT_SEQ}, ?6, ?7)
       ON CONFLICT (household_id, name_key) DO UPDATE SET
         status = excluded.status,
         store = COALESCE(excluded.store, items.store),
         seq = excluded.seq,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by
       RETURNING ${COLUMNS}`,
    )
    .bind(householdId, input.name, key, input.store, input.status, now(), email)
    .first<ItemRow>();
  if (!row) throw new Error('upsert returned no row');
  return { item: toItem(row), created: !existing };
};

export const updateStatus = async (
  db: D1Database,
  householdId: number,
  email: string,
  id: number,
  status: Status,
): Promise<Item | null> => {
  const row = await db
    .prepare(
      `UPDATE items SET status = ?2, seq = ${NEXT_SEQ}, updated_at = ?3, updated_by = ?4
        WHERE id = ?5 AND household_id = ?1
        RETURNING ${COLUMNS}`,
    )
    .bind(householdId, status, now(), email, id)
    .first<ItemRow>();
  return row ? toItem(row) : null;
};

// 全件が自分の世帯に存在するときだけ削除する。存在確認と削除を1文にまとめ、途中で他の人が
// 削除しても部分的な削除にならないようにする。ID の配列は JSON 文字列1個で渡し、件数が
// D1 の1文あたりのパラメーター上限に左右されないようにしている。
export const deleteItems = async (db: D1Database, householdId: number, ids: number[]): Promise<number> => {
  const result = await db
    .prepare(
      `DELETE FROM items
        WHERE household_id = ?1
          AND id IN (SELECT value FROM json_each(?2))
          AND (SELECT COUNT(*) FROM items
                WHERE household_id = ?1 AND id IN (SELECT value FROM json_each(?2))) = ?3`,
    )
    .bind(householdId, JSON.stringify(ids), ids.length)
    .run();
  return result.meta.changes;
};
