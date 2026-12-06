import type { Context } from 'hono';
import { z } from 'zod';

export interface Env {
  DB: D1Database;
  TEAM_SNAPSHOTS?: R2Bucket;
  TEAM_OIDC_CONNECTIONS?: string;
  LAVA_OFFER_TEAM_5?: string;
  LAVA_OFFER_TEAM_10?: string;
  LAVA_OFFER_TEAM_25?: string;
  LAVA_OFFER_TEAM_50?: string;
  API_ORIGIN: string;
  WEB_ORIGIN: string;
  AUTH_SECRET: string;
  MAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USERNAME?: string;
  SMTP_PASSWORD?: string;
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  BILLING_PROVIDER?: string;
  LAVA_CHECKOUT_ENABLED?: string;
  LAVA_API_KEY?: string;
  LAVA_WEBHOOK_SECRET?: string;
  LAVA_PRODUCT_PRO?: string;
  LAVA_OFFER_PRO_MONTHLY?: string;
  LAVA_OFFER_PRO_ANNUAL?: string;
  LAVA_CURRENCY?: string;
  PADDLE_API_KEY?: string;
  PADDLE_WEBHOOK_SECRET?: string;
  PADDLE_PRICE_PRO_MONTHLY?: string;
  PADDLE_PRICE_PRO_ANNUAL?: string;
  PADDLE_PRO_CHECKOUT_ENABLED?: string;
  AI_PROXY_ENABLED?: string;
  AI_ANTHROPIC_KEY?: string;
  ENTITLEMENT_PRIVATE_KEY?: string;
  ENTITLEMENT_AUDIENCE: string;
  ENTITLEMENT_KID: string;
}

export type App = { Bindings: Env; Variables: { requestId: string } };
export type Ctx = Context<App>;
export const now = () => Math.floor(Date.now() / 1000);
export const day = 86400;
export const id = () => crypto.randomUUID();
export const encoder = new TextEncoder();
export const decoder = new TextDecoder();
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
export const secretSchema = z.string().min(32).max(512);

export class ApiError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 502 | 503, public code: string, public retry?: number) {
    super(code);
  }
}

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
export function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), (char) => char.charCodeAt(0));
}
export const randomSecret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export async function sha256(value: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

export async function macKey(secret: string | undefined) {
  if (!secret) throw new ApiError(503, 'server_unavailable');
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function digest(env: Env, purpose: string, value: string) {
  const key = await macKey(env.AUTH_SECRET);
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(purpose + '\0' + value))));
}

async function addressKey(env: Env) {
  const key = await digest(env, 'challenge-address-encryption', 'v1');
  return crypto.subtle.importKey('raw', fromBase64url(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptAddress(env: Env, challengeId: string, email: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const options = { name: 'AES-GCM', iv, additionalData: encoder.encode(challengeId) };
  const sealed = await crypto.subtle.encrypt(options, await addressKey(env), encoder.encode(email));
  return base64url(iv) + '.' + base64url(new Uint8Array(sealed));
}

export async function decryptAddress(env: Env, challengeId: string, value: string) {
  const [iv, sealed] = value.split('.');
  const options = { name: 'AES-GCM', iv: fromBase64url(iv), additionalData: encoder.encode(challengeId) };
  return decoder.decode(await crypto.subtle.decrypt(options, await addressKey(env), fromBase64url(sealed)));
}

export const emailSchema = z.string().trim().max(254).pipe(z.email()).transform((address) => {
  const at = address.lastIndexOf('@');
  return address.slice(0, at + 1) + address.slice(at + 1).toLowerCase();
});

export async function readBody(request: Request, limit: number) {
  const length = request.headers.get('Content-Length');
  if (length !== null && Number(length) > limit) throw new ApiError(413, 'body_too_large');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  if (reader) {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ApiError(413, 'body_too_large');
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError(400, 'invalid_input');
  return result.data;
}

export function decodeJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new ApiError(400, 'invalid_input');
  }
}

export async function json<T>(ctx: Ctx, schema: z.ZodType<T>) {
  return parse(schema, decodeJson(await readBody(ctx.req.raw, 65536)));
}

export async function throttle(db: D1Database, key: string, limit: number, seconds: number) {
  const time = now();
  const reset = (Math.floor(time / seconds) + 1) * seconds;
  const row = await db.prepare(`
    INSERT INTO throttle VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END, reset_at = excluded.reset_at
    WHERE reset_at <= ? OR count < ?
    RETURNING count
  `).bind(key, reset, time, time, limit).first();
  if (!row) throw new ApiError(429, 'rate_limited', reset - time);
}

export async function throttleIp(ctx: Ctx, operation: string, limit: number, seconds: number) {
  const ip = ctx.req.header('CF-Connecting-IP') || 'local';
  await throttle(ctx.env.DB, operation + ':' + await digest(ctx.env, 'ip', ip), limit, seconds);
}

export async function upstream(url: string | URL, init: RequestInit = {}) {
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new ApiError(502, 'upstream_unavailable');
    return await response.json() as unknown;
  } catch {
    throw new ApiError(502, 'upstream_unavailable');
  }
}
