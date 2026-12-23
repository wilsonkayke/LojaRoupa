import { Inject, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config/app-config.js';
import { AuthService } from '../auth.service.js';
import { IS_PUBLIC } from '../decorators/public.decorator.js';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator.js';
import { clearSessionCookie, readCookie } from '../session-cookie.js';

/** Global guard: every route requires a valid, active, non-revoked session unless @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<Request & AuthenticatedRequest>();
    const token = readCookie(req, this.config.auth.cookieName);
    const user = token ? await this.auth.authenticate(token) : null;
    if (!user) {
      if (token) clearSessionCookie(http.getResponse<Response>(), this.config);
      throw new UnauthorizedException('Não autenticado');
    }
    req.user = user;
    return true;
  }
}
