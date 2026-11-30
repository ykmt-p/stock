import type { ErrorBody, ErrorCode } from '../shared/types';

export type ApiResult<T> =
  | { kind: 'ok'; data: T }
  // Access のセッション切れ。ページ全体を読み直して Access のログインに進ませる
  | { kind: 'expired' }
  // Worker が返した失敗。結果は確定している（何も変わっていない）
  | { kind: 'error'; status: number; code: ErrorCode; message: string; email?: string }
  // 保存されたかどうか分からない（通信断・時間切れ・Worker より手前の障害）
  | { kind: 'unknown' };

const TIMEOUT_MS = 10_000;

// 画像のように JSON でない本文を送るとき
export type RawBody = { raw: Blob; type: string };

export const request = async <T>(method: string, path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<ApiResult<T>> => {
  const ctrl = new AbortController();
  // 本文の受信が途中で止まる場合にも効くよう、本文を読み終えるまでタイマーを解除しない
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await send<T>(method, path, body, ctrl.signal);
  } finally {
    clearTimeout(timer);
  }
};

const isRaw = (b: unknown): b is RawBody => typeof b === 'object' && b !== null && (b as RawBody).raw instanceof Blob;

const send = async <T>(method: string, path: string, body: unknown, signal: AbortSignal): Promise<ApiResult<T>> => {
  let res: Response;
  const raw = isRaw(body) ? body : null;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      redirect: 'manual',
      signal,
      headers: {
        // Access はこのヘッダーが付いた要求のセッション切れに、ログイン画面への転送ではなく 401 を返す
        'X-Requested-With': 'XMLHttpRequest',
        ...(raw ? { 'Content-Type': raw.type } : body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: raw ? raw.raw : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { kind: 'unknown' };
  }

  // 本文を JSON として読む前に分類する。Access が手前で返す応答は JSON ではないため
  if (res.type === 'opaqueredirect' || res.status === 401) return { kind: 'expired' };
  const isJson = (res.headers.get('Content-Type') ?? '').includes('application/json');
  if (!isJson) return res.status >= 500 ? { kind: 'unknown' } : { kind: 'expired' };

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { kind: 'unknown' };
  }
  if (res.ok) return { kind: 'ok', data: json as T };

  const err = (json as Partial<ErrorBody>).error;
  if (!err) return { kind: 'unknown' };
  if (err.code === 'unauthenticated') return { kind: 'expired' };
  return { kind: 'error', status: res.status, code: err.code, message: err.message, email: err.email };
};
