import { Hono } from 'hono';
import { z } from 'zod';
import { access, activeAccount, audit, workspaceId } from './teams';
import { ApiError, base64url, day, encoder, fromBase64url, id, idSchema, json, now, parse, randomSecret, readBody, throttle, type App, type Ctx } from './common';
import { requireSession, type Session } from './session';

export const teamSync = new Hono<App>();
const key = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const envelope = z.string().regex(/^[A-Za-z0-9_-]{122,160}$/);
const max = 16 * 1024 * 1024;

async function device(ctx: Ctx, account: Session) {
  const row = await ctx.env.DB.prepare('SELECT device_id FROM team_device_sessions WHERE family_id = ?')
    .bind(account.family_id).first<{ device_id: string }>();
  if (!row) throw new ApiError(403, 'team_device_unbound');
  return row.device_id;
}

teamSync.post('/devices', async (ctx) => {
  const account = await requireSession(ctx);
  const input = await json(ctx, z.object({ public_key: key, signing_public_key: key }).strict());
  await throttle(ctx.env.DB, 'team-devices:' + account.id, 100, day);
  const found = await ctx.env.DB.prepare(`
    INSERT INTO team_devices VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id, public_key, signing_public_key) DO UPDATE SET public_key = excluded.public_key
    RETURNING id
  `).bind(id(), account.id, input.public_key, input.signing_public_key).first<{ id: string }>();
  return ctx.json({ device_id: found?.id }, 201);
});

teamSync.post('/devices/:device_id/binding', async (ctx) => {
  const account = await requireSession(ctx);
  const recipient = parse(idSchema, ctx.req.param('device_id'));
  const challenge = randomSecret();
  const result = await ctx.env.DB.prepare(`
    INSERT INTO team_device_challenges
    SELECT ?, id, ?, ? FROM team_devices WHERE id = ? AND account_id = ?
    ON CONFLICT(family_id) DO UPDATE SET device_id = excluded.device_id, challenge = excluded.challenge, expires_at = excluded.expires_at
  `).bind(account.family_id, challenge, now() + 120, recipient, account.id).run();
  if (!result.meta.changes) throw new ApiError(404, 'not_found');
  return ctx.json({ challenge, message: `elti-team-device-v1:${recipient}:${challenge}` });
});

teamSync.put('/devices/:device_id/binding', async (ctx) => {
  const account = await requireSession(ctx);
  const recipient = parse(idSchema, ctx.req.param('device_id'));
  const { signature } = await json(ctx, z.object({ signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) }).strict());
  const db = ctx.env.DB;
  const time = now();
  const pending = await db.prepare(`
    SELECT c.challenge, d.signing_public_key FROM team_device_challenges c JOIN team_devices d ON d.id = c.device_id
    WHERE c.family_id = ? AND d.id = ? AND c.expires_at > ?
  `).bind(account.family_id, recipient, time).first<{ challenge: string; signing_public_key: string }>();
  if (!pending) throw new ApiError(409, 'team_device_challenge');
  const publicKey = await crypto.subtle.importKey('raw', fromBase64url(pending.signing_public_key), 'Ed25519', false, ['verify']);
  const message = encoder.encode(`elti-team-device-v1:${recipient}:${pending.challenge}`);
  if (!await crypto.subtle.verify('Ed25519', publicKey, fromBase64url(signature), message)) throw new ApiError(403, 'team_forbidden');
  const [consumed] = await db.batch([
    db.prepare(`
      DELETE FROM team_device_challenges WHERE family_id = ? AND device_id = ? AND challenge = ? AND expires_at > ?
    `).bind(account.family_id, recipient, pending.challenge, now()),
    db.prepare(`
      INSERT INTO team_device_sessions SELECT ?, ? WHERE changes() = 1
      ON CONFLICT(family_id) DO UPDATE SET device_id = excluded.device_id
    `).bind(account.family_id, recipient),
  ]);
  if (!consumed.meta.changes) throw new ApiError(409, 'team_device_challenge');
  return ctx.body(null, 204);
});

const root = '/workspaces/:workspace_id/sync';
teamSync.get(root + '/devices', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  await access(ctx, workspace, account);
  await device(ctx, account);
  const { results } = await ctx.env.DB.prepare(`
    SELECT d.id, d.public_key, d.signing_public_key, a.email,
      EXISTS (SELECT 1 FROM team_envelopes e JOIN team_workspaces w ON w.id = e.workspace_id
        WHERE w.id = ? AND w.epoch = e.epoch AND e.device_id = d.id) AS approved
    FROM team_devices d JOIN accounts a ON a.id = d.account_id
    WHERE d.account_id IN (${activeAccount}) AND ? IN (${activeAccount})
    ORDER BY d.id LIMIT 200
  `).bind(workspace, workspace, now(), account.id, workspace, now()).all();
  return ctx.json({ items: results });
});

teamSync.get(root + '/key-envelopes/:device_id', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const own = await device(ctx, account);
  if (own !== ctx.req.param('device_id')) throw new ApiError(404, 'not_found');
  const row = await access(ctx, workspace, account);
  const params = ctx.req.query('epoch');
  const epoch = params ? parse(z.coerce.number().int().min(1).max(row.epoch), params) : row.epoch;
  const result = await ctx.env.DB.prepare(`
    SELECT epoch, wrapped_key FROM team_envelopes WHERE workspace_id = ? AND device_id = ? AND epoch = ?
    AND ? IN (${activeAccount})
  `).bind(workspace, own, epoch, account.id, workspace, now()).first();
  if (!result) throw new ApiError(404, 'team_key_required');
  return ctx.json(result);
});

teamSync.put(root + '/key-envelopes/:device_id', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const own = await device(ctx, account);
  const recipient = parse(idSchema, ctx.req.param('device_id'));
  const { epoch, wrapped_key } = await json(ctx, z.object({ epoch: z.number().int().positive(), wrapped_key: envelope }).strict());
  const db = ctx.env.DB;
  const [saved] = await db.batch([
    db.prepare(`
      INSERT INTO team_envelopes SELECT w.id, w.epoch, d.id, ?
      FROM team_workspaces w CROSS JOIN team_devices d WHERE w.id = ? AND w.epoch = ? AND d.id = ?
      AND d.account_id IN (${activeAccount}) AND ? IN (${activeAccount})
      AND EXISTS (SELECT 1 FROM team_envelopes e WHERE e.workspace_id = w.id AND e.epoch = w.epoch AND e.device_id = ?)
      ON CONFLICT DO NOTHING
    `).bind(wrapped_key, workspace, epoch, recipient, workspace, now(), account.id, workspace, now(), own),
    audit(ctx, 'device_approved', workspace, account.id, recipient, 'changes() = 1'),
  ]);
  if (!saved.meta.changes) throw new ApiError(409, 'team_device_unavailable');
  return ctx.body(null, 204);
});

interface Revision {
  id: string;
  epoch: number;
  account_id: string;
  byte_count: number;
  committed_at: number;
}

const tag = (revision: string) => '"' + revision + '"';
teamSync.get(root + '/head', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const row = await access(ctx, workspace, account);
  const own = await device(ctx, account);
  const revision = row.head_id ? await ctx.env.DB.prepare(`
    SELECT id, epoch, r.account_id, byte_count, committed_at,
      EXISTS (SELECT 1 FROM team_envelopes e WHERE e.workspace_id = r.workspace_id AND e.epoch = r.epoch AND e.device_id = ?) AS readable
    FROM team_revisions r WHERE workspace_id = ? AND id = ? AND committed_at IS NOT NULL AND ? IN (${activeAccount})
  `).bind(own, workspace, row.head_id, account.id, workspace, now()).first<Revision & { readable: number }>() : null;
  ctx.header('ETag', tag(row.head_id ?? '0'));
  return ctx.json({ key_epoch: row.epoch, revision });
});

teamSync.get(root + '/revisions/:revision_id', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const own = await device(ctx, account);
  const revision = parse(idSchema, ctx.req.param('revision_id'));
  const db = ctx.env.DB;
  const find = () => db.prepare(`
    SELECT r.object_key FROM team_revisions r
    JOIN team_envelopes e ON e.workspace_id = r.workspace_id AND e.epoch = r.epoch AND e.device_id = ?
    WHERE r.workspace_id = ? AND r.id = ? AND r.committed_at IS NOT NULL
      AND ? IN (${activeAccount})
  `).bind(own, workspace, revision, account.id, workspace, now()).first<{ object_key: string }>();
  const row = await find();
  if (!row) throw new ApiError(404, 'not_found');
  const blob = await ctx.env.TEAM_SNAPSHOTS?.get(row.object_key);
  if (!blob) throw new ApiError(503, 'server_unavailable');
  if (!await find()) {
    await blob.body.cancel();
    throw new ApiError(404, 'not_found');
  }
  ctx.header('Content-Type', 'application/octet-stream');
  return ctx.body(blob.body);
});

teamSync.put(root + '/head', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const own = await device(ctx, account);
  const row = await access(ctx, workspace, account);
  const revision = parse(z.uuid(), ctx.req.header('Elti-Revision-Id'));
  if (revision !== ctx.req.header('Idempotency-Key')) throw new ApiError(400, 'invalid_input');
  const epoch = parse(z.coerce.number().int().positive(), ctx.req.header('Elti-Key-Epoch'));
  const base = parse(z.string().regex(/^"(?:0|[A-Za-z0-9_-]{16,128})"$/), ctx.req.header('If-Match')).slice(1, -1);
  const self = ctx.req.header('Elti-Key-Envelope');
  const wrapped = self ? parse(envelope, self) : null;
  const bucket = ctx.env.TEAM_SNAPSHOTS;
  if (!bucket) throw new ApiError(503, 'server_unavailable');
  const db = ctx.env.DB;
  await throttle(db, 'team-upload:' + account.id, 60, 600);
  await throttle(db, 'team-workspace-upload:' + workspace, 60, 600);
  const bytes = await readBody(ctx.req.raw, max);
  if (!bytes.length) throw new ApiError(400, 'invalid_input');
  const digest = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))) + '.' +
    base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(wrapped ?? ''))));
  // A unique R2 object per attempt means a losing request cannot overwrite or delete the winner.
  const object = id();
  const ready = `
    w.epoch = ? AND COALESCE(w.head_id, '0') = ? AND ? IN (${activeAccount})
    AND (
      EXISTS (SELECT 1 FROM team_envelopes e WHERE e.workspace_id = w.id AND e.epoch = w.epoch AND e.device_id = ?)
      OR (? IS NOT NULL AND (
        (w.head_id IS NULL AND w.owner_id = ?) OR EXISTS (
          SELECT 1 FROM team_revisions r JOIN team_envelopes e ON e.workspace_id = r.workspace_id
          AND e.epoch = r.epoch AND e.device_id = ?
          WHERE r.workspace_id = w.id AND r.id = w.head_id AND r.epoch < w.epoch
        )
      ))
    )
  `;
  const authorize = () => [epoch, base, account.id, workspace, now(), own, wrapped, account.id, own];
  const reply = async () => {
    const current = await access(ctx, workspace, account);
    const saved = await db.prepare(`
      SELECT id, base_id, account_id, device_id, epoch, ciphertext_digest, byte_count, committed_at
      FROM team_revisions WHERE workspace_id = ? AND id = ?
    `).bind(workspace, revision).first<Revision & { base_id: string; device_id: string; ciphertext_digest: string }>();
    if (!saved) return null;
    if (saved.account_id !== account.id || saved.device_id !== own || saved.epoch !== epoch || saved.base_id !== base || saved.ciphertext_digest !== digest) {
      throw new ApiError(409, 'idempotency_conflict');
    }
    if (saved.committed_at && current.epoch === epoch) {
      ctx.header('ETag', tag(revision));
      return ctx.json({ id: revision, epoch, account_id: saved.account_id, byte_count: saved.byte_count, committed_at: saved.committed_at });
    }
    return null;
  };
  const existing = await reply();
  if (existing) return existing;
  if (row.epoch !== epoch || (row.head_id ?? '0') !== base) throw new ApiError(409, 'team_revision_changed');
  const time = now();
  const reserved = await db.prepare(`
    INSERT INTO team_revisions SELECT w.id, ?, ?, ?, ?, w.epoch, ?, ?, ?, ?, NULL
    FROM team_workspaces w WHERE w.id = ? AND ${ready}
    ON CONFLICT DO NOTHING
  `).bind(revision, base, account.id, own, digest, object, bytes.length, time + 900, workspace, ...authorize()).run();
  if (!reserved.meta.changes) {
    const replay = await reply();
    if (replay) return replay;
    throw new ApiError(409, 'team_revision_changed');
  }
  let published = false;
  try {
    await bucket.put(object, bytes);
    const [committed] = await db.batch([
      db.prepare(`
        UPDATE team_revisions SET committed_at = ?, expires_at = ?
        WHERE object_key = ? AND expires_at > ? AND committed_at IS NULL
          AND EXISTS (SELECT 1 FROM team_workspaces w WHERE w.id = ? AND ${ready})
      `).bind(now(), now() + 30 * day, object, now(), workspace, ...authorize()),
      audit(ctx, 'snapshot_published', workspace, account.id, revision, 'changes() = 1'),
      db.prepare(`
        INSERT INTO team_envelopes SELECT workspace_id, epoch, device_id, ? FROM team_revisions
        WHERE object_key = ? AND committed_at IS NOT NULL AND ? IS NOT NULL
        ON CONFLICT DO NOTHING
      `).bind(wrapped, object, wrapped),
      db.prepare(`
        UPDATE team_workspaces SET head_id = ?
        WHERE id = ? AND EXISTS (SELECT 1 FROM team_revisions WHERE object_key = ? AND committed_at IS NOT NULL)
      `).bind(revision, workspace, object),
      db.prepare(`
        UPDATE team_revisions SET expires_at = MIN(expires_at, ?) WHERE workspace_id = ?
        AND committed_at IS NOT NULL AND id NOT IN (
          SELECT id FROM team_revisions WHERE workspace_id = ? AND committed_at IS NOT NULL
          ORDER BY committed_at DESC, id DESC LIMIT 20
        )
      `).bind(now(), workspace, workspace),
    ]);
    published = committed.meta.changes === 1;
    if (!published) throw new ApiError(409, 'team_revision_changed');
  } finally {
    // Cleanup only when D1 confirms that this object was never committed.
    if (!published) {
      const dropped = await db.prepare('DELETE FROM team_revisions WHERE object_key = ? AND committed_at IS NULL').bind(object).run();
      if (dropped.meta.changes) await bucket.delete(object);
    }
  }
  ctx.header('ETag', tag(revision));
  return ctx.json({ id: revision, epoch, account_id: account.id, byte_count: bytes.length, committed_at: time });
});
