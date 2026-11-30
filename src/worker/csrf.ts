import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './env';
import { ApiError } from './errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Hono 標準の csrf ミドルウェアは HTML フォームで送れる Content-Type しか検査せず、
// JSON の要求は素通しするため、送信元の検査をここで自前で行う。
export const sameOriginJsonOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) return next();

  const origin = c.req.header('Origin');
  const expected = new URL(c.req.url).origin;
  if (!origin || origin === 'null' || origin !== expected) {
    throw new ApiError(403, 'forbidden_origin', '送信元が正しくありません');
  }
  const site = c.req.header('Sec-Fetch-Site');
  if (site && site !== 'same-origin') {
    throw new ApiError(403, 'forbidden_origin', '送信元が正しくありません');
  }

  const type = (c.req.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
  // JSON 以外を受け付けるのは、スクショメモの画像の送信だけ（送信元の検査は上で済ませている）
  if (c.req.method === 'POST' && new URL(c.req.url).pathname === '/api/memos' && type === 'image/jpeg') return next();
  if (type !== 'application/json') {
    throw new ApiError(415, 'unsupported_media_type', 'JSON で送ってください');
  }
  await next();
};
