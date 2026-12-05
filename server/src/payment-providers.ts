import { ApiError, type Env } from './common';
import type { ProviderName } from './payment-provider';
import { paddle } from './providers/paddle';
import { lava } from './providers/lava';

export const paymentProviders = { paddle, lava };

export async function providerForScope(env: Env, scope: string) {
  const stored = await env.DB.prepare('SELECT provider FROM billing_customers WHERE scope_id = ?')
    .bind(scope).first<ProviderName>('provider');
  const name = stored ?? env.BILLING_PROVIDER ?? 'lava';
  if (name !== 'paddle' && name !== 'lava') throw new ApiError(503, 'billing_unavailable');
  return paymentProviders[name];
}
