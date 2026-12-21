import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

export interface SessionClaims {
  userId: number;
  sessionStamp: number;
}

/** Signs and verifies the HS256 session JWT carried in the HttpOnly cookie. */
@Injectable()
export class SessionTokenService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  sign(claims: SessionClaims): Promise<string> {
    const { jwtSecret, issuer, audience, sessionTtlSeconds } = this.config.auth;
    return new SignJWT({ sv: claims.sessionStamp })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(String(claims.userId))
      .setIssuer(issuer)
      .setAudience(audience)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${sessionTtlSeconds}s`)
      .sign(jwtSecret);
  }

  /** Returns the claims, or null for any invalid, expired or tampered token. */
  async verify(token: string): Promise<SessionClaims | null> {
    const { jwtSecret, issuer, audience } = this.config.auth;
    try {
      const { payload } = await jwtVerify(token, jwtSecret, { issuer, audience, algorithms: ['HS256'] });
      const userId = Number(payload.sub);
      const sessionStamp = payload['sv'];
      if (!Number.isSafeInteger(userId) || userId <= 0 || typeof sessionStamp !== 'number') return null;
      return { userId, sessionStamp };
    } catch {
      return null;
    }
  }
}
