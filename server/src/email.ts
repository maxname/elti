import { z } from 'zod';
import {
  ApiError, decryptAddress, digest, emailSchema, encryptAddress, id, idSchema, json, now, throttle, throttleIp,
  type Ctx, type Env,
} from './common';
import { localMessages } from './messages';
import { newSession } from './session';

function generateCode() {
  const limit = 4_200_000_000;
  const random = new Uint32Array(1);
  do {
    crypto.getRandomValues(random);
  } while (random[0] >= limit);
  return String(random[0] % 100_000_000).padStart(8, '0');
}

async function deliver(env: Env, email: string, code: string, language: string | undefined) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new ApiError(503, 'mail_unavailable');
  const copy = localMessages(language);
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [email], subject: copy.subject, text: copy.email(code) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Rejected');
  } catch {
    throw new ApiError(503, 'mail_unavailable');
  }
}

export async function startEmail(ctx: Ctx) {
  const input = await json(ctx, z.object({ email: emailSchema, replaces_challenge_id: idSchema.optional() }).strict());
  const env = ctx.env;
  await throttleIp(ctx, 'email-send', 20, 3600);
  const address = await digest(env, 'address', input.email);
  await throttle(env.DB, 'email-hour:' + address, 5, 3600);
  const time = now();
  const cooldown = await env.DB.prepare(`
    INSERT INTO throttle VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET reset_at = excluded.reset_at WHERE reset_at <= ?
    RETURNING key
  `).bind('email-cooldown:' + address, time + 60, time).first();
  if (!cooldown) throw new ApiError(429, 'rate_limited', 60);

  const challenge = id();
  const code = generateCode();
  const expected = await digest(env, 'email-code', challenge + ':' + address + ':' + code);
  const sealed = await encryptAddress(env, challenge, input.email);
  await env.DB.prepare(`
    INSERT INTO email_challenges (id, address_digest, encrypted_address, code_digest, expires_at, state)
    VALUES (?, ?, ?, ?, ?, 'sending')
  `).bind(challenge, address, sealed, expected, time + 600).run();

  try {
    await deliver(env, input.email, code, ctx.req.header('Accept-Language'));
  } catch (error) {
    await env.DB.prepare("DELETE FROM email_challenges WHERE id = ? AND state = 'sending'").bind(challenge).run();
    throw error;
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE email_challenges SET state = 'invalid' WHERE address_digest = ? AND state = 'active'").bind(address),
    env.DB.prepare("UPDATE email_challenges SET state = 'active' WHERE id = ? AND state = 'sending'").bind(challenge),
  ]);
  return ctx.json({ challenge_id: challenge, expires_in: 600, resend_after: 60 }, 202);
}

export async function verifyEmail(ctx: Ctx) {
  const input = await json(ctx, z.object({ challenge_id: idSchema, code: z.string().regex(/^[0-9]{8}$/) }).strict());
  const env = ctx.env;
  await throttleIp(ctx, 'email-verify', 60, 300);
  const challenge = await env.DB.prepare(`
    SELECT address_digest, encrypted_address, expires_at, attempts, state
    FROM email_challenges WHERE id = ?
  `).bind(input.challenge_id).first<{ address_digest: string; encrypted_address: string; expires_at: number; attempts: number; state: string }>();
  if (!challenge || challenge.state !== 'active') throw new ApiError(401, 'invalid_code');
  if (challenge.expires_at <= now()) throw new ApiError(401, 'expired_challenge');
  if (challenge.attempts >= 5) throw new ApiError(429, 'rate_limited', Math.max(1, challenge.expires_at - now()));
  const supplied = await digest(env, 'email-code', input.challenge_id + ':' + challenge.address_digest + ':' + input.code);
  const email = await decryptAddress(env, input.challenge_id, challenge.encrypted_address);
  const claim = id();
  const time = now();
  const session = await newSession(env, `
    SELECT a.id FROM accounts a JOIN email_challenges c ON c.claim = ? AND a.email = ?
  `, claim, email);
  const [, , family] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE email_challenges SET attempts = attempts + 1,
        state = CASE WHEN code_digest = ? THEN 'used' ELSE state END,
        claim = CASE WHEN code_digest = ? THEN ? END
      WHERE id = ? AND state = 'active' AND expires_at > ? AND attempts < 5
      RETURNING claim
    `).bind(supplied, supplied, claim, input.challenge_id, time),
    env.DB.prepare(`
      INSERT INTO accounts (id, email, scope_id, verified_at)
      SELECT ?, ?, ?, ? FROM email_challenges WHERE id = ? AND claim = ?
      ON CONFLICT(email) DO UPDATE SET verified_at = excluded.verified_at
    `).bind(id(), email, id(), time, input.challenge_id, claim),
    ...session.statements,
    env.DB.prepare("UPDATE email_challenges SET encrypted_address = '', code_digest = '', claim = NULL WHERE id = ? AND claim = ?").bind(input.challenge_id, claim),
  ]);
  if (family.meta.changes !== 1) throw new ApiError(401, 'invalid_code');
  return ctx.json(session.response);
}
