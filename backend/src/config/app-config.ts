import 'dotenv/config';

/**
 * Runtime configuration, read from the environment and validated once.
 * Secrets never live in code: AUTH_JWT_SECRET is mandatory and has no default.
 */
export interface AppConfig {
  port: number;
  corsOrigins: string[];
  trustProxy: boolean | number | string;
  auth: {
    jwtSecret: Uint8Array;
    sessionTtlSeconds: number;
    cookieName: string;
    cookieSecure: boolean;
    issuer: string;
    audience: string;
  };
  loginRateLimit: {
    ttlMs: number;
    perIp: number;
    perAccount: number;
    /** Per normalized login, whatever the client IP (slows distributed guessing). */
    perAccountGlobal: number;
  };
  reservationExpiry: {
    /** Interval of the automatic expiration of overdue stock reservations (0 = disabled). */
    intervalMs: number;
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

const DURATION = /^(\d+)\s*(s|m|h|d)?$/i;
const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

/** Parses "8h", "30m", "3600" (seconds) into seconds. */
export function parseDurationSeconds(value: string, name: string): number {
  const match = DURATION.exec(value.trim());
  if (!match) throw new Error(`${name} must be a duration like 8h, 30m or 3600`);
  const seconds = Number(match[1]) * UNIT_SECONDS[(match[2] ?? 's').toLowerCase()]!;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new Error(`${name} must be positive`);
  return seconds;
}

function parseBool(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value === '') return fallback;
  if (/^(1|true|yes)$/i.test(value)) return true;
  if (/^(0|false|no)$/i.test(value)) return false;
  throw new Error(`${name} must be true or false`);
}

function parsePositiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

/** RESERVATION_EXPIRY_INTERVAL_SECONDS: 30 by default (5–300); 0 disables. Disabled by default in tests. */
function parseExpiryInterval(value: string | undefined, nodeEnv: string | undefined): number {
  if (value === undefined || value.trim() === '') return nodeEnv === 'test' ? 0 : 30_000;
  const n = Number(value.trim());
  if (n === 0) return 0;
  if (!Number.isInteger(n) || n < 5 || n > 300) throw new Error('RESERVATION_EXPIRY_INTERVAL_SECONDS must be 0 or an integer between 5 and 300');
  return n * 1000;
}

function parseOrigins(value: string | undefined): string[] {
  const raw = value && value.trim() !== '' ? value : 'http://localhost:3000';
  return raw.split(',').map((o) => {
    const trimmed = o.trim();
    if (trimmed === '*') throw new Error('CORS_ORIGINS cannot be "*" when credentials are enabled');
    const url = new URL(trimmed);
    if (url.origin !== trimmed.replace(/\/$/, '')) throw new Error(`CORS_ORIGINS entry must be a bare origin: ${trimmed}`);
    return url.origin;
  });
}

function parseTrustProxy(value: string | undefined): boolean | number | string {
  if (value === undefined || value === '') return false;
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === 'true';
  if (/^\d+$/.test(value)) return Number(value);
  return value; // e.g. "loopback" or a CIDR list, as understood by Express
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const secret = env['AUTH_JWT_SECRET'];
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('AUTH_JWT_SECRET is required and must have at least 32 bytes');
  }
  const cookieSecure = parseBool(env['AUTH_COOKIE_SECURE'], false, 'AUTH_COOKIE_SECURE');
  // Local HTTP development keeps working; production must never send the session over plain HTTP.
  if (env['NODE_ENV'] === 'production' && !cookieSecure) {
    throw new Error('AUTH_COOKIE_SECURE must be true when NODE_ENV=production');
  }

  return {
    port: parsePositiveInt(env['PORT'], 3001, 'PORT'),
    corsOrigins: parseOrigins(env['CORS_ORIGINS']),
    trustProxy: parseTrustProxy(env['TRUST_PROXY']),
    auth: {
      jwtSecret: new TextEncoder().encode(secret),
      sessionTtlSeconds: parseDurationSeconds(env['AUTH_SESSION_TTL'] ?? '8h', 'AUTH_SESSION_TTL'),
      // The __Host- prefix forces Secure + Path=/ + no Domain; only valid over HTTPS.
      cookieName: cookieSecure ? '__Host-lr_session' : 'lr_session',
      cookieSecure,
      issuer: 'loja-roupa-api',
      audience: 'loja-roupa-admin',
    },
    loginRateLimit: {
      ttlMs: parsePositiveInt(env['LOGIN_RATE_TTL_SECONDS'], 900, 'LOGIN_RATE_TTL_SECONDS') * 1000,
      perIp: parsePositiveInt(env['LOGIN_RATE_LIMIT_PER_IP'], 20, 'LOGIN_RATE_LIMIT_PER_IP'),
      perAccount: parsePositiveInt(env['LOGIN_RATE_LIMIT_PER_ACCOUNT'], 5, 'LOGIN_RATE_LIMIT_PER_ACCOUNT'),
      perAccountGlobal: parsePositiveInt(
        env['LOGIN_RATE_LIMIT_PER_ACCOUNT_GLOBAL'],
        10,
        'LOGIN_RATE_LIMIT_PER_ACCOUNT_GLOBAL',
      ),
    },
    reservationExpiry: { intervalMs: parseExpiryInterval(env['RESERVATION_EXPIRY_INTERVAL_SECONDS'], env['NODE_ENV']) },
  };
}
