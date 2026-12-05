CREATE TABLE ai_reservations (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    scope_id TEXT NOT NULL REFERENCES accounts(scope_id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    model TEXT NOT NULL,
    price_version TEXT NOT NULL,
    reserved_microusd INTEGER NOT NULL CHECK (reserved_microusd > 0),
    spent_microusd INTEGER CHECK (spent_microusd >= 0),
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    settled_at INTEGER,
    PRIMARY KEY (account_id, request_key)
);
CREATE INDEX ai_usage_time ON ai_reservations(started_at);
CREATE INDEX ai_usage_account ON ai_reservations(account_id, started_at);
CREATE INDEX ai_usage_scope ON ai_reservations(scope_id, started_at);
