import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import {
  ApiError, decoder, decryptAddress, digest, emailSchema, encryptAddress, id, idSchema, json, now,
  parse, randomSecret, readBody, sha256, throttleIp, upstream, type Ctx, type Env,
} from './common';
import { localMessages } from './messages';
import { newSession, requireSession } from './session';

const providerSchema = z.enum(['apple', 'google', 'github']);
type Provider = z.infer<typeof providerSchema>;

interface OAuthProvider {
  authorization: string;
  token: string;
  issuer: string;
  clientId?: string;
  scope: string;
  clientSecret: () => Promise<string | undefined>;
}

const appleKeys = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

function providerConfig(env: Env, provider: Provider): OAuthProvider {
  switch (provider) {
    case 'apple':
      return {
        authorization: 'https://appleid.apple.com/auth/authorize', token: 'https://appleid.apple.com/auth/token',
        issuer: 'https://appleid.apple.com', clientId: env.APPLE_CLIENT_ID, scope: 'email',
        clientSecret: async () => {
          if (!env.APPLE_PRIVATE_KEY || !env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_CLIENT_ID) return;
          const key = await importPKCS8(env.APPLE_PRIVATE_KEY, 'ES256');
          return new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: env.APPLE_KEY_ID })
            .setIssuer(env.APPLE_TEAM_ID).setSubject(env.APPLE_CLIENT_ID).setAudience('https://appleid.apple.com')
            .setIssuedAt().setExpirationTime('5m').sign(key);
        },
      };
    case 'google':
      return {
        authorization: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
        issuer: 'https://accounts.google.com', clientId: env.GOOGLE_CLIENT_ID, scope: 'openid email',
        clientSecret: async () => env.GOOGLE_CLIENT_SECRET,
      };
    case 'github':
      return {
        authorization: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token',
        issuer: 'https://github.com', clientId: env.GITHUB_CLIENT_ID, scope: 'user:email',
        clientSecret: async () => env.GITHUB_CLIENT_SECRET,
      };
  }
}

const redirect = (env: Env, provider: Provider) => new URL('/v1/auth/oauth/callback/' + provider, env.API_ORIGIN).href;

type Attempt = {
  id: string;
  provider: Provider;
  challenge: string;
  nonce: string;
  provider_verifier: string;
  expires_at: number;
  state: string;
  error_code: string | null;
  link_account_id: string | null;
  link_family_id: string | null;
  verified_issuer: string | null;
  verified_subject: string | null;
  encrypted_email: string | null;
};

export async function startOAuth(ctx: Ctx) {
  const input = await json(ctx, z.object({
    provider: providerSchema, challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/), link: z.boolean().default(false),
  }).strict());
  await throttleIp(ctx, 'oauth-start', 40, 300);
  const env = ctx.env;
  const config = providerConfig(env, input.provider);
  if (!config.clientId) throw new ApiError(503, 'provider_unavailable');
  const account = input.link ? await requireSession(ctx) : null;
  if (account && account.authenticated_at < now() - 300) throw new ApiError(401, 'reauth_required');
  const attempt = id();
  const state = randomSecret();
  const nonce = randomSecret();
  const verifier = randomSecret();
  const expires = now() + 600;

  const url = new URL(config.authorization);
  const params = new URLSearchParams({
    client_id: config.clientId, response_type: 'code', redirect_uri: redirect(env, input.provider),
    state, scope: config.scope,
  });
  if (input.provider === 'apple') params.set('response_mode', 'form_post');
  else {
    params.set('code_challenge', await sha256(verifier));
    params.set('code_challenge_method', 'S256');
  }
  if (input.provider !== 'github') params.set('nonce', nonce);
  url.search = params.toString();

  await env.DB.prepare(`
    INSERT INTO oauth_attempts (id, provider, state_digest, challenge, provider_verifier,
      nonce, link_account_id, link_family_id, expires_at, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
  `).bind(attempt, input.provider, await digest(env, 'oauth-state', state), input.challenge,
    verifier, nonce, account?.id ?? null, account?.family_id ?? null, expires).run();
  return ctx.json({ attempt_id: attempt, authorization_uri: url.href, expires_in: 600 }, 201);
}

async function verifiedIdentity(env: Env, attempt: Attempt, code: string) {
  const provider = attempt.provider;
  const config = providerConfig(env, provider);
  const secret = await config.clientSecret();
  if (!secret || !config.clientId) throw new ApiError(503, 'provider_unavailable');
  const body = new URLSearchParams({
    client_id: config.clientId, client_secret: secret, grant_type: 'authorization_code', code,
    redirect_uri: redirect(env, provider),
  });
  if (provider !== 'apple') body.set('code_verifier', attempt.provider_verifier);
  const tokens = await upstream(config.token, {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body,
  });
  if (provider === 'github') {
    const { access_token } = z.object({ access_token: z.string().min(1) }).parse(tokens);
    const headers = { Authorization: 'Bearer ' + access_token, Accept: 'application/vnd.github+json', 'User-Agent': 'Elti' };
    const user = z.object({ id: z.number().int().positive() }).parse(await upstream('https://api.github.com/user', { headers }));
    const emails = z.array(z.object({ email: z.string(), verified: z.boolean(), primary: z.boolean() }))
      .parse(await upstream('https://api.github.com/user/emails', { headers }));
    const selected = emails.find((email) => email.primary && email.verified);
    return { issuer: config.issuer, subject: String(user.id), email: emailSchema.safeParse(selected?.email).data };
  }
  const { id_token } = z.object({ id_token: z.string().min(1) }).parse(tokens);
  const { payload } = await jwtVerify(id_token, provider === 'apple' ? appleKeys : googleKeys, {
    issuer: config.issuer, audience: config.clientId, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
  });
  if (payload.nonce !== attempt.nonce || !payload.sub || payload.sub.length > 255) throw new ApiError(401, 'invalid_provider_identity');
  const verified = payload.email_verified === true || (provider === 'apple' && payload.email_verified === 'true');
  return { issuer: config.issuer, subject: payload.sub, email: verified ? emailSchema.safeParse(payload.email).data : undefined };
}

export async function oauthCallback(ctx: Ctx) {
  const provider = parse(providerSchema, ctx.req.param('provider'));
  const post = ctx.req.method === 'POST';
  if ((provider === 'apple') !== post) throw new ApiError(400, 'invalid_input');
  const params = post
    ? new URLSearchParams(decoder.decode(await readBody(ctx.req.raw, 65536)))
    : new URL(ctx.req.url).searchParams;
  const input = parse(z.object({
    state: z.string().regex(/^[A-Za-z0-9_-]{43}$/), code: z.string().min(1).max(4096).nullable(),
    error: z.string().min(1).max(256).nullable(),
  }).refine((data) => Boolean(data.code) !== Boolean(data.error)), {
    state: params.get('state'), code: params.get('code'), error: params.get('error'),
  });
  const env = ctx.env;
  const attempt = await env.DB.prepare(`
    UPDATE oauth_attempts SET state = 'processing' WHERE state_digest = ? AND provider = ?
      AND state = 'pending' AND expires_at > ? RETURNING *
  `).bind(await digest(env, 'oauth-state', input.state), provider, now()).first<Attempt>();
  if (!attempt) throw new ApiError(400, 'invalid_oauth_state');

  if (input.code) {
    try {
      const identity = await verifiedIdentity(env, attempt, input.code);
      const email = identity.email ? await encryptAddress(env, attempt.id, identity.email) : null;
      await env.DB.prepare(`
        UPDATE oauth_attempts SET state = 'ready', verified_issuer = ?, verified_subject = ?,
          encrypted_email = ?, provider_verifier = '', nonce = '' WHERE id = ?
      `).bind(identity.issuer, identity.subject, email, attempt.id).run();
    } catch {
      await endAttempt(env, attempt.id, 'failed', 'oauth_provider_error');
    }
  } else {
    await endAttempt(env, attempt.id, 'cancelled', 'oauth_cancelled');
  }

  ctx.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  const copy = localMessages(ctx.req.header('Accept-Language'));
  return ctx.html(`<!DOCTYPE html><html lang="${copy.locale}"><meta charset="utf-8"><title>${copy.title}</title><p>${copy.finished}</p></html>`);
}

async function endAttempt(env: Env, attempt: string, state: string, code: string) {
  await env.DB.prepare(`
    UPDATE oauth_attempts SET state = ?, error_code = ?, provider_verifier = '', nonce = '' WHERE id = ?
  `).bind(state, code, attempt).run();
}

export async function exchangeOAuth(ctx: Ctx) {
  const input = await json(ctx, z.object({
    attempt_id: idSchema, verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  }).strict());
  await throttleIp(ctx, 'oauth-exchange', 240, 300);
  const env = ctx.env;
  const attempt = await env.DB.prepare('SELECT * FROM oauth_attempts WHERE id = ?').bind(input.attempt_id).first<Attempt>();
  if (!attempt || attempt.challenge !== await sha256(input.verifier)) throw new ApiError(401, 'invalid_oauth_verifier');
  const time = now();
  if (attempt.expires_at <= time || attempt.state === 'used') throw new ApiError(410, 'oauth_attempt_expired');
  if (attempt.state === 'pending' || attempt.state === 'processing') {
    ctx.header('Retry-After', '3');
    return ctx.body(null, 202);
  }
  if (attempt.state !== 'ready') throw new ApiError(410, attempt.error_code ?? 'oauth_attempt_expired');
  const email = attempt.encrypted_email ? await decryptAddress(env, attempt.id, attempt.encrypted_email) : null;
  const claim = id();
  const candidate = id();
  const session = await newSession(env, 'SELECT result_account_id FROM oauth_attempts WHERE claim = ?', claim);
  const [claimed, , , , family] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE oauth_attempts SET state = 'used', claim = ?, encrypted_email = NULL
      WHERE id = ? AND state = 'ready' AND expires_at > ?
    `).bind(claim, attempt.id, time),
    env.DB.prepare(`
      INSERT INTO accounts (id, email, scope_id, verified_at)
      SELECT ?, ?, ?, ? FROM oauth_attempts o
      WHERE o.id = ? AND o.claim = ? AND o.link_account_id IS NULL AND ? IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM identities i WHERE i.provider = o.provider AND i.issuer = o.verified_issuer AND i.subject = o.verified_subject)
      ON CONFLICT(email) DO NOTHING
    `).bind(candidate, email, id(), time, attempt.id, claim, email),
    env.DB.prepare(`
      INSERT INTO identities (provider, issuer, subject, account_id)
      SELECT o.provider, o.verified_issuer, o.verified_subject, COALESCE(o.link_account_id, ?)
      FROM oauth_attempts o JOIN accounts a ON a.id = COALESCE(o.link_account_id, ?)
      WHERE o.id = ? AND o.claim = ? AND a.state = 'active'
        AND (o.link_account_id IS NULL OR EXISTS (
          SELECT 1 FROM session_families f WHERE f.id = o.link_family_id AND f.revoked_at IS NULL AND f.hard_expiry > ?
        ))
      ON CONFLICT(provider, issuer, subject) DO NOTHING
    `).bind(candidate, candidate, attempt.id, claim, time),
    env.DB.prepare(`
      UPDATE oauth_attempts AS o SET result_account_id = (
        SELECT i.account_id FROM identities i WHERE i.provider = o.provider AND i.issuer = o.verified_issuer
          AND i.subject = o.verified_subject AND (o.link_account_id IS NULL OR (
            i.account_id = o.link_account_id AND EXISTS (
              SELECT 1 FROM session_families f WHERE f.id = o.link_family_id AND f.revoked_at IS NULL AND f.hard_expiry > ?
            )
          ))
      ) WHERE id = ? AND claim = ?
    `).bind(time, attempt.id, claim),
    ...session.statements,
    env.DB.prepare('UPDATE oauth_attempts SET claim = NULL, verified_issuer = NULL, verified_subject = NULL WHERE id = ? AND claim = ?').bind(attempt.id, claim),
  ]);
  if (claimed.meta.changes !== 1) throw new ApiError(410, 'oauth_attempt_expired');
  if (family.meta.changes !== 1) throw new ApiError(409, !email && !attempt.link_account_id ? 'email_verification_required' : 'identity_link_required');
  return ctx.json(session.response);
}
