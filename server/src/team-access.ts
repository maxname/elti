import { ApiError, type Ctx } from './common';
import { requireSession } from './session';

// Teams will supply current workspace membership, seat and entitlement checks.
// Personal subscriptions and client-supplied workspace IDs grant no workspace access.
export async function requireTeamHostAccess(ctx: Ctx): Promise<never> {
  await requireSession(ctx);
  throw new ApiError(403, 'team_entitlement_required');
}
