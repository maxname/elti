import { z } from 'zod';
import { ApiError, decodeJson, digest, encoder, macKey, now, parse, type Env } from '../common';
import type { BillingScope, Intent, PaymentEvent, PaymentProvider } from '../payment-provider';
import { reconcileLease } from '../billing-lease';
import {
  adjustment, adjustmentId, checkoutUrl, customer, customerId, date, eventId, onlyPrice, paddleList, paddlePost, proPrice,
  subscription, subscriptionId, transaction, transactionId, type Adjustment, type Subscription, type Transaction,
} from './paddle-api';

async function bindCustomer(env: Env, scope: string, email: string, mayCreate: boolean) {
  const stored = await env.DB.prepare('SELECT provider_customer_id FROM billing_customers WHERE scope_id = ?')
    .bind(scope).first<string>('provider_customer_id');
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
    UPDATE billing_customers SET provider_customer_id = COALESCE(provider_customer_id, ?)
    WHERE scope_id = ? RETURNING provider_customer_id
  `).bind(rows[0].id, scope).first<string>('provider_customer_id');
  return result === rows[0].id ? result : null;
}

const intentReference = (env: Env, intent: Intent) => digest(env, 'paddle-intent', intent.id);

async function sendPurchase(env: Env, intent: Intent, customerId: string) {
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
      UPDATE purchase_intents SET provider_transaction_id = ?, checkout_url = ?, state = 'ready'
      WHERE id = ? AND state IN ('creating', 'review') AND provider_transaction_id IS NULL
    `).bind(created.id, checkoutUrl(env, created.checkout?.url, created.id), intent.id).run();
  }
}

async function matchesPurchase(env: Env, intent: Intent, record: Transaction, customerId: string) {
  return record.origin === 'api' && record.customer_id === customerId && onlyPrice(record.items, intent.price_id)
    && record.custom_data?.elti_purchase === await intentReference(env, intent);
}

async function portal(env: Env, scope: string) {
  const customerId = await env.DB.prepare('SELECT provider_customer_id FROM billing_customers WHERE scope_id = ?')
    .bind(scope).first<string>('provider_customer_id');
  if (!customerId) throw new ApiError(404, 'billing_customer_missing');
  const schema = z.object({ urls: z.object({ general: z.object({ overview: z.string().url() }) }) });
  const result = await paddlePost(env, '/customers/' + customerId + '/portal-sessions', schema, {});
  const url = new URL(result.urls.general.overview);
  if (url.protocol !== 'https:' || !['customer-portal.paddle.com', 'sandbox-customer-portal.paddle.com'].includes(url.hostname)
    || url.username || url.password || url.port) throw new ApiError(502, 'invalid_billing_response');
  return url.href;
}

const supported = new Set([
  'transaction.completed', 'transaction.canceled',
  'subscription.created', 'subscription.updated', 'subscription.activated', 'subscription.paused',
  'subscription.resumed', 'subscription.past_due', 'subscription.canceled',
  'adjustment.created', 'adjustment.updated',
]);

async function verify(secret: string | undefined, header: string | undefined, bytes: Uint8Array<ArrayBuffer>) {
  if (!header || header.length > 1024) return false;
  const fields = header.split(';').map((field) => field.trim().split('='));
  const stamps = fields.filter(([key]) => key === 'ts');
  const ts = stamps[0]?.[1];
  if (stamps.length !== 1 || !ts || !/^[0-9]{10}$/.test(ts) || Math.abs(Number(ts) - now()) > 5) return false;
  const signatures = fields.filter(([key, value]) => key === 'h1' && /^[a-fA-F0-9]{64}$/.test(value ?? ''));
  if (!signatures.length) return false;
  const prefix = encoder.encode(ts + ':');
  const data = new Uint8Array(prefix.length + bytes.length);
  data.set(prefix);
  data.set(bytes, prefix.length);
  const key = await macKey(secret);
  const results = await Promise.all(signatures.map(([, value]) => {
    const signature = Uint8Array.from(value.match(/../g)!, (byte) => Number.parseInt(byte, 16));
    return crypto.subtle.verify('HMAC', key, signature, data);
  }));
  return results.some(Boolean);
}

async function verifyWebhook(env: Env, headers: Headers, raw: Uint8Array<ArrayBuffer>): Promise<PaymentEvent | null> {
  if (!await verify(env.PADDLE_WEBHOOK_SECRET, headers.get('Paddle-Signature') ?? undefined, raw)) {
    throw new ApiError(401, 'invalid_paddle_signature');
  }
  const input = parse(z.object({
    event_id: eventId, event_type: z.string().max(128), occurred_at: date,
    data: z.record(z.string(), z.unknown()),
  }), decodeJson(raw));
  if (!supported.has(input.event_type)) return null;
  const kind = input.event_type.split('.')[0];
  const schema = kind === 'subscription' ? subscriptionId : kind === 'transaction' ? transactionId : adjustmentId;
  const entity = parse(z.object({
    id: schema, updated_at: date.nullish(), customer_id: customerId.nullish(),
    subscription_id: subscriptionId.nullish(), transaction_id: transactionId.nullish(),
  }), input.data);
  if (!entity.customer_id && !entity.subscription_id && !entity.transaction_id && kind !== 'transaction') {
    throw new ApiError(400, 'invalid_input');
  }
  return {
    event_id: input.event_id, event_type: input.event_type, occurred_at: input.occurred_at,
    customer_id: entity.customer_id ?? null,
    transaction_id: kind === 'transaction' ? entity.id : entity.transaction_id ?? null,
    subscription_id: kind === 'subscription' ? entity.id : entity.subscription_id ?? null,
    entity_id: entity.id, entity_updated_at: entity.updated_at ?? null,
  };
}

function termEnd(purchase: Transaction, sub: Subscription, isInitial: boolean, price: string) {
  const period = purchase.billing_period ?? purchase.details?.line_items
    ?.find((item) => item.price_id === price && item.proration)?.proration?.billing_period;
  if (period) return period.ends_at;

  // Paddle may omit billing_period on the initial checkout transaction. Use
  // the subscription's first period only when both records point to that term.
  const current = sub.current_billing_period;
  if (isInitial && current && sub.first_billed_at && purchase.billed_at
    && Math.abs(current.starts_at - sub.first_billed_at) <= 300
    && Math.abs(purchase.billed_at - sub.first_billed_at) <= 300) return current.ends_at;

  return 0;
}

type PreviousTerm = { paid_through: number; price_id: string; verified_transaction_id: string | null; provider_updated_at: number };
function paidTerm(sub: Subscription, txns: Transaction[], adjustments: Adjustment[], initial: Transaction, price: string, previous: PreviousTerm | undefined) {
  const candidates = txns
    .filter((record) => record.subscription_id === sub.id && record.status === 'completed'
      && (record.id === initial.id || ['subscription_recurring', 'subscription_update'].includes(record.origin))
      && (onlyPrice(record.items, price) || (record.origin === 'subscription_update'
        && record.details?.line_items?.some((item) => item.price_id === price && item.proration))))
    .map((record) => ({
      id: record.id,
      end: Math.max(termEnd(record, sub, record.id === initial.id, price),
        previous?.price_id === price && previous.verified_transaction_id === record.id ? previous.paid_through : 0),
      updated: record.updated_at,
    }))
    .filter((term) => term.end > 0)
    .sort((left, right) => right.end - left.end || right.updated - left.updated || right.id.localeCompare(left.id));

  const latest = candidates[0];
  if (!latest) return { transaction: null, through: 0, allowed: false };
  const reversed = adjustments.some((record) => record.transaction_id === latest.id
    && record.status === 'approved' && (record.action === 'chargeback' || (record.action === 'refund' && record.type === 'full')));
  const scheduledEnd = sub.scheduled_change && ['cancel', 'pause'].includes(sub.scheduled_change.action)
    ? sub.scheduled_change.effective_at : latest.end;
  const through = Math.min(latest.end, scheduledEnd);
  return {
    transaction: latest.id, through,
    allowed: !reversed && ['active', 'past_due'].includes(sub.status) && through > now(),
  };
}

async function scopeForEvent(env: Env, event: PaymentEvent) {
  return env.DB.prepare(`
    SELECT b.scope_id, b.provider, b.provider_customer_id, a.email
    FROM billing_customers b JOIN accounts a ON a.scope_id = b.scope_id
    WHERE b.provider = 'paddle' AND (b.provider_customer_id = ?
      OR b.scope_id = (SELECT scope_id FROM purchase_intents WHERE provider_transaction_id = ?)
      OR b.scope_id = (SELECT scope_id FROM subscriptions WHERE provider_subscription_id = ?))
  `).bind(event.customer_id, event.transaction_id, event.subscription_id).first<BillingScope>();
}

async function reconcile(env: Env, scope: BillingScope, event?: PaymentEvent) {
  return reconcileLease(env, scope, async ({ db, time, lease, scopeGuard }) => {
    const customer = scope.provider_customer_id ?? await bindCustomer(env, scope.scope_id, scope.email, false);
    const intents = (await db.prepare('SELECT * FROM purchase_intents WHERE scope_id = ? ORDER BY created_at')
      .bind(scope.scope_id).all<Intent>()).results;
    if (!customer) {
      // A lookup after an ambiguous customer creation always requires the
      // server-issued customer reference. A same-email customer is insufficient.
      await db.prepare(`
        UPDATE purchase_intents SET state = 'review' WHERE scope_id = ? AND state = 'reserved' AND created_at <= ?
      `).bind(scope.scope_id, time - 900).run();
      await db.prepare('UPDATE billing_customers SET reconcile_after = ? WHERE scope_id = ? AND lease_token = ?')
        .bind(time + 300, scope.scope_id, lease).run();
      return;
    }
    const waiting = intents.find((intent) => intent.state === 'reserved');
    if (waiting && waiting.created_at <= time - 60) await sendPurchase(env, waiting, customer);

    const filter = { customer_id: customer };
    const [remoteTransactions, remoteSubscriptions, remoteAdjustments] = await Promise.all([
      paddleList(env, '/transactions', transaction, filter),
      paddleList(env, '/subscriptions', subscription, filter),
      paddleList(env, '/adjustments', adjustment, filter),
    ]);
    const txns = remoteTransactions.filter((entry) => entry.customer_id === customer);
    const subs = remoteSubscriptions.filter((entry) => entry.customer_id === customer);
    const adjustments = remoteAdjustments.filter((entry) => entry.customer_id === customer);
    if (event) ensureCurrent(event, txns, subs, adjustments);

    // Every edit uses the same lease and commits with the inbox marker. A
    // delayed invocation that lost its lease cannot close a newer event.
    const writes: D1PreparedStatement[] = [];
    const initial = new Map<string, Transaction>();
    for (const intent of intents) {
      if (intent.state === 'reserved') continue;
      const candidates = intent.provider_transaction_id
        ? txns.filter((record) => record.id === intent.provider_transaction_id)
        : txns.filter((record) => record.origin === 'api');
      const matches: Transaction[] = [];
      for (const record of candidates) {
        if (await matchesPurchase(env, intent, record, customer)) matches.push(record);
      }
      const match = matches.length === 1 ? matches[0] : undefined;
      if (!match) {
        if (!intent.provider_transaction_id && intent.created_at <= time - 900) {
          writes.push(db.prepare(`UPDATE purchase_intents SET state = 'review' WHERE id = ? AND ${scopeGuard}`)
            .bind(intent.id, scope.scope_id, lease));
        }
        continue;
      }
      const subscribed = match.subscription_id && subs.some((sub) => sub.id === match.subscription_id);
      let state: Intent['state'] = 'ready';
      if (match.status === 'canceled') state = 'cancelled';
      if (match.status === 'completed' && subscribed && match.subscription_id) {
        initial.set(match.subscription_id, match);
        state = 'complete';
      }
      const url = state === 'ready' && match.status !== 'completed' ? checkoutUrl(env, match.checkout?.url, match.id) : null;
      writes.push(db.prepare(`
        UPDATE purchase_intents SET provider_transaction_id = ?, checkout_url = ?, state = ? WHERE id = ? AND ${scopeGuard}
      `).bind(match.id, url, state, intent.id, scope.scope_id, lease));
    }

    for (const sub of subs) {
      const first = initial.get(sub.id);
      if (!first) continue;
      const price = sub.items.length === 1 ? sub.items[0].price.id : '';
      const known = (['pro_monthly', 'pro_annual'] as const).some((alias) => onlyPrice(sub.items, proPrice(env, alias)));
      const previous = await db.prepare('SELECT * FROM subscriptions WHERE provider_subscription_id = ? AND scope_id = ?')
        .bind(sub.id, scope.scope_id).first<PreviousTerm>();
      const term = paidTerm(sub, txns, adjustments, first, price, previous ?? undefined);
      writes.push(db.prepare(`
        INSERT INTO subscriptions (provider_subscription_id, scope_id, price_id, state, paid_through,
          verified_transaction_id, grants_access, observed_at, provider_updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${scopeGuard}
        ON CONFLICT(provider_subscription_id) DO UPDATE SET price_id = excluded.price_id, state = excluded.state,
          paid_through = excluded.paid_through, verified_transaction_id = excluded.verified_transaction_id,
          grants_access = excluded.grants_access, observed_at = excluded.observed_at, provider_updated_at = excluded.provider_updated_at
        WHERE subscriptions.scope_id = excluded.scope_id AND excluded.provider_updated_at >= subscriptions.provider_updated_at
      `).bind(sub.id, scope.scope_id, price, sub.status, term.through, term.transaction, Number(known && term.allowed),
        time, sub.updated_at, scope.scope_id, lease));
    }
    if (event) {
      writes.push(db.prepare(`UPDATE webhook_inbox SET processed_at = ? WHERE event_id = ? AND ${scopeGuard}`)
        .bind(time, event.event_id, scope.scope_id, lease));
    }
    writes.push(db.prepare(`UPDATE billing_customers SET synced_at = ?, reconcile_after = ? + CASE WHEN EXISTS (
        SELECT 1 FROM purchase_intents WHERE scope_id = ? AND state IN ('reserved', 'creating', 'ready')
      ) THEN 300 ELSE 3600 END WHERE scope_id = ? AND ${scopeGuard}`)
      .bind(time, time, scope.scope_id, scope.scope_id, scope.scope_id, lease));
    const result = await db.batch(writes);
    if (result.at(-1)?.meta.changes !== 1) throw new ApiError(503, 'billing_busy');
  });
}

function ensureCurrent(event: PaymentEvent, txns: Transaction[], subs: Subscription[], adjustments: Adjustment[]) {
  const records = event.event_type.startsWith('transaction.') ? txns : event.event_type.startsWith('subscription.') ? subs : adjustments;
  const matching = records.find((record) => record.id === event.entity_id);
  if (!matching || (event.entity_updated_at !== null && matching.updated_at < event.entity_updated_at)) {
    throw new ApiError(503, 'billing_event_pending');
  }
}

export const paddle: PaymentProvider = {
  name: 'paddle',
  checkoutEnabled: (env) => env.PADDLE_PRO_CHECKOUT_ENABLED === 'true',
  price(env, alias) {
    const id = proPrice(env, alias);
    return id ? { id } : undefined;
  },
  available: (env) => Boolean(env.PADDLE_API_KEY),
  async createIntent(env, intent, email) {
    const customerId = await bindCustomer(env, intent.scope_id, email, true);
    if (customerId) await sendPurchase(env, intent, customerId);
  },
  portal, verifyWebhook, scopeForEvent, reconcile,
};
