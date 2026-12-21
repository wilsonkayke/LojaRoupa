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
    const user = await this.users.findByLogin(normalizeLogin(login));
    // Always run one Argon2 verification so timing does not reveal valid logins.
    const valid = await this.passwords.verify(user?.passwordHash ?? (await this.passwords.dummyHash()), password);
    if (!user || !valid || !user.active) throw new UnauthorizedException(INVALID_CREDENTIALS);

    const token = await this.tokens.sign({ userId: user.id, sessionStamp: user.sessionStamp });
    return { user: toAuthenticatedUser(user), token };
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
