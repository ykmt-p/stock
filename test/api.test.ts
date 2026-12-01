import { beforeEach, describe, expect, it } from 'vitest';
import { ALICE, BOB, CAROL, ORIGIN, STRANGER, add, call, makeToken, resetDb, testEnv } from './helpers';

beforeEach(resetDb);

const itemsOf = async (as = ALICE) => (await call('GET', '/api/items', { as })).json.items as any[];
const countRows = async (householdId: number) =>
  (await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM items WHERE household_id = ?').bind(householdId).first<{ n: number }>())!.n;

describe('認証', () => {
  it('トークンが無いと 401', async () => {
    const r = await call('GET', '/api/items', { as: null });
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe('unauthenticated');
  });

  it('署名が違う・aud が違う・発行元が違う・期限切れ・期限なしは 401', async () => {
    const tokens = [
      await makeToken(ALICE, { expiresIn: null }),
      await makeToken(ALICE, { wrongKey: true }),
      await makeToken(ALICE, { aud: 'other-aud' }),
      await makeToken(ALICE, { iss: 'https://evil.cloudflareaccess.com' }),
      await makeToken(ALICE, { expiresIn: Math.floor(Date.now() / 1000) - 60 }),
      'not-a-jwt',
    ];
    for (const token of tokens) {
      const r = await call('GET', '/api/items', { token });
      expect(r.status).toBe(401);
    }
  });

  it('Access は通ったが未登録のメールアドレスは 403 で、メールアドレスを返す', async () => {
    const r = await call('GET', '/api/me', { as: STRANGER });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('not_member');
    expect(r.json.error.email).toBe(STRANGER);
  });

  it('メールアドレスの大文字小文字は区別しない', async () => {
    const r = await call('GET', '/api/me', { as: 'Alice@Example.COM' });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ email: ALICE, displayName: 'アリス', householdId: 1, householdName: 'わが家' });
  });

  it('本番で DEV_AUTH_EMAIL が設定されていたら、トークンが正しくても 500 で動かない', async () => {
    const r = await call('GET', '/api/me', { env: { ENVIRONMENT: 'production', DEV_AUTH_EMAIL: ALICE } });
    expect(r.status).toBe(500);
    expect(r.json.error.code).toBe('internal');
  });

  it('local のときだけ DEV_AUTH_EMAIL で入れる', async () => {
    const r = await call('GET', '/api/me', { as: null, env: { ENVIRONMENT: 'local', DEV_AUTH_EMAIL: BOB } });
    expect(r.status).toBe(200);
    expect(r.json.email).toBe(BOB);
  });

  it('Access の設定が空なら 500（認証なしで通さない）', async () => {
    const r = await call('GET', '/api/me', { env: { ACCESS_AUD: '' } });
    expect(r.status).toBe(500);
  });
});

describe('追加', () => {
  it('新しい品物を追加する', async () => {
    const r = await add('牛乳', 'buy', 'スーパー');
    expect(r.status).toBe(200);
    expect(r.json.created).toBe(true);
    expect(r.json.item).toMatchObject({ name: '牛乳', store: 'スーパー', status: 'buy' });
  });

  it('同じ品物は新しく作らず状態を変える。お店は入力があれば上書き、空なら維持', async () => {
    const first = await add('牛乳', 'buy', 'スーパー');
    const second = await add('牛乳', 'stock');
    expect(second.json.created).toBe(false);
    expect(second.json.item).toMatchObject({ id: first.json.item.id, status: 'stock', store: 'スーパー' });
    const third = await add('牛乳', 'buy', '  コンビニ ');
    expect(third.json.item).toMatchObject({ status: 'buy', store: 'コンビニ' });
    expect(await itemsOf()).toHaveLength(1);
  });

  it('全角半角・大文字小文字・前後の空白の違いは同じ品物とみなし、表示名は最初のまま', async () => {
    await add('トイレットペーパー', 'stock');
    const r = await add('  ﾄｲﾚｯﾄﾍﾟｰﾊﾟｰ ', 'buy');
    expect(r.json.created).toBe(false);
    expect(r.json.item.name).toBe('トイレットペーパー');
    await add('Ａ4用紙', 'stock');
    expect((await add('a4用紙', 'buy')).json.created).toBe(false);
    expect(await itemsOf()).toHaveLength(2);
  });

  it('品名は前後の空白を除いて 1〜50 文字、お店は 0〜30 文字', async () => {
    expect((await add('あ'.repeat(50), 'buy')).status).toBe(200);
    expect((await add('い'.repeat(51), 'buy')).status).toBe(400);
    expect((await add('   ', 'buy')).status).toBe(400);
    expect((await add('う', 'buy', '店'.repeat(30))).status).toBe(200);
    expect((await add('え', 'buy', '店'.repeat(31))).status).toBe(400);
    expect((await add('🍎'.repeat(50), 'buy')).status).toBe(200);
  });

  it('状態の指定や型が正しくなければ 400', async () => {
    const bodies = [{ name: '牛乳', status: 'gone' }, { name: 1, status: 'buy' }, { name: '牛乳', status: 'buy', store: 3 }, []];
    for (const body of bodies) {
      const r = await call('POST', '/api/items', { body });
      expect(r.status).toBe(400);
      expect(r.json.error.code).toBe('invalid_input');
    }
    expect((await call('POST', '/api/items', { rawBody: '{broken' })).status).toBe(400);
  });

  it('空のお店は NULL として保存する', async () => {
    expect((await add('牛乳', 'buy', '   ')).json.item.store).toBeNull();
  });
});

describe('一覧と状態の変更', () => {
  it('一覧は最後に操作したものが上', async () => {
    const a = await add('A', 'buy');
    await add('B', 'buy');
    await call('PATCH', `/api/items/${a.json.item.id}`, { body: { status: 'stock' } });
    expect((await itemsOf()).map((x) => x.name)).toEqual(['A', 'B']);
  });

  it('状態を変える', async () => {
    const a = await add('牛乳', 'buy');
    const r = await call('PATCH', `/api/items/${a.json.item.id}`, { body: { status: 'stock' } });
    expect(r.status).toBe(200);
    expect(r.json.item.status).toBe('stock');
  });

  it('存在しない id・不正な id は 404、不正な状態は 400', async () => {
    expect((await call('PATCH', '/api/items/99999', { body: { status: 'stock' } })).status).toBe(404);
    expect((await call('PATCH', '/api/items/abc', { body: { status: 'stock' } })).status).toBe(404);
    const a = await add('牛乳', 'buy');
    expect((await call('PATCH', `/api/items/${a.json.item.id}`, { body: { status: 'x' } })).status).toBe(400);
  });

  it('家族の変更が見える', async () => {
    await add('牛乳', 'buy', undefined, BOB);
    expect((await itemsOf(ALICE)).map((x) => x.name)).toEqual(['牛乳']);
  });
});

describe('世帯の分離', () => {
  beforeEach(async () => {
    await add('牛乳', 'buy', 'わが家の店', ALICE);
    await add('牛乳', 'stock', 'となりの店', CAROL);
  });

  it('一覧には自分の世帯の品物だけが返る', async () => {
    const mine = await itemsOf(ALICE);
    expect(mine).toHaveLength(1);
    expect(mine[0].store).toBe('わが家の店');
  });

  it('同名の追加で他の世帯の品物は変わらない', async () => {
    await add('ミルク', 'buy', undefined, ALICE);
    await add('牛乳', 'stock', '変更', ALICE);
    const theirs = await itemsOf(CAROL);
    expect(theirs).toHaveLength(1);
    expect(theirs[0]).toMatchObject({ status: 'stock', store: 'となりの店' });
  });

  it('他の世帯の id への状態変更・削除は 404 で、相手の品物は残る', async () => {
    const theirId = (await itemsOf(CAROL))[0].id;
    expect((await call('PATCH', `/api/items/${theirId}`, { body: { status: 'buy' } })).status).toBe(404);
    expect((await call('DELETE', '/api/items', { body: { ids: [theirId] } })).status).toBe(404);
    expect((await itemsOf(CAROL))[0]).toMatchObject({ id: theirId, status: 'stock' });
  });
});

describe('削除', () => {
  it('選んだ品物を削除する。重複した id は1件として扱う', async () => {
    const a = await add('A', 'buy');
    const b = await add('B', 'buy');
    await add('C', 'buy');
    const r = await call('DELETE', '/api/items', { body: { ids: [a.json.item.id, b.json.item.id, a.json.item.id] } });
    expect(r.status).toBe(200);
    expect(r.json.deleted).toBe(2);
    expect((await itemsOf()).map((x) => x.name)).toEqual(['C']);
  });

  it('自分の世帯・他の世帯・削除済みの id が混ざっていたら 404 で、1件も消えない', async () => {
    const a = await add('A', 'buy');
    const gone = await add('B', 'buy');
    await call('DELETE', '/api/items', { body: { ids: [gone.json.item.id] } });
    const theirs = await add('X', 'buy', undefined, CAROL);
    for (const ids of [[a.json.item.id, theirs.json.item.id], [a.json.item.id, gone.json.item.id]]) {
      const r = await call('DELETE', '/api/items', { body: { ids } });
      expect(r.status).toBe(404);
    }
    expect(await countRows(1)).toBe(1);
    expect(await countRows(2)).toBe(1);
  });

  it('削除した id は再利用されない（古い id での操作は 404）', async () => {
    const a = await add('A', 'buy');
    await call('DELETE', '/api/items', { body: { ids: [a.json.item.id] } });
    const b = await add('B', 'buy');
    expect(b.json.item.id).not.toBe(a.json.item.id);
    expect((await call('PATCH', `/api/items/${a.json.item.id}`, { body: { status: 'stock' } })).status).toBe(404);
    expect((await call('DELETE', '/api/items', { body: { ids: [a.json.item.id] } })).status).toBe(404);
    expect(await countRows(1)).toBe(1);
  });

  it('100 件までは削除でき、101 件は 400', async () => {
    const stmts = Array.from({ length: 101 }, (_, i) =>
      testEnv.DB.prepare(
        "INSERT INTO items (household_id, name, name_key, status, seq, updated_at, updated_by) VALUES (1, ?1, ?1, 'buy', ?2, '2026-01-01T00:00:00.000Z', 'seed')",
      ).bind(`item${i}`, i + 1),
    );
    await testEnv.DB.batch(stmts);
    const ids = (await itemsOf()).map((x) => x.id);
    expect((await call('DELETE', '/api/items', { body: { ids } })).status).toBe(400);
    const r = await call('DELETE', '/api/items', { body: { ids: ids.slice(0, 100) } });
    expect(r.status).toBe(200);
    expect(r.json.deleted).toBe(100);
  });

  it('空・不正な ids は 400', async () => {
    for (const body of [{ ids: [] }, { ids: ['1'] }, { ids: [1.5] }, { ids: [0] }, {}]) {
      expect((await call('DELETE', '/api/items', { body })).status).toBe(400);
    }
  });
});

describe('CSRF 対策', () => {
  it('JSON 以外の更新要求は 415 で、DB は変わらない', async () => {
    const r = await call('POST', '/api/items', {
      rawBody: JSON.stringify({ name: '牛乳', status: 'buy' }),
      headers: { 'Content-Type': 'text/plain' },
    });
    expect(r.status).toBe(415);
    expect(await countRows(1)).toBe(0);
  });

  it('送信元が違う・無い・null・cross-site の更新要求は 403 で、DB は変わらない', async () => {
    const a = await add('牛乳', 'buy');
    const cases: Record<string, string>[] = [
      { Origin: 'https://evil.example.com' },
      { Origin: '' },
      { Origin: 'null' },
      { Origin: ORIGIN, 'Sec-Fetch-Site': 'cross-site' },
    ];
    for (const headers of cases) {
      const p = await call('PATCH', `/api/items/${a.json.item.id}`, { body: { status: 'stock' }, headers });
      expect(p.status).toBe(403);
      expect(p.json.error.code).toBe('forbidden_origin');
      const d = await call('DELETE', '/api/items', { body: { ids: [a.json.item.id] }, headers });
      expect(d.status).toBe(403);
    }
    expect((await itemsOf())[0]).toMatchObject({ status: 'buy' });
  });

  it('同じ送信元からの要求は通る', async () => {
    const r = await call('POST', '/api/items', {
      body: { name: '牛乳', status: 'buy' },
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(r.status).toBe(200);
  });
});

describe('その他', () => {
  it('存在しない API は 404 の JSON', async () => {
    const r = await call('GET', '/api/nothing');
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe('not_found');
  });
});

describe('品物の編集', () => {
  it('品名とお店を変えられる。お店を空にすると指定なし。並び順は変わらない', async () => {
    const a = (await add('キッチンポリ袋', 'buy')).json.item;
    await add('わさび', 'buy');
    const r = await call('PATCH', `/api/items/${a.id}`, { body: { name: 'キッチンポリ袋 35×21', store: 'スーパー' } });
    expect(r.status).toBe(200);
    expect(r.json.item).toMatchObject({ name: 'キッチンポリ袋 35×21', store: 'スーパー', status: 'buy', seq: a.seq });
    const cleared = await call('PATCH', `/api/items/${a.id}`, { body: { name: 'キッチンポリ袋 35×21', store: '' } });
    expect(cleared.json.item.store).toBeNull();
    const items = (await call('GET', '/api/items')).json.items as any[];
    expect(items.map((x) => x.name)).toEqual(['わさび', 'キッチンポリ袋 35×21']);
  });

  it('ほかの品物と同じ品名（全角半角などの違いを含む）にすると 409 で何も変わらない。自分の書き方だけ変えるのはできる', async () => {
    const a = (await add('ＡＢＣ', 'buy')).json.item;
    await add('たまご', 'stock');
    const r = await call('PATCH', `/api/items/${a.id}`, { body: { name: ' たまご ', store: null } });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('duplicate');
    expect((await call('GET', '/api/items')).json.items.find((x: any) => x.id === a.id).name).toBe('ＡＢＣ');
    const own = await call('PATCH', `/api/items/${a.id}`, { body: { name: 'abc', store: null } });
    expect(own.status).toBe(200);
    expect(own.json.item.name).toBe('abc');
  });

  it('絵文字を含む50文字は通り、51文字・空の品名・31文字のお店は断る', async () => {
    const a = (await add('りんご', 'buy')).json.item;
    expect((await call('PATCH', `/api/items/${a.id}`, { body: { name: '🍎'.repeat(50) } })).status).toBe(200);
    expect((await call('PATCH', `/api/items/${a.id}`, { body: { name: '🍎'.repeat(51) } })).status).toBe(400);
    expect((await call('PATCH', `/api/items/${a.id}`, { body: { name: '  ' } })).status).toBe(400);
    expect((await call('PATCH', `/api/items/${a.id}`, { body: { name: 'りんご', store: 'あ'.repeat(31) } })).status).toBe(400);
  });

  it('状態と品名を混ぜた本文・空の本文は 400。ほかの世帯の品物は 404。状態の切り替えは今までどおり', async () => {
    const a = (await add('みかん', 'buy')).json.item;
    expect((await call('PATCH', `/api/items/${a.id}`, { body: { status: 'stock', name: 'x' } })).status).toBe(400);
    expect((await call('PATCH', `/api/items/${a.id}`, { body: {} })).status).toBe(400);
    expect((await call('PATCH', `/api/items/${a.id}`, { as: CAROL, body: { name: 'x' } })).status).toBe(404);
    const s = await call('PATCH', `/api/items/${a.id}`, { body: { status: 'stock' } });
    expect(s.json.item.status).toBe('stock');
  });
});
