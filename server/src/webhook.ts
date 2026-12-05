import { readBody, now, type Ctx } from './common';
import type { ProviderName } from './payment-provider';
import { paymentProviders } from './payment-providers';

export function webhook(provider: ProviderName) {
  return async (ctx: Ctx) => {
    const raw = await readBody(ctx.req.raw, 256 * 1024);
    const event = await paymentProviders[provider].verifyWebhook(ctx.env, ctx.req.raw.headers, raw);
    if (event) {
      const received = now();
      await ctx.env.DB.prepare(`
        INSERT OR IGNORE INTO webhook_inbox (event_id, event_type, occurred_at, customer_id, transaction_id,
          subscription_id, entity_id, entity_updated_at, received_at, available_at, provider)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(event.event_id, event.event_type, event.occurred_at, event.customer_id,
        event.transaction_id, event.subscription_id, event.entity_id, event.entity_updated_at,
        received, received, provider).run();
    }
    return ctx.text('OK');
  };
}
