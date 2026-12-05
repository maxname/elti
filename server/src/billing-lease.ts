import { ApiError, id, now, type Env } from './common';
import type { BillingScope } from './payment-provider';

interface Lease {
  db: D1Database;
  time: number;
  lease: string;
  scopeGuard: string;
}

export async function reconcileLease(
  env: Env, scope: BillingScope, reconcile: (lease: Lease) => Promise<void>,
) {
  const time = now();
  const lease = id();
  const db = env.DB;
  const acquired = await db.prepare(`
    UPDATE billing_customers SET lease_token = ?, lease_until = ? WHERE scope_id = ? AND lease_until <= ?
    RETURNING scope_id
  `).bind(lease, time + 180, scope.scope_id, time).first();
  if (!acquired) throw new ApiError(503, 'billing_busy');
  const scopeGuard = 'EXISTS (SELECT 1 FROM billing_customers WHERE scope_id = ? AND lease_token = ? AND lease_until > unixepoch())';
  try {
    await reconcile({ db, time, lease, scopeGuard });
  } catch (error) {
    await db.prepare('UPDATE billing_customers SET reconcile_after = ? WHERE scope_id = ? AND lease_token = ?')
      .bind(time + 300, scope.scope_id, lease).run();
    throw error;
  } finally {
    await db.prepare('UPDATE billing_customers SET lease_token = NULL, lease_until = 0 WHERE scope_id = ? AND lease_token = ?')
      .bind(scope.scope_id, lease).run();
  }
}
