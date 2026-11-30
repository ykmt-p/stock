import { LIMITS, type Memo } from '../shared/types';
import type { Env, Member } from './env';
import { ApiError } from './errors';

// 画像は R2、情報は D1 に分けて置く。途中で止まっても、どちらかだけが残り続けないよう、
// 行に状態（uploading → ready → deleting）と処理の権利（札と期限）を持たせ、後始末でやり直せるようにしている。

const LEASE_MS = 60_000;
// これより古い uploading の行は、止まったものとみなして後始末する
const STALE_UPLOAD_MS = 60 * 60 * 1000;
// 行の無い画像の片付けは、世帯ごとに1日1回まで。消すのは1日以上前に置かれた画像だけ
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;
const CLEANUP_BATCH = 10;

interface MemoRow {
  id: number;
  title: string;
  width: number;
  height: number;
  created_by_name: string | null;
  created_ms: number;
}

const toMemo = (r: MemoRow): Memo => ({
  id: r.id,
  title: r.title,
  width: r.width,
  height: r.height,
  createdBy: r.created_by_name ?? '',
  createdAt: new Date(r.created_ms).toISOString(),
});

const SELECT_MEMO = `SELECT m.id, m.title, m.width, m.height, mb.display_name AS created_by_name, m.created_ms
  FROM memos m LEFT JOIN members mb ON mb.email = m.created_by`;

const newKey = (householdId: number) => `households/${householdId}/memos/${crypto.randomUUID()}.jpg`;

export const listMemos = async (db: D1Database, householdId: number): Promise<Memo[]> => {
  const { results } = await db
    .prepare(`${SELECT_MEMO} WHERE m.household_id = ? AND m.state = 'ready' ORDER BY m.id DESC`)
    .bind(householdId)
    .all<MemoRow>();
  return results.map(toMemo);
};

const getMemo = async (db: D1Database, householdId: number, id: number) => {
  const r = await db
    .prepare(`${SELECT_MEMO} WHERE m.household_id = ? AND m.id = ? AND m.state = 'ready'`)
    .bind(householdId, id)
    .first<MemoRow>();
  return r ? toMemo(r) : null;
};

const BUSY = () => new ApiError(409, 'busy', '保存中です。少し待ってからもう一度お試しください');

export const createMemo = async (
  env: Env,
  member: Member,
  input: { cid: string; title: string; image: Uint8Array; width: number; height: number },
): Promise<Memo> => {
  const db = env.DB;
  const hh = member.householdId;
  const now = Date.now();
  const token = crypto.randomUUID();
  const key = newKey(hh);

  const existing = await db
    .prepare('SELECT id, state FROM memos WHERE household_id = ? AND cid = ?')
    .bind(hh, input.cid)
    .first<{ id: number; state: string }>();

  let id: number;
  if (existing) {
    if (existing.state === 'ready') return (await getMemo(db, hh, existing.id))!;
    if (existing.state === 'deleting') throw new ApiError(410, 'gone', 'もう一度保存し直してください');
    // 送り直すたびに R2 の名前を新しくする。遅れて終わった古い処理が、新しい画像に触れないようにするため
    const r = await db
      .prepare(
        `UPDATE memos SET lease_token = ?1, lease_until = ?2, r2_key = ?3, title = ?4, width = ?5, height = ?6, bytes = ?7
          WHERE id = ?8 AND state = 'uploading' AND (lease_until IS NULL OR lease_until < ?9)`,
      )
      .bind(token, now + LEASE_MS, key, input.title, input.width, input.height, input.image.length, existing.id, now)
      .run();
    if (r.meta.changes !== 1) throw BUSY();
    id = existing.id;
  } else {
    // 上限の確認と行の追加を1つの命令で行う。D1 は書き込みを1つずつ処理するので、同時に追加しても上限を超えない
    const r = await db
      .prepare(
        `INSERT INTO memos (household_id, cid, title, r2_key, width, height, bytes, state, lease_token, lease_until, created_by, created_ms)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'uploading', ?8, ?9, ?10, ?11
          WHERE (SELECT COUNT(*) FROM memos WHERE household_id = ?1 AND state IN ('uploading', 'ready')) < ?12
         ON CONFLICT (household_id, cid) DO NOTHING
         RETURNING id`,
      )
      .bind(hh, input.cid, input.title, key, input.width, input.height, input.image.length, token, now + LEASE_MS, member.email, now, LIMITS.memoMaxCount)
      .first<{ id: number }>();
    if (!r) {
      // 同じ操作が同時に送られて先に行ができた場合と、上限に達した場合がある
      const again = await db.prepare('SELECT id FROM memos WHERE household_id = ? AND cid = ?').bind(hh, input.cid).first();
      if (again) throw BUSY();
      throw new ApiError(409, 'limit_reached', `保存できるメモは${LIMITS.memoMaxCount}枚までです。古いメモを削除してください`);
    }
    id = r.id;
  }

  // 置けなくても行は uploading のまま残す（実は置けていた場合も、送り直しか後始末で片付けられるように）
  await env.MEMOS.put(key, input.image, { httpMetadata: { contentType: 'image/jpeg' } });

  const done = await db
    .prepare(
      `UPDATE memos SET state = 'ready', lease_token = NULL, lease_until = NULL
        WHERE id = ? AND state = 'uploading' AND lease_token = ? AND lease_until > ?`,
    )
    .bind(id, token, Date.now())
    .run();
  // 期限を過ぎていたら何も変えない。置いた画像は行から指されないので、後で片付く
  if (done.meta.changes !== 1) throw BUSY();
  return (await getMemo(db, hh, id))!;
};

export const renameMemo = async (db: D1Database, householdId: number, id: number, title: string): Promise<Memo | null> => {
  const r = await db
    .prepare(`UPDATE memos SET title = ? WHERE id = ? AND household_id = ? AND state = 'ready'`)
    .bind(title, id, householdId)
    .run();
  return r.meta.changes === 1 ? getMemo(db, householdId, id) : null;
};

export const readMemoImage = async (env: Env, householdId: number, id: number) => {
  const row = await env.DB.prepare(`SELECT r2_key FROM memos WHERE id = ? AND household_id = ? AND state = 'ready'`)
    .bind(id, householdId)
    .first<{ r2_key: string }>();
  if (!row) return null;
  return env.MEMOS.get(row.r2_key);
};

// 行を deleting にして、そのとき指していた R2 の名前と札を返す。取れなければ null
const claimForDelete = async (db: D1Database, where: string, binds: unknown[], now: number) => {
  const token = crypto.randomUUID();
  return db
    .prepare(
      `UPDATE memos SET state = 'deleting', lease_token = ?1, lease_until = ?2
        WHERE ${where} AND (lease_until IS NULL OR lease_until < ?3)
        RETURNING id, r2_key, lease_token`,
    )
    .bind(token, now + LEASE_MS, now, ...binds)
    .first<{ id: number; r2_key: string; lease_token: string }>();
};

// R2 の画像を消し、消せたことを確かめてから行を消す（札が自分のものなら）
const finishDelete = async (env: Env, claim: { id: number; r2_key: string; lease_token: string }) => {
  await env.MEMOS.delete(claim.r2_key);
  await env.DB.prepare(`DELETE FROM memos WHERE id = ? AND state = 'deleting' AND lease_token = ?`)
    .bind(claim.id, claim.lease_token)
    .run();
};

/** 一覧から消す。画像と行を消す処理は after に渡す（応答を待たせないため） */
export const deleteMemo = async (env: Env, householdId: number, id: number, after: (task: () => Promise<void>) => Promise<void>) => {
  const claim = await claimForDelete(env.DB, `id = ?4 AND household_id = ?5 AND state = 'ready'`, [id, householdId], Date.now());
  if (!claim) return false;
  await after(() => finishDelete(env, claim));
  return true;
};

/** 止まった処理の片付け。メモの一覧を読んだ後に呼ぶ */
export const cleanupMemos = async (env: Env, householdId: number): Promise<void> => {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `SELECT id, state FROM memos
      WHERE household_id = ?1 AND (lease_until IS NULL OR lease_until < ?2)
        AND (state = 'deleting' OR (state = 'uploading' AND created_ms < ?3))
      LIMIT ?4`,
  )
    .bind(householdId, now, now - STALE_UPLOAD_MS, CLEANUP_BATCH)
    .all<{ id: number; state: string }>();
  for (const r of results) {
    const claim = await claimForDelete(env.DB, `id = ?4 AND state = ?5`, [r.id, r.state], now);
    if (claim) await finishDelete(env, claim);
  }
  await sweepOrphans(env, householdId, now);
};

// 遅れて終わった処理が置いた画像など、どの行からも指されていない画像を消す（1日1回まで）
const sweepOrphans = async (env: Env, householdId: number, now: number) => {
  const due = await env.DB.prepare(
    `INSERT INTO memo_sweeps (household_id, swept_ms) VALUES (?1, ?2)
     ON CONFLICT (household_id) DO UPDATE SET swept_ms = ?2 WHERE memo_sweeps.swept_ms < ?3
     RETURNING household_id`,
  )
    .bind(householdId, now, now - SWEEP_EVERY_MS)
    .first();
  if (!due) return;
  const { results } = await env.DB.prepare('SELECT r2_key FROM memos WHERE household_id = ?').bind(householdId).all<{ r2_key: string }>();
  const used = new Set(results.map((r) => r.r2_key));
  let cursor: string | undefined;
  do {
    const page = await env.MEMOS.list({ prefix: `households/${householdId}/memos/`, cursor });
    const stale = page.objects.filter((o) => !used.has(o.key) && now - o.uploaded.getTime() > ORPHAN_AGE_MS).map((o) => o.key);
    if (stale.length) await env.MEMOS.delete(stale);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
};
