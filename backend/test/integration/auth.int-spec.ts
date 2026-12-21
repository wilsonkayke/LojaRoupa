/**
 * Auth against the real PostgreSQL through Prisma 8, always rolled back.
 * Covers login, inactive user, and logout revocation persisted in the DB.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaAuthUsersRepository } from '../../src/auth/auth-users.repository';
import { AuthService } from '../../src/auth/auth.service';
import { PasswordService } from '../../src/auth/password.service';
import { SessionTokenService } from '../../src/auth/session-token.service';
import { loadAppConfig } from '../../src/config/app-config';
import { db, insertId, uid, withRollback, type Tx } from './helpers';

const passwords = new PasswordService();
const tokens = new SessionTokenService(loadAppConfig());
const PASSWORD = 'senha-sintetica-integracao-123';

afterAll(async () => {
  await db.close();
});

async function seedUser(tx: Tx, active = true) {
  const login = uid('auth').toLowerCase();
  const hash = await passwords.hash(PASSWORD);
  const id = await insertId(
    tx,
    tx.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role, active) VALUES (${login}, ${'Usuário Sintético'}, ${hash}, ${'MANAGER'}, ${active}) RETURNING id`,
  );
  return { id, login, auth: new AuthService(new PrismaAuthUsersRepository(tx), passwords, tokens) };
}

describe('Auth + PostgreSQL (rollback)', () => {
  it('login, sessão válida e logout com revogação persistida em User.updatedAt', async () => {
    await withRollback(async (tx) => {
      const { id, login, auth } = await seedUser(tx);
      const { user, token } = await auth.login(login.toUpperCase(), PASSWORD);
      expect(user).toEqual({ id, name: 'Usuário Sintético', login, role: 'MANAGER' });
      expect(Object.keys(user)).not.toContain('passwordHash');
      expect(await auth.authenticate(token)).toEqual(user);

      await auth.logout(id);
      expect(await auth.authenticate(token)).toBeNull();

      const again = await auth.login(login, PASSWORD);
      expect(await auth.authenticate(again.token)).toEqual(user);
    });
  });

  it('credenciais inválidas e usuário desativado recebem a mesma mensagem genérica', async () => {
    await withRollback(async (tx) => {
      const active = await seedUser(tx);
      const inactive = await seedUser(tx, false);
      await expect(active.auth.login(active.login, 'senha-errada-000')).rejects.toThrow('Credenciais inválidas');
      await expect(active.auth.login(uid('nao_existe'), PASSWORD)).rejects.toThrow('Credenciais inválidas');
      await expect(inactive.auth.login(inactive.login, PASSWORD)).rejects.toThrow('Credenciais inválidas');
    });
  });

  it('desativar o usuário invalida a sessão já emitida', async () => {
    await withRollback(async (tx) => {
      const { id, login, auth } = await seedUser(tx);
      const { token } = await auth.login(login, PASSWORD);
      await tx.execute(tx.raw.sql`UPDATE "User" SET active = false WHERE id = ${id}`.affectedCount().build());
      expect(await auth.authenticate(token)).toBeNull();
    });
  });
});
