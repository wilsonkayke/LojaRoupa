import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthUsersRepository } from './auth-users.repository.js';
import { normalizeLogin, toAuthenticatedUser, type AuthenticatedUser } from './auth.types.js';
import { PasswordService } from './password.service.js';
import { SessionTokenService } from './session-token.service.js';

export const INVALID_CREDENTIALS = 'Credenciais inválidas';

@Injectable()
export class AuthService {
  constructor(
    @Inject(AuthUsersRepository) private readonly users: AuthUsersRepository,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(SessionTokenService) private readonly tokens: SessionTokenService,
  ) {}

  /** Verifies credentials; the same generic error covers every failure. */
  async login(login: string, password: string): Promise<{ user: AuthenticatedUser; token: string }> {
    const user = await this.checkCredentials(login, password);
    if (!user) throw new UnauthorizedException(INVALID_CREDENTIALS);
    const token = await this.tokens.sign({ userId: user.id, sessionStamp: user.sessionStamp });
    return { user: toAuthenticatedUser(user), token };
  }

  /**
   * Credentials check WITHOUT a session (e.g. a manager authorizing a discount
   * at the PDV): the active user, or null for any failure. Never issues a
   * token, never returns the hash. `credentialsStamp` is the user's session
   * stamp at verification time (opaque, server-side only): with
   * `credentialsUnchanged` a caller confirms, later and under its own lock,
   * that no password/role/active change or logout happened in between.
   */
  async verifyCredentials(login: string, password: string): Promise<(AuthenticatedUser & { credentialsStamp: number }) | null> {
    const user = await this.checkCredentials(login, password);
    return user ? { ...toAuthenticatedUser(user), credentialsStamp: user.sessionStamp } : null;
  }

  /** True while the user is active and its session stamp is still `stamp` (see verifyCredentials). */
  async credentialsUnchanged(userId: number, stamp: number): Promise<boolean> {
    const user = await this.users.findById(userId);
    return !!user && user.active && user.sessionStamp === stamp;
  }

  private async checkCredentials(login: string, password: string) {
    const user = await this.users.findByLogin(normalizeLogin(login));
    // Always run one Argon2 verification so timing does not reveal valid logins.
    const valid = await this.passwords.verify(user?.passwordHash ?? (await this.passwords.dummyHash()), password);
    return user && valid && user.active ? user : null;
  }

  /**
   * Resolves a session token to an active user, or null. Checked on every
   * protected request: signature, expiry, user still active, session not revoked.
   */
  async authenticate(token: string): Promise<AuthenticatedUser | null> {
    const claims = await this.tokens.verify(token);
    if (!claims) return null;
    const user = await this.users.findById(claims.userId);
    if (!user || !user.active || user.sessionStamp !== claims.sessionStamp) return null;
    return toAuthenticatedUser(user);
  }

  /** Revokes every session of the user (persisted in the database). */
  logout(userId: number): Promise<void> {
    return this.users.revokeSessions(userId);
  }
}
