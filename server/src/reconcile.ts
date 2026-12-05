import { ApiError, day, id, now, type Env } from './common';
import { bindCustomer, matchesPurchase, sendPurchase, type Intent } from './billing';
import {
  adjustment, checkoutUrl, onlyPrice, paddleList, proPrice, subscription, transaction,
  type Adjustment, type Subscription, type Transaction,
} from './paddle';

interface Inbox {
  event_id: string;
  event_type: string;
  entity_id: string;
  entity_updated_at: number | null;
  customer_id: string | null;
  transaction_id: string | null;
  subscription_id: string | null;
  attempts: number;
}

interface Scope {
  scope_id: string;
  paddle_customer_id: string | null;
  email: string;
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

async function scopeForEvent(env: Env, event: Inbox) {
  return env.DB.prepare(`
    SELECT b.scope_id, b.paddle_customer_id, a.email
    FROM billing_customers b JOIN accounts a ON a.scope_id = b.scope_id
    WHERE b.paddle_customer_id = ?
      OR b.scope_id = (SELECT scope_id FROM purchase_intents WHERE paddle_transaction_id = ?)
      OR b.scope_id = (SELECT scope_id FROM subscriptions WHERE paddle_subscription_id = ?)
  `).bind(event.customer_id, event.transaction_id, event.subscription_id).first<Scope>();
}

async function reconcileScope(env: Env, scope: Scope, event?: Inbox) {
  const time = now();
  const lease = id();
  const db = env.DB;
  const acquired = await db.prepare(`
    UPDATE billing_customers SET lease_token = ?, lease_until = ? WHERE scope_id = ? AND lease_until <= ?
    RETURNING scope_id
  `).bind(lease, time + 180, scope.scope_id, time).first();
  if (!acquired) throw new ApiError(503, 'billing_busy');

  try {
    const customer = scope.paddle_customer_id ?? await bindCustomer(env, scope.scope_id, scope.email, false);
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
    const scopeGuard = 'EXISTS (SELECT 1 FROM billing_customers WHERE scope_id = ? AND lease_token = ? AND lease_until > unixepoch())';
    const initial = new Map<string, Transaction>();
    for (const intent of intents) {
      if (intent.state === 'reserved') continue;
      const candidates = intent.paddle_transaction_id
        ? txns.filter((record) => record.id === intent.paddle_transaction_id)
        : txns.filter((record) => record.origin === 'api');
      const matches: Transaction[] = [];
      for (const record of candidates) {
        if (await matchesPurchase(env, intent, record, customer)) matches.push(record);
      }
      const match = matches.length === 1 ? matches[0] : undefined;
      if (!match) {
        if (!intent.paddle_transaction_id && intent.created_at <= time - 900) {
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
        UPDATE purchase_intents SET paddle_transaction_id = ?, checkout_url = ?, state = ? WHERE id = ? AND ${scopeGuard}
      `).bind(match.id, url, state, intent.id, scope.scope_id, lease));
    }

    for (const sub of subs) {
      const first = initial.get(sub.id);
      if (!first) continue;
      const price = sub.items.length === 1 ? sub.items[0].price.id : '';
      const known = (['pro_monthly', 'pro_annual'] as const).some((alias) => onlyPrice(sub.items, proPrice(env, alias)));
      const previous = await db.prepare('SELECT * FROM subscriptions WHERE paddle_subscription_id = ? AND scope_id = ?')
        .bind(sub.id, scope.scope_id).first<PreviousTerm>();
      const term = paidTerm(sub, txns, adjustments, first, price, previous ?? undefined);
      writes.push(db.prepare(`
        INSERT INTO subscriptions (paddle_subscription_id, scope_id, price_id, state, paid_through,
          verified_transaction_id, grants_access, observed_at, provider_updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${scopeGuard}
        ON CONFLICT(paddle_subscription_id) DO UPDATE SET price_id = excluded.price_id, state = excluded.state,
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
  } catch (error) {
    await db.prepare('UPDATE billing_customers SET reconcile_after = ? WHERE scope_id = ? AND lease_token = ?')
      .bind(time + 300, scope.scope_id, lease).run();
    throw error;
  } finally {
    await db.prepare('UPDATE billing_customers SET lease_token = NULL, lease_until = 0 WHERE scope_id = ? AND lease_token = ?')
      .bind(scope.scope_id, lease).run();
  }
}

function ensureCurrent(event: Inbox, txns: Transaction[], subs: Subscription[], adjustments: Adjustment[]) {
  const records = event.event_type.startsWith('transaction.') ? txns : event.event_type.startsWith('subscription.') ? subs : adjustments;
  const matching = records.find((record) => record.id === event.entity_id);
  if (!matching || (event.entity_updated_at !== null && matching.updated_at < event.entity_updated_at)) {
    throw new ApiError(503, 'billing_event_pending');
  }
}

export async function scheduledWork(env: Env) {
  const db = env.DB;
  const time = now();
  const trim = time - 30 * day;
  await db.batch([
    db.prepare('DELETE FROM email_challenges WHERE expires_at <= ?').bind(time),
    db.prepare('DELETE FROM oauth_attempts WHERE expires_at <= ?').bind(time),
    db.prepare("DELETE FROM session_tokens WHERE kind = 'access' AND expires_at <= ?").bind(time),
    db.prepare('DELETE FROM session_families WHERE hard_expiry <= ?').bind(time),
    db.prepare('DELETE FROM ai_reservations WHERE started_at <= ?').bind(time - 90 * day),
    db.prepare('DELETE FROM throttle WHERE reset_at <= ?').bind(time),
    db.prepare('DELETE FROM webhook_inbox WHERE received_at <= ?').bind(time - 90 * day),
    db.prepare(`UPDATE webhook_inbox SET event_type = NULL, occurred_at = NULL, customer_id = NULL, transaction_id = NULL,
      subscription_id = NULL, entity_id = NULL, entity_updated_at = NULL
      WHERE received_at <= ? AND (processed_at IS NOT NULL OR attempts >= 20) AND event_type IS NOT NULL`).bind(trim),
  ]);
  if (!env.PADDLE_API_KEY) return;

  const inbox = (await db.prepare(`
    SELECT * FROM webhook_inbox WHERE processed_at IS NULL AND available_at <= ? AND attempts < 20
    ORDER BY available_at, received_at LIMIT 8
  `).bind(time).all<Inbox>()).results;
  const seen = new Set<string>();
  for (const event of inbox) {
    try {
      const scope = await scopeForEvent(env, event);
      if (!scope) throw new ApiError(503, 'billing_scope_pending');
      await reconcileScope(env, scope, event);
      seen.add(scope.scope_id);
    } catch {
      const delay = Math.min(3600, 60 * 2 ** event.attempts);
      await db.prepare('UPDATE webhook_inbox SET attempts = attempts + 1, available_at = ? WHERE event_id = ? AND processed_at IS NULL')
        .bind(time + delay, event.event_id).run();
      if (event.attempts >= 5) console.warn('Paddle webhook reconciliation delayed');
    }
  }

  const backlog = (await db.prepare(`
    SELECT b.scope_id, b.paddle_customer_id, a.email FROM billing_customers b
    JOIN accounts a ON a.scope_id = b.scope_id
    WHERE b.reconcile_after <= ? AND EXISTS (SELECT 1 FROM purchase_intents p WHERE p.scope_id = b.scope_id)
    ORDER BY b.reconcile_after LIMIT 8
  `).bind(time).all<Scope>()).results;
  for (const scope of backlog) {
    if (seen.has(scope.scope_id)) continue;
    try {
      await reconcileScope(env, scope);
    } catch {
      console.warn('Paddle customer reconciliation delayed');
    }
  }
}
