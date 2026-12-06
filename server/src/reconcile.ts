import { ApiError, day, now, type Env } from './common';
import type { BillingScope, PaymentEvent, ProviderName } from './payment-provider';
import { paymentProviders } from './payment-providers';

interface Inbox extends PaymentEvent {
  attempts: number;
  provider: ProviderName;
}

export async function scheduledWork(env: Env) {
  const db = env.DB;
  const time = now();
  const trim = time - 30 * day;
  await db.batch([
    db.prepare('DELETE FROM team_invitations WHERE expires_at <= ?').bind(time),
    db.prepare('DELETE FROM team_audit WHERE occurred_at <= ?').bind(time - 90 * day),
    db.prepare('DELETE FROM team_oidc_attempts WHERE expires_at <= ?').bind(time),
    db.prepare('DELETE FROM team_device_challenges WHERE expires_at <= ?').bind(time),
    db.prepare('DELETE FROM email_challenges WHERE expires_at <= ?').bind(time),
    db.prepare('DELETE FROM oauth_attempts WHERE expires_at <= ?').bind(time),
    db.prepare("DELETE FROM session_tokens WHERE kind = 'access' AND expires_at <= ?").bind(time),
    db.prepare('DELETE FROM session_families WHERE hard_expiry <= ?').bind(time),
    db.prepare('DELETE FROM ai_reservations WHERE started_at <= ?').bind(time - 90 * day),
    db.prepare('DELETE FROM throttle WHERE reset_at <= ?').bind(time),
    db.prepare('DELETE FROM webhook_inbox WHERE received_at <= ?').bind(time - 90 * day),
    db.prepare(`UPDATE webhook_inbox SET event_type = NULL, occurred_at = NULL, customer_id = NULL, transaction_id = NULL,
      subscription_id = NULL, entity_id = NULL, entity_updated_at = NULL
      WHERE received_at <= ? AND (processed_at IS NOT NULL OR attempts >= 20) AND event_type IS NOT NULL`).bind(trim),
  ]);
  if (env.TEAM_SNAPSHOTS) {
    const expired = await db.prepare(`
      SELECT r.object_key FROM team_revisions r JOIN team_workspaces w ON w.id = r.workspace_id
      WHERE r.expires_at <= ? AND r.id IS NOT w.head_id ORDER BY (r.committed_at IS NULL AND r.expires_at > ?), r.expires_at LIMIT 100
    `).bind(time, time - day).all<{ object_key: string }>();
    for (const { object_key } of expired.results) {
      await env.TEAM_SNAPSHOTS.delete(object_key);
      // Keep expired reservations one extra day so a delayed R2 PUT is swept again.
      await db.prepare(`
        DELETE FROM team_revisions WHERE object_key = ? AND (committed_at IS NOT NULL OR expires_at <= ?)
      `).bind(object_key, time - day).run();
    }
  }
  const available = (name: ProviderName) => paymentProviders[name].available(env);
  const paddle = Number(available('paddle'));
  const lava = Number(available('lava'));

  const inbox = (await db.prepare(`
    SELECT * FROM webhook_inbox WHERE processed_at IS NULL AND available_at <= ? AND attempts < 20
    AND ((provider = 'paddle' AND ?) OR (provider = 'lava' AND ?))
    ORDER BY available_at, received_at LIMIT 8
  `).bind(time, paddle, lava).all<Inbox>()).results;
  const seen = new Set<string>();
  for (const event of inbox) {
    try {
      const provider = paymentProviders[event.provider];
      const scope = await provider.scopeForEvent(env, event);
      if (!scope) throw new ApiError(503, 'billing_scope_pending');
      await provider.reconcile(env, scope, event);
      seen.add(scope.scope_id);
    } catch {
      const delay = Math.min(3600, 60 * 2 ** event.attempts);
      await db.prepare('UPDATE webhook_inbox SET attempts = attempts + 1, available_at = ? WHERE event_id = ? AND processed_at IS NULL')
        .bind(time + delay, event.event_id).run();
      if (event.attempts >= 5) console.warn('Payment event reconciliation delayed', event.provider);
    }
  }

  const backlog = (await db.prepare(`
    SELECT b.scope_id, b.provider_customer_id, b.provider, a.email FROM billing_customers b
    JOIN accounts a ON a.scope_id = b.scope_id
    WHERE b.reconcile_after <= ?
      AND ((b.provider = 'paddle' AND ?) OR (b.provider = 'lava' AND ?))
      AND EXISTS (SELECT 1 FROM purchase_intents p WHERE p.scope_id = b.scope_id
        AND (b.provider = 'paddle' OR p.state IN ('reserved', 'creating', 'ready', 'review')
          OR EXISTS (SELECT 1 FROM subscriptions s WHERE s.provider_subscription_id = p.provider_transaction_id
            AND (s.state = 'active' OR s.paid_through > ?))))
    ORDER BY b.reconcile_after LIMIT 8
  `).bind(time, paddle, lava, time).all<BillingScope>()).results;
  for (const scope of backlog) {
    if (seen.has(scope.scope_id)) continue;
    try {
      await paymentProviders[scope.provider].reconcile(env, scope);
    } catch {
      console.warn('Billing reconciliation delayed', scope.provider);
    }
  }
}
