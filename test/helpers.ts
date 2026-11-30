import { env } from 'cloudflare:test';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { app } from '../src/worker/index';
import { setKeySetForTest } from '../src/worker/auth';
import type { Env } from '../src/worker/env';

export const testEnv = env as unknown as Env;
export const ORIGIN = 'http://localhost';
export const ISSUER = 'https://test-team.cloudflareaccess.com';
export const AUD = 'test-aud';

const { publicKey, privateKey } = await generateKeyPair('RS256');
const otherPair = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256' };
setKeySetForTest(createLocalJWKSet({ keys: [jwk] }));

export const makeToken = async (
  email: string,
  opts: { aud?: string; iss?: string; expiresIn?: string | number | null; wrongKey?: boolean } = {},
) => {
  const jwt = new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt();
  if (opts.expiresIn !== null) jwt.setExpirationTime(opts.expiresIn ?? '1h');
  return jwt.sign(opts.wrongKey ? otherPair.privateKey : privateKey);
};

export const ALICE = 'alice@example.com';
export const BOB = 'bob@example.com';
export const CAROL = 'carol@example.com';
export const STRANGER = 'stranger@example.com';

export const resetDb = async () => {
  await testEnv.DB.batch([
    testEnv.DB.prepare('DELETE FROM memos'),
    testEnv.DB.prepare('DELETE FROM memo_sweeps'),
    testEnv.DB.prepare('DELETE FROM items'),
    testEnv.DB.prepare('DELETE FROM members'),
    testEnv.DB.prepare('DELETE FROM households'),
    testEnv.DB.prepare(
      "INSERT INTO households (id, name) VALUES (1, 'わが家'), (2, 'となりの家')",
    ),
    testEnv.DB.prepare(
      `INSERT INTO members (email, household_id, display_name) VALUES
        ('${ALICE}', 1, 'アリス'), ('${BOB}', 1, 'ボブ'), ('${CAROL}', 2, 'キャロル')`,
    ),
  ]);
};

type ReqOpts = {
  as?: string | null;
  token?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  env?: Partial<Env>;
};

export const call = async (method: string, path: string, opts: ReqOpts = {}) => {
  const headers: Record<string, string> = {};
  const as = opts.as === undefined ? ALICE : opts.as;
  if (opts.token) headers['Cf-Access-Jwt-Assertion'] = opts.token;
  else if (as) headers['Cf-Access-Jwt-Assertion'] = await makeToken(as);
  if (method !== 'GET') {
    headers['Origin'] = ORIGIN;
    headers['Content-Type'] = 'application/json';
  }
  Object.assign(headers, opts.headers);
  for (const [k, v] of Object.entries(headers)) if (v === '') delete headers[k];
  const body = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  const res = await app.request(`${ORIGIN}${path}`, { method, headers, body }, { ...testEnv, ...opts.env });
  const json = (await res.json()) as any;
  return { status: res.status, json };
};

export const add = (name: string, status: 'stock' | 'buy', store?: string, as?: string) =>
  call('POST', '/api/items', { body: { name, status, store }, as });
