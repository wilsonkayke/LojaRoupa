export const ROLES = ['OWNER', 'MANAGER', 'SELLER'] as const;
export type Role = (typeof ROLES)[number];

/** The only user shape ever sent to clients: never includes passwordHash. */
export interface AuthenticatedUser {
  id: number;
  name: string;
  login: string;
  role: Role;
}

/** Internal record used for authentication decisions. */
export interface AuthUserRecord extends AuthenticatedUser {
  active: boolean;
  passwordHash: string;
  /**
   * Session stamp (ms). Sessions carry the stamp they were issued with; any
   * change to it (logout, deactivation, role/password change) revokes them.
   */
  sessionStamp: number;
}

export function toAuthenticatedUser(u: AuthUserRecord): AuthenticatedUser {
  return { id: u.id, name: u.name, login: u.login, role: u.role };
}

/** Logins are stored and compared trimmed and lower-case. */
export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}
