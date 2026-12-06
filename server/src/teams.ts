import { Hono } from 'hono';
import { z } from 'zod';
import { ApiError, day, decryptAddress, digest, emailSchema, encryptAddress, id, idSchema, json, now, parse, randomSecret, throttle, type App, type Ctx } from './common';
import { sendMail } from './mail';
import { requireSession, type Session } from './session';

export const teams = new Hono<App>();

export interface Access {
  workspace_id: string;
  role: 'owner' | 'admin' | 'member';
  name: string;
  seats: number;
  paid_through: number;
  epoch: number;
  head_id: string | null;
  seat: number;
}

export const workspaceId = (ctx: Ctx) => parse(idSchema, ctx.req.param('workspace_id'));
const requestKey = (ctx: Ctx) => parse(idSchema, ctx.req.header('Idempotency-Key'));
const active = 'seat <= seats AND paid_through > ?';
const manager = "role IN ('owner', 'admin')";
export const activeAccount = `SELECT account_id FROM team_access WHERE workspace_id = ? AND ${active}`;
const managers = `${activeAccount} AND ${manager}`;

export async function access(ctx: Ctx, workspace: string, account: Session, paid = true) {
  const row = await ctx.env.DB.prepare('SELECT * FROM team_access WHERE workspace_id = ? AND account_id = ?')
    .bind(workspace, account.id).first<Access>();
  if (!row) throw new ApiError(404, 'team_workspace_missing');
  if (paid && (row.paid_through <= now() || row.seat > row.seats)) throw new ApiError(403, 'team_entitlement_required');
  return row;
}

const visible = (row: Access) => ({
  id: row.workspace_id, type: 'team', name: row.name, role: row.role, seats: row.seats,
  active: row.seat <= row.seats && row.paid_through > now(), key_epoch: row.epoch,
});

export function audit(ctx: Ctx, event: string, workspace: string, actor: string, object: string | null, guard: string, ...args: string[]) {
  return ctx.env.DB.prepare(`
    INSERT INTO team_audit (id, workspace_id, actor_id, action, object_id, occurred_at)
    SELECT ?, ?, ?, ?, ?, ? WHERE ${guard}
  `).bind(id(), workspace, actor, event, object, now(), ...args);
}

teams.get('/workspaces', async (ctx) => {
  const account = await requireSession(ctx);
  const cursor = ctx.req.query('cursor');
  const rows = await ctx.env.DB.prepare(`
    SELECT * FROM team_access WHERE account_id = ? AND workspace_id > ? ORDER BY workspace_id LIMIT 51
  `).bind(account.id, cursor ? parse(idSchema, cursor) : '').all<Access>();
  const items = rows.results.slice(0, 50).map(visible);
  return ctx.json({ items, next_cursor: rows.results.length > 50 ? items.at(-1)?.id : null });
});

teams.post('/workspaces', async (ctx) => {
  const account = await requireSession(ctx);
  const { name } = await json(ctx, z.object({ name: z.string().trim().min(1).max(80) }).strict());
  const key = requestKey(ctx);
  const workspace = id();
  const db = ctx.env.DB;
  const time = now();
  await throttle(db, 'team-create:' + account.id, 20, day);
  await db.batch([
    db.prepare(`
      INSERT INTO team_workspaces (id, owner_id, name, create_key) VALUES (?, ?, ?, ?)
      ON CONFLICT (owner_id, create_key) DO NOTHING
    `).bind(workspace, account.id, name, key),
    db.prepare(`
      INSERT INTO team_members SELECT id, owner_id, 'owner', ? FROM team_workspaces WHERE id = ?
    `).bind(time, workspace),
    audit(ctx, 'workspace_created', workspace, account.id, null, 'EXISTS (SELECT 1 FROM team_workspaces WHERE id = ?)', workspace),
  ]);
  const row = await db.prepare(`
    SELECT a.* FROM team_access a JOIN team_workspaces w ON w.id = a.workspace_id
    WHERE a.account_id = ? AND w.create_key = ? AND w.owner_id = a.account_id
  `).bind(account.id, key).first<Access>();
  if (!row || row.name !== name) throw new ApiError(409, 'idempotency_conflict');
  return ctx.json(visible(row), 201);
});

teams.get('/workspaces/:workspace_id/members', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  await access(ctx, workspace, account);
  const { results } = await ctx.env.DB.prepare(`
    SELECT m.account_id, a.email, m.role, (m.seat <= m.seats) AS seated
    FROM team_access m JOIN accounts a ON a.id = m.account_id
    WHERE m.workspace_id = ? AND ? IN (${activeAccount})
    ORDER BY m.seat LIMIT 100
  `).bind(workspace, account.id, workspace, now()).all();
  return ctx.json({ items: results });
});

teams.post('/workspaces/:workspace_id/invitations', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const { email, role } = await json(ctx, z.object({ email: emailSchema, role: z.enum(['admin', 'member']) }).strict());
  const row = await access(ctx, workspace, account);
  if (row.role === 'member' || (row.role === 'admin' && role === 'admin')) throw new ApiError(403, 'team_forbidden');
  const key = requestKey(ctx);
  const db = ctx.env.DB;
  const address = await digest(ctx.env, 'team-address', email);
  await db.prepare(`
    DELETE FROM team_invitations WHERE workspace_id = ? AND issuer_id = ? AND create_key = ?
      AND state = 'sending' AND sending_until <= ?
  `).bind(workspace, account.id, key, now()).run();
  const existing = await db.prepare(`
    SELECT id, address_digest, role, state FROM team_invitations WHERE workspace_id = ? AND issuer_id = ? AND create_key = ?
  `).bind(workspace, account.id, key).first<{ id: string; address_digest: string; role: string; state: string }>();
  if (existing) {
    if (existing.address_digest !== address || existing.role !== role) throw new ApiError(409, 'idempotency_conflict');
    if (existing.state === 'sending') throw new ApiError(409, 'team_invite_sending');
    return ctx.json({ id: existing.id }, 202);
  }
  await throttle(db, 'team-invite:' + workspace, 30, day);
  const token = randomSecret();
  const invite = id();
  const time = now();
  const permission = role === 'admin' ? "AND role = 'owner'" : '';
  const created = await db.prepare(`
    INSERT INTO team_invitations SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending'
    WHERE ? IN (${managers} ${permission})
    ON CONFLICT (workspace_id, issuer_id, create_key) DO NOTHING
  `).bind(invite, workspace, address, await encryptAddress(ctx.env, invite, email), await digest(ctx.env, 'team-invite', token),
    account.id, key, role, time + 7 * day, time + 60, account.id, workspace, time).run();
  if (!created.meta.changes) throw new ApiError(409, 'team_invite_sending');
  try {
    const ru = /^ru\b/i.test(ctx.req.header('Accept-Language') ?? '');
    await sendMail(ctx.env, {
      to: email,
      subject: ru ? 'Приглашение в команду Elti' : 'Invitation to an Elti team',
      text: ru
        ? `Откройте настройки Elti → Команда и введите код. Код действует семь дней и привязан к этому адресу.\n\n${token}`
        : `Open Elti Settings → Team and enter this code. It expires in seven days and belongs to this email address.\n\n${token}`,
    });
  } catch (error) {
    await db.prepare("DELETE FROM team_invitations WHERE id = ? AND state = 'sending'").bind(invite).run();
    throw error;
  }
  const [delivered] = await db.batch([
    db.prepare(`
      UPDATE team_invitations SET state = 'active' WHERE id = ? AND state = 'sending'
      AND ? IN (${managers} ${permission})
    `).bind(invite, account.id, workspace, now()),
    audit(ctx, 'invitation_sent', workspace, account.id, invite, 'changes() = 1'),
  ]);
  if (!delivered.meta.changes) throw new ApiError(403, 'team_forbidden');
  return ctx.json({ id: invite }, 202);
});

teams.get('/workspaces/:workspace_id/invitations', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const row = await access(ctx, workspace, account);
  if (row.role === 'member') throw new ApiError(403, 'team_forbidden');
  const { results } = await ctx.env.DB.prepare(`
    SELECT id, role, expires_at, encrypted_address FROM team_invitations
    WHERE workspace_id = ? AND expires_at > ? AND state = 'active' AND ? IN (${managers})
    ORDER BY expires_at DESC LIMIT 100
  `).bind(workspace, now(), account.id, workspace, now())
    .all<{ id: string; role: string; expires_at: number; encrypted_address: string }>();
  const items = await Promise.all(results.map(async ({ encrypted_address, ...item }) => ({
    ...item, email: await decryptAddress(ctx.env, item.id, encrypted_address),
  })));
  return ctx.json({ items });
});

teams.delete('/workspaces/:workspace_id/invitations/:invite_id', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const invite = parse(idSchema, ctx.req.param('invite_id'));
  const db = ctx.env.DB;
  const [revoked] = await db.batch([
    db.prepare(`
      UPDATE team_invitations SET state = 'revoked', encrypted_address = NULL WHERE id = ? AND workspace_id = ? AND state IN ('sending', 'active')
      AND ? IN (${managers} AND (team_invitations.role = 'member' OR role = 'owner'))
    `).bind(invite, workspace, account.id, workspace, now()),
    audit(ctx, 'invitation_revoked', workspace, account.id, invite, 'changes() = 1'),
  ]);
  if (!revoked.meta.changes) throw new ApiError(404, 'not_found');
  return ctx.body(null, 204);
});

teams.post('/invitations/accept', async (ctx) => {
  const account = await requireSession(ctx);
  const { token } = await json(ctx, z.object({ token: z.string().trim().regex(/^[A-Za-z0-9_-]{43}$/) }).strict());
  const time = now();
  const db = ctx.env.DB;
  await throttle(db, 'team-redeem:' + account.id, 30, 600);
  const invitation = await db.prepare(`
    SELECT id, workspace_id FROM team_invitations WHERE token_digest = ? AND address_digest = ?
    AND state = 'active' AND expires_at > ?
  `).bind(await digest(ctx.env, 'team-invite', token), await digest(ctx.env, 'team-address', account.email), time)
    .first<{ id: string; workspace_id: string }>();
  if (!invitation) throw new ApiError(410, 'team_invite_invalid');
  const workspace = invitation.workspace_id;
  const [joined] = await db.batch([
    db.prepare(`
      INSERT INTO team_members (workspace_id, account_id, role, assigned_at)
      SELECT w.id, ?, i.role, ? FROM team_invitations i JOIN team_workspaces w ON w.id = i.workspace_id
      WHERE i.id = ? AND i.state = 'active' AND i.expires_at > ?
      AND i.issuer_id IN (${managers} AND (i.role = 'member' OR role = 'owner'))
      AND w.paid_through > ? AND w.seats > (SELECT COUNT(*) FROM team_members WHERE workspace_id = w.id)
      ON CONFLICT DO NOTHING
    `).bind(account.id, time, invitation.id, time, workspace, time, time),
    db.prepare("UPDATE team_invitations SET state = 'redeemed', encrypted_address = NULL WHERE id = ? AND changes() = 1").bind(invitation.id),
    audit(ctx, 'member_joined', workspace, account.id, account.id, 'changes() = 1'),
  ]);
  if (!joined.meta.changes) throw new ApiError(409, 'team_invite_unavailable');
  return ctx.json(visible(await access(ctx, workspace, account, false)));
});

teams.delete('/workspaces/:workspace_id/members/:account_id', async (ctx) => {
  const actor = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const member = parse(idSchema, ctx.req.param('account_id'));
  const db = ctx.env.DB;
  const [removed] = await db.batch([
    db.prepare(`
      DELETE FROM team_members WHERE workspace_id = ? AND account_id = ? AND role <> 'owner'
      AND ? IN (${managers} AND (team_members.role = 'member' OR role = 'owner'))
    `).bind(workspace, member, actor.id, workspace, now()),
    db.prepare('UPDATE team_workspaces SET epoch = epoch + 1 WHERE id = ? AND changes() = 1').bind(workspace),
    audit(ctx, 'member_removed', workspace, actor.id, member, 'changes() = 1'),
    db.prepare(`
      DELETE FROM team_envelopes WHERE workspace_id = ? AND device_id IN (SELECT id FROM team_devices WHERE account_id = ?)
      AND NOT EXISTS (SELECT 1 FROM team_members WHERE workspace_id = ? AND account_id = ?)
    `).bind(workspace, member, workspace, member),
    db.prepare(`
      DELETE FROM team_oidc_identities WHERE workspace_id = ? AND account_id = ?
      AND NOT EXISTS (SELECT 1 FROM team_members WHERE workspace_id = ? AND account_id = ?)
    `).bind(workspace, member, workspace, member),
    db.prepare(`
      UPDATE team_invitations SET state = 'revoked', encrypted_address = NULL WHERE workspace_id = ? AND issuer_id = ? AND state IN ('sending', 'active')
      AND NOT EXISTS (SELECT 1 FROM team_members WHERE workspace_id = ? AND account_id = ?)
    `).bind(workspace, member, workspace, member),
  ]);
  if (!removed.meta.changes) throw new ApiError(403, 'team_forbidden');
  return ctx.body(null, 204);
});

teams.get('/workspaces/:workspace_id/audit', async (ctx) => {
  const account = await requireSession(ctx);
  const workspace = workspaceId(ctx);
  const row = await access(ctx, workspace, account);
  if (row.role === 'member') throw new ApiError(403, 'team_forbidden');
  const cursor = ctx.req.query('cursor');
  const [date, before] = cursor ? parse(z.string().regex(/^\d{1,12}\.[A-Za-z0-9_-]{16,128}$/), cursor).split('.') : [String(now() + 1), ''];
  const { results } = await ctx.env.DB.prepare(`
    SELECT id, occurred_at, actor_id, action, workspace_id, object_id FROM team_audit
    WHERE workspace_id = ? AND ? IN (${managers}) AND (occurred_at, id) < (?, ?)
    ORDER BY occurred_at DESC, id DESC LIMIT 51
  `).bind(workspace, account.id, workspace, now(), Number(date), before)
    .all<{ id: string; occurred_at: number }>();
  const last = results[49];
  return ctx.json({
    items: results.slice(0, 50).map((event) => ({ ...event, occurred_at: new Date(event.occurred_at * 1000).toISOString(), outcome: 'succeeded' })),
    next_cursor: results.length > 50 ? `${last.occurred_at}.${last.id}` : null,
  });
});
