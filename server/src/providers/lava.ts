import { ApiError, day, digest, type Env } from '../common';
import { reconcileLease } from '../billing-lease';
import type { BillingScope, Intent, PaymentEvent, PaymentProvider } from '../payment-provider';
import {
  assertOffer, available, cancelSubscription, checkoutEnabled, checkoutUrl, createInvoice, getInvoice, getInvoiceLink,
  getSubscription, listInitialInvoices, period, price, verifyWebhook, type Invoice,
} from './lava-api';

export const teamPrices = ['team_5', 'team_10', 'team_25', 'team_50'] as const;

// lava.top takes one offer per invoice. Team aliases map to fixed-size packages.
export function teamPackage(env: Env, price: typeof teamPrices[number]) {
  return {
    team_5: { offer: env.LAVA_OFFER_TEAM_5, seats: 5 },
    team_10: { offer: env.LAVA_OFFER_TEAM_10, seats: 10 },
    team_25: { offer: env.LAVA_OFFER_TEAM_25, seats: 25 },
    team_50: { offer: env.LAVA_OFFER_TEAM_50, seats: 50 },
  }[price];
}


const reference = (env: Env, intent: Intent) =>
  digest(env, 'lava-invoice', [intent.id, intent.scope_id, intent.price_id, intent.price_alias, intent.provider_currency].join(':'));

const sameEmail = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

async function matches(env: Env, scope: BillingScope, intent: Intent, invoice: Invoice) {
  const belongs = intent.provider_transaction_id
    ? intent.provider_transaction_id === invoice.id : sameEmail(invoice.buyer.email, scope.email);
  return invoice.type === 'SUBSCRIPTION_FIRST_INVOICE' && belongs
    && invoice.clientUtm?.utm_campaign === intent.id && invoice.clientUtm.utm_content === await reference(env, intent);
}

async function createIntent(env: Env, intent: Intent, email: string) {
  if (!checkoutEnabled(env) || !intent.provider_currency) return;
  await assertOffer(env, intent.price_id, intent.price_alias, intent.provider_currency);
  const origin = new URL(env.WEB_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== env.WEB_ORIGIN) throw new ApiError(503, 'billing_unavailable');
  const ret = new URL('/pricing/#payment-return', origin).href;
  // lava.top does not document POST idempotency. Claim once and recover through
  // read APIs or a webhook if the response is lost.
  const claimed = await env.DB.prepare(`
    UPDATE purchase_intents SET state = 'creating' WHERE id = ? AND state = 'reserved'
    AND NOT EXISTS (SELECT 1 FROM subscriptions WHERE scope_id = ?
      AND (state = 'active' OR (grants_access = 1 AND paid_through > unixepoch())))
    RETURNING id
  `).bind(intent.id, intent.scope_id).first();
  if (!claimed) return;
  const created = await createInvoice(env, {
    email, offerId: intent.price_id, currency: intent.provider_currency, periodicity: period(intent.price_alias),
    buyerLanguage: intent.provider_currency === 'RUB' ? 'RU' : 'EN',
    clientUtm: { utm_source: 'elti', utm_campaign: intent.id, utm_content: await reference(env, intent) },
    successful_return_url: ret, failure_return_url: ret, cancel_return_url: ret,
  });
  const url = checkoutUrl(created.paymentUrl);
  await env.DB.prepare(`
    UPDATE purchase_intents SET state = ?, provider_transaction_id = ?, checkout_url = ?
    WHERE id = ? AND state IN ('creating', 'review') AND (provider_transaction_id IS NULL OR provider_transaction_id = ?)
  `).bind(url ? 'ready' : 'review', created.id, url, intent.id, created.id).run();
}

const scopeQuery = `
  SELECT b.scope_id, b.provider, b.provider_customer_id, a.email
  FROM billing_customers b JOIN accounts a ON a.scope_id = b.scope_id WHERE b.provider = 'lava'
`;

async function scopeForEvent(env: Env, event: PaymentEvent) {
  if (!event.subscription_id) return null;
  const existing = await env.DB.prepare(scopeQuery + `
    AND b.scope_id = (SELECT scope_id FROM purchase_intents WHERE provider_transaction_id = ?)
  `).bind(event.subscription_id).first<BillingScope>();
  if (existing) return existing;
  const invoice = await getInvoice(env, event.subscription_id);
  if (invoice.type === 'SUBSCRIPTION_RENEWAL' && invoice.parentInvoice) {
    // Some cancellation notifications identify a renewal rather than the parent.
    return env.DB.prepare(scopeQuery + `
      AND b.scope_id = (SELECT scope_id FROM purchase_intents WHERE provider_transaction_id = ?)
    `).bind(invoice.parentInvoice.id).first<BillingScope>();
  }
  if (!invoice.clientUtm) return null;
  return env.DB.prepare(scopeQuery + ` AND b.scope_id = (SELECT scope_id FROM purchase_intents WHERE id = ?)`)
    .bind(invoice.clientUtm.utm_campaign).first<BillingScope>();
}

async function resolveRootInvoice(env: Env, event: PaymentEvent) {
  const root = await getInvoice(env, event.subscription_id!);
  return root.type === 'SUBSCRIPTION_RENEWAL' && root.parentInvoice ? getInvoice(env, root.parentInvoice.id) : root;
}

function reversalWrites(db: D1Database, intentId: string, invoiceId: string, guard: string, scope: string, lease: string) {
  return [
    db.prepare(`INSERT OR IGNORE INTO lava_reversals (intent_id) SELECT ? WHERE ${guard}`).bind(intentId, scope, lease),
    db.prepare(`UPDATE subscriptions SET grants_access = 0 WHERE provider_subscription_id = ? AND ${guard}`)
      .bind(invoiceId, scope, lease),
  ];
}

async function reconcile(env: Env, scope: BillingScope, event?: PaymentEvent) {
  await reconcileLease(env, scope, async ({ db, time, lease, scopeGuard }) => {
    const guard = [scope.scope_id, lease] as const;
    const writes: D1PreparedStatement[] = [];
    if (event?.event_type === 'adjustment.reversed' && event.subscription_id) {
      // The signed provider event can revoke an already-bound contract even
      // while the read API is down. Granting access still requires a lookup.
      const bound = await db.prepare('SELECT id FROM purchase_intents WHERE scope_id = ? AND provider_transaction_id = ?')
        .bind(scope.scope_id, event.subscription_id).first<string>('id');
      if (bound) {
        const statements = [
          ...reversalWrites(db, bound, event.subscription_id, scopeGuard, ...guard),
          db.prepare(`UPDATE webhook_inbox SET processed_at = ? WHERE event_id = ? AND ${scopeGuard}`)
            .bind(time, event.event_id, ...guard),
        ];
        if ((await db.batch(statements)).at(-1)?.meta.changes !== 1) throw new ApiError(503, 'billing_busy');
        return;
      }
    }
    let root: Invoice | undefined;
    if (event) root = await resolveRootInvoice(env, event);
    const intents = (await db.prepare(`
      SELECT * FROM purchase_intents WHERE scope_id = ?
      AND (provider_transaction_id = ? OR id = ?
        OR (? IS NULL AND (state IN ('reserved', 'creating', 'ready', 'review') OR provider_transaction_id IN (
          SELECT provider_subscription_id FROM subscriptions WHERE scope_id = ? AND (state = 'active' OR paid_through > ?)
        ))))
    `).bind(scope.scope_id, root?.id ?? null, root?.clientUtm?.utm_campaign ?? null, root?.id ?? null, scope.scope_id, time).all<Intent>()).results;
    if (event && !intents.length) throw new ApiError(503, 'billing_scope_pending');
    for (const intent of intents) {
      if (intent.state === 'reserved' && !event) {
        if (intent.created_at <= time - 60) await createIntent(env, intent, scope.email);
        continue;
      }
      let invoice = root;
      if (!invoice && intent.provider_transaction_id) invoice = await getInvoice(env, intent.provider_transaction_id);
      if (!invoice && time - intent.created_at >= 60) {
        const candidates = await listInitialInvoices(env, scope.email, intent.created_at - 300);
        const associated = [];
        for (const candidate of candidates) if (await matches(env, scope, intent, candidate)) associated.push(candidate);
        if (associated.length === 1) invoice = associated[0];
      }
      if (!invoice) {
        if (intent.created_at <= time - 900) {
          writes.push(db.prepare(`UPDATE purchase_intents SET state = 'review' WHERE id = ? AND provider_transaction_id IS NULL AND ${scopeGuard}`)
            .bind(intent.id, ...guard));
        }
        continue;
      }
      if (!await matches(env, scope, intent, invoice)) throw new ApiError(502, 'invalid_billing_response');
      if (event?.event_type === 'adjustment.reversed') {
        writes.push(...reversalWrites(db, intent.id, invoice.id, scopeGuard, ...guard));
        continue;
      }
      if (event?.transaction_id) {
        const payment = event.transaction_id === invoice.id ? invoice : await getInvoice(env, event.transaction_id);
        if (payment.id !== invoice.id && (payment.type !== 'SUBSCRIPTION_RENEWAL' || payment.parentInvoice?.id !== invoice.id)) {
          throw new ApiError(502, 'invalid_billing_response');
        }
        if (event.event_type === 'transaction.completed' && payment.status !== 'COMPLETED'
          || event.event_type === 'transaction.canceled' && !['FAILED', 'COMPLETED'].includes(payment.status)) {
          throw new ApiError(503, 'billing_event_pending');
        }
      }
      if (invoice.status === 'FAILED') {
        writes.push(db.prepare(`
          UPDATE purchase_intents SET provider_transaction_id = ?, state = 'cancelled', checkout_url = NULL
          WHERE id = ? AND state IN ('creating', 'ready', 'review') AND ${scopeGuard}
        `).bind(invoice.id, intent.id, ...guard));
        continue;
      }
      if (invoice.status !== 'COMPLETED') {
        const link = intent.checkout_url ? null : await getInvoiceLink(env, invoice.id).catch(() => null);
        const url = intent.checkout_url ?? (link?.id === invoice.id ? checkoutUrl(link.paymentUrl) : null);
        writes.push(db.prepare(`
          UPDATE purchase_intents SET provider_transaction_id = ?, state = ?, checkout_url = COALESCE(checkout_url, ?)
          WHERE id = ? AND state IN ('creating', 'ready', 'review') AND ${scopeGuard}
        `).bind(invoice.id, url ? 'ready' : 'review', url, intent.id, ...guard));
        continue;
      }
      const sub = await getSubscription(env, invoice.id);
      if (sub.status !== 'COMPLETED' || !sameEmail(sub.buyer.email, invoice.buyer.email) || sub.periodicity !== period(intent.price_alias)
        || sub.receipt.currency !== intent.provider_currency || invoice.receipt?.currency !== intent.provider_currency) {
        throw new ApiError(502, 'invalid_billing_response');
      }
      if (event?.event_type === 'subscription.canceled' && sub.subscriptionStatus === 'ACTIVE') {
        throw new ApiError(503, 'billing_event_pending');
      }
      const renewals = sub.recurrentPayments.filter((entry) => entry.status === 'COMPLETED'
        && entry.currency === intent.provider_currency && (entry.amount ?? 0) > 0)
        .sort((a, b) => b.datetime - a.datetime || b.id.localeCompare(a.id));
      const latest = renewals[0] ?? { id: invoice.id, datetime: invoice.datetime };
      if (event?.event_type === 'transaction.completed' && event.transaction_id !== invoice.id
        && !renewals.some(({ id }) => id === event.transaction_id)) throw new ApiError(503, 'billing_event_pending');
      // Use the provider's paid expiry and require a matching successful charge.
      // An expiry reported beyond this charge's billing cycle cannot extend access.
      let expiry = sub.expiredAt;
      if (expiry == null && sub.subscriptionStatus !== 'ACTIVE') {
        expiry = await db.prepare(`
          SELECT paid_through FROM subscriptions WHERE provider_subscription_id = ? AND verified_transaction_id = ?
        `).bind(invoice.id, latest.id).first<number>('paid_through');
      }
      if (expiry == null) throw new ApiError(503, 'billing_event_pending');
      const termLimit = latest.datetime + (intent.price_alias === 'pro_annual' ? 367 : 32) * day;
      const through = Math.min(termLimit, expiry, sub.terminatedAt ?? termLimit);
      const state = sub.subscriptionStatus === 'ACTIVE' ? 'active' : sub.subscriptionStatus === 'FAILED' ? 'failed' : 'canceled';
      writes.push(db.prepare(`
        INSERT INTO subscriptions (provider_subscription_id, scope_id, price_id, state, paid_through,
          verified_transaction_id, grants_access, observed_at, provider_updated_at)
        SELECT ?, ?, ?, ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM lava_reversals WHERE intent_id = ?) THEN 0 ELSE 1 END, ?, ?
        WHERE ${scopeGuard}
        ON CONFLICT(provider_subscription_id) DO UPDATE SET state = excluded.state, paid_through = excluded.paid_through,
          verified_transaction_id = excluded.verified_transaction_id, grants_access = excluded.grants_access,
          observed_at = excluded.observed_at, provider_updated_at = excluded.provider_updated_at
        WHERE subscriptions.scope_id = excluded.scope_id AND excluded.provider_updated_at >= subscriptions.provider_updated_at
      `).bind(invoice.id, scope.scope_id, intent.price_id, state, through, latest.id, intent.id, time, latest.datetime, ...guard));
      writes.push(db.prepare(`
        UPDATE purchase_intents SET provider_transaction_id = ?, state = 'complete', checkout_url = NULL
        WHERE id = ? AND state IN ('creating', 'ready', 'review') AND ${scopeGuard}
      `).bind(invoice.id, intent.id, ...guard));
    }
    if (event) {
      writes.push(db.prepare(`UPDATE webhook_inbox SET processed_at = ? WHERE event_id = ? AND ${scopeGuard}`)
        .bind(time, event.event_id, ...guard));
    }
    writes.push(db.prepare(`
      UPDATE billing_customers SET synced_at = ?, reconcile_after = ? WHERE scope_id = ? AND ${scopeGuard}
    `).bind(time, time + 300, scope.scope_id, ...guard));
    if ((await db.batch(writes)).at(-1)?.meta.changes !== 1) throw new ApiError(503, 'billing_busy');
  });
}

export const lava: PaymentProvider = {
  name: 'lava',
  checkoutEnabled, price, available, createIntent, verifyWebhook, scopeForEvent, reconcile,
  async portal(env, scope) {
    if (!await env.DB.prepare('SELECT 1 FROM subscriptions WHERE scope_id = ?').bind(scope).first()) {
      throw new ApiError(404, 'billing_customer_missing');
    }
    return 'https://app.lava.top/ru/my-purchases';
  },
  async stopRenewal(env, scope) {
    const owned = await env.DB.prepare(`
      SELECT provider_subscription_id FROM subscriptions WHERE scope_id = ?
      ORDER BY (state = 'active') DESC, observed_at DESC, paid_through DESC LIMIT 1
    `).bind(scope).first<string>('provider_subscription_id');
    if (!owned) throw new ApiError(404, 'billing_customer_missing');
    const remote = await getSubscription(env, owned);
    if (remote.subscriptionStatus === 'ACTIVE') await cancelSubscription(env, owned, remote.buyer.email);
    await env.DB.prepare('UPDATE billing_customers SET reconcile_after = 0 WHERE scope_id = ?').bind(scope).run();
  },
};
