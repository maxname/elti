import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportJWK, exportPKCS8, generateKeyPair, SignJWT } from 'jose';
import worker from '../src/index';
import { base64url, encoder, fromBase64url, now, sha256, type Env } from '../src/common';
import {
  asDate as lavaDate, initialId as lavaInitial, lavaEvent, lavaFixture, paymentUrl as lavaLink, portalUrl as lavaPortal,
  renewalId as lavaRenewal, webhookHeaders, type LavaFixture,
} from './lava-fixture';
import { scheduledWork } from '../src/reconcile';

const vendorId = (prefix: string, marker: string) => prefix + '_' + marker.padStart(26, '0');
const price = vendorId('pri', '1');
const annual = vendorId('pri', '2');
const customer = vendorId('ctm', '1');
const transactionId = vendorId('txn', '1');
const subscriptionId = vendorId('sub', '1');
const checkoutLink = 'https://staging.elti.sh/pricing/?_ptxn=' + transactionId;
const asDate = (time = now()) => new Date(time * 1000).toISOString();
const authHeader = (token: string) => ({ Authorization: 'Bearer ' + token });
const json = (body: unknown, status = 200) => Response.json(body, { status });

let mf: Miniflare;
let env: Env;
let transaction: Record<string, unknown> | undefined;
let subscription: Record<string, unknown> | undefined;
let renewal: Record<string, unknown> | undefined;
let adjustments: Record<string, unknown>[];
let vendorCustomer: Record<string, unknown> | undefined;
let lava: LavaFixture | undefined;
let code: string;
let mailFailure: boolean;
let failPurchaseResponse: boolean;
let providerEmail: string;
let providerToken: string;
let providerJwk: Record<string, unknown> | null;
let started: number;
let txCreates: number;
let aiProvider: ((body: unknown, signal: AbortSignal) => Response) | undefined;

beforeEach(async () => {
  started = now();
  mf = new Miniflare({
    modules: true, script: 'export default { fetch() { return new Response("OK") } }',
    d1Databases: ['DB'],
  });
  const db = await mf.getD1Database('DB');
  for (const migration of ['0001_paid_accounts.sql', '0002_ai_usage.sql', '0003_payment_providers.sql']) {
    const sql = await readFile(new URL('../migrations/' + migration, import.meta.url), 'utf8');
    await db.batch(sql.split(';').map((statement) => statement.trim()).filter(Boolean).map((statement) => db.prepare(statement)));
  }
  env = {
    DB: db as unknown as Env['DB'],
    API_ORIGIN: 'https://api-staging.elti.sh',
    WEB_ORIGIN: 'https://staging.elti.sh',
    AUTH_SECRET: 'test-secret',
    BILLING_PROVIDER: 'paddle',
    PADDLE_API_KEY: 'test-paddle',
    PADDLE_WEBHOOK_SECRET: 'test-webhook',
    PADDLE_PRO_CHECKOUT_ENABLED: 'true',
    PADDLE_PRICE_PRO_MONTHLY: price,
    PADDLE_PRICE_PRO_ANNUAL: annual,
    RESEND_API_KEY: 'test-mail',
    MAIL_FROM: 'login@example.test',
    GITHUB_CLIENT_ID: 'github-test',
    GITHUB_CLIENT_SECRET: 'github-secret',
    GOOGLE_CLIENT_ID: 'google-test',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    ENTITLEMENT_AUDIENCE: 'elti-sandbox',
    ENTITLEMENT_KID: 'sandbox-test',
  };
  transaction = subscription = renewal = vendorCustomer = undefined;
  adjustments = [];
  lava = undefined;
  txCreates = 0;
  aiProvider = undefined;
  code = '';
  mailFailure = failPurchaseResponse = false;
  providerEmail = 'provider@example.test';
  providerToken = '';
  providerJwk = null;
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (url.hostname === 'gate.lava.top' && lava) return lava.fetch(url, init);
    if (url.hostname === 'api.anthropic.com' && aiProvider) return aiProvider(body, init!.signal!);
    if (url.hostname === 'api.resend.com') {
      code = body.text.match(/[0-9]{8}/)[0];
      return json({}, mailFailure ? 503 : 200);
    }
    if (url.hostname === 'github.com') return json({ access_token: 'provider-access-token' });
    if (url.hostname === 'api.github.com') {
      return json(url.pathname === '/user' ? { id: 1234 } : [{ email: providerEmail, primary: true, verified: true }]);
    }
    if (url.hostname === 'oauth2.googleapis.com' || url.pathname === '/auth/token') return json({ id_token: providerToken });
    if (['www.googleapis.com', 'appleid.apple.com'].includes(url.hostname) && providerJwk) return json({ keys: [providerJwk] });

    const list = (data: unknown[]) => json({ data, meta: { pagination: { has_more: false, next: null } } });
    if (url.hostname !== 'sandbox-api.paddle.com') throw new Error('Unmocked upstream');
    if (url.pathname === '/customers' && init?.method === 'POST') {
      vendorCustomer = { id: customer, custom_data: body.custom_data };
      return json({ data: vendorCustomer }, 201);
    }
    if (url.pathname === '/customers') return list(vendorCustomer ? [vendorCustomer] : []);
    if (url.pathname === '/transactions' && init?.method === 'POST') {
      txCreates++;
      transaction = {
        id: transactionId, customer_id: customer, subscription_id: null, status: 'draft', origin: 'api',
        updated_at: asDate(), items: [{ price: { id: price }, quantity: 1 }],
        checkout: { url: checkoutLink }, custom_data: body.custom_data,
      };
      return json({ data: transaction }, failPurchaseResponse ? 503 : 201);
    }
    if (url.pathname === '/transactions') return list([transaction, renewal].filter(Boolean));
    if (url.pathname === '/subscriptions') return list(subscription ? [subscription] : []);
    if (url.pathname === '/adjustments') return list(adjustments);
    if (url.pathname === '/customers/' + customer + '/portal-sessions') {
      return json({ data: { urls: { general: { overview: 'https://sandbox-customer-portal.paddle.com/session' } } } }, 201);
    }
    throw new Error('Unmocked route ' + url.pathname);
  }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await mf.dispose();
});

function request(path: string, input?: unknown, headers: HeadersInit = {}, method = input === undefined ? 'GET' : 'POST') {
  return worker.fetch(new Request(env.API_ORIGIN + '/v1' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: input === undefined ? undefined : JSON.stringify(input),
  }) as unknown as Parameters<typeof worker.fetch>[0], env);
}

async function start(email: string, replaces_challenge_id?: string) {
  return request('/auth/email/challenges', { email, replaces_challenge_id });
}

function verify(challenge_id: string, guess = code) {
  return request('/auth/email/verify', { challenge_id, code: guess });
}

async function login(email = 'buyer@example.test') {
  const response = await start(email);
  expect(response.status).toBe(202);
  const started = await response.json() as { challenge_id: string };
  const credentials = await verify(started.challenge_id);
  expect(credentials.status).toBe(200);
  return credentials.json() as Promise<{ access_token: string; refresh_token: string }>;
}

async function beginOAuth(provider = 'github', link?: string) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const response = await request('/auth/oauth/attempts', { provider, challenge: await sha256(verifier), link: !!link }, link ? authHeader(link) : {});
  expect(response.status).toBe(201);
  const data = await response.json() as { attempt_id: string; authorization_uri: string };
  const url = new URL(data.authorization_uri);
  return { verifier, url, attempt_id: data.attempt_id, state: url.searchParams.get('state') };
}

function buy(token: string, key = 'checkout-idempotency-key1', plan = 'pro_monthly') {
  const input = plan === 'team_monthly'
    ? { price: plan, workspace_id: 'workspace-for-team-1', quantity: 3 } : { price: plan };
  return request('/billing/checkout', input, { ...authHeader(token), 'Idempotency-Key': key });
}

function activatePurchase() {
  transaction = {
    ...transaction, status: 'completed', subscription_id: subscriptionId, billed_at: asDate(started),
  };
  subscription = {
    id: subscriptionId, customer_id: customer, status: 'active', updated_at: asDate(started),
    first_billed_at: asDate(started), current_billing_period: { starts_at: asDate(started), ends_at: asDate(started + 3600) },
    items: [{ price: { id: price }, quantity: 1 }],
  };
}

async function signWebhook(seq: number, event_type: string, data: unknown, offset = 0, occurred = now()) {
  const message = JSON.stringify({ event_id: vendorId('evt', String(seq)), event_type, occurred_at: asDate(occurred), data });
  const ts = now() + offset;
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.PADDLE_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const result = await crypto.subtle.sign('HMAC', key, encoder.encode(ts + ':' + message));
  const signature = Array.from(new Uint8Array(result), (value) => value.toString(16).padStart(2, '0')).join('');
  return {
    message,
    send(body = message, header = 'ts=' + ts + ';h1=' + signature) {
      return worker.fetch(new Request(env.API_ORIGIN + '/v1/webhooks/paddle', {
        method: 'POST', headers: { 'Paddle-Signature': header, 'Content-Type': 'application/json' }, body,
      }) as unknown as Parameters<typeof worker.fetch>[0], env);
    },
  };
}

async function billingStatus(token: string) {
  const response = await request('/account', undefined, authHeader(token));
  return (await response.json() as { billing_status: string }).billing_status;
}

describe('authentication against Miniflare D1', () => {
  it('rejects invalid and oversized requests, limits sends and keeps failed resends from invalidating the old code', async () => {
    expect((await start('not-an-email')).status).toBe(400);
    expect((await start('x'.repeat(70000))).status).toBe(413);
    const first = await start('someone@example.test');
    const { challenge_id } = await first.json() as { challenge_id: string };
    const previous = code;
    expect((await start('someone@example.test')).status).toBe(429);
    await env.DB.prepare("UPDATE throttle SET reset_at = 0 WHERE key LIKE 'email-cooldown:%'").run();
    mailFailure = true;
    expect((await start('someone@example.test', challenge_id)).status).toBe(503);
    expect((await verify(challenge_id, previous)).status).toBe(200);
    expect((await verify(challenge_id, previous)).status).toBe(401);
  });

  it('expires codes, counts wrong guesses and consumes a successful challenge only once', async () => {
    const first = await start('first@example.test');
    const { challenge_id: firstId } = await first.json() as { challenge_id: string };
    await env.DB.prepare('UPDATE email_challenges SET expires_at = 0 WHERE id = ?').bind(firstId).run();
    expect((await verify(firstId)).status).toBe(401);
    const second = await start('second@example.test');
    const { challenge_id } = await second.json() as { challenge_id: string };
    const wrong = code === '00000000' ? '11111111' : '00000000';
    for (let attempt = 0; attempt < 5; attempt++) expect((await verify(challenge_id, wrong)).status).toBe(401);
    expect((await verify(challenge_id)).status).toBe(429);
    const third = await start('third@example.test');
    const { challenge_id: thirdId } = await third.json() as { challenge_id: string };
    const concurrent = await Promise.all([verify(thirdId), verify(thirdId)]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([200, 401]);
  });

  it('rotates refresh tokens and revokes a family on reuse or explicit sign-out', async () => {
    const first = await login();
    const response = await request('/auth/refresh', { refresh_token: first.refresh_token });
    expect(response.status).toBe(200);
    const next = await response.json() as typeof first;
    expect(next.refresh_token).not.toBe(first.refresh_token);
    expect((await request('/auth/refresh', { refresh_token: first.refresh_token })).status).toBe(401);
    expect((await request('/account', undefined, authHeader(next.access_token))).status).toBe(401);
    const second = await login('next@example.test');
    expect((await request('/auth/session', undefined, authHeader(second.access_token), 'DELETE')).status).toBe(204);
    expect((await request('/auth/refresh', { refresh_token: second.refresh_token })).status).toBe(401);
  });

  it('validates OAuth state, terminal cancellation and initiator verifier', async () => {
    const attempt = await beginOAuth();
    expect((await request('/auth/oauth/exchange', attemptInput(attempt))).status).toBe(202);
    expect((await request('/auth/oauth/exchange', { attempt_id: attempt.attempt_id, verifier: 'x'.repeat(43) })).status).toBe(401);
    expect((await request('/auth/oauth/callback/github?error=access_denied&state=' + 'x'.repeat(43))).status).toBe(400);
    expect((await request('/auth/oauth/callback/github?error=access_denied&state=' + attempt.state)).status).toBe(200);
    expect((await request('/auth/oauth/exchange', attemptInput(attempt))).status).toBe(410);
    expect((await request('/auth/oauth/callback/github?error=access_denied&state=' + attempt.state)).status).toBe(400);
  });

  it('requires explicit linking for GitHub when a verified email already has an account', async () => {
    const existing = await login(providerEmail);
    const anonymous = await beginOAuth();
    expect((await request('/auth/oauth/callback/github?code=example&state=' + anonymous.state)).status).toBe(200);
    expect((await request('/auth/oauth/exchange', attemptInput(anonymous))).status).toBe(409);
    const linked = await beginOAuth('github', existing.access_token);
    await request('/auth/oauth/callback/github?code=example&state=' + linked.state);
    expect((await request('/auth/oauth/exchange', attemptInput(linked))).status).toBe(200);
    expect((await request('/auth/oauth/exchange', attemptInput(linked))).status).toBe(410);
    const later = await beginOAuth();
    await request('/auth/oauth/callback/github?code=example&state=' + later.state);
    expect((await request('/auth/oauth/exchange', attemptInput(later))).status).toBe(200);
  });

  it('verifies a Google ID token audience, issuer and nonce before creating a session', async () => {
    const keys = await generateKeyPair('RS256', { extractable: true });
    providerJwk = { ...await exportJWK(keys.publicKey), kid: 'google-test' };
    const attempt = await beginOAuth('google');
    const sign = (nonce: string | null) => new SignJWT({ nonce, email: providerEmail, email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'google-test' }).setSubject('subject123')
      .setIssuer('https://accounts.google.com').setAudience('google-test')
      .setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
    providerToken = await sign('wrong-nonce');
    await request('/auth/oauth/callback/google?code=example&state=' + attempt.state);
    expect((await request('/auth/oauth/exchange', attemptInput(attempt))).status).toBe(410);

    const valid = await beginOAuth('google');
    providerToken = await sign(valid.url.searchParams.get('nonce'));
    await request('/auth/oauth/callback/google?code=example&state=' + valid.state);
    expect((await request('/auth/oauth/exchange', attemptInput(valid))).status).toBe(200);
  });
  it('handles the Apple form callback and verifies its private-relay address', async () => {
    const client = await generateKeyPair('ES256', { extractable: true });
    env.APPLE_PRIVATE_KEY = await exportPKCS8(client.privateKey);
    env.APPLE_TEAM_ID = 'APPLE-TEAM';
    env.APPLE_KEY_ID = 'APPLE-KEY';
    env.APPLE_CLIENT_ID = 'sh.elti.account';
    const keys = await generateKeyPair('RS256', { extractable: true });
    providerJwk = { ...await exportJWK(keys.publicKey), kid: 'apple-test' };
    const attempt = await beginOAuth('apple');
    expect(attempt.url.searchParams.get('response_mode')).toBe('form_post');
    providerToken = await new SignJWT({
      nonce: attempt.url.searchParams.get('nonce'), email: 'account@privaterelay.appleid.com', email_verified: 'true',
    }).setProtectedHeader({ alg: 'RS256', kid: 'apple-test' }).setSubject('apple-subject')
      .setIssuer('https://appleid.apple.com').setAudience(env.APPLE_CLIENT_ID)
      .setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
    const response = await worker.fetch(new Request(env.API_ORIGIN + '/v1/auth/oauth/callback/apple', {
      method: 'POST', body: new URLSearchParams({ state: attempt.state!, code: 'apple-code' }),
    }) as unknown as Parameters<typeof worker.fetch>[0], env);
    expect(response.status).toBe(200);
    const session = await request('/auth/oauth/exchange', attemptInput(attempt));
    expect(session.status).toBe(200);
    const { access_token } = await session.json() as { access_token: string };
    expect(await (await request('/account', undefined, authHeader(access_token))).json())
      .toMatchObject({ email: 'account@privaterelay.appleid.com' });
  });
});

function attemptInput(attempt: { attempt_id: string; verifier: string }) {
  return { attempt_id: attempt.attempt_id, verifier: attempt.verifier };
}

describe('sandbox billing', () => {
  it('gates both catalog exposure and Team, and resumes the same purchase without a duplicate transaction', async () => {
    const { access_token } = await login();
    env.PADDLE_PRO_CHECKOUT_ENABLED = 'false';
    expect((await buy(access_token)).status).toBe(403);
    env.PADDLE_PRO_CHECKOUT_ENABLED = 'true';
    expect((await buy(access_token, 'checkout-idempotency-key1', 'team_monthly')).status).toBe(403);
    const first = await buy(access_token);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ url: checkoutLink });
    expect((await buy(access_token)).status).toBe(200);
    expect((await buy(access_token, 'checkout-idempotency-key2')).status).toBe(200);
    expect((await buy(access_token, 'checkout-idempotency-key1', 'pro_annual')).status).toBe(409);
    expect(txCreates).toBe(1);
    expect(await billingStatus(access_token)).toBe('pending');
  });

  it('reconciles an interrupted purchase without creating a duplicate and allows a new purchase after cancellation', async () => {
    const { access_token } = await login();
    failPurchaseResponse = true;
    expect((await buy(access_token)).status).toBe(202);
    expect((await buy(access_token)).status).toBe(202);
    failPurchaseResponse = false;
    await scheduledWork(env);
    expect((await buy(access_token)).status).toBe(200);
    expect(txCreates).toBe(1);
    transaction = { ...transaction, status: 'canceled' };
    expect((await (await signWebhook(1, 'transaction.canceled', transaction)).send()).status).toBe(200);
    await scheduledWork(env);
    expect((await buy(access_token)).status).toBe(409);
    expect(await billingStatus(access_token)).toBe('free');
  });

  it('verifies exact bytes and freshness, deduplicates events, and requires authoritative payment and subscription', async () => {
    const { access_token } = await login();
    await buy(access_token);
    const draft = await signWebhook(2, 'transaction.completed', transaction);
    expect((await draft.send(draft.message + ' ')).status).toBe(401);
    expect((await (await signWebhook(3, 'transaction.completed', transaction, -30)).send()).status).toBe(401);
    expect((await (await signWebhook(4, 'transaction.completed', transaction, 30)).send()).status).toBe(401);
    expect((await draft.send()).status).toBe(200);
    expect((await draft.send()).status).toBe(200);
    await scheduledWork(env);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM webhook_inbox').first('count')).toBe(1);
    expect(await billingStatus(access_token)).toBe('pending');
    activatePurchase();
    expect((await (await signWebhook(5, 'subscription.updated', subscription)).send()).status).toBe(200);
    await scheduledWork(env);
    expect(await billingStatus(access_token)).toBe('active');
  });

  it('suspends for a full refund, ignores pending or partial refunds and cannot revive access from a late event', async () => {
    const { access_token } = await login();
    await buy(access_token);
    activatePurchase();
    await scheduledWork(env);
    expect(await billingStatus(access_token)).toBe('active');
    const refund = {
      id: vendorId('adj', '1'), action: 'refund', status: 'pending_approval', type: 'full',
      updated_at: asDate(), transaction_id: transactionId, subscription_id: subscriptionId, customer_id: customer,
    };
    adjustments = [refund];
    await (await signWebhook(6, 'adjustment.created', refund)).send();
    await scheduledWork(env);
    expect(await billingStatus(access_token)).toBe('active');

    adjustments = [{ ...refund, status: 'approved', type: 'partial' }];
    await (await signWebhook(7, 'adjustment.updated', adjustments[0])).send();
    await scheduledWork(env);
    expect(await billingStatus(access_token)).toBe('active');

    adjustments = [{ ...refund, status: 'approved' }];
    await (await signWebhook(8, 'adjustment.updated', adjustments[0])).send();
    await (await signWebhook(9, 'subscription.activated', subscription, 0, started - 100)).send();
    await scheduledWork(env);
    expect(await billingStatus(access_token)).toBe('suspended');
  });

  it('does not extend access for an unpaid renewal and recognizes a later completed renewal', async () => {
    const { access_token } = await login();
    await buy(access_token);
    activatePurchase();
    await scheduledWork(env);
    const period = { starts_at: asDate(started + 3600), ends_at: asDate(started + 7200) };
    subscription = { ...subscription, current_billing_period: period, status: 'past_due' };
    renewal = {
      ...transaction, id: vendorId('txn', '2'), billing_period: period, status: 'past_due', origin: 'subscription_recurring',
    };
    await (await signWebhook(10, 'subscription.past_due', subscription)).send();
    await scheduledWork(env);
    const through = () => env.DB.prepare('SELECT paid_through FROM subscriptions').first('paid_through');
    expect(await through()).toBe(started + 3600);

    renewal.status = 'completed';
    subscription.status = 'active';
    await (await signWebhook(11, 'transaction.completed', renewal)).send();
    await scheduledWork(env);
    expect(await through()).toBe(started + 7200);
  });

  it('authorizes portal access by the session scope only', async () => {
    const first = await login();
    const second = await login('stranger@example.test');
    await buy(first.access_token);
    expect((await request('/billing/portal', {}, authHeader(second.access_token))).status).toBe(404);
    expect((await request('/billing/portal', { workspace_id: 'random-workspace-id' }, authHeader(first.access_token))).status).toBe(403);
    expect((await request('/billing/portal', {}, authHeader(first.access_token))).status).toBe(200);
  });

  it('issues a verifiable Ed25519 entitlement with current grants and no buyer email', async () => {
    const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
    env.ENTITLEMENT_PRIVATE_KEY = base64url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey)));
    const { access_token } = await login();
    await buy(access_token);
    activatePurchase();
    await scheduledWork(env);
    const response = await request('/entitlements', undefined, authHeader(access_token));
    expect(response.status).toBe(200);
    const { token } = await response.json() as { token: string };
    const [head, body, signature] = token.split('.');
    expect(JSON.parse(new TextDecoder().decode(fromBase64url(head)))).toEqual({
      alg: 'Ed25519', typ: 'elti-entitlements+jwt', kid: 'sandbox-test',
    });
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(body)));
    expect(claims).toMatchObject({ iss: env.API_ORIGIN, aud: 'elti-sandbox', v: 1 });
    expect(claims.grants).toHaveLength(2);
    expect(claims.grants[0].paid_through).toBe(started + 3600);
    expect(claims.exp - claims.iat).toBe(7 * 86400);
    expect(claims.refresh_after - claims.iat).toBe(86400);
    expect(JSON.stringify(claims)).not.toContain('buyer@example.test');
    expect(await crypto.subtle.verify('Ed25519', keys.publicKey, fromBase64url(signature), encoder.encode(head + '.' + body))).toBe(true);
  });
});

const lavaWebhook = (body: unknown, headers = webhookHeaders) => request('/webhooks/lava', body, headers, 'POST');

describe.each(['paddle', 'lava'] as const)('%s payment provider contract', (provider) => {
  it('creates one intent, validates webhooks, verifies provider state and scopes the portal', async () => {
    if (provider === 'lava') lava = lavaFixture(env);
    const { access_token: token } = await login();
    const [first, second] = await Promise.all([buy(token), buy(token)]);
    expect([first.status, second.status].every((status) => status === 200 || status === 202)).toBe(true);
    const resumed = await buy(token, 'another-valid-checkout-key');
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ url: provider === 'lava' ? lavaLink : checkoutLink });
    expect(lava?.posts ?? txCreates).toBe(1);
    expect(await billingStatus(token)).toBe('pending');

    const event = lavaEvent('payment.success');
    const signed = await signWebhook(20, 'transaction.completed', transaction);
    const send = () => provider === 'lava' ? lavaWebhook(event) : signed.send();
    const invalid = provider === 'lava'
      ? await lavaWebhook(event, { ...webhookHeaders, 'X-Api-Key': 'wrong-key' })
      : await signed.send(signed.message + ' ');
    expect(invalid.status).toBe(401);
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    await scheduledWork(env);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM webhook_inbox').first('count')).toBe(1);
    expect(await billingStatus(token)).toBe('pending');

    if (lava) {
      lava.ready();
      await env.DB.prepare('UPDATE webhook_inbox SET available_at = 0').run();
    } else {
      activatePurchase();
      await (await signWebhook(21, 'subscription.updated', subscription)).send();
    }
    await scheduledWork(env);
    expect(await billingStatus(token)).toBe('active');

    const other = await login('portal-stranger@example.test');
    expect((await request('/billing/portal', {}, authHeader(other.access_token))).status).toBe(404);
    const portal = await request('/billing/portal', {}, authHeader(token));
    expect(await portal.json()).toEqual({ url: provider === 'lava' ? lavaPortal : 'https://sandbox-customer-portal.paddle.com/session' });
  });
});

describe('lava.top billing', () => {
  it('stays closed by default and rejects Team and forged forwarding headers', async () => {
    const { access_token: token } = await login();
    delete env.BILLING_PROVIDER;
    expect((await buy(token)).status).toBe(403);
    lava = lavaFixture(env);
    expect((await buy(token, undefined, 'team_monthly')).status).toBe(403);
    for (const ip of ['127.0.0.1', '45.89.26.128', '45.89.26.129, 127.0.0.1', '']) {
      const bad = { ...webhookHeaders, 'CF-Connecting-IP': ip, 'X-Forwarded-For': '45.89.26.129' };
      expect((await lavaWebhook(lavaEvent('payment.success'), bad)).status).toBe(401);
    }
    expect((await lavaWebhook({ eventType: 'new.event' })).status).toBe(200);
    expect((await lavaWebhook({ eventType: 'payment.success', contractId: '!invalid' })).status).toBe(400);
    expect((await lavaWebhook({ eventType: 'payment.success', body: 'x'.repeat(270000) })).status).toBe(413);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM webhook_inbox').first('count')).toBe(0);
  });

  it('recovers a lost checkout response, keeps the provider pinned and opens a new intent after failure', async () => {
    lava = lavaFixture(env);
    lava.dropReply = true;
    const { access_token: token } = await login();
    expect((await buy(token, undefined, 'pro_annual')).status).toBe(202);
    await env.DB.prepare('UPDATE purchase_intents SET created_at = created_at - 61').run();
    env.BILLING_PROVIDER = 'paddle';
    lava.initial.buyer = { email: 'BUYER@example.test' };
    await scheduledWork(env);
    expect((await buy(token, undefined, 'pro_annual')).status).toBe(200);
    expect(lava.posts).toBe(1);
    lava.initial.status = 'FAILED';
    expect((await lavaWebhook(lavaEvent('payment.failed'))).status).toBe(200);
    await scheduledWork(env);
    expect((await buy(token, undefined, 'pro_annual')).status).toBe(409);
    expect(await billingStatus(token)).toBe('free');
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM purchase_intents WHERE state = 'cancelled'").first('count')).toBe(1);
  });

  it('does not renew after a failed charge, grants a confirmed later term, and cancels using the owned invoice', async () => {
    lava = lavaFixture(env);
    const { access_token: token } = await login();
    await buy(token);
    lava.ready();
    await scheduledWork(env);
    const through = () => env.DB.prepare('SELECT paid_through FROM subscriptions').first('paid_through');
    const initialThrough = Math.floor(Date.parse(lava.sub.expiredAt!) / 1000);
    expect(await through()).toBe(initialThrough);

    expect((await lavaWebhook(lavaEvent('subscription.recurring.payment.failed', lavaRenewal))).status).toBe(200);
    await scheduledWork(env);
    expect(await through()).toBe(initialThrough);
    lava.renewal.status = 'COMPLETED';
    lava.renewal.datetime = lavaDate(initialThrough);
    lava.sub.expiredAt = lavaDate(started + 7200);
    lava.sub.recurrentPayments = [{ id: lavaRenewal, status: 'COMPLETED', datetime: lava.renewal.datetime, amount: 500, currency: 'RUB' }];
    await lavaWebhook(lavaEvent('subscription.recurring.payment.success', lavaRenewal));
    await scheduledWork(env);
    expect(await through()).toBe(started + 7200);

    const other = await login('not-the-owner@example.test');
    expect((await request('/billing/stop-renewal', {}, authHeader(other.access_token))).status).toBe(404);
    expect((await request('/billing/stop-renewal', {}, authHeader(token))).status).toBe(204);
    expect((await request('/billing/stop-renewal', {}, authHeader(token))).status).toBe(204);
    expect(lava.deletes).toBe(1);
    lava.sub.expiredAt = null;
    expect((await lavaWebhook(lavaEvent('subscription.cancelled', lavaRenewal))).status).toBe(200);
    await scheduledWork(env);
    expect(await env.DB.prepare('SELECT state FROM subscriptions').first('state')).toBe('canceled');
    expect(await through()).toBe(started + 7200);
    expect(await billingStatus(token)).toBe('active');
  });

  it('keeps a full reversal effective across delayed success and polling', async () => {
    lava = lavaFixture(env);
    const { access_token: token } = await login();
    await buy(token);
    lava.ready();
    await scheduledWork(env);
    const reversal = {
      event_id: crypto.randomUUID(), event_type: 'refund.success', created_at: lavaDate(),
      data: { parent_invoice_id: lavaInitial, refund_type: 'partial' },
    };
    expect((await lavaWebhook(reversal)).status).toBe(200);
    await scheduledWork(env);
    expect(await billingStatus(token)).toBe('active');
    lava.unavailable = true;
    expect((await lavaWebhook({ ...reversal, event_id: crypto.randomUUID(), data: { ...reversal.data, refund_type: 'full' } })).status).toBe(200);
    await scheduledWork(env);
    expect(await billingStatus(token)).toBe('suspended');
    lava.unavailable = false;
    await lavaWebhook(lavaEvent('payment.success'));
    await scheduledWork(env);
    expect(await billingStatus(token)).toBe('suspended');
  });
});

describe('AI proxy against Miniflare D1', () => {
  const input = { input: 'Precisely the approved text', model: 'claude-sonnet-5-5', max_output_tokens: 1024 };
  const ai = (token?: string, key = 'ai-request-key-1234567', message: unknown = input) =>
    request('/ai/requests', message, { ...(token ? authHeader(token) : {}), 'Idempotency-Key': key });
  const enable = () => {
    env.AI_PROXY_ENABLED = 'true';
    env.AI_ANTHROPIC_KEY = 'test-ai-key';
  };
  const paidAccount = async () => {
    const { access_token } = await login();
    expect((await buy(access_token)).status).toBe(200);
    activatePurchase();
    await scheduledWork(env);
    return access_token;
  };

  it('fails closed until enabled and checks sessions, payloads, scope and the current grant', async () => {
    aiProvider = vi.fn(() => new Response());
    expect((await ai()).status).toBe(403);
    enable();
    expect((await ai()).status).toBe(401);
    const { access_token } = await login();
    expect((await ai(access_token, undefined, { ...input, model: 'any-model' })).status).toBe(400);
    expect((await ai(access_token, undefined, { ...input, input: '汉'.repeat(12000) })).status).toBe(400);
    expect((await ai(access_token, undefined, { ...input, workspace_id: 'a-different-workspace' })).status).toBe(403);
    expect((await ai(access_token)).status).toBe(403);
    expect(aiProvider).not.toHaveBeenCalled();
  });

  it('streams text, settles exact usage, and makes concurrent duplicate requests idempotent', async () => {
    enable();
    const token = await paidAccount();
    aiProvider = vi.fn((body) => {
      expect(body).toEqual({ model: input.model, max_tokens: 1024, stream: true, messages: [{ role: 'user', content: input.input }] });
      const events = [
        { type: 'message_start', message: { usage: { input_tokens: 12 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '✓' } },
        { type: 'message_delta', usage: { output_tokens: 3 } },
        { type: 'message_stop' },
      ];
      return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''));
    });
    const [first, second] = await Promise.all([ai(token), ai(token)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const streamed = await (first.ok ? first : second).text();
    expect(streamed).toContain('event: delta');
    expect(streamed).toContain('✓');
    expect(streamed).toContain('event: done');
    expect(aiProvider).toHaveBeenCalledTimes(1);
    expect(await env.DB.prepare('SELECT spent_microusd, price_version FROM ai_reservations').first())
      .toEqual({ spent_microusd: 54, price_version: '2026-12-05' });
    expect((await ai(token)).status).toBe(409);

    aiProvider = () => new Response([
      'data: {"type":"message_start","message":{"usage":{"input_tokens":12}}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":1024}}',
      'data: {"type":"message_stop"}',
    ].join('\n\n') + '\n\n');
    const truncated = await (await ai(token, 'ai-request-key-truncated')).text();
    expect(truncated).toContain('response_truncated');
    expect(truncated).not.toContain('event: done');
    expect(await env.DB.prepare('SELECT spent_microusd FROM ai_reservations WHERE request_key = ?')
      .bind('ai-request-key-truncated').first()).toEqual({ spent_microusd: 10264 });

    aiProvider = (_body, signal) => new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => controller.error(new Error('cancelled')), { once: true });
        controller.enqueue(encoder.encode([
          'data: {"type":"message_start","message":{"usage":{"input_tokens":11}}}',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}',
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"confirmed"}}',
        ].join('\n\n') + '\n\n'));
      },
    }));
    const stream = (await ai(token, 'ai-request-key-known-usage')).body!.getReader();
    expect(new TextDecoder().decode((await stream.read()).value)).toContain('confirmed');
    await stream.cancel();
    await vi.waitFor(async () => {
      expect(await env.DB.prepare('SELECT spent_microusd FROM ai_reservations WHERE request_key = ?')
        .bind('ai-request-key-known-usage').first()).toEqual({ spent_microusd: 62 });
    });
  });

  it('reserves pending cost and aborts upstream on disconnect', async () => {
    enable();
    const token = await paidAccount();
    aiProvider = vi.fn((_body, signal) => new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => controller.error(new Error('cancelled')), { once: true });
        controller.enqueue(encoder.encode('data: {"type":"ping"}\n\n'));
      },
    })));
    const replies = await Promise.all([ai(token), ai(token, 'ai-request-key-7654321'), ai(token, 'ai-request-key-1111111')]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 200, 429]);
    for (const reply of replies.filter((item) => item.ok)) await reply.body!.cancel();
    await vi.waitFor(async () => {
      expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM ai_reservations WHERE spent_microusd = reserved_microusd').first())
        .toEqual({ count: 2 });
    });
    for (const [, signal] of vi.mocked(aiProvider).mock.calls) expect(signal.aborted).toBe(true);
    await env.DB.prepare('UPDATE ai_reservations SET spent_microusd = 250000').run();
    expect((await ai(token, 'ai-request-key-2222222')).status).toBe(429);
    expect(aiProvider).toHaveBeenCalledTimes(2);
  });
});

it('reserves Team host access without accepting anonymous or personal Pro sessions', async () => {
  const path = '/workspaces/team-workspace-001/host-access';
  expect((await request(path)).status).toBe(401);
  const { access_token } = await login();
  await buy(access_token);
  activatePurchase();
  await scheduledWork(env);
  expect(await billingStatus(access_token)).toBe('active');

  const headers = authHeader(access_token);
  const responses = await Promise.all([
    request(path, undefined, headers),
    request(path, { host_id: 'a-host', recipient_id: 'a-member', duration_seconds: 900, recording_required: true }, headers),
    request(path + '/grant', undefined, headers, 'DELETE'),
  ]);
  for (const response of responses) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'team_entitlement_required' } });
  }
});
