import { expect } from 'vitest';
import { now, type Env } from '../src/common';

export const product = '31fd625f-c843-4d20-b540-3eb38fa9fdf7';
export const offer = '93774887-0eb0-49dc-8361-535ba967a894';
export const initialId = 'c5a0cacc-3453-44b0-9532-aa492f1ba191';
export const renewalId = '04f152b7-63ec-46ff-958e-8a6f5869acd6';
export const paymentUrl = 'https://app.lava.top/payment/' + initialId;
export const portalUrl = 'https://app.lava.top/ru/my-purchases';
const webhookKey = 'lava-fixture-webhook-key-at-least-32-characters';
export const webhookHeaders = { 'X-Api-Key': webhookKey, 'CF-Connecting-IP': '45.89.26.129' };
export const buyer = { email: 'buyer@example.test' };

export const asDate = (time = now()) => new Date(time * 1000).toISOString();

export function lavaEvent(eventType: string, contractId = initialId) {
  return {
    eventType, contractId, product: { id: product, title: 'Elti Pro' }, buyer,
    ...(contractId === renewalId && { parentContractId: initialId }),
    timestamp: asDate(), cancelledAt: asDate(), amount: 500, currency: 'RUB',
  };
}

export function lavaFixture(env: Env) {
  Object.assign(env, {
    BILLING_PROVIDER: 'lava', LAVA_CHECKOUT_ENABLED: 'true', LAVA_API_KEY: 'fixture-key',
    LAVA_WEBHOOK_SECRET: webhookKey, LAVA_PRODUCT_PRO: product,
    LAVA_OFFER_PRO_MONTHLY: offer, LAVA_OFFER_PRO_ANNUAL: offer, LAVA_CURRENCY: 'RUB',
  });
  const receipt = { amount: 500, currency: 'RUB' };
  const initial = {
    id: initialId, type: 'SUBSCRIPTION_FIRST_INVOICE', datetime: asDate(), status: 'NEW',
    buyer, receipt, clientUtm: undefined as unknown,
  };
  const renewal = {
    id: renewalId, type: 'SUBSCRIPTION_RENEWAL', datetime: asDate(), status: 'FAILED',
    buyer, receipt, parentInvoice: { id: initialId },
  };
  const sub = {
    id: initialId, datetime: asDate(), status: 'COMPLETED', buyer, receipt,
    periodicity: 'MONTHLY', subscriptionStatus: 'ACTIVE', expiredAt: asDate(now() + 3600) as string | null,
    terminatedAt: null, recurrentPayments: [] as Record<string, unknown>[],
  };
  const ready = () => { initial.status = 'COMPLETED'; };
  const fixture = {
    initial, renewal, sub, ready, posts: 0, deletes: 0, dropReply: false, hideLegacyLink: false, unavailable: false,
    fetch(url: URL, init?: RequestInit) {
      expect(new Headers(init?.headers).get('X-Api-Key')).toBe('fixture-key');
      if (fixture.unavailable) return new Response(null, { status: 503 });
      if (url.pathname === '/api/v2/products') {
        expect(url.searchParams.get('showAllSubscriptionPeriods')).toBe('true');
        return Response.json({ items: [{ type: 'PRODUCT', data: {
          id: product, type: 'SUBSCRIPTION', offers: [{ id: offer, prices: [
            { amount: 500, currency: 'RUB', periodicity: 'MONTHLY' },
            { amount: 4800, currency: 'RUB', periodicity: 'PERIOD_YEAR' },
          ] }],
        } }] });
      }
      if (url.pathname === '/api/v3/invoice' && init?.method === 'POST') {
        fixture.posts++;
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({
          email: buyer.email, offerId: offer, currency: 'RUB',
          successful_return_url: 'https://staging.elti.sh/pricing/#payment-return',
          failure_return_url: 'https://staging.elti.sh/pricing/#payment-return',
          cancel_return_url: 'https://staging.elti.sh/pricing/#payment-return',
        });
        expect(['MONTHLY', 'PERIOD_YEAR']).toContain(body.periodicity);
        initial.clientUtm = body.clientUtm;
        sub.periodicity = body.periodicity;
        if (fixture.dropReply) throw new Error('connection interrupted after invoice creation');
        return Response.json({ id: initialId, status: 'new', paymentUrl }, { status: 201 });
      }
      if (url.pathname === '/api/v2/invoices') {
        const items = initial.clientUtm ? [initial] : [];
        return Response.json({ items, total: items.length });
      }
      if (url.pathname === '/api/v1/invoice' && url.searchParams.get('id') === initialId) {
        return fixture.hideLegacyLink ? new Response(null, { status: 404 }) : Response.json({ id: initialId, paymentUrl });
      }
      if (url.pathname === '/api/v2/invoices/' + initialId) return Response.json(initial);
      if (url.pathname === '/api/v2/invoices/' + renewalId) return Response.json(renewal);
      if (url.pathname === '/api/v1/subscriptions/' + initialId) return Response.json(sub);
      if (url.pathname === '/api/v1/subscriptions' && init?.method === 'DELETE') {
        expect(url.searchParams.get('contractId')).toBe(initialId);
        expect(url.searchParams.get('email')).toBe(sub.buyer.email);
        fixture.deletes++;
        sub.subscriptionStatus = 'CANCELLED';
        return new Response(null, { status: 204 });
      }
      throw new Error('Unmocked lava.top route ' + url.pathname);
    },
  };
  return fixture;
}

export type LavaFixture = ReturnType<typeof lavaFixture>;
