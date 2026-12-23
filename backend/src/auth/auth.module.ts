import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AuthUsersRepository, PrismaAuthUsersRepository } from './auth-users.repository.js';
import { normalizeLogin } from './auth.types.js';
import { LOGIN_MAX_LENGTH } from './dto/login.dto.js';
import { AuthGuard } from './guards/auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';
import { PasswordService } from './password.service.js';
import { SessionTokenService } from './session-token.service.js';

const clientIp = (req: Record<string, unknown>) => String((req as unknown as Request).ip ?? 'unknown');

/**
 * Normalized login from the raw body (the throttler runs before validation).
 * Inputs the DTO would reject share one bucket, so oversized or non-string
 * values cannot mint keys. Existing and unknown logins are counted alike:
 * the 429 reveals nothing about whether an account exists.
 */
export const accountKey = (req: Record<string, unknown>): string => {
  const login = (req['body'] as { login?: unknown } | undefined)?.login;
  if (typeof login !== 'string') return '';
  const normalized = normalizeLogin(login);
  return normalized.length > 0 && normalized.length <= LOGIN_MAX_LENGTH ? normalized : '';
};

@Module({
  imports: [
    // Applied only where @UseGuards(ThrottlerGuard) is used (POST /auth/login).
    // Sliding windows; a block lasts at most `ttl` (never permanent). Expired
    // keys are evicted by the storage sweep. In-memory storage: per process;
    // use a shared store if scaled horizontally (see docs/AUTH.md).
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        throttlers: [
          {
            name: 'login-ip',
            ttl: config.loginRateLimit.ttlMs,
            limit: config.loginRateLimit.perIp,
            getTracker: clientIp,
          },
          {
            name: 'login-account',
            ttl: config.loginRateLimit.ttlMs,
            limit: config.loginRateLimit.perAccount,
            getTracker: (req) => `${clientIp(req)}|${accountKey(req)}`,
          },
          {
            name: 'login-account-global',
            ttl: config.loginRateLimit.ttlMs,
            limit: config.loginRateLimit.perAccountGlobal,
            getTracker: (req) => `account|${accountKey(req)}`,
          },
        ],
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    SessionTokenService,
    { provide: AuthUsersRepository, useFactory: () => new PrismaAuthUsersRepository() },
    // Order matters: authentication first, then role authorization.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, PasswordService],
})
export class AuthModule {}
