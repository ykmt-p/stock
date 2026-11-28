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

export const parsePatch = (body: unknown) => {
  if (!isObject(body)) throw invalid('入力が正しくありません');
  return { status: parseStatus(body.status) };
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
