import { LIMITS, charLength, type Status } from '../shared/types';
import { ApiError } from './errors';

const invalid = (message: string) => new ApiError(400, 'invalid_input', message);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const parseStatus = (v: unknown): Status => {
  if (v === 'stock' || v === 'buy') return v;
  throw invalid('状態の指定が正しくありません');
};

export const parseCreate = (body: unknown) => {
  if (!isObject(body)) throw invalid('入力が正しくありません');
  if (typeof body.name !== 'string') throw invalid('品名を入力してください');
  const name = body.name.trim();
  if (charLength(name) < 1) throw invalid('品名を入力してください');
  if (charLength(name) > LIMITS.nameMax) throw invalid(`品名は${LIMITS.nameMax}文字以内で入力してください`);

  let store: string | null = null;
  if (body.store !== undefined && body.store !== null) {
    if (typeof body.store !== 'string') throw invalid('お店の入力が正しくありません');
    const s = body.store.trim();
    if (charLength(s) > LIMITS.storeMax) throw invalid(`お店は${LIMITS.storeMax}文字以内で入力してください`);
    store = s === '' ? null : s;
  }
  return { name, store, status: parseStatus(body.status) };
};

// 状態の切り替え（status）か、品名・お店の編集（name・store）のどちらか。混ぜたもの・どちらも無いものは断る
export type PatchInput = { kind: 'status'; status: Status } | { kind: 'edit'; name: string; store: string | null };

export const parsePatch = (body: unknown): PatchInput => {
  if (!isObject(body)) throw invalid('入力が正しくありません');
  const hasStatus = 'status' in body;
  const hasEdit = 'name' in body || 'store' in body;
  if (hasStatus === hasEdit) throw invalid('入力が正しくありません');
  if (hasStatus) return { kind: 'status', status: parseStatus(body.status) };
  const { name, store } = parseCreate({ name: body.name, store: body.store, status: 'buy' });
  return { kind: 'edit', name, store };
};

export const parseId = (raw: string): number => {
  if (!/^[1-9]\d{0,15}$/.test(raw)) throw new ApiError(404, 'not_found', '品物が見つかりません');
  return Number(raw);
};

export const parseDelete = (body: unknown): number[] => {
  if (!isObject(body) || !Array.isArray(body.ids)) throw invalid('削除する品物を選んでください');
  const ids = [...new Set(body.ids)];
  if (ids.length < 1) throw invalid('削除する品物を選んでください');
  if (ids.length > LIMITS.deleteMax) throw invalid(`一度に削除できるのは${LIMITS.deleteMax}件までです`);
  for (const id of ids) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw invalid('品物の指定が正しくありません');
  }
  return ids as number[];
};

export const readJson = async (req: Request): Promise<unknown> => {
  try {
    return await req.json();
  } catch {
    throw invalid('入力が正しくありません');
  }
};

// ---- スクショメモ ----

export const parseMemoTitle = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw invalid('題名の入力が正しくありません');
  const title = v.trim();
  if (charLength(title) > LIMITS.memoTitleMax) throw invalid(`題名は${LIMITS.memoTitleMax}文字以内で入力してください`);
  return title;
};

export const parseRename = (body: unknown): string => {
  if (!isObject(body)) throw invalid('入力が正しくありません');
  return parseMemoTitle(body.title);
};

// 端末が保存の操作ごとに作る識別子。送り直しで同じメモを返すのに使う
export const parseCid = (v: string | undefined): string => {
  if (!v || !/^[A-Za-z0-9-]{8,64}$/.test(v)) throw invalid('保存の指定が正しくありません');
  return v;
};

// 申告された長さに頼らず、読みながら数えて、上限を超えたらその時点でやめる
export const readLimitedBody = async (req: Request, max: number): Promise<Uint8Array> => {
  const tooLarge = () => new ApiError(413, 'too_large', '画像が大きすぎます');
  const declared = Number(req.headers.get('Content-Length') ?? '');
  if (Number.isFinite(declared) && declared > max) throw tooLarge();
  if (!req.body) throw invalid('画像がありません');
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
};
