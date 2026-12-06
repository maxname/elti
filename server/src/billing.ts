import { z } from 'zod';
import { ApiError, id, idSchema, json, now, parse, throttle, type Ctx, type Env } from './common';
import { requireSession } from './session';
import { teamPrices } from './providers/lava';
import type { Intent } from './payment-provider';
import { providerForScope } from './payment-providers';

const openStates = "('reserved', 'creating', 'ready', 'review')";
const checkoutSchema = z.union([
  z.object({ price: z.enum(['pro_monthly', 'pro_annual']), quantity: z.literal(1).optional() }).strict(),
  z.object({ price: z.enum(teamPrices), workspace_id: idSchema }).strict(),
  z.object({ price: z.literal('team_monthly'), workspace_id: idSchema, quantity: z.number().int().min(1).max(100) }).strict(),
]);

export async function checkout(ctx: Ctx) {
  const account = await requireSession(ctx);
  const input = await json(ctx, checkoutSchema);
  const key = parse(idSchema, ctx.req.header('Idempotency-Key'));
  const env = ctx.env;
  if (input.price !== 'pro_monthly' && input.price !== 'pro_annual') {
    throw new ApiError(403, 'checkout_unavailable');
  }
  const provider = await providerForScope(env, account.scope_id);
  if (!provider.checkoutEnabled(env)) {
    throw new ApiError(403, 'checkout_unavailable');
  }
  const price = provider.price(env, input.price);
  if (!price || !provider.available(env)) throw new ApiError(503, 'billing_unavailable');
  await throttle(env.DB, 'checkout:' + account.scope_id, 30, 300);

  const intentId = id();
  const scope = account.scope_id;
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO billing_customers (scope_id, provider) VALUES (?, ?)').bind(scope, provider.name),
    env.DB.prepare(`
      INSERT INTO purchase_intents (id, scope_id, price_alias, price_id, provider_currency, state, created_at)
      SELECT ?, ?, ?, ?, ?, 'reserved', ?
      WHERE EXISTS (SELECT 1 FROM billing_customers WHERE scope_id = ? AND provider = ?)
        AND NOT EXISTS (SELECT 1 FROM purchase_keys WHERE scope_id = ? AND key = ?)
        AND NOT EXISTS (SELECT 1 FROM purchase_intents WHERE scope_id = ? AND state IN ${openStates})
        AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE scope_id = ?
          AND (state IN ('active', 'past_due', 'paused') OR (? = 'lava' AND grants_access = 1 AND paid_through > unixepoch())))
    `).bind(intentId, scope, input.price, price.id, price.currency ?? null, now(), scope, provider.name, scope, key, scope, scope, provider.name),
    env.DB.prepare(`
      INSERT OR IGNORE INTO purchase_keys (scope_id, key, intent_id)
      SELECT scope_id, ?, id FROM purchase_intents WHERE scope_id = ? AND scope_id IN
        (SELECT scope_id FROM billing_customers WHERE provider = ?) AND price_alias = ? AND state IN ${openStates}
    `).bind(key, scope, provider.name, input.price),
  ]);
  let intent = await env.DB.prepare(`
    SELECT p.* FROM purchase_intents p JOIN purchase_keys k ON k.intent_id = p.id
    JOIN billing_customers b ON b.scope_id = p.scope_id WHERE k.scope_id = ? AND k.key = ? AND b.provider = ?
  `).bind(scope, key, provider.name).first<Intent>();
  if (!intent) throw new ApiError(409, 'billing_conflict');
  if (intent.price_alias !== input.price) throw new ApiError(409, 'idempotency_conflict');
  if (intent.state === 'complete' || intent.state === 'cancelled') throw new ApiError(409, 'checkout_finished');

  if (intent.id === intentId) {
    try {
      await provider.createIntent(env, intent, account.email);
    } catch {
      console.warn('Purchase pending reconciliation', provider.name);
    }
    intent = await findIntent(env, intent.id) ?? intent;
  }
  if (provider.name === 'lava' && (intent.state === 'complete' || intent.state === 'cancelled')) {
    throw new ApiError(409, 'checkout_finished');
  }
  if (intent.state === 'ready' && intent.checkout_url) {
    return ctx.json({ intent_id: intent.id, url: intent.checkout_url }, 200);
  }
  ctx.header('Retry-After', '10');
  return ctx.body(null, 202);
}

export async function findIntent(env: Env, intentId: string) {
  return env.DB.prepare('SELECT * FROM purchase_intents WHERE id = ?').bind(intentId).first<Intent>();
}

export async function portal(ctx: Ctx) {
  const account = await requireSession(ctx);
  const input = await json(ctx, z.object({ workspace_id: idSchema.optional() }).strict());
  if (input.workspace_id) throw new ApiError(403, 'workspace_access_denied');
  await throttle(ctx.env.DB, 'portal:' + account.scope_id, 20, 300);
  const provider = await providerForScope(ctx.env, account.scope_id);
  return ctx.json({ url: await provider.portal(ctx.env, account.scope_id) });
}

export async function stopRenewal(ctx: Ctx) {
  const account = await requireSession(ctx);
  await json(ctx, z.object({}).strict());
  await throttle(ctx.env.DB, 'portal:' + account.scope_id, 20, 300);
  const provider = await providerForScope(ctx.env, account.scope_id);
  if (!provider.stopRenewal) throw new ApiError(403, 'billing_unavailable');
  await provider.stopRenewal(ctx.env, account.scope_id);
  return ctx.body(null, 204);
}
