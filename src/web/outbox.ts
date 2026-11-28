import { toNameKey, type Item, type Status } from '../shared/types';

// 電波が無い・弱いところでも操作を失わないための「未送信の列」。
// 操作はまず端末の中（localStorage）の列に入れ、先頭から1つずつサーバへ送る。
// 画面に出す一覧は「最後にサーバから分かった状態」に、まだ送れていない操作を順に重ねて作る。

export type CreateOp = {
  kind: 'create';
  opId: string;
  // まだサーバの id が無い品物を指す、端末の中だけの番号（負の数）
  tempId: number;
  name: string;
  store: string | null;
  status: Status;
  createdAt: number;
};

export type StatusOp = {
  kind: 'status';
  opId: string;
  // サーバの id、または送る前の追加で付けた仮の番号
  id: number;
  name: string;
  to: Status;
  createdAt: number;
};

export type Op = CreateOp | StatusOp;

// サーバの状態に、送れていない操作を重ねる。サーバの処理（追加は同じ品名があればその品物を動かし、
// お店は入力があるときだけ上書きする）と同じ結果になるようにする
export const applyOps = (base: readonly Item[], ops: readonly Op[]): Item[] => {
  const items = base.map((x) => ({ ...x }));
  let seq = items.reduce((m, x) => Math.max(m, x.seq), 0);
  const now = new Date().toISOString();
  for (const op of ops) {
    if (op.kind === 'create') {
      const key = toNameKey(op.name);
      const hit = items.find((x) => toNameKey(x.name) === key);
      if (hit) {
        hit.status = op.status;
        if (op.store) hit.store = op.store;
        hit.seq = ++seq;
      } else {
        items.push({ id: op.tempId, name: op.name, store: op.store, status: op.status, seq: ++seq, updatedAt: now });
      }
    } else {
      const hit = items.find((x) => x.id === op.id);
      if (!hit) continue;
      hit.status = op.to;
      hit.seq = ++seq;
    }
  }
  return items.sort((a, b) => b.seq - a.seq);
};

// 追加が送れて本当の id が分かったら、その仮の番号を指していた後の操作を本当の id に付け替える
export const remapTempId = (ops: readonly Op[], tempId: number, realId: number): Op[] =>
  ops.map((op) => (op.kind === 'status' && op.id === tempId ? { ...op, id: realId } : op));

// 送れないことが確定した操作と、それに続く同じ品物への操作を列から外す
// （仮の番号の品物が作れなかったら、その品物への後の操作も送れない）
export const dropOp = (ops: readonly Op[], opId: string): Op[] => {
  const target = ops.find((op) => op.opId === opId);
  if (!target) return [...ops];
  const rest = ops.filter((op) => op.opId !== opId);
  if (target.kind !== 'create') return rest;
  return rest.filter((op) => !(op.kind === 'status' && op.id === target.tempId));
};

// 送り直すまでの待ち時間。失敗が続くほど間を空ける（最後の値で打ち止め）
export const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];
export const retryDelay = (failures: number) => RETRY_DELAYS_MS[Math.min(Math.max(failures - 1, 0), RETRY_DELAYS_MS.length - 1)]!;

// この時間を超えて送れていない操作があれば、目立つ印で知らせる
export const OLD_AFTER_MS = 24 * 60 * 60 * 1000;
export const hasOldOp = (ops: readonly Op[], now: number) => ops.some((op) => now - op.createdAt >= OLD_AFTER_MS);

// ---- 端末への保存 ----
// localStorage が使えない（容量切れ・設定で禁止）ときも動きは止めない。その場合は閉じると消える

const OUTBOX_KEY = 'stock.outbox.v1';
const ITEMS_KEY = 'stock.items.v1';

const read = <T>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};
const write = (key: string, value: unknown) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 保存できなくても画面の中では続ける
  }
};

export const loadOutbox = (): Op[] => {
  const ops = read<Op[]>(OUTBOX_KEY);
  return Array.isArray(ops) ? ops : [];
};
export const saveOutbox = (ops: readonly Op[]) => write(OUTBOX_KEY, ops.length ? ops : null);

export type CachedItems = { savedAt: number; items: Item[] };
export const loadCachedItems = (): CachedItems | null => {
  const c = read<CachedItems>(ITEMS_KEY);
  return c && Array.isArray(c.items) && typeof c.savedAt === 'number' ? c : null;
};
export const saveCachedItems = (items: readonly Item[]) => write(ITEMS_KEY, { savedAt: Date.now(), items });
// 家族として使えない状態になったら、端末に残した一覧と操作を消す
export const clearStored = () => {
  write(ITEMS_KEY, null);
  write(OUTBOX_KEY, null);
};

let counter = 0;
export const newOpId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
// 仮の番号は、保存されている列の番号と重ならないよう、時刻から作る負の数にする
export const newTempId = (ops: readonly Op[]) => {
  const used = Math.min(0, ...ops.map((op) => (op.kind === 'create' ? op.tempId : 0)));
  return Math.min(-Date.now(), used - 1);
};
