import { Hono } from 'hono';
import type { Me } from '../shared/types';
import { requireMember } from './auth';
import { sameOriginJsonOnly } from './csrf';
import type { AppEnv } from './env';
import { ApiError, errorResponse } from './errors';
import { inspectJpeg } from './jpeg';
import { deleteItems, editItem, listItems, updateStatus, upsertItem } from './items';
import { cleanupMemos, createMemo, deleteMemo, listMemos, readMemoImage, renameMemo } from './memos';
import {
  parseCid, parseCreate, parseDelete, parseId, parseMemoTitle, parsePatch, parseRename, readJson, readLimitedBody,
} from './validate';
import { LIMITS } from '../shared/types';
import type { Context } from 'hono';

export const app = new Hono<AppEnv>().basePath('/api');

app.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});
app.use('*', sameOriginJsonOnly);
app.use('*', requireMember);

app.get('/me', (c) => {
  const m = c.get('member');
  return c.json<Me>({ email: m.email, displayName: m.displayName, householdId: m.householdId, householdName: m.householdName });
});

app.get('/items', async (c) => {
  const items = await listItems(c.env.DB, c.get('member').householdId);
  return c.json({ items });
});

app.post('/items', async (c) => {
  const input = parseCreate(await readJson(c.req.raw));
  const m = c.get('member');
  return c.json(await upsertItem(c.env.DB, m.householdId, m.email, input));
});

app.patch('/items/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  const input = parsePatch(await readJson(c.req.raw));
  const m = c.get('member');
  if (input.kind === 'edit') {
    const r = await editItem(c.env.DB, m.householdId, m.email, id, input);
    if (r.kind === 'not_found') throw new ApiError(404, 'not_found', 'この品物は削除されています');
    if (r.kind === 'duplicate') throw new ApiError(409, 'duplicate', `「${r.name}」はすでに登録されています`);
    return c.json({ item: r.item });
  }
  const item = await updateStatus(c.env.DB, m.householdId, m.email, id, input.status);
  if (!item) throw new ApiError(404, 'not_found', '品物が見つかりません。他の人が削除した可能性があります');
  return c.json({ item });
});

app.delete('/items', async (c) => {
  const ids = parseDelete(await readJson(c.req.raw));
  const deleted = await deleteItems(c.env.DB, c.get('member').householdId, ids);
  if (deleted === 0) {
    throw new ApiError(404, 'not_found', '見つからない品物がありました。他の人が変更した可能性があります');
  }
  return c.json({ deleted });
});

// 応答の後に続けて行う処理。テストなど、続けて行う仕組みが無いときはその場で済ませる
const runAfter = async (c: Context<AppEnv>, task: () => Promise<void>) => {
  const p = task().catch((e) => console.error('background task failed:', e));
  try {
    c.executionCtx.waitUntil(p);
  } catch {
    await p;
  }
};

app.get('/memos', async (c) => {
  const m = c.get('member');
  const memos = await listMemos(c.env.DB, m.householdId);
  await runAfter(c, () => cleanupMemos(c.env, m.householdId));
  return c.json({ memos });
});

app.post('/memos', async (c) => {
  const cid = parseCid(c.req.query('cid'));
  const title = parseMemoTitle(c.req.query('title'));
  const image = await readLimitedBody(c.req.raw, LIMITS.memoMaxBytes);
  const info = inspectJpeg(image, LIMITS.memoMaxSide);
  if (!info) throw new ApiError(400, 'invalid_input', 'この画像は保存できません');
  const memo = await createMemo(c.env, c.get('member'), { cid, title, image, ...info });
  return c.json({ memo });
});

app.get('/memos/:id/image', async (c) => {
  const id = parseId(c.req.param('id'));
  const obj = await readMemoImage(c.env, c.get('member').householdId, id);
  if (!obj) throw new ApiError(404, 'not_found', 'メモが見つかりません');
  // 応答は no-store（全体の決まり）。端末に残すのはアプリが管理する（世帯ごとに分けて消せるようにするため）
  return new Response(obj.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } });
});

app.patch('/memos/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  const title = parseRename(await readJson(c.req.raw));
  const memo = await renameMemo(c.env.DB, c.get('member').householdId, id, title);
  if (!memo) throw new ApiError(404, 'not_found', 'メモが見つかりません。他の人が削除した可能性があります');
  return c.json({ memo });
});

app.delete('/memos/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  const ok = await deleteMemo(c.env, c.get('member').householdId, id, (task) => runAfter(c, task));
  if (!ok) throw new ApiError(404, 'not_found', 'メモが見つかりません。他の人が削除した可能性があります');
  return c.json({ deleted: 1 });
});

app.notFound((c) => errorResponse(c, new ApiError(404, 'not_found', '見つかりません')));

app.onError((err, c) => {
  if (err instanceof ApiError) return errorResponse(c, err);
  console.error('unhandled error:', err);
  return errorResponse(c, new ApiError(500, 'internal', '保存できませんでした。もう一度お試しください'));
});

export default app;
