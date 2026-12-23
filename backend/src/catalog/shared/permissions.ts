import type { AuthenticatedUser, Role } from '../../auth/auth.types.js';

/**
 * Catalog permissions (enforced in the backend; the frontend only mirrors them):
 * OWNER and MANAGER manage the catalog and see costs; SELLER only reads active
 * products, sale prices and availability.
 */
export const CATALOG_MANAGERS: readonly Role[] = ['OWNER', 'MANAGER'];

export function canManageCatalog(user: AuthenticatedUser): boolean {
  return CATALOG_MANAGERS.includes(user.role);
}

/** Cost prices and margins: never sent to SELLER, nested responses included. */
export function canSeeCosts(user: AuthenticatedUser): boolean {
  return CATALOG_MANAGERS.includes(user.role);
}
