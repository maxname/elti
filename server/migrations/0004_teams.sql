CREATE TABLE team_workspaces (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL,
    create_key TEXT NOT NULL,
    seats INTEGER NOT NULL DEFAULT 0 CHECK (seats IN (0, 5, 10, 25, 50)),
    paid_through INTEGER NOT NULL DEFAULT 0,
    epoch INTEGER NOT NULL DEFAULT 1,
    head_id TEXT,
    UNIQUE (owner_id, create_key)
);
CREATE TABLE team_members (
    workspace_id TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
    assigned_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, account_id)
);
CREATE INDEX team_members_by_account ON team_members(account_id);
CREATE VIEW team_access AS
SELECT m.*, w.name, w.seats, w.paid_through, w.epoch, w.head_id,
    ROW_NUMBER() OVER (PARTITION BY m.workspace_id
        ORDER BY (m.role = 'owner') DESC, m.assigned_at, m.account_id) AS seat
FROM team_members m JOIN team_workspaces w ON w.id = m.workspace_id;

CREATE TABLE team_invitations (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
    address_digest TEXT NOT NULL,
    encrypted_address TEXT,
    token_digest TEXT NOT NULL UNIQUE,
    issuer_id TEXT NOT NULL REFERENCES accounts(id),
    create_key TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    expires_at INTEGER NOT NULL,
    sending_until INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('sending', 'active', 'redeemed', 'revoked')),
    UNIQUE (workspace_id, issuer_id, create_key)
);
CREATE INDEX team_invitations_expiry ON team_invitations(expires_at);

CREATE TABLE team_audit (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL REFERENCES accounts(id),
    action TEXT NOT NULL,
    object_id TEXT,
    occurred_at INTEGER NOT NULL
);
CREATE INDEX team_audit_events ON team_audit(workspace_id, occurred_at DESC, id DESC);

CREATE TABLE team_devices (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    public_key TEXT NOT NULL,
    signing_public_key TEXT NOT NULL,
    UNIQUE (account_id, public_key, signing_public_key)
);
CREATE TABLE team_device_challenges (
    family_id TEXT PRIMARY KEY NOT NULL REFERENCES session_families(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES team_devices(id) ON DELETE CASCADE,
    challenge TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE TABLE team_device_sessions (
    family_id TEXT PRIMARY KEY NOT NULL REFERENCES session_families(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES team_devices(id) ON DELETE CASCADE
);
CREATE TABLE team_envelopes (
    workspace_id TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL,
    device_id TEXT NOT NULL REFERENCES team_devices(id) ON DELETE CASCADE,
    wrapped_key TEXT NOT NULL,
    PRIMARY KEY (workspace_id, epoch, device_id)
);
CREATE TABLE team_revisions (
    workspace_id TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    base_id TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    device_id TEXT NOT NULL REFERENCES team_devices(id),
    epoch INTEGER NOT NULL,
    ciphertext_digest TEXT NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    byte_count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    committed_at INTEGER,
    PRIMARY KEY (workspace_id, id)
);
CREATE INDEX team_revisions_expiry ON team_revisions(expires_at);

CREATE TRIGGER team_seat_reduction AFTER UPDATE OF seats ON team_workspaces
WHEN NEW.seats < OLD.seats
BEGIN
    UPDATE team_workspaces SET epoch = epoch + 1 WHERE id = NEW.id;
    DELETE FROM team_envelopes WHERE workspace_id = NEW.id AND device_id IN (
        SELECT d.id FROM team_devices d JOIN team_access a ON a.account_id = d.account_id
        WHERE a.workspace_id = NEW.id AND a.seat > NEW.seats
    );
END;

CREATE TABLE team_oidc_attempts (
    id TEXT PRIMARY KEY NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
    state_digest TEXT NOT NULL UNIQUE,
    challenge TEXT NOT NULL,
    provider_verifier TEXT NOT NULL,
    nonce TEXT NOT NULL,
    link_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
    link_family_id TEXT REFERENCES session_families(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    client_id TEXT NOT NULL,
    subject TEXT,
    expires_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'processing', 'ready', 'cancelled', 'failed', 'used')),
    claim TEXT UNIQUE
);
CREATE INDEX team_oidc_expiry ON team_oidc_attempts(expires_at);

CREATE TABLE team_oidc_identities (
    workspace_id TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (workspace_id, issuer, subject),
    UNIQUE (workspace_id, issuer, account_id)
);
