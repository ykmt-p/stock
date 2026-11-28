import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, Env, Member } from './env';
import { ApiError } from './errors';

const remoteKeySets = new Map<string, JWTVerifyGetKey>();
let keySetOverride: JWTVerifyGetKey | null = null;

// テストから署名鍵を差し替えるための入口。HTTP からは到達できない
export const setKeySetForTest = (keySet: JWTVerifyGetKey | null) => {
  keySetOverride = keySet;
};

const keySetFor = (teamDomain: string): JWTVerifyGetKey => {
  if (keySetOverride) return keySetOverride;
  let ks = remoteKeySets.get(teamDomain);
  if (!ks) {
    ks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    remoteKeySets.set(teamDomain, ks);
  }
  return ks;
};

class ConfigError extends Error {}

const resolveEmail = async (req: Request, env: Env): Promise<string> => {
  const isLocal = env.ENVIRONMENT === 'local';

  // ローカル用の成り済ましが本番で有効になるのを防ぐため、local 以外で設定されていたら動かさない
  if (env.DEV_AUTH_EMAIL && !isLocal) {
    throw new ConfigError('DEV_AUTH_EMAIL must not be set outside the local environment');
  }
  if (isLocal && env.DEV_AUTH_EMAIL) return env.DEV_AUTH_EMAIL;

  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? '').replace(/\/+$/, '');
  if (!teamDomain || !env.ACCESS_AUD) {
    throw new ConfigError('ACCESS_TEAM_DOMAIN and ACCESS_AUD are required');
  }

  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) throw new ApiError(401, 'unauthenticated', 'ログインし直してください');

  try {
    const { payload } = await jwtVerify(token, keySetFor(teamDomain), {
      issuer: teamDomain,
      audience: env.ACCESS_AUD,
      algorithms: ['RS256'],
      // jose は exp が有る場合しか期限を検査しないため、無いトークンを拒否するよう明示する
      requiredClaims: ['exp'],
    });
    if (typeof payload.email !== 'string' || !payload.email) throw new Error('email claim missing');
    return payload.email;
  } catch {
    throw new ApiError(401, 'unauthenticated', 'ログインし直してください');
  }
};

const findMember = async (db: D1Database, email: string): Promise<Member | null> => {
  const row = await db
    .prepare(
      `SELECT m.email, m.display_name, h.id AS household_id, h.name AS household_name
         FROM members m JOIN households h ON h.id = m.household_id
        WHERE m.email = ?`,
    )
    .bind(email)
    .first<{ email: string; display_name: string; household_id: number; household_name: string }>();
  if (!row) return null;
  return {
    email: row.email,
    displayName: row.display_name,
    householdId: row.household_id,
    householdName: row.household_name,
  };
};

export const requireMember: MiddlewareHandler<AppEnv> = async (c, next) => {
  let email: string;
  try {
    email = (await resolveEmail(c.req.raw, c.env)).trim().toLowerCase();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error('auth configuration error:', e.message);
      throw new ApiError(500, 'internal', 'サーバの設定に誤りがあります');
    }
    throw e;
  }
  const member = await findMember(c.env.DB, email);
  if (!member) {
    throw new ApiError(403, 'not_member', 'このアカウントは家族として登録されていません', { email });
  }
  c.set('member', member);
  await next();
};
