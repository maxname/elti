import type { Env } from './common';

export type ProviderName = 'paddle' | 'lava';
export type ProPrice = 'pro_monthly' | 'pro_annual';

export interface Intent {
  id: string;
  scope_id: string;
  state: 'reserved' | 'creating' | 'ready' | 'review' | 'complete' | 'cancelled';
  price_id: string;
  provider_currency: string | null;
  price_alias: ProPrice;
  provider_transaction_id: string | null;
  checkout_url: string | null;
  created_at: number;
}

export interface BillingScope {
  scope_id: string;
  provider: ProviderName;
  provider_customer_id: string | null;
  email: string;
}

export interface PaymentEvent {
  event_id: string;
  event_type: string;
  occurred_at: number;
  entity_id: string;
  entity_updated_at: number | null;
  customer_id: string | null;
  transaction_id: string | null;
  subscription_id: string | null;
}

export interface PaymentProvider {
  name: ProviderName;
  checkoutEnabled(env: Env): boolean;
  price(env: Env, price: ProPrice): { id: string; currency?: string } | undefined;
  available(env: Env): boolean;
  createIntent(env: Env, intent: Intent, email: string): Promise<void>;
  portal(env: Env, scope: string): Promise<string>;
  verifyWebhook(env: Env, headers: Headers, raw: Uint8Array<ArrayBuffer>): Promise<PaymentEvent | null>;
  scopeForEvent(env: Env, event: PaymentEvent): Promise<BillingScope | null>;
  reconcile(env: Env, scope: BillingScope, event?: PaymentEvent): Promise<void>;
  stopRenewal?(env: Env, scope: string, email: string): Promise<void>;
}
