import { z } from 'zod';
import { ApiError, decodeJson, encoder, macKey, parse, upstream, type Env } from '../common';
import type { PaymentEvent, ProPrice } from '../payment-provider';

const root = new URL('https://gate.lava.top');
export const objectId = z.uuid();
export const currency = z.enum(['RUB', 'USD', 'EUR']);
const date = z.iso.datetime({ offset: true }).transform((value) => Math.floor(Date.parse(value) / 1000));
const invoiceStatus = z.enum(['NEW', 'IN_PROGRESS', 'COMPLETED', 'FAILED']);
const webhookSecret = z.string().min(32).max(80);
const paidAmount = z.object({ amount: z.number().positive(), currency });
const buyer = z.object({ email: z.email().max(254) });
const attribution = z.object({ utm_campaign: objectId, utm_content: z.string().length(43) });
const invoice = z.object({
  id: objectId, type: z.enum(['INVOICE', 'SUBSCRIPTION_FIRST_INVOICE', 'SUBSCRIPTION_RENEWAL']),
  status: invoiceStatus,
  datetime: date,
  buyer,
  receipt: paidAmount.nullish(),
  parentInvoice: z.object({ id: objectId }).nullish(),
  clientUtm: attribution.nullish().catch(null),
});
const subscription = z.object({
  id: objectId, datetime: date, status: invoiceStatus, buyer,
  periodicity: z.enum(['MONTHLY', 'PERIOD_YEAR']),
  subscriptionStatus: z.enum(['ACTIVE', 'CANCELLED', 'FAILED']),
  receipt: paidAmount,
  expiredAt: date.nullish(), terminatedAt: date.nullish(),
  recurrentPayments: z.array(z.object({
    id: objectId, datetime: date, status: invoiceStatus, amount: z.number().nullish(), currency: currency.nullish(),
  })),
});
const invoiceLink = z.object({ id: objectId, paymentUrl: z.url().max(2048).nullish() });
const catalog = z.object({
  items: z.array(z.object({ type: z.string(), data: z.unknown() })),
  nextPage: z.string().nullish(),
});
const product = z.object({
  id: objectId, type: z.literal('SUBSCRIPTION'),
  offers: z.array(z.object({
    id: objectId, prices: z.array(z.object({ currency, periodicity: z.string(), amount: z.number().nullish() })),
  })),
});

export type Invoice = z.infer<typeof invoice>;
export const period = (alias: ProPrice) => alias === 'pro_monthly' ? 'MONTHLY' : 'PERIOD_YEAR';
export const checkoutEnabled = (env: Env) => env.LAVA_CHECKOUT_ENABLED === 'true';
export const available = (env: Env) => Boolean(env.LAVA_API_KEY);
export function price(env: Env, alias: ProPrice) {
  const id = objectId.safeParse(alias === 'pro_monthly' ? env.LAVA_OFFER_PRO_MONTHLY : env.LAVA_OFFER_PRO_ANNUAL).data;
  const code = currency.safeParse(env.LAVA_CURRENCY).data;
  return id && code && objectId.safeParse(env.LAVA_PRODUCT_PRO).success && webhookSecret.safeParse(env.LAVA_WEBHOOK_SECRET).success
    ? { id, currency: code } : undefined;
}

function headers(env: Env) {
  if (!env.LAVA_API_KEY) throw new ApiError(503, 'billing_unavailable');
  return { 'X-Api-Key': env.LAVA_API_KEY, Accept: 'application/json' };
}

async function request<T>(env: Env, path: string, schema: z.ZodType<T>, body?: object) {
  const url = new URL(path, root);
  if (url.origin !== root.origin || url.username || url.password) throw new ApiError(502, 'invalid_billing_response');
  const response = schema.safeParse(await upstream(url, {
    headers: { ...headers(env), ...(body && { 'Content-Type': 'application/json' }) },
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
  }));
  if (!response.success) throw new ApiError(502, 'invalid_billing_response');
  return response.data;
}

export async function assertOffer(env: Env, offerId: string, alias: ProPrice, code: string) {
  const productId = objectId.safeParse(env.LAVA_PRODUCT_PRO).data;
  if (!productId) throw new ApiError(503, 'billing_unavailable');
  let path = '/api/v2/products?showAllSubscriptionPeriods=true';
  for (let count = 0; count < 8; count++) {
    const page = await request(env, path, catalog);
    const entry = page.items.find(({ data }) => data && typeof data === 'object' && 'id' in data && data.id === productId);
    if (entry) {
      const match = product.safeParse(entry.data).data?.offers.find((offer) => offer.id === offerId);
      if (match?.prices.some((price) => price.currency === code && price.periodicity === period(alias) && (price.amount ?? 0) > 0)) return;
      break;
    }
    if (!page.nextPage) break;
    const next = new URL(page.nextPage, root);
    if (next.pathname !== '/api/v2/products') break;
    next.searchParams.set('showAllSubscriptionPeriods', 'true');
    path = next.href;
  }
  throw new ApiError(503, 'billing_unavailable');
}

export function createInvoice(env: Env, body: object) {
  return request(env, '/api/v3/invoice', invoiceLink, body);
}

export async function getInvoice(env: Env, id: string) {
  const result = await request(env, '/api/v2/invoices/' + objectId.parse(id), invoice);
  if (result.id !== id) throw new ApiError(502, 'invalid_billing_response');
  return result;
}

export function getInvoiceLink(env: Env, id: string) {
  // The documented legacy endpoint is the only invoice read exposing paymentUrl.
  return request(env, '/api/v1/invoice?id=' + objectId.parse(id), invoiceLink);
}

export async function listInitialInvoices(env: Env, email: string, since: number) {
  const query = new URLSearchParams({
    buyerEmail: email, beginDate: new Date(since * 1000).toISOString(),
    invoiceTypes: 'SUBSCRIPTION_FIRST_INVOICE', size: '30',
  });
  for (const status of ['NEW', 'IN_PROGRESS', 'COMPLETED', 'FAILED']) query.append('invoiceStatuses', status);
  const schema = z.object({ items: z.array(invoice), total: z.number().int().nonnegative() });
  const result: Invoice[] = [];
  for (let page = 1; page <= 8; page++) {
    query.set('page', String(page));
    const data = await request(env, '/api/v2/invoices?' + query, schema);
    result.push(...data.items);
    if (result.length >= data.total) return result;
  }
  throw new ApiError(502, 'invalid_billing_response');
}

export async function getSubscription(env: Env, id: string) {
  const result = await request(env, '/api/v1/subscriptions/' + objectId.parse(id), subscription);
  if (result.id !== id) throw new ApiError(502, 'invalid_billing_response');
  return result;
}

export async function cancelSubscription(env: Env, id: string, email: string) {
  const url = new URL('/api/v1/subscriptions', root);
  url.search = new URLSearchParams({ contractId: objectId.parse(id), email }).toString();
  try {
    const response = await fetch(url, {
      method: 'DELETE', headers: headers(env), redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (response.status === 204) return;
  } catch {
    // The request may have reached lava.top. Check its current state before retrying.
  }
  if ((await getSubscription(env, id)).subscriptionStatus === 'ACTIVE') throw new ApiError(502, 'upstream_unavailable');
}

export function checkoutUrl(link: string | null | undefined) {
  if (!link) return null;
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || (url.hostname !== 'lava.top' && !url.hostname.endsWith('.lava.top'))) return null;
  return url.href;
}

const paymentEvents = {
  'payment.success': 'transaction.completed',
  'payment.failed': 'transaction.canceled',
  'subscription.recurring.payment.success': 'transaction.completed',
  'subscription.recurring.payment.failed': 'transaction.canceled',
  'subscription.cancelled': 'subscription.canceled',
} as const;

export async function verifyWebhook(env: Env, headers: Headers, raw: Uint8Array<ArrayBuffer>): Promise<PaymentEvent | null> {
  const supplied = headers.get('X-Api-Key');
  const secret = webhookSecret.safeParse(env.LAVA_WEBHOOK_SECRET).data;
  if (!secret) throw new ApiError(503, 'billing_unavailable');
  if (headers.get('CF-Connecting-IP') !== '45.89.26.129' || !supplied || supplied.length > 80) {
    throw new ApiError(401, 'invalid_lava_webhook');
  }
  // Constant-time verification of the configured shared key. The provider sends
  // a static X-Api-Key, so use the origin IP too and deduplicate authenticated events.
  const key = await macKey(secret);
  const challenge = encoder.encode('lava-webhook-key');
  const expected = await crypto.subtle.sign('HMAC', key, challenge);
  if (!await crypto.subtle.verify('HMAC', await macKey(supplied), expected, challenge)) {
    throw new ApiError(401, 'invalid_lava_webhook');
  }
  const body = decodeJson(raw);
  const input = parse(z.object({ eventType: z.string().max(128).optional(), event_type: z.string().max(128).optional() }), body);
  if (input.event_type === 'refund.success' || input.event_type === 'chargeback.initiated') {
    const result = parse(z.object({
      event_id: objectId, created_at: date,
      data: z.object({ parent_invoice_id: objectId, refund_type: z.enum(['full', 'partial']).optional() }),
    }), body);
    if (input.event_type === 'refund.success' && result.data.refund_type !== 'full') return null;
    return {
      event_id: 'lava:' + result.event_id, event_type: 'adjustment.reversed', occurred_at: result.created_at,
      customer_id: null, transaction_id: null, subscription_id: result.data.parent_invoice_id,
      entity_id: result.event_id, entity_updated_at: null,
    };
  }
  if (!input.eventType || !Object.hasOwn(paymentEvents, input.eventType)) return null;
  const kind = input.eventType as keyof typeof paymentEvents;
  const canceled = kind === 'subscription.cancelled';
  const recurring = kind.startsWith('subscription.recurring.');
  const result = parse(z.object({
    contractId: objectId, parentContractId: recurring ? objectId : objectId.nullish(),
    cancelledAt: date.optional(), timestamp: date.optional(),
  }), body);
  const time = parse(z.number(), canceled ? result.cancelledAt : result.timestamp);
  return {
    event_id: 'lava:' + kind + ':' + result.contractId, event_type: paymentEvents[kind],
    occurred_at: time, customer_id: null, transaction_id: canceled ? null : result.contractId,
    subscription_id: result.parentContractId ?? result.contractId,
    entity_id: result.contractId, entity_updated_at: null,
  };
}
