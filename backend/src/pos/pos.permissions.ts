import type { Role } from '../auth/auth.types.js';

/**
 * PDV access: every operator role. Being able to use the PDV grants nothing
 * else — SELLER keeps the catalog's reduced view everywhere, and PDV
 * responses never include costs, margins or profit for any role.
 */
export const POS_ROLES: readonly Role[] = ['OWNER', 'MANAGER', 'SELLER'];

/** Sales history: OWNER/MANAGER see every PDV sale; SELLER only those they operated or that are attributed to them. */
export function canSeeAllSales(user: { role: Role }): boolean {
  return user.role === 'OWNER' || user.role === 'MANAGER';
}
