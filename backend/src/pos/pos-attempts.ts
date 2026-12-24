import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

/**
 * Failed manager-authorization attempts at the PDV, counted in a sliding
 * window (the login rate-limit window, LOGIN_RATE_TTL_SECONDS):
 *  - per authorizer login (whoever types it), and
 *  - per operator (one operator trying many logins).
 * Only FAILURES stay counted. While a password is being verified the attempt
 * holds a slot (`begin`), taken in the same synchronous step as the check, so
 * simultaneous requests never verify more passwords than the limit; the slot is
 * given back as soon as the attempt ends without a failure.
 * Unknown and existing logins are counted alike (the 429 reveals nothing).
 * In-memory, per process — like the login throttler (see docs/AUTH.md): a
 * restart clears it and several instances count separately.
 */
@Injectable()
export class PosAuthorizationAttempts {
  static readonly PER_LOGIN = 5;
  static readonly PER_OPERATOR = 10;
  private readonly failures = new Map<string, number[]>();
  /** Attempts still being verified, per bucket. */
  private readonly pending = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.ttlMs = config.loginRateLimit.ttlMs;
  }

  /** Throws 429 when either bucket is full. */
  assertAllowed(operatorId: number, login: string) {
    if (this.count(`l:${login}`) >= PosAuthorizationAttempts.PER_LOGIN || this.count(`o:${operatorId}`) >= PosAuthorizationAttempts.PER_OPERATOR) {
      throw new HttpException(
        { code: 'AUTHORIZATION_RATE_LIMITED', message: 'Muitas tentativas de autorização. Aguarde alguns minutos e tente novamente.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Checks the limits and takes a slot, with no await in between. The caller must
   * always `end` it (finally); `fail` turns the slot into a counted failure.
   */
  begin(operatorId: number, login: string): { fail: () => void; end: () => void } {
    this.assertAllowed(operatorId, login);
    const keys = this.keys(operatorId, login);
    for (const k of keys) this.pending.set(k, (this.pending.get(k) ?? 0) + 1);
    let open = true;
    const end = () => {
      if (!open) return;
      open = false;
      for (const k of keys) {
        const n = (this.pending.get(k) ?? 1) - 1;
        if (n > 0) this.pending.set(k, n);
        else this.pending.delete(k);
      }
    };
    return {
      fail: () => {
        if (!open) return;
        this.fail(operatorId, login);
        end();
      },
      end,
    };
  }

  fail(operatorId: number, login: string) {
    const now = Date.now();
    for (const k of this.keys(operatorId, login)) this.failures.set(k, [...this.recent(k, now), now]);
  }

  private keys(operatorId: number, login: string) {
    return [`l:${login}`, `o:${operatorId}`];
  }

  private count(key: string) {
    return this.recent(key, Date.now()).length + (this.pending.get(key) ?? 0);
  }

  private recent(key: string, now: number) {
    const list = (this.failures.get(key) ?? []).filter((t) => now - t < this.ttlMs);
    if (list.length) this.failures.set(key, list);
    else this.failures.delete(key);
    return list;
  }
}
