ALTER TABLE billing_customers RENAME COLUMN paddle_customer_id TO provider_customer_id;
ALTER TABLE billing_customers ADD COLUMN provider TEXT NOT NULL DEFAULT 'paddle' CHECK (provider IN ('paddle', 'lava'));
ALTER TABLE purchase_intents RENAME COLUMN paddle_transaction_id TO provider_transaction_id;
ALTER TABLE purchase_intents ADD COLUMN provider_currency TEXT;
ALTER TABLE subscriptions RENAME COLUMN paddle_subscription_id TO provider_subscription_id;
ALTER TABLE webhook_inbox ADD COLUMN provider TEXT NOT NULL DEFAULT 'paddle' CHECK (provider IN ('paddle', 'lava'));

CREATE TABLE lava_reversals (
    intent_id TEXT PRIMARY KEY NOT NULL REFERENCES purchase_intents(id) ON DELETE CASCADE
);
