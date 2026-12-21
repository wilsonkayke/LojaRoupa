import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '../config/app-config.js';

function baseOptions(config: AppConfig): CookieOptions {
  return {
    httpOnly: true,
    secure: config.auth.cookieSecure,
    // localhost:3000 -> localhost:3001 is same-site, so Strict still works.
    sameSite: 'strict',
    path: '/',
  };
}

export function setSessionCookie(res: Response, config: AppConfig, token: string): void {
  res.cookie(config.auth.cookieName, token, { ...baseOptions(config), maxAge: config.auth.sessionTtlSeconds * 1000 });
}

export function clearSessionCookie(res: Response, config: AppConfig): void {
  res.clearCookie(config.auth.cookieName, baseOptions(config));
}

/** Reads one cookie from the Cookie header (no cookie-parser dependency). */
export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}
