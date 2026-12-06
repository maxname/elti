import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Hono } from 'hono';
import { z } from 'zod';
import { ApiError, digest, id, idSchema, json, now, parse, randomSecret, sha256, throttleIp, upstream, type App, type Env } from './common';
import { localMessages } from './messages';
import { newSession, requireSession } from './session';
import { access, activeAccount, audit } from './teams';

export const teamOidc = new Hono<App>();
const pkceChallenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const https = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash && !url.search;
});
const configSchema = z.object({
  provider: z.enum(['google', 'okta', 'entra']),
  issuer: https, authorization: https, token: https, jwks: https,
  client_id: z.string().min(1).max(255), client_secret: z.string().min(1),
  tenant: z.string().min(1).max(255),
});

function connection(env: Env, workspace: string) {
  try {
    const entries = JSON.parse(env.TEAM_OIDC_CONNECTIONS ?? '{}') as Record<string, unknown>;
    const config = configSchema.parse(entries[workspace]);
    const issuer = new URL(config.issuer);
    const authorization = new URL(config.authorization);
    const token = new URL(config.token);
    const jwks = new URL(config.jwks);
    const sameOrigin = [authorization, token, jwks].every((candidate) => candidate.origin === issuer.origin);
    if (config.provider === 'google' && config.issuer === 'https://accounts.google.com'
      && config.authorization === 'https://accounts.google.com/o/oauth2/v2/auth'
      && config.token === 'https://oauth2.googleapis.com/token'
      && config.jwks === 'https://www.googleapis.com/oauth2/v3/certs') return config;
    if (config.provider === 'okta' && sameOrigin) return config;
    if (config.provider === 'entra' && sameOrigin
      && config.issuer === `https://login.microsoftonline.com/${config.tenant}/v2.0`
      && z.uuid().safeParse(config.tenant).success) return config;
  } catch {
    // Invalid deployment config uses the same public error as an absent connection.
  }
  throw new ApiError(503, 'team_sso_unavailable');
}

const callback = (env: Env) => new URL('/v1/auth/team/callback', env.API_ORIGIN).href;

type Attempt = {
  id: string;
  workspace_id: string;
  challenge: string;
  provider_verifier: string;
  nonce: string;
  link_account_id: string | null;
  link_family_id: string | null;
  issuer: string;
  client_id: string;
  subject: string | null;
  expires_at: number;
  state: string;
};

teamOidc.post('/auth/team/attempts', async (ctx) => {
  await throttleIp(ctx, 'team-oidc-start', 40, 300);
  const input = await json(ctx, z.object({ workspace_id: idSchema, challenge: pkceChallenge, link: z.boolean() }).strict());
  const env = ctx.env;
  const config = connection(env, input.workspace_id);
  const account = input.link ? await requireSession(ctx) : null;
  const time = now();
  if (account) {
    if (account.authenticated_at < time - 300) throw new ApiError(401, 'reauth_required');
    await access(ctx, input.workspace_id, account);
  }
  const attempt = id();
  const state = randomSecret();
  const nonce = randomSecret();
  const verifier = randomSecret();
  const url = new URL(config.authorization);
  url.search = new URLSearchParams({
    client_id: config.client_id, response_type: 'code', redirect_uri: callback(env),
    state, nonce, scope: 'openid email', code_challenge: await sha256(verifier), code_challenge_method: 'S256',
  }).toString();
  if (config.provider === 'google') url.searchParams.set('hd', config.tenant);
  await env.DB.prepare(`
    INSERT INTO team_oidc_attempts (id, workspace_id, state_digest, challenge, provider_verifier, nonce,
      link_account_id, link_family_id, issuer, client_id, expires_at, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
  `).bind(attempt, input.workspace_id, await digest(env, 'team-oidc-state', state), input.challenge,
    verifier, nonce, account?.id ?? null, account?.family_id ?? null, config.issuer, config.client_id, time + 600).run();
  return ctx.json({ attempt_id: attempt, authorization_uri: url.href, expires_in: 600 }, 201);
});

teamOidc.get('/auth/team/callback', async (ctx) => {
  const env = ctx.env;
  const state = parse(pkceChallenge, ctx.req.query('state'));
  const code = parse(z.string().min(1).max(4096).optional(), ctx.req.query('code'));
  const attempt = await env.DB.prepare(`
    UPDATE team_oidc_attempts SET state = 'processing' WHERE state_digest = ?
    AND state = 'pending' AND expires_at > ? RETURNING *
  `).bind(await digest(env, 'team-oidc-state', state), now()).first<Attempt>();
  if (!attempt) throw new ApiError(400, 'invalid_oauth_state');
  let status = code ? 'failed' : 'cancelled';
  let subject: string | null = null;
  if (code) {
    try {
      const config = connection(env, attempt.workspace_id);
      if (config.issuer !== attempt.issuer || config.client_id !== attempt.client_id) throw new Error();
      const headers = { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' } as Record<string, string>;
      const body = new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: callback(env), code_verifier: attempt.provider_verifier,
      });
      if (config.provider === 'okta') {
        const encode = (value: string) => new URLSearchParams([['', value]]).toString().slice(1);
        headers.Authorization = 'Basic ' + btoa(encode(config.client_id) + ':' + encode(config.client_secret));
      } else {
        body.set('client_id', config.client_id);
        body.set('client_secret', config.client_secret);
      }
      const tokens = await upstream(config.token, { method: 'POST', headers, body });
      const { id_token } = z.object({ id_token: z.string().min(1).max(16384) }).parse(tokens);
      const { payload } = await jwtVerify(id_token, createRemoteJWKSet(new URL(config.jwks)), {
        issuer: config.issuer, audience: config.client_id, algorithms: ['RS256'],
        requiredClaims: ['sub', 'exp', 'iat', 'nonce'], maxTokenAge: '10m',
      });
      if (payload.nonce !== attempt.nonce || !payload.sub || payload.sub.length > 255) throw new Error();
      const multipleAudiences = Array.isArray(payload.aud) && payload.aud.length > 1;
      if ((multipleAudiences || payload.azp !== undefined) && payload.azp !== config.client_id) throw new Error();
      if (config.provider === 'google' && (payload.hd !== config.tenant || payload.email_verified !== true)) throw new Error();
      if (config.provider === 'entra' && payload.tid !== config.tenant) throw new Error();
      subject = payload.sub;
      status = 'ready';
    } catch {
      // The callback page is generic and provider responses stay out of logs.
    }
  }
  await env.DB.prepare(`
    UPDATE team_oidc_attempts SET state = ?, subject = ?, provider_verifier = '', nonce = '' WHERE id = ?
  `).bind(status, subject, attempt.id).run();
  ctx.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  const copy = localMessages(ctx.req.header('Accept-Language'));
  return ctx.html(`<!DOCTYPE html><html lang="${copy.locale}"><meta charset="utf-8"><title>${copy.title}</title><p>${copy.finished}</p></html>`);
});

teamOidc.post('/auth/team/exchange', async (ctx) => {
  await throttleIp(ctx, 'team-oidc-exchange', 240, 300);
  const { attempt_id, verifier } = await json(ctx, z.object({ attempt_id: idSchema, verifier: pkceChallenge }).strict());
  const env = ctx.env;
  const db = env.DB;
  const attempt = await db.prepare('SELECT * FROM team_oidc_attempts WHERE id = ?').bind(attempt_id).first<Attempt>();
  if (!attempt || attempt.challenge !== await sha256(verifier)) throw new ApiError(400, 'invalid_oauth_verifier');
  const time = now();
  if (attempt.expires_at <= time || attempt.state === 'used') throw new ApiError(410, 'oauth_attempt_expired');
  if (attempt.state === 'pending' || attempt.state === 'processing') return ctx.body(null, 202);
  if (attempt.state !== 'ready') throw new ApiError(410, attempt.state === 'cancelled' ? 'oauth_cancelled' : 'team_sso_failed');
  const config = connection(env, attempt.workspace_id);
  if (config.issuer !== attempt.issuer || config.client_id !== attempt.client_id) throw new ApiError(410, 'team_sso_failed');
  const claim = id();
  const consume = db.prepare(`
    UPDATE team_oidc_attempts SET state = 'used', claim = ? WHERE id = ? AND state = 'ready' AND expires_at > ?
  `).bind(claim, attempt.id, time);
  if (attempt.link_account_id) {
    const account = await requireSession(ctx);
    if (account.family_id !== attempt.link_family_id) throw new ApiError(403, 'team_forbidden');
    const [claimed, linked] = await db.batch([
      consume,
      db.prepare(`
        INSERT INTO team_oidc_identities SELECT workspace_id, issuer, subject, link_account_id
        FROM team_oidc_attempts WHERE claim = ? AND link_account_id IN (${activeAccount})
        AND EXISTS (SELECT 1 FROM session_families WHERE id = ? AND revoked_at IS NULL AND hard_expiry > ?)
        AND NOT EXISTS (
          SELECT 1 FROM team_oidc_identities i WHERE i.workspace_id = team_oidc_attempts.workspace_id
          AND i.issuer = team_oidc_attempts.issuer AND i.account_id = link_account_id AND i.subject <> team_oidc_attempts.subject
        )
        ON CONFLICT(workspace_id, issuer, subject) DO UPDATE SET account_id = excluded.account_id
        WHERE team_oidc_identities.account_id = excluded.account_id
      `).bind(claim, attempt.workspace_id, time, account.family_id, time),
      audit(ctx, 'sso_linked', attempt.workspace_id, account.id, null, 'changes() = 1'),
    ]);
    if (!claimed.meta.changes || !linked.meta.changes) throw new ApiError(409, 'identity_link_required');
    return ctx.body(null, 204);
  }
  const session = await newSession(env, `
    SELECT i.account_id FROM team_oidc_attempts a JOIN team_oidc_identities i
      ON i.workspace_id = a.workspace_id AND i.issuer = a.issuer AND i.subject = a.subject
    WHERE a.claim = ? AND i.account_id IN (SELECT account_id FROM team_access WHERE workspace_id = ? AND seat <= seats AND paid_through > unixepoch())
  `, claim, attempt.workspace_id);
  const [claimed, family] = await db.batch([consume, ...session.statements]);
  if (!claimed.meta.changes || !family.meta.changes) throw new ApiError(409, 'identity_link_required');
  return ctx.json(session.response);
});
