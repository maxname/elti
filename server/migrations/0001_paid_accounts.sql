CREATE TABLE accounts (
    id TEXT PRIMARY KEY NOT NULL,
    email TEXT NOT NULL UNIQUE,
    scope_id TEXT NOT NULL UNIQUE,
    verified_at INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'disabled'))
);
CREATE TABLE identities (
    provider TEXT NOT NULL CHECK (provider IN ('apple', 'google', 'github')),
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (provider, issuer, subject)
);
CREATE TABLE email_challenges (
    id TEXT PRIMARY KEY NOT NULL,
    address_digest TEXT NOT NULL,
    encrypted_address TEXT NOT NULL,
    code_digest TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('sending', 'active', 'invalid', 'used')),
    claim TEXT
);
CREATE INDEX email_challenge_expiry ON email_challenges(expires_at);
CREATE UNIQUE INDEX email_challenge_claim ON email_challenges(claim) WHERE claim IS NOT NULL;
CREATE TABLE oauth_attempts (
    id TEXT PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('apple', 'google', 'github')),
    state_digest TEXT NOT NULL UNIQUE,
    challenge TEXT NOT NULL,
    provider_verifier TEXT NOT NULL,
    nonce TEXT NOT NULL,
    link_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
    link_family_id TEXT,
    result_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
    verified_issuer TEXT,
    verified_subject TEXT,
    encrypted_email TEXT,
    expires_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'processing', 'ready', 'cancelled', 'failed', 'used')),
    error_code TEXT,
    claim TEXT
);
CREATE INDEX oauth_attempt_expiry ON oauth_attempts(expires_at);
CREATE UNIQUE INDEX oauth_attempt_claim ON oauth_attempts(claim) WHERE claim IS NOT NULL;
CREATE TABLE session_families (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    authenticated_at INTEGER NOT NULL,
    hard_expiry INTEGER NOT NULL,
    revoked_at INTEGER
);
CREATE INDEX session_expiry ON session_families(hard_expiry);
CREATE TABLE session_tokens (
    digest TEXT PRIMARY KEY NOT NULL,
    family_id TEXT NOT NULL REFERENCES session_families(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    claim TEXT
);
CREATE INDEX tokens_by_family ON session_tokens(family_id);
CREATE INDEX tokens_by_expiry ON session_tokens(kind, expires_at);
CREATE TABLE throttle (
    key TEXT PRIMARY KEY NOT NULL,
    count INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
);
CREATE INDEX throttle_expiry ON throttle(reset_at);

CREATE TABLE billing_customers (
    scope_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(scope_id) ON DELETE CASCADE,
    paddle_customer_id TEXT UNIQUE,
    synced_at INTEGER NOT NULL DEFAULT 0,
    reconcile_after INTEGER NOT NULL DEFAULT 0,
    lease_token TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX customer_reconcile ON billing_customers(reconcile_after);
CREATE TABLE purchase_intents (
    id TEXT PRIMARY KEY NOT NULL,
    scope_id TEXT NOT NULL REFERENCES billing_customers(scope_id) ON DELETE CASCADE,
    price_alias TEXT NOT NULL CHECK (price_alias IN ('pro_monthly', 'pro_annual')),
    price_id TEXT NOT NULL,
    paddle_transaction_id TEXT UNIQUE,
    checkout_url TEXT,
    state TEXT NOT NULL CHECK (state IN ('reserved', 'creating', 'ready', 'review', 'complete', 'cancelled')),
    created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX one_open_purchase ON purchase_intents(scope_id) WHERE state IN ('reserved', 'creating', 'ready', 'review');
CREATE TABLE purchase_keys (
    scope_id TEXT NOT NULL REFERENCES accounts(scope_id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    intent_id TEXT NOT NULL REFERENCES purchase_intents(id) ON DELETE CASCADE,
    PRIMARY KEY (scope_id, key)
);
CREATE TABLE subscriptions (
    paddle_subscription_id TEXT PRIMARY KEY NOT NULL,
    scope_id TEXT NOT NULL REFERENCES accounts(scope_id) ON DELETE CASCADE,
    price_id TEXT NOT NULL,
    state TEXT NOT NULL,
    paid_through INTEGER NOT NULL DEFAULT 0,
    verified_transaction_id TEXT,
    grants_access INTEGER NOT NULL CHECK (grants_access IN (0, 1)),
    observed_at INTEGER NOT NULL,
    provider_updated_at INTEGER NOT NULL
);
CREATE INDEX subscriptions_by_scope ON subscriptions(scope_id);
CREATE TABLE webhook_inbox (
    event_id TEXT PRIMARY KEY NOT NULL,
    event_type TEXT,
    occurred_at INTEGER,
    customer_id TEXT,
    transaction_id TEXT,
    subscription_id TEXT,
    entity_id TEXT,
    entity_updated_at INTEGER,
    received_at INTEGER NOT NULL,
    available_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    processed_at INTEGER
);
CREATE INDEX pending_inbox ON webhook_inbox(available_at) WHERE processed_at IS NULL;
