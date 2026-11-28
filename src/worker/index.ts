import { Hono } from 'hono';
import type { Me } from '../shared/types';
import { requireMember } from './auth';
import { sameOriginJsonOnly } from './csrf';
import type { AppEnv } from './env';
import { ApiError, errorResponse } from './errors';
import { deleteItems, listItems, updateStatus, upsertItem } from './items';
import { parseCreate, parseDelete, parseId, parsePatch, readJson } from './validate';

export const app = new Hono<AppEnv>().basePath('/api');

app.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});
app.use('*', sameOriginJsonOnly);
app.use('*', requireMember);

app.get('/me', (c) => {
  const m = c.get('member');
  return c.json<Me>({ email: m.email, displayName: m.displayName, householdName: m.householdName });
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
  const { status } = parsePatch(await readJson(c.req.raw));
  const m = c.get('member');
  const item = await updateStatus(c.env.DB, m.householdId, m.email, id, status);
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

app.notFound((c) => errorResponse(c, new ApiError(404, 'not_found', '見つかりません')));

app.onError((err, c) => {
  if (err instanceof ApiError) return errorResponse(c, err);
  console.error('unhandled error:', err);
  return errorResponse(c, new ApiError(500, 'internal', '保存できませんでした。もう一度お試しください'));
});

export default app;
