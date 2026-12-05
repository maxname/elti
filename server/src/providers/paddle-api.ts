import { z } from 'zod';
import { ApiError, upstream, type Env } from '../common';
import type { ProPrice } from '../payment-provider';

const root = new URL('https://sandbox-api.paddle.com/');
const idPattern = (prefix: string) => z.string().regex(new RegExp('^' + prefix + '_[a-z0-9]{26}$'));
export const customerId = idPattern('ctm');
export const transactionId = idPattern('txn');
export const subscriptionId = idPattern('sub');
export const adjustmentId = idPattern('adj');
export const eventId = idPattern('evt');
export const priceId = idPattern('pri');
export const date = z.iso.datetime({ offset: true }).transform((value) => Math.floor(Date.parse(value) / 1000));
const period = z.object({ starts_at: date, ends_at: date }).refine((value) => value.ends_at > value.starts_at);
const metadata = z.record(z.string(), z.unknown()).nullish();
const item = z.object({ price: z.object({ id: priceId }), quantity: z.number().int().positive() });

export const customer = z.object({ id: customerId, custom_data: metadata });
export const transaction = z.object({
  id: transactionId, customer_id: customerId.nullable(), subscription_id: subscriptionId.nullable(),
  status: z.string(), origin: z.string(), updated_at: date, billed_at: date.nullish(), billing_period: period.nullish(),
  items: z.array(item), custom_data: metadata,
  checkout: z.object({ url: z.string().url().nullish() }).nullish(),
  details: z.object({
    line_items: z.array(z.object({
      price_id: priceId, proration: z.object({ billing_period: period }).nullish(),
    })).optional(),
  }).nullish(),
});
export const subscription = z.object({
  id: subscriptionId, customer_id: customerId, status: z.string(), updated_at: date,
  first_billed_at: date.nullish(), current_billing_period: period.nullish(),
  scheduled_change: z.object({ action: z.string(), effective_at: date }).nullish(),
  items: z.array(item),
});
export const adjustment = z.object({
  id: adjustmentId, customer_id: customerId, transaction_id: transactionId,
  action: z.string(), status: z.string(), type: z.string(), updated_at: date,
});

export type Transaction = z.infer<typeof transaction>;
export type Subscription = z.infer<typeof subscription>;
export type Adjustment = z.infer<typeof adjustment>;

export function proPrice(env: Env, price: ProPrice) {
  return priceId.safeParse(price === 'pro_monthly' ? env.PADDLE_PRICE_PRO_MONTHLY : env.PADDLE_PRICE_PRO_ANNUAL).data;
}

export function onlyPrice(items: { price: { id: string }; quantity: number }[], expected: string | undefined) {
  return Boolean(expected && items.length === 1 && items[0].price.id === expected && items[0].quantity === 1);
}

async function request(env: Env, url: URL, payload?: object) {
  if (!env.PADDLE_API_KEY || url.origin !== root.origin || url.username || url.password) {
    throw new ApiError(503, 'billing_unavailable');
  }
  return upstream(url, {
    method: payload ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + env.PADDLE_API_KEY,
      'Content-Type': 'application/json',
      'Paddle-Version': '1',
    },
    body: payload && JSON.stringify(payload),
  });
}

function paddleParse<T>(schema: z.ZodType<T>, result: unknown): T {
  const validated = schema.safeParse(result);
  if (!validated.success) throw new ApiError(502, 'invalid_billing_response');
  return validated.data;
}

export async function paddlePost<T>(env: Env, path: string, schema: z.ZodType<T>, payload: object) {
  return paddleParse(z.object({ data: schema }), await request(env, new URL(path, root), payload)).data;
}

export async function paddleList<T>(env: Env, path: string, schema: z.ZodType<T>, params: Record<string, string>) {
  const initial = new URL(path, root);
  initial.search = new URLSearchParams({ per_page: '30', ...params }).toString();
  const results: T[] = [];
  const page = z.object({
    data: z.array(schema),
    meta: z.object({ pagination: z.object({ has_more: z.boolean(), next: z.string().nullish() }) }),
  });
  let current = initial;
  for (let count = 0; count < 8; count++) {
    const { data, meta } = paddleParse(page, await request(env, current));
    results.push(...data);
    if (!meta.pagination.has_more) return results;
    current = new URL(meta.pagination.next ?? '', root);
    if (current.pathname !== initial.pathname) break;
  }
  throw new ApiError(502, 'invalid_billing_response');
}

export function checkoutUrl(env: Env, value: string | null | undefined, id: string) {
  if (!value) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin === env.WEB_ORIGIN && !url.username && !url.password
    && url.searchParams.get('_ptxn') === id ? url.href : null;
}
