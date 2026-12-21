import type { NextFunction, Request, Response } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function requestOrigin(req: Request): string | undefined {
  const origin = req.headers.origin;
  if (origin && origin !== 'null') return origin;
  const referer = req.headers.referer;
  if (!referer) return origin === 'null' ? 'null' : undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return 'null';
  }
}

/**
 * CSRF defense for the cookie session (together with SameSite=Strict):
 * state-changing requests must come from an allowed Origin (or Referer).
 * Requests with neither header are accepted only when they carry no session
 * cookie (non-browser clients such as curl); browsers always send Origin on POST.
 */
export function originCheck(allowedOrigins: string[], sessionCookieName: string) {
  const allowed = new Set(allowedOrigins);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = requestOrigin(req);
    const hasSession = (req.headers.cookie ?? '').split(';').some((c) => c.trim().startsWith(`${sessionCookieName}=`));
    if (origin ? allowed.has(origin) : !hasSession) return next();
    res.status(403).json({ statusCode: 403, message: 'Origem não permitida' });
  };
}
