import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { ApiError, day, encoder, idSchema, json, now, parse, type Ctx } from './common';
import { requireSession, type Session } from './session';

const catalog = {
  'claude-sonnet-5-5': { input: 2, output: 10, version: '2026-12-05' },
} as const;
const input = z.object({
  model: z.literal('claude-sonnet-5-5'),
  input: z.string().min(1).max(32768).refine((value) => value.trim().length > 0 && encoder.encode(value).length <= 32768),
  max_output_tokens: z.number().int().min(1).max(4096),
  workspace_id: idSchema.optional(),
}).strict();

type AiInput = z.infer<typeof input>;

async function reserve(ctx: Ctx, account: Session, key: string, request: AiInput) {
  const time = now();
  const dayStart = Math.floor(time / day) * day;
  const price = catalog[request.model];
  // UTF-8 bytes overestimate input tokens. Reserve extra room for provider message framing.
  const maximum = (encoder.encode(request.input).byteLength + 1024) * price.input
    + request.max_output_tokens * price.output;
  const db = ctx.env.DB;

  // Insert and evaluate every limit in one SQLite write. Active and lost
  // requests count at the reservation price until exact usage is known.
  const result = await db.prepare(`
    INSERT INTO ai_reservations
      (account_id, scope_id, request_key, model, price_version, reserved_microusd, started_at, expires_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?
    WHERE EXISTS (
      SELECT 1 FROM subscriptions WHERE scope_id = ? AND grants_access = 1 AND paid_through > ?
    )
    AND NOT EXISTS (
      SELECT 1 FROM ai_reservations WHERE account_id = ? AND request_key = ?
    )
    AND (SELECT COALESCE(SUM(COALESCE(spent_microusd, reserved_microusd)), 0)
         FROM ai_reservations WHERE account_id = ? AND started_at >= ?) + ? <= 250000
    AND (SELECT COALESCE(SUM(COALESCE(spent_microusd, reserved_microusd)), 0)
         FROM ai_reservations WHERE scope_id = ? AND started_at >= ?) + ? <= 250000
    AND (SELECT COALESCE(SUM(COALESCE(spent_microusd, reserved_microusd)), 0)
         FROM ai_reservations WHERE started_at >= ?) + ? <= 5000000
    AND (SELECT COUNT(*) FROM ai_reservations WHERE account_id = ? AND started_at > ?) < 12
    AND (SELECT COUNT(*) FROM ai_reservations WHERE started_at > ?) < 120
    AND (SELECT COUNT(*) FROM ai_reservations WHERE account_id = ? AND expires_at > ? AND settled_at IS NULL) < 2
    AND (SELECT COUNT(*) FROM ai_reservations WHERE scope_id = ? AND expires_at > ? AND settled_at IS NULL) < 2
    AND (SELECT COUNT(*) FROM ai_reservations WHERE expires_at > ? AND settled_at IS NULL) < 20
    RETURNING request_key
  `).bind(account.id, account.scope_id, key, request.model, price.version, maximum, time, time + 120,
    account.scope_id, time, account.id, key,
    account.id, dayStart, maximum, account.scope_id, dayStart, maximum, dayStart, maximum,
    account.id, time - 60, time - 60, account.id, time, account.scope_id, time, time).first();
  if (result) return maximum;

  if (await db.prepare('SELECT 1 FROM ai_reservations WHERE account_id = ? AND request_key = ?')
    .bind(account.id, key).first()) throw new ApiError(409, 'idempotency_conflict');
  if (!await db.prepare('SELECT 1 FROM subscriptions WHERE scope_id = ? AND grants_access = 1 AND paid_through > ?')
    .bind(account.scope_id, time).first()) throw new ApiError(403, 'no_entitlement');
  throw new ApiError(429, 'rate_limited', 60);
}

async function settle(ctx: Ctx, user: string, key: string, cost: number) {
  await ctx.env.DB.prepare(`
    UPDATE ai_reservations SET spent_microusd = ?, settled_at = ?
    WHERE account_id = ? AND request_key = ? AND settled_at IS NULL
  `).bind(cost, now(), user, key).run();
}

const providerEvent = z.object({
  type: z.string(),
  delta: z.object({ type: z.string().optional(), text: z.string().optional(), stop_reason: z.string().nullish() }).optional(),
  message: z.object({ usage: z.object({ input_tokens: z.number().int().nonnegative() }) }).optional(),
  usage: z.object({ output_tokens: z.number().int().nonnegative() }).optional(),
});

async function* providerEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let lines: string[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      if (buffer.length + size > 131072) throw new Error('Oversized provider event');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!line && lines.length) {
          const event = providerEvent.safeParse(JSON.parse(lines.join('\n')));
          lines = [];
          size = 0;
          if (!event.success) throw new Error('Invalid provider event');
          yield event.data;
        } else if (line.startsWith('data:')) {
          lines.push(line.slice(5).trimStart());
          size += line.length;
        }
        newline = buffer.indexOf('\n');
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function runAi(ctx: Ctx) {
  if (ctx.env.AI_PROXY_ENABLED !== 'true' || !ctx.env.AI_ANTHROPIC_KEY) {
    throw new ApiError(403, 'ai_unavailable');
  }
  const account = await requireSession(ctx);
  const request = await json(ctx, input);
  if (request.workspace_id && request.workspace_id !== account.scope_id) {
    throw new ApiError(403, 'workspace_access_denied');
  }
  const key = parse(idSchema, ctx.req.header('Idempotency-Key'));
  const reserved = await reserve(ctx, account, key, request);
  const cancel = new AbortController();
  let upstream: Response;
  try {
    upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(90_000), ctx.req.raw.signal, cancel.signal]),
      headers: {
        'x-api-key': ctx.env.AI_ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: request.model, max_tokens: request.max_output_tokens, stream: true,
        messages: [{ role: 'user', content: request.input }],
      }),
    });
  } catch {
    await settle(ctx, account.id, key, reserved);
    throw new ApiError(502, 'upstream_unavailable');
  }
  if (!upstream.ok || !upstream.body) {
    await upstream.body?.cancel();
    // A provider rejection consumed no tokens, except server errors where work is unknown.
    await settle(ctx, account.id, key, upstream.status >= 400 && upstream.status < 500 ? 0 : reserved);
    throw new ApiError(upstream.status === 429 ? 429 : 502, 'upstream_unavailable', upstream.status === 429 ? 60 : undefined);
  }

  const body = upstream.body;
  return streamSSE(ctx, async (stream) => {
    stream.onAbort(() => cancel.abort());
    let inTokens: number | undefined;
    let outTokens: number | undefined;
    let complete = false;
    let finalUsage = false;
    let truncated = false;
    try {
      for await (const event of providerEvents(body)) {
        if (event.type === 'error') throw new Error('Provider failed');
        if (event.message) inTokens = event.message.usage.input_tokens;
        if (event.usage) outTokens = event.usage.output_tokens;
        const stop = event.delta?.stop_reason;
        if (stop && event.usage) finalUsage = true;
        if (stop === 'max_tokens' || stop === 'model_context_window_exceeded') truncated = true;
        if (event.delta?.type === 'text_delta' && event.delta.text) {
          await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: event.delta.text }) });
        }
        if (event.type === 'message_stop') {
          complete = true;
          break;
        }
      }
      if (!complete) throw new Error('Provider stream ended early');
      if (truncated) {
        await stream.writeSSE({ event: 'error', data: '{"code":"response_truncated"}' });
      } else {
        await stream.writeSSE({ event: 'done', data: '{}' });
      }
    } catch {
      if (!stream.aborted) {
        await stream.writeSSE({ event: 'error', data: '{"code":"upstream_unavailable"}' });
      }
    } finally {
      cancel.abort();
      const price = catalog[request.model];
      const cost = (complete || finalUsage) && inTokens !== undefined && outTokens !== undefined
        ? inTokens * price.input + outTokens * price.output : reserved;
      await settle(ctx, account.id, key, cost);
    }
  });
}
