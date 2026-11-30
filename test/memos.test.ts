import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/worker/index';
import { inspectJpeg } from '../src/worker/jpeg';
import type { Env } from '../src/worker/env';
import { ALICE, BOB, CAROL, ORIGIN, call, makeToken, resetDb, testEnv } from './helpers';

beforeEach(async () => {
  await resetDb();
  const listed = await testEnv.MEMOS.list();
  if (listed.objects.length) await testEnv.MEMOS.delete(listed.objects.map((o) => o.key));
});

// JPEG の作りだけを持つ小さな画像。中身（画像データ）は復元しないので、作りが正しければよい
const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const makeJpeg = (o: { w?: number; h?: number; dqtFirst?: boolean; noDqt?: boolean; noEoi?: boolean; badLen?: boolean } = {}) => {
  const w = o.w ?? 100;
  const h = o.h ?? 80;
  const dqt = o.noDqt ? [] : seg(0xdb, [0, ...new Array(64).fill(1)]);
  const sof = seg(0xc0, [8, h >> 8, h & 0xff, w >> 8, w & 0xff, 1, 1, 0x11, 0]);
  const sos = seg(0xda, [1, 1, 0, 0, 63, 0]);
  const head = o.dqtFirst === false ? [...sof, ...dqt] : [...dqt, ...sof];
  const bytes = [0xff, 0xd8, ...head, ...sos, 0x12, 0x34, 0x56, ...(o.noEoi ? [] : [0xff, 0xd9])];
  if (o.badLen) bytes.splice(4, 2, 0xff, 0xff);
  return new Uint8Array(bytes);
};

const post = async (
  image: Uint8Array | ReadableStream,
  q: { cid?: string; title?: string } = {},
  opts: { as?: string; type?: string; env?: Partial<Env>; noLength?: boolean } = {},
) => {
  const params = new URLSearchParams({ cid: q.cid ?? crypto.randomUUID(), ...(q.title ? { title: q.title } : {}) });
  const res = await app.request(
    `${ORIGIN}/api/memos?${params}`,
    {
      method: 'POST',
      headers: {
        'Cf-Access-Jwt-Assertion': await makeToken(opts.as ?? ALICE),
        Origin: ORIGIN,
        'Content-Type': opts.type ?? 'image/jpeg',
      },
      body: image,
      // ReadableStream を本文にするときに必要
      ...(image instanceof ReadableStream ? { duplex: 'half' } : {}),
    } as RequestInit,
    { ...testEnv, ...opts.env },
  );
  return { status: res.status, json: (await res.json()) as any };
};
const list = async (as = ALICE) => (await call('GET', '/api/memos', { as })).json.memos as any[];
const rowOf = (cid: string) => testEnv.DB.prepare('SELECT * FROM memos WHERE cid = ?').bind(cid).first<any>();

describe('JPEG の確かめ方', () => {
  it('DQT と SOF の順番は問わず、幅・高さを読み取る', () => {
    expect(inspectJpeg(makeJpeg({ w: 1600, h: 900 }), 4000)).toEqual({ width: 1600, height: 900 });
    expect(inspectJpeg(makeJpeg({ dqtFirst: false }), 4000)).toEqual({ width: 100, height: 80 });
  });

  it('JPEG でない・途中で切れた・長さがはみ出す・SOS より前に DQT が無い・大きすぎるものは断る', () => {
    expect(inspectJpeg(new TextEncoder().encode('not a jpeg at all'), 4000)).toBeNull();
    expect(inspectJpeg(makeJpeg({ noEoi: true }), 4000)).toBeNull();
    expect(inspectJpeg(makeJpeg({ badLen: true }), 4000)).toBeNull();
    expect(inspectJpeg(makeJpeg({ noDqt: true }), 4000)).toBeNull();
    expect(inspectJpeg(makeJpeg({ w: 4001 }), 4000)).toBeNull();
  });
});

describe('メモの追加・一覧・題名・削除', () => {
  it('追加すると一覧に出て、画像を取り出せる。幅・高さは画像から読み取った値', async () => {
    const r = await post(makeJpeg({ w: 320, h: 240 }), { title: '肉じゃが' });
    expect(r.status).toBe(200);
    expect(r.json.memo).toMatchObject({ title: '肉じゃが', width: 320, height: 240, createdBy: 'アリス' });
    const memos = await list(BOB);
    expect(memos).toHaveLength(1);
    const img = await app.request(`${ORIGIN}/api/memos/${r.json.memo.id}/image`, { headers: { 'Cf-Access-Jwt-Assertion': await makeToken(BOB) } }, testEnv);
    expect(img.status).toBe(200);
    expect(img.headers.get('Content-Type')).toBe('image/jpeg');
    expect(img.headers.get('Cache-Control')).toBe('no-store');
  });

  it('ほかの世帯のメモは、一覧にも画像にも出ない', async () => {
    const r = await post(makeJpeg());
    expect(await list(CAROL)).toHaveLength(0);
    const img = await app.request(`${ORIGIN}/api/memos/${r.json.memo.id}/image`, { headers: { 'Cf-Access-Jwt-Assertion': await makeToken(CAROL) } }, testEnv);
    expect(img.status).toBe(404);
    expect((await call('PATCH', `/api/memos/${r.json.memo.id}`, { as: CAROL, body: { title: 'x' } })).status).toBe(404);
    expect((await call('DELETE', `/api/memos/${r.json.memo.id}`, { as: CAROL, body: {} })).status).toBe(404);
  });

  it('題名を変えられる。長すぎる題名は断る', async () => {
    const r = await post(makeJpeg());
    const p = await call('PATCH', `/api/memos/${r.json.memo.id}`, { body: { title: 'カレー' } });
    expect(p.json.memo.title).toBe('カレー');
    expect((await call('PATCH', `/api/memos/${r.json.memo.id}`, { body: { title: 'あ'.repeat(41) } })).status).toBe(400);
    expect((await post(makeJpeg(), { title: 'あ'.repeat(41) })).status).toBe(400);
  });

  it('削除すると一覧から消え、画像と行も消える', async () => {
    const r = await post(makeJpeg());
    const key = (await rowOf(r.json.memo ? (await testEnv.DB.prepare('SELECT cid FROM memos').first<any>()).cid : ''))!.r2_key;
    const d = await call('DELETE', `/api/memos/${r.json.memo.id}`, { body: {} });
    expect(d.status).toBe(200);
    expect(await list()).toHaveLength(0);
    expect(await testEnv.MEMOS.head(key)).toBeNull();
    expect(await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM memos').first<any>()).toEqual({ n: 0 });
  });
});

describe('画像の確かめ方（API）', () => {
  it('JPEG を名乗る別のもの・壊れた JPEG・大きすぎる寸法は断る', async () => {
    expect((await post(new TextEncoder().encode('<html>'))).status).toBe(400);
    expect((await post(makeJpeg({ noEoi: true }))).status).toBe(400);
    expect((await post(makeJpeg({ w: 5000 }))).status).toBe(400);
  });

  it('2MB を超えるものは、長さの申告が無くても断る', async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 10);
    expect((await post(big)).status).toBe(413);
    const stream = new ReadableStream({
      start(ctrl) {
        for (let i = 0; i < 3; i++) ctrl.enqueue(new Uint8Array(1024 * 1024));
        ctrl.close();
      },
    });
    expect((await post(stream)).status).toBe(413);
  });
});

describe('送信の決まり', () => {
  it('image/jpeg を受け付けるのは POST /api/memos だけ', async () => {
    const headers = { 'Content-Type': 'image/jpeg' };
    expect((await call('POST', '/api/items', { rawBody: 'x', headers })).status).toBe(415);
    const r = await post(makeJpeg());
    expect((await call('PATCH', `/api/memos/${r.json.memo.id}`, { rawBody: 'x', headers })).status).toBe(415);
    expect((await call('DELETE', `/api/memos/${r.json.memo.id}`, { rawBody: 'x', headers })).status).toBe(415);
  });

  it('ほかの住所からの画像の送信は断る', async () => {
    const res = await app.request(
      `${ORIGIN}/api/memos?cid=${crypto.randomUUID()}`,
      { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': await makeToken(ALICE), Origin: 'https://evil.example', 'Content-Type': 'image/jpeg' }, body: makeJpeg() },
      testEnv,
    );
    expect(res.status).toBe(403);
  });
});

describe('再送・上限・後始末', () => {
  it('同じ cid で2回送ると、メモは1つで同じものが返る', async () => {
    const cid = crypto.randomUUID();
    const a = await post(makeJpeg(), { cid });
    const b = await post(makeJpeg(), { cid });
    expect(b.json.memo.id).toBe(a.json.memo.id);
    expect(await list()).toHaveLength(1);
  });

  it('299枚のときに2つ同時に追加すると、成功は1つだけ', async () => {
    const stmts = Array.from({ length: 299 }, (_, i) =>
      testEnv.DB.prepare(
        `INSERT INTO memos (household_id, cid, r2_key, width, height, bytes, state, created_by, created_ms) VALUES (1, ?, ?, 1, 1, 1, 'ready', ?, ?)`,
      ).bind(`seed-${i}-xxxxxxxx`, `households/1/memos/seed-${i}.jpg`, ALICE, Date.now()),
    );
    await testEnv.DB.batch(stmts);
    const rs = await Promise.all([post(makeJpeg()), post(makeJpeg(), {}, { as: BOB })]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(rs.find((r) => r.status === 409)!.json.error.code).toBe('limit_reached');
  });

  it('R2 に置けなくても行は uploading で残り、同じ cid の送り直しで ready になる。送り直すと R2 の名前が変わる', async () => {
    const cid = crypto.randomUUID();
    const failing = { ...testEnv.MEMOS, put: async () => { throw new Error('r2 down'); } } as unknown as R2Bucket;
    expect((await post(makeJpeg(), { cid }, { env: { MEMOS: failing } })).status).toBe(500);
    const before = await rowOf(cid);
    expect(before.state).toBe('uploading');
    // 処理の期限内は、ほかの送信は 409
    expect((await post(makeJpeg(), { cid })).status).toBe(409);
    await testEnv.DB.prepare('UPDATE memos SET lease_until = 0 WHERE cid = ?').bind(cid).run();
    const ok = await post(makeJpeg(), { cid });
    expect(ok.status).toBe(200);
    const after = await rowOf(cid);
    expect(after.state).toBe('ready');
    expect(after.r2_key).not.toBe(before.r2_key);
  });

  it('期限を過ぎて遅れて終わった処理は、状態を変えない', async () => {
    const cid = crypto.randomUUID();
    // 置いている途中で期限が切れ、別の処理が権利を取った状態を作る
    const slow = {
      ...testEnv.MEMOS,
      put: async (...args: Parameters<R2Bucket['put']>) => {
        await testEnv.DB.prepare(`UPDATE memos SET lease_token = 'other', lease_until = ? WHERE cid = ?`).bind(Date.now() + 60_000, cid).run();
        return testEnv.MEMOS.put(...args);
      },
    } as unknown as R2Bucket;
    expect((await post(makeJpeg(), { cid }, { env: { MEMOS: slow } })).status).toBe(409);
    expect((await rowOf(cid)).state).toBe('uploading');
  });

  it('deleting の行と同じ cid の送り直しは 410', async () => {
    const cid = crypto.randomUUID();
    await post(makeJpeg(), { cid });
    await testEnv.DB.prepare(`UPDATE memos SET state = 'deleting' WHERE cid = ?`).bind(cid).run();
    expect((await post(makeJpeg(), { cid })).status).toBe(410);
  });

  it('一覧を読むと、deleting の行と古い uploading の行が、画像ごと片付く', async () => {
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await post(makeJpeg(), { cid: a });
    await post(makeJpeg(), { cid: b });
    const ka = (await rowOf(a)).r2_key;
    const kb = (await rowOf(b)).r2_key;
    await testEnv.DB.prepare(`UPDATE memos SET state = 'deleting', lease_until = 0 WHERE cid = ?`).bind(a).run();
    await testEnv.DB.prepare(`UPDATE memos SET state = 'uploading', lease_until = 0, created_ms = 0 WHERE cid = ?`).bind(b).run();
    await list();
    expect(await rowOf(a)).toBeNull();
    expect(await rowOf(b)).toBeNull();
    expect(await testEnv.MEMOS.head(ka)).toBeNull();
    expect(await testEnv.MEMOS.head(kb)).toBeNull();
  });

  it('行から指されている画像は、行の無い画像の片付けでも消えない', async () => {
    const r = await post(makeJpeg());
    const key = (await testEnv.DB.prepare('SELECT r2_key FROM memos WHERE id = ?').bind(r.json.memo.id).first<any>()).r2_key;
    await list();
    expect(await testEnv.MEMOS.head(key)).not.toBeNull();
  });
});

describe('me', () => {
  it('世帯の番号を返す（端末に残すデータを世帯ごとに分けるため）', async () => {
    const r = await call('GET', '/api/me');
    expect(r.json).toMatchObject({ householdId: 1, householdName: 'わが家' });
  });
});
