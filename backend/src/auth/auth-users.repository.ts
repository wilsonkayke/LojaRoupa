import { db } from '../prisma/db.js';
import type { DbExecutor } from '../prisma/db-types.js';
import { ROLES, type AuthUserRecord, type Role } from './auth.types.js';

/** Data access needed by authentication. Swappable in tests. */
export abstract class AuthUsersRepository {
  abstract findByLogin(login: string): Promise<AuthUserRecord | null>;
  abstract findById(id: number): Promise<AuthUserRecord | null>;
  /** Moves the user's session stamp forward, revoking every issued session. */
  abstract revokeSessions(id: number): Promise<void>;
}

interface UserRow {
  id: number;
  name: string;
  login: string;
  role: string;
  active: boolean;
  passwordHash: string;
  updatedAt: Date;
}

function toRecord(row: UserRow | null): AuthUserRecord | null {
  if (!row) return null;
  if (!(ROLES as readonly string[]).includes(row.role)) return null;
  return {
    id: row.id,
    name: row.name,
    login: row.login,
    role: row.role as Role,
    active: row.active,
    passwordHash: row.passwordHash,
    sessionStamp: row.updatedAt.getTime(),
  };
}

/**
 * Prisma 8 implementation. The session stamp is User.updatedAt: it needs no
 * contract change, persists across restarts and is shared by every instance.
 */
export class PrismaAuthUsersRepository extends AuthUsersRepository {
  constructor(private readonly q: DbExecutor = db) {
    super();
  }

  async findByLogin(login: string): Promise<AuthUserRecord | null> {
    return toRecord((await this.q.orm.public.User.where({ login }).first()) as UserRow | null);
  }

  async findById(id: number): Promise<AuthUserRecord | null> {
    return toRecord((await this.q.orm.public.User.where({ id }).first()) as UserRow | null);
  }

  async revokeSessions(id: number): Promise<void> {
    // Strictly increases the stamp even if the clock did not move. The row is locked BEFORE the clock is
    // read: a plain UPDATE computes clock_timestamp() and only then waits for a concurrent FOR SHARE, so a
    // logout that waited for a discount authorization would be stamped before it and not invalidate it.
    await this.q.execute(
      this.q.raw.sql`WITH locked AS (SELECT id FROM "User" WHERE id = ${id} FOR UPDATE)
          UPDATE "User" u SET "updatedAt" = GREATEST(clock_timestamp(), u."updatedAt" + interval '1 millisecond') FROM locked WHERE u.id = locked.id`
        .affectedCount()
        .build(),
    );
  }
}
