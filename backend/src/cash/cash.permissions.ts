import type { AuthenticatedUser, Role } from '../auth/auth.types.js';

/** Who can use the cash module at all (open, see whether it is open, close blind). */
export const CASH_ROLES: Role[] = ['OWNER', 'MANAGER', 'SELLER'];

/** Expected balance, totals, supplies/withdrawals, divergences and history. */
export const CASH_MANAGERS: Role[] = ['OWNER', 'MANAGER'];

export function canManageCash(user: AuthenticatedUser): boolean {
  return CASH_MANAGERS.includes(user.role);
}
