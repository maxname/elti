import { z } from 'zod';
import { ApiError, day, digest, id, json, now, randomSecret, secretSchema, type Ctx, type Env } from './common';

interface Account {
  id: string;
  email: string;
  scope_id: string;
}
export interface Session extends Account {
  family_id: string;
  authenticated_at: number;
}

export async function requireSession(ctx: Ctx) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(ctx.req.header('Authorization') ?? '');
  if (!match) throw new ApiError(401, 'auth_required');
  const session = await ctx.env.DB.prepare(`
    SELECT a.id, a.email, a.scope_id, f.id AS family_id, f.authenticated_at
    FROM session_tokens t JOIN session_families f ON f.id = t.family_id
    JOIN accounts a ON a.id = f.account_id
    WHERE t.digest = ? AND t.kind = 'access' AND t.expires_at > ?
      AND f.hard_expiry > ? AND f.revoked_at IS NULL AND a.state = 'active'
  `).bind(await digest(ctx.env, 'session', match[1]), now(), now()).first<Session>();
  if (!session) throw new ApiError(401, 'auth_required');
  return session;
}

async function pair(env: Env) {
  const access_token = randomSecret();
  const refresh_token = randomSecret();
  return {
    response: { access_token, refresh_token, expires_in: 900 },
    access: await digest(env, 'session', access_token),
    refresh: await digest(env, 'session', refresh_token),
  };
}

// A verified challenge and the session it creates commit together. The
// SELECT is a trusted SQL fragment with bound inputs, including the one-time claim.
export async function newSession(env: Env, selectAccount: string, ...bindings: string[]) {
  const tokens = await pair(env);
  const family = id();
  const time = now();
  const statements = [
    env.DB.prepare(`
      INSERT INTO session_families (id, account_id, authenticated_at, hard_expiry)
      SELECT ?, a.id, ?, ? FROM accounts a WHERE a.state = 'active' AND a.id = (${selectAccount})
    `).bind(family, time, time + 90 * day, ...bindings),
    env.DB.prepare(`
      INSERT INTO session_tokens (digest, family_id, kind, expires_at)
      SELECT ?, id, 'access', ? FROM session_families WHERE id = ?
    `).bind(tokens.access, time + 900, family),
    env.DB.prepare(`
      INSERT INTO session_tokens (digest, family_id, kind, expires_at)
      SELECT ?, id, 'refresh', ? FROM session_families WHERE id = ?
    `).bind(tokens.refresh, time + 30 * day, family),
  ];
  return { statements, response: tokens.response };
}

export async function refresh(ctx: Ctx) {
  const input = await json(ctx, z.object({ refresh_token: secretSchema }).strict());
  const env = ctx.env;
  const old = await digest(env, 'session', input.refresh_token);
  const tokens = await pair(env);
  const claim = id();
  const time = now();
  const [, consumed] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE session_families SET revoked_at = ?
      WHERE revoked_at IS NULL AND id = (
        SELECT family_id FROM session_tokens WHERE digest = ? AND kind = 'refresh' AND consumed_at IS NOT NULL
      )
    `).bind(time, old),
    env.DB.prepare(`
      UPDATE session_tokens SET consumed_at = ?, claim = ?
      WHERE digest = ? AND kind = 'refresh' AND expires_at > ? AND consumed_at IS NULL
        AND family_id IN (
          SELECT f.id FROM session_families f JOIN accounts a ON a.id = f.account_id
          WHERE f.revoked_at IS NULL AND f.hard_expiry > ? AND a.state = 'active'
        )
    `).bind(time, claim, old, time, time + 900),
    ...(['access', 'refresh'] as const).map((kind) =>
      env.DB.prepare(`
        INSERT INTO session_tokens (digest, family_id, kind, expires_at)
        SELECT ?, f.id, ?, MIN(f.hard_expiry, ?)
        FROM session_tokens t JOIN session_families f ON f.id = t.family_id
        WHERE t.digest = ? AND t.claim = ?
      `).bind(tokens[kind], kind, time + (kind === 'access' ? 900 : 30 * day), old, claim)
    ),
  ]);
  if (consumed.meta.changes !== 1) throw new ApiError(401, 'auth_required');
  return ctx.json(tokens.response);
}

export async function revoke(ctx: Ctx) {
  const { family_id } = await requireSession(ctx);
  await ctx.env.DB.prepare('UPDATE session_families SET revoked_at = ? WHERE id = ?').bind(now(), family_id).run();
  return ctx.body(null, 204);
}
