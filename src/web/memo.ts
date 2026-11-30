import { LIMITS, type Memo } from '../shared/types';

// ---- 画像を縮める ----

const loadBitmap = async (src: Blob): Promise<ImageBitmap | HTMLImageElement> => {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(src);
    } catch {
      // 古い Safari など、createImageBitmap が使えない形式は img で読み直す
    }
  }
  const url = URL.createObjectURL(src);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
};

/**
 * 長い辺を memoResizeSide 以下に縮めた JPEG にする。描き直すので、位置情報などの付帯情報は残らない。
 * 作った画像をもう一度読み込めることを確かめてから返す（壊れた画像を送らないため）
 */
export const resizeImage = async (file: Blob): Promise<{ blob: Blob; width: number; height: number }> => {
  const src = await loadBitmap(file);
  const sw = 'naturalWidth' in src ? src.naturalWidth : src.width;
  const sh = 'naturalHeight' in src ? src.naturalHeight : src.height;
  const scale = Math.min(1, LIMITS.memoResizeSide / Math.max(sw, sh));
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  // JPEG は透明を持てないので、透明な部分は白にする
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(src, 0, 0, width, height);
  if ('close' in src) src.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  if (!blob || blob.size > LIMITS.memoMaxBytes) throw new Error('encode failed');
  const check = await loadBitmap(blob);
  if ('close' in check) check.close();
  return { blob, width, height };
};

// ---- 端末に残すメモ ----
// 店の中でも見られるよう、一覧は localStorage、画像はアプリが管理する Cache Storage に、世帯ごとに分けて残す。
// 使うのは通信できなかったときだけ。ブラウザの HTTP の保存には任せない（世帯を変えたときに消せないため）

const LIST_KEY = 'stock.memos.v1';
const CACHE_PREFIX = 'stock-memos-h';
const cacheName = (householdId: number) => `${CACHE_PREFIX}${householdId}`;
export const imagePath = (id: number) => `/api/memos/${id}/image`;

type StoredList = { householdId: number; savedAt: number; memos: Memo[] };

export const saveMemoList = (householdId: number, memos: Memo[]) => {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify({ householdId, savedAt: Date.now(), memos } satisfies StoredList));
  } catch {
    // 残せなくても画面の中では続ける
  }
};

export const loadMemoList = (householdId: number): StoredList | null => {
  try {
    const s = JSON.parse(localStorage.getItem(LIST_KEY) ?? 'null') as StoredList | null;
    return s && s.householdId === householdId && Array.isArray(s.memos) ? s : null;
  } catch {
    return null;
  }
};

const objectUrls = new Map<number, string>();
// 消した後に、消す前に始めた画像の取得が届いても、残し直さないための世代と、今残してよいメモ
let storeGen = 0;
let keepIds: Set<number> | null = null;

/** 家族として使えなくなったとき・世帯が変わったときに、残したメモをすべて消す */
export const clearMemoStore = async () => {
  storeGen++;
  keepIds = new Set();
  try {
    localStorage.removeItem(LIST_KEY);
  } catch {
    // 消せなくても続ける
  }
  for (const url of objectUrls.values()) URL.revokeObjectURL(url);
  objectUrls.clear();
  if (!('caches' in window)) return;
  for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX)) await caches.delete(key);
};

/** サーバの一覧から消えたメモ（家族が削除したもの）の画像を、端末からも消す */
export const pruneMemoImages = async (householdId: number, keep: Memo[]) => {
  keepIds = new Set(keep.map((m) => m.id));
  const ids = new Set(keep.map((m) => imagePath(m.id)));
  for (const [id, url] of objectUrls) {
    if (!ids.has(imagePath(id))) {
      URL.revokeObjectURL(url);
      objectUrls.delete(id);
    }
  }
  if (!('caches' in window)) return;
  const cache = await caches.open(cacheName(householdId));
  for (const req of await cache.keys()) if (!ids.has(new URL(req.url).pathname)) await cache.delete(req);
};

export type ImageResult =
  | { kind: 'ok'; url: string }
  | { kind: 'missing' }
  | { kind: 'expired' }
  | { kind: 'not_member' }
  | { kind: 'gone' }
  | { kind: 'stale' };

// 取り始めた後に、残したメモを消した・このメモが一覧から消えたなら、その画像は使わない
const stillValid = (gen: number, id: number) => gen === storeGen && (!keepIds || keepIds.has(id));

const fromCache = async (householdId: number, id: number, gen: number): Promise<ImageResult> => {
  if (!stillValid(gen, id) || !('caches' in window)) return { kind: stillValid(gen, id) ? 'missing' : 'stale' };
  const hit = await (await caches.open(cacheName(householdId))).match(imagePath(id));
  if (!hit) return { kind: 'missing' };
  const blob = await hit.blob();
  if (!stillValid(gen, id)) return { kind: 'stale' };
  const url = URL.createObjectURL(blob);
  remember(id, url);
  return { kind: 'ok', url };
};

const remember = (id: number, url: string) => {
  const old = objectUrls.get(id);
  if (old && old !== url) URL.revokeObjectURL(old);
  objectUrls.set(id, url);
};

/**
 * 画像を読み、端末に残す。電波があるときは毎回サーバから読み、通信できなかったときだけ残したものを使う。
 * ログイン切れ・家族の登録が外れたときは、残したものを使わない
 */
export const loadMemoImage = async (householdId: number, id: number, offline: boolean): Promise<ImageResult> => {
  const gen = storeGen;
  if (offline) return fromCache(householdId, id, gen);
  let res: Response;
  try {
    res = await fetch(imagePath(id), { credentials: 'same-origin', redirect: 'manual', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
  } catch {
    return fromCache(householdId, id, gen);
  }
  if (res.type === 'opaqueredirect' || res.status === 401) return { kind: 'expired' };
  if (res.status === 403) {
    const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
    return body?.error?.code === 'not_member' ? { kind: 'not_member' } : { kind: 'expired' };
  }
  if (res.status === 404) return { kind: 'gone' };
  if (!res.ok || !(res.headers.get('Content-Type') ?? '').startsWith('image/')) return fromCache(householdId, id, gen);
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    // 受信の途中で通信が切れた
    return fromCache(householdId, id, gen);
  }
  // 取りに行っている間に、残したメモを消した・このメモが一覧から消えたなら、表示も保存もしない
  if (!stillValid(gen, id)) return { kind: 'stale' };
  if ('caches' in window) {
    try {
      const cache = await caches.open(cacheName(householdId));
      await cache.put(imagePath(id), new Response(blob, { headers: { 'Content-Type': 'image/jpeg' } }));
      // 残している間に消されたなら、残したものも消す
      if (!stillValid(gen, id)) await cache.delete(imagePath(id));
    } catch {
      // 残せなくても表示は続ける
    }
  }
  if (!stillValid(gen, id)) return { kind: 'stale' };
  const url = URL.createObjectURL(blob);
  remember(id, url);
  return { kind: 'ok', url };
};

/** 保存の操作ごとの識別子。送り直しても同じメモになるよう、同じ操作の間は同じものを使う */
export const newCid = () => crypto.randomUUID();
