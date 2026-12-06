import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { runAi } from './ai';
import { checkout, portal, stopRenewal } from './billing';
import { ApiError, day, id, now, type App, type Ctx } from './common';
import { startEmail, verifyEmail } from './email';
import { exchangeOAuth, oauthCallback, startOAuth } from './oauth';
import { scheduledWork } from './reconcile';
import { refresh, requireSession, revoke } from './session';
import { requireTeamHostAccess } from './team-access';
import { teams } from './teams';
import { teamOidc } from './team-oidc';
import { teamSync } from './team-sync';
import { webhook } from './webhook';
import { base64url, encoder, fromBase64url } from './common';

const app = new Hono<App>();
app.use('*', async (ctx, next) => {
  ctx.set('requestId', id());
  ctx.header('Cache-Control', 'no-store');
  ctx.header('Referrer-Policy', 'no-referrer');
  ctx.header('X-Content-Type-Options', 'nosniff');
  ctx.header('X-Request-Id', ctx.get('requestId'));
  await next();
});
app.use('/v1/*', cors({
  origin: (origin, ctx) => origin === ctx.env.WEB_ORIGIN ? origin : null,
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'If-Match', 'Elti-Revision-Id', 'Elti-Key-Epoch', 'Elti-Key-Envelope'],
  exposeHeaders: ['Retry-After', 'X-Request-Id', 'ETag'],
  maxAge: 600,
}));

function errorResponse(ctx: Ctx, error: ApiError) {
  if (error.retry) ctx.header('Retry-After', String(error.retry));
  return ctx.json({ error: { code: error.code }, request_id: ctx.get('requestId') }, error.status);
}
app.notFound((ctx) => errorResponse(ctx, new ApiError(404, 'not_found')));
app.onError((error, ctx) => {
  if (error instanceof ApiError) return errorResponse(ctx, error);
  console.error('Worker request failed', ctx.get('requestId'), ctx.req.routePath);
  return errorResponse(ctx, new ApiError(503, 'server_unavailable'));
});

app.post('/v1/auth/email/challenges', startEmail);
app.post('/v1/auth/email/verify', verifyEmail);
app.post('/v1/auth/oauth/attempts', startOAuth);
app.on(['GET', 'POST'], '/v1/auth/oauth/callback/:provider', oauthCallback);
app.post('/v1/auth/oauth/exchange', exchangeOAuth);
app.post('/v1/auth/refresh', refresh);
app.delete('/v1/auth/session', revoke);
app.post('/v1/billing/checkout', checkout);
app.post('/v1/billing/portal', portal);
app.post('/v1/webhooks/paddle', webhook('paddle'));
app.post('/v1/webhooks/lava', webhook('lava'));
app.post('/v1/billing/stop-renewal', stopRenewal);
app.post('/v1/ai/requests', runAi);
app.on(['GET', 'POST'], '/v1/workspaces/:workspace_id/host-access', requireTeamHostAccess);
app.delete('/v1/workspaces/:workspace_id/host-access/:grant_id', requireTeamHostAccess);

app.route('/v1', teams);
app.route('/v1', teamSync);
app.route('/v1', teamOidc);

async function billingStatus(ctx: Ctx, scope: string) {
  return ctx.env.DB.prepare(`
    SELECT
      (SELECT MAX(paid_through) FROM subscriptions WHERE scope_id = ? AND grants_access = 1 AND paid_through > ?) AS through,
      EXISTS (SELECT 1 FROM purchase_intents WHERE scope_id = ? AND state IN ('reserved', 'creating', 'ready', 'review')) AS pending,
      EXISTS (SELECT 1 FROM subscriptions WHERE scope_id = ?) AS had_subscription
  `).bind(scope, now(), scope, scope).first<{ through: number | null; pending: number; had_subscription: number }>();
}

app.get('/v1/account', async (ctx) => {
  const account = await requireSession(ctx);
  const state = await billingStatus(ctx, account.scope_id);
  const billing_status = state?.through ? 'active' : state?.pending ? 'pending' : state?.had_subscription ? 'suspended' : 'free';
  return ctx.json({ id: account.id, email: account.email, billing_status });
});

app.get('/v1/entitlements', async (ctx) => {
  const account = await requireSession(ctx);
  const env = ctx.env;
  const kid = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).safeParse(env.ENTITLEMENT_KID);
  if (!env.ENTITLEMENT_PRIVATE_KEY || !env.ENTITLEMENT_AUDIENCE || !kid.success) {
    throw new ApiError(503, 'entitlement_unavailable');
  }

  const time = now();
  const state = await billingStatus(ctx, account.scope_id);
  const grants = state?.through
    ? ['sync', 'ai_proxy'].map((capability) => ({ capability, scope_id: account.scope_id, paid_through: state.through }))
    : [];
  const teams = await env.DB.prepare(`
    SELECT workspace_id, paid_through FROM team_access WHERE account_id = ?
    AND seat <= seats AND paid_through > ? ORDER BY workspace_id LIMIT 100
  `).bind(account.id, time).all<{ workspace_id: string; paid_through: number }>();
  grants.push(...teams.results.map((team) => ({ capability: 'team', scope_id: team.workspace_id, paid_through: team.paid_through })));
  const claims = {
    iss: env.API_ORIGIN, aud: env.ENTITLEMENT_AUDIENCE, sub: account.id,
    iat: time, nbf: time, refresh_after: time + day, exp: time + 7 * day,
    v: 1, grants,
  };
  // The JOSE header uses the fully-specified Ed25519 identifier (RFC 9864).
  const head = base64url(encoder.encode(JSON.stringify({ alg: 'Ed25519', typ: 'elti-entitlements+jwt', kid: kid.data })));
  const body = base64url(encoder.encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey('pkcs8', fromBase64url(env.ENTITLEMENT_PRIVATE_KEY), 'Ed25519', false, ['sign']);
  const signingInput = head + '.' + body;
  const signature = await crypto.subtle.sign('Ed25519', key, encoder.encode(signingInput));
  return ctx.json({ token: signingInput + '.' + base64url(new Uint8Array(signature)) });
});

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledController, env: App['Bindings'], ctx: ExecutionContext) {
    ctx.waitUntil(scheduledWork(env));
  },
};
