import { z } from 'zod';
import { ApiError, decodeJson, encoder, macKey, now, parse, readBody, type Ctx } from './common';
import { adjustmentId, customerId, date, eventId, subscriptionId, transactionId } from './paddle';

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

export async function webhook(ctx: Ctx) {
  const raw = await readBody(ctx.req.raw, 256 * 1024);
  if (!await verify(ctx.env.PADDLE_WEBHOOK_SECRET, ctx.req.header('Paddle-Signature'), raw)) {
    throw new ApiError(401, 'invalid_paddle_signature');
  }
  const input = parse(z.object({
    event_id: eventId, event_type: z.string().max(128), occurred_at: date,
    data: z.record(z.string(), z.unknown()),
  }), decodeJson(raw));
  if (!supported.has(input.event_type)) return ctx.text('OK');
  const kind = input.event_type.split('.')[0];
  const schema = kind === 'subscription' ? subscriptionId : kind === 'transaction' ? transactionId : adjustmentId;
  const entity = parse(z.object({
    id: schema, updated_at: date.nullish(), customer_id: customerId.nullish(),
    subscription_id: subscriptionId.nullish(), transaction_id: transactionId.nullish(),
  }), input.data);
  if (!entity.customer_id && !entity.subscription_id && !entity.transaction_id && kind !== 'transaction') {
    throw new ApiError(400, 'invalid_input');
  }
  await ctx.env.DB.prepare(`
    INSERT OR IGNORE INTO webhook_inbox (event_id, event_type, occurred_at, customer_id, transaction_id,
      subscription_id, entity_id, entity_updated_at, received_at, available_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(input.event_id, input.event_type, input.occurred_at, entity.customer_id ?? null,
    kind === 'transaction' ? entity.id : entity.transaction_id ?? null,
    kind === 'subscription' ? entity.id : entity.subscription_id ?? null, entity.id, entity.updated_at ?? null, now(), now()).run();
  return ctx.text('OK');
}
