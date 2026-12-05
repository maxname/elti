import { z } from 'zod';
import { ApiError, digest, id, idSchema, json, now, parse, throttle, type Ctx, type Env } from './common';
import { requireSession } from './session';
import { checkoutUrl, customer, onlyPrice, paddleList, paddlePost, proPrice, transaction, type ProPrice, type Transaction } from './paddle';

export interface Intent {
  id: string;
  scope_id: string;
  state: 'reserved' | 'creating' | 'ready' | 'review' | 'complete' | 'cancelled';
  price_id: string;
  price_alias: ProPrice;
  paddle_transaction_id: string | null;
  checkout_url: string | null;
  created_at: number;
}

const openStates = "('reserved', 'creating', 'ready', 'review')";
const checkoutSchema = z.union([
  z.object({ price: z.enum(['pro_monthly', 'pro_annual']), quantity: z.literal(1).optional() }).strict(),
  z.object({ price: z.literal('team_monthly'), workspace_id: idSchema, quantity: z.number().int().min(1).max(100) }).strict(),
]);

export async function checkout(ctx: Ctx) {
  const account = await requireSession(ctx);
  const input = await json(ctx, checkoutSchema);
  const key = parse(idSchema, ctx.req.header('Idempotency-Key'));
  const env = ctx.env;
  if (input.price === 'team_monthly' || env.PADDLE_PRO_CHECKOUT_ENABLED !== 'true') {
    throw new ApiError(403, 'checkout_unavailable');
  }
  const price = proPrice(env, input.price);
  if (!price || !env.PADDLE_API_KEY) throw new ApiError(503, 'billing_unavailable');
  await throttle(env.DB, 'checkout:' + account.scope_id, 30, 300);

  const intentId = id();
  const scope = account.scope_id;
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO billing_customers (scope_id) VALUES (?)').bind(scope),
    env.DB.prepare(`
      INSERT INTO purchase_intents (id, scope_id, price_alias, price_id, state, created_at)
      SELECT ?, ?, ?, ?, 'reserved', ?
      WHERE NOT EXISTS (SELECT 1 FROM purchase_keys WHERE scope_id = ? AND key = ?)
        AND NOT EXISTS (SELECT 1 FROM purchase_intents WHERE scope_id = ? AND state IN ${openStates})
        AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE scope_id = ? AND state IN ('active', 'past_due', 'paused'))
    `).bind(intentId, scope, input.price, price, now(), scope, key, scope, scope),
    env.DB.prepare(`
      INSERT OR IGNORE INTO purchase_keys (scope_id, key, intent_id)
      SELECT scope_id, ?, id FROM purchase_intents WHERE scope_id = ? AND price_alias = ? AND state IN ${openStates}
    `).bind(key, scope, input.price),
  ]);
  let intent = await env.DB.prepare(`
    SELECT p.* FROM purchase_intents p JOIN purchase_keys k ON k.intent_id = p.id WHERE k.scope_id = ? AND k.key = ?
  `).bind(scope, key).first<Intent>();
  if (!intent) throw new ApiError(409, 'billing_conflict');
  if (intent.price_alias !== input.price) throw new ApiError(409, 'idempotency_conflict');
  if (intent.state === 'complete' || intent.state === 'cancelled') throw new ApiError(409, 'checkout_finished');

  if (intent.id === intentId) {
    try {
      const paddleCustomer = await bindCustomer(env, scope, account.email, true);
      if (paddleCustomer) await sendPurchase(env, intent, paddleCustomer);
    } catch {
      console.warn('Paddle purchase pending reconciliation');
    }
    intent = await findIntent(env, intent.id) ?? intent;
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

export async function bindCustomer(env: Env, scope: string, email: string, mayCreate: boolean) {
  const stored = await env.DB.prepare('SELECT paddle_customer_id FROM billing_customers WHERE scope_id = ?')
    .bind(scope).first<string>('paddle_customer_id');
  if (stored) return stored;
  const reference = await digest(env, 'paddle-customer', scope);
  let rows = await paddleList(env, '/customers', customer, { email });
  rows = rows.filter((entry) => entry.custom_data?.elti_reference === reference);
  if (rows.length === 0 && mayCreate) {
    const created = await paddlePost(env, '/customers', customer, {
      email, custom_data: { elti_reference: reference },
    });
    if (created.custom_data?.elti_reference === reference) rows.push(created);
  }
  if (rows.length !== 1) return null;
  const result = await env.DB.prepare(`
    UPDATE billing_customers SET paddle_customer_id = COALESCE(paddle_customer_id, ?)
    WHERE scope_id = ? RETURNING paddle_customer_id
  `).bind(rows[0].id, scope).first<string>('paddle_customer_id');
  return result === rows[0].id ? result : null;
}

export const intentReference = (env: Env, intent: Intent) => digest(env, 'paddle-intent', intent.id);

export async function sendPurchase(env: Env, intent: Intent, customerId: string) {
  const claimed = await env.DB.prepare(`
    UPDATE purchase_intents SET state = 'creating' WHERE id = ? AND state = 'reserved'
    AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE scope_id = ? AND state IN ('active', 'past_due', 'paused'))
    RETURNING id
  `).bind(intent.id, intent.scope_id).first();
  if (!claimed) return;
  const created = await paddlePost(env, '/transactions', transaction, {
    customer_id: customerId,
    items: [{ price_id: intent.price_id, quantity: 1 }],
    custom_data: { elti_purchase: await intentReference(env, intent) },
    collection_mode: 'automatic',
  });
  if (await matchesPurchase(env, intent, created, customerId)) {
    await env.DB.prepare(`
      UPDATE purchase_intents SET paddle_transaction_id = ?, checkout_url = ?, state = 'ready'
      WHERE id = ? AND state IN ('creating', 'review') AND paddle_transaction_id IS NULL
    `).bind(created.id, checkoutUrl(env, created.checkout?.url, created.id), intent.id).run();
  }
}

export async function matchesPurchase(env: Env, intent: Intent, record: Transaction, customerId: string) {
  return record.origin === 'api' && record.customer_id === customerId && onlyPrice(record.items, intent.price_id)
    && record.custom_data?.elti_purchase === await intentReference(env, intent);
}

export async function portal(ctx: Ctx) {
  const account = await requireSession(ctx);
  const input = await json(ctx, z.object({ workspace_id: idSchema.optional() }).strict());
  if (input.workspace_id) throw new ApiError(403, 'workspace_access_denied');
  await throttle(ctx.env.DB, 'portal:' + account.scope_id, 20, 300);
  const customerId = await ctx.env.DB.prepare('SELECT paddle_customer_id FROM billing_customers WHERE scope_id = ?')
    .bind(account.scope_id).first<string>('paddle_customer_id');
  if (!customerId) throw new ApiError(404, 'billing_customer_missing');
  const schema = z.object({ urls: z.object({ general: z.object({ overview: z.string().url() }) }) });
  const result = await paddlePost(ctx.env, '/customers/' + customerId + '/portal-sessions', schema, {});
  const url = new URL(result.urls.general.overview);
  if (url.protocol !== 'https:' || !['customer-portal.paddle.com', 'sandbox-customer-portal.paddle.com'].includes(url.hostname)
    || url.username || url.password || url.port) throw new ApiError(502, 'invalid_billing_response');
  return ctx.json({ url: url.href });
}
