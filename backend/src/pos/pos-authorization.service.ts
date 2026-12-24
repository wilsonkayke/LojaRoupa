import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AuthService } from '../auth/auth.service.js';
import { normalizeLogin, type AuthenticatedUser, type Role } from '../auth/auth.types.js';
import { CatalogDb, opt } from '../catalog/shared/catalog-db.js';
import type { Tx } from '../prisma/db-types.js';
import type { AuthorizationRefDto, AuthorizeDiscountDto } from './pos.dto.js';
import { PosAuthorizationAttempts } from './pos-attempts.js';
import { PosCartService, STRUCTURAL_ISSUES, type CartEvaluation, type CartLineInput } from './pos-cart.service.js';
import type { DiscountInput } from './pos-pricing.js';
import { PosRepository } from './pos.repository.js';

/** Validity of an authorization (database clock). */
export const AUTHORIZATION_SECONDS = 120;

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Same text for every refusal (bad credentials, inactive, own login, profile without that limit). */
const DENIED =
  'Autorização recusada. Confira login e senha de um gerente ou do proprietário com permissão para este desconto (acima de 20%, somente o proprietário).';

/** What an authorization is bound to, besides the cart itself. */
export interface AuthorizationBinding {
  operatorId: number;
  sellerId: number;
  cashSessionId: number;
}

/** SHA-256 of the approved quote fingerprint + operator + seller + cash session. */
export function approvalHash(fingerprint: string, b: AuthorizationBinding): string {
  return sha256(JSON.stringify({ fingerprint, operatorId: b.operatorId, sellerId: b.sellerId, cashSessionId: b.cashSessionId }));
}

export interface AuthorizationRow {
  id: number;
  tokenHash: string;
  operatorId: number;
  authorizerId: number;
  authorizerName: string;
  authorizerRole: Role;
  authorizerActive: boolean;
  authorizerCurrentRole: Role;
  sellerId: number;
  cashSessionId: number;
  approvalHash: string;
  expiresAt: string;
  expired: boolean;
  usedAt: string | null;
  /**
   * The authorizer's row changed after the grant (password, role, active, logout: "updatedAt" moved).
   * `>=`: both columns have millisecond precision, so a change in the same rounded millisecond counts
   * as a change (conservative: a new authorization is asked for, never an old one accepted).
   */
  authorizerChanged: boolean;
}

export type AuthorizationCheck =
  | { ok: true; row: AuthorizationRow }
  | { ok: false; code: 'AUTHORIZATION_INVALID' | 'AUTHORIZATION_USED' | 'AUTHORIZATION_EXPIRED' | 'AUTHORIZATION_MISMATCH'; message: string };

/** Public view of a verified authorization (never the token or its hash). */
export interface AuthorizationView {
  id: number;
  expiresAt: string;
  authorizer: { id: number; name: string; role: Role };
}

/**
 * Manager authorization of a discount inside the PDV, without touching the
 * operator's session: the authorizer's login and password are checked with
 * the normal authentication (Argon2, generic errors, failures throttled) and
 * NO session is issued. The result is a single-use authorization valid for 2
 * minutes, bound to the operator, the open cash session, the seller and the
 * exact cart (approvalHash). Only the SHA-256 of its random token is stored;
 * the token lives in the operator's screen memory.
 *
 * Every use re-checks it (`check`); a finalization or a held sale consumes it
 * atomically (`consume`, row locked FOR UPDATE and a conditional UPDATE; the
 * database trigger refuses a second use or a use after expiry).
 */
@Injectable()
export class PosAuthorizationService {
  constructor(
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(PosAuthorizationAttempts) private readonly attempts: PosAuthorizationAttempts,
    @Inject(PosCartService) private readonly cart: PosCartService,
    @Inject(PosRepository) private readonly repo: PosRepository,
  ) {}

  async authorize(dto: AuthorizeDiscountDto, user: AuthenticatedUser) {
    if (!dto.discount) throw bad('DISCOUNT_REQUIRED', 'Informe o desconto a ser autorizado.');
    if (!dto.items.length) throw bad('CART_EMPTY', 'Adicione itens antes de solicitar autorização.');
    const login = normalizeLogin(dto.login);
    const attempt = this.attempts.begin(user.id, login);
    try {
      return await this.grant(dto, user, login, attempt.fail);
    } finally {
      attempt.end();
    }
  }

  /** `failed`: counts this attempt as a failure (see PosAuthorizationAttempts). */
  private async grant(dto: AuthorizeDiscountDto, user: AuthenticatedUser, login: string, failed: () => void) {
    const authorizer = await this.auth.verifyCredentials(login, dto.password);
    const items = dto.items as CartLineInput[];
    const discount = dto.discount as DiscountInput;

    return this.db.run(async (tx) => {
      const deny = () => {
        failed();
        return new ForbiddenException({ code: 'AUTHORIZATION_DENIED', message: DENIED });
      };
      if (!authorizer || authorizer.id === user.id || authorizer.role === 'SELLER') throw deny();
      // Authorizer row FOR SHARE until commit: a password/role/active change or a
      // logout (they all move "updatedAt") waits for this grant, and is then
      // seen by `check` ("updatedAt" >= createdAt). Changes committed between the
      // Argon2 check and this lock are caught by the stamp comparison.
      const [locked] = await tx.query(
        tx.raw.sql`SELECT id, role, active FROM "User" WHERE id = ${authorizer.id} FOR SHARE`.returnsRow({ id: 'pg/int4@1', role: 'pg/text@1', active: 'pg/bool@1' }).build(),
      );
      if (!locked?.active || locked.role !== authorizer.role || !(await this.auth.credentialsUnchanged(authorizer.id, authorizer.credentialsStamp))) throw deny();

      const cashSessionId = await this.openSession(tx);
      const seller = await this.repo.seller(tx, dto.sellerId);
      if (!seller) throw bad('SELLER_INVALID', 'Selecione um vendedor ativo.');

      const own = (await this.cart.evaluate(tx, { items, discount }, user)).quote;
      if (own.discount && !own.discount.error) throw bad('AUTHORIZATION_NOT_REQUIRED', 'Este desconto está dentro do seu limite e não precisa de autorização.');
      if (own.discount?.error && own.discount.error.code !== 'DISCOUNT_REQUIRES_AUTHORIZATION') throw bad(own.discount.error.code, own.discount.error.message);

      const ev = await this.cart.evaluate(tx, { items, discount }, user, authorizer.role);
      const err = ev.quote.discount?.error;
      if (err?.code === 'DISCOUNT_REQUIRES_AUTHORIZATION') throw deny();
      if (err) throw bad(err.code, err.message);
      this.assertSellable(ev);

      const token = randomBytes(32).toString('base64url');
      const binding = { operatorId: user.id, sellerId: seller.id, cashSessionId };
      const d = ev.quote.discount!;
      const [row] = await tx.query(
        tx.raw.sql`WITH c AS (SELECT clock_timestamp() AS t)
          INSERT INTO "PosDiscountAuthorization"("tokenHash", "operatorId", "authorizerId", "authorizerRole", "sellerId", "cashSessionId", "approvalHash",
              subtotal, "discountType", "discountValue", "discountAmount", "discountReason", "createdAt", "expiresAt")
            SELECT ${sha256(token)}, ${user.id}, ${authorizer.id}, ${authorizer.role}, ${seller.id}, ${cashSessionId}, ${approvalHash(ev.quote.fingerprint, binding)},
              ${ev.quote.subtotal}::numeric, ${d.type}, ${d.value}::numeric, ${d.amount}::numeric, ${opt(d.reason ?? null, 'pg/text@1')}::text,
              c.t, c.t + make_interval(secs => ${AUTHORIZATION_SECONDS})
            FROM c
          RETURNING id, to_char("expiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt"`
          .returnsRow({ id: 'pg/int4@1', expiresAt: 'pg/text@1' })
          .build(),
      );
      const authorization: AuthorizationView = { id: row!.id, expiresAt: row!.expiresAt, authorizer: { id: authorizer.id, name: authorizer.name, role: authorizer.role } };
      return { authorization, token, quote: { ...ev.quote, discountLimitPercent: own.discountLimitPercent } };
    });
  }

  /**
   * Checks an authorization for this operator/session/seller and, when valid,
   * evaluates the cart with the AUTHORIZER's limit and compares the approval
   * hash. `lock`: FOR UPDATE (finalization / hold), so two uses serialize.
   */
  async check(
    tx: Tx,
    ref: AuthorizationRefDto,
    binding: AuthorizationBinding,
    cart: { items: readonly CartLineInput[]; discount: DiscountInput | null },
    user: AuthenticatedUser,
    opts: { lock: boolean },
  ): Promise<{ check: AuthorizationCheck; evaluation: CartEvaluation | null }> {
    const row = await this.read(tx, ref.id, opts.lock);
    const invalid = (code: Exclude<AuthorizationCheck, { ok: true }>['code'], message: string) => ({ check: { ok: false as const, code, message }, evaluation: null });
    if (!row || !this.tokenMatches(row.tokenHash, ref.token) || row.operatorId !== user.id) {
      return invalid('AUTHORIZATION_INVALID', 'Autorização inválida para este atendimento. Solicite uma nova autorização.');
    }
    if (row.usedAt) return invalid('AUTHORIZATION_USED', 'Esta autorização já foi utilizada. Solicite uma nova autorização.');
    if (row.expired) return invalid('AUTHORIZATION_EXPIRED', 'A autorização expirou (validade de 2 minutos). Solicite uma nova autorização.');
    if (!row.authorizerActive || row.authorizerCurrentRole !== row.authorizerRole || row.authorizerChanged) {
      return invalid('AUTHORIZATION_INVALID', 'O autorizador foi alterado (acesso, perfil ou senha) depois da autorização. Solicite uma nova autorização.');
    }
    if (row.cashSessionId !== binding.cashSessionId || row.sellerId !== binding.sellerId) {
      return invalid('AUTHORIZATION_MISMATCH', 'O caixa ou o vendedor mudou depois da autorização. Solicite uma nova autorização.');
    }
    const evaluation = await this.cart.evaluate(tx, cart, user, row.authorizerRole);
    if (evaluation.quote.discount?.error || approvalHash(evaluation.quote.fingerprint, binding) !== row.approvalHash) {
      return invalid('AUTHORIZATION_MISMATCH', 'O carrinho, os preços ou o desconto mudaram depois da autorização. Solicite uma nova autorização.');
    }
    return { check: { ok: true, row }, evaluation };
  }

  /** Throws the refusal of a failed check as an HTTP error. */
  static raise(c: Exclude<AuthorizationCheck, { ok: true }>): never {
    if (c.code === 'AUTHORIZATION_INVALID') throw new ForbiddenException({ code: c.code, message: c.message });
    throw conflict(c.code, c.message);
  }

  /** Marks the (locked, checked) authorization as used, once. */
  async consume(tx: Tx, id: number, use: { orderId: number } | { heldSaleId: number }) {
    const orderId = 'orderId' in use ? use.orderId : null;
    const heldSaleId = 'heldSaleId' in use ? use.heldSaleId : null;
    const rows = await tx.query(
      tx.raw.sql`UPDATE "PosDiscountAuthorization" SET "usedAt" = clock_timestamp(), "usedFor" = ${orderId !== null ? 'SALE' : 'HELD_SALE'},
            "orderId" = ${opt(orderId, 'pg/int4@1')}::int, "heldSaleId" = ${opt(heldSaleId, 'pg/int4@1')}::int
          WHERE id = ${id} AND "usedAt" IS NULL AND "expiresAt" > clock_timestamp() RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    if (!rows.length) throw conflict('AUTHORIZATION_EXPIRED', 'A autorização expirou ou já foi utilizada. Solicite uma nova autorização.');
  }

  view(row: AuthorizationRow): AuthorizationView {
    return { id: row.id, expiresAt: row.expiresAt, authorizer: { id: row.authorizerId, name: row.authorizerName, role: row.authorizerRole } };
  }

  async openSession(tx: Tx): Promise<number> {
    const [s] = await tx.query(tx.raw.sql`SELECT id FROM "CashSession" WHERE status = 'OPEN'`.returnsRow({ id: 'pg/int4@1' }).build());
    if (!s) throw conflict('CASH_NOT_OPEN', 'O caixa está fechado. Abra o caixa para continuar.');
    return s.id;
  }

  private assertSellable(ev: CartEvaluation) {
    const broken = ev.quote.lines.find((l) => l.issues.length);
    if (broken) {
      const structural = broken.issues.some((i) => STRUCTURAL_ISSUES.has(i.code));
      throw conflict(structural ? 'CART_INVALID' : 'CART_HAS_ISSUES', `${broken.name}: ${broken.issues[0]!.message}`);
    }
  }

  private tokenMatches(stored: string, token: string) {
    const a = Buffer.from(stored, 'hex');
    const b = Buffer.from(sha256(token), 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async read(tx: Tx, id: number, lock: boolean): Promise<AuthorizationRow | null> {
    const q = lock
      ? tx.raw.sql`SELECT a.id, a."tokenHash", a."operatorId", a."authorizerId", u.name AS "authorizerName", a."authorizerRole", u.active AS "authorizerActive",
            u.role AS "authorizerCurrentRole", a."sellerId", a."cashSessionId", a."approvalHash",
            to_char(a."expiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt", a."expiresAt" <= clock_timestamp() AS expired,
            a."usedAt"::text AS "usedAt", u."updatedAt" >= a."createdAt" AS "authorizerChanged"
          FROM "PosDiscountAuthorization" a JOIN "User" u ON u.id = a."authorizerId" WHERE a.id = ${id} FOR UPDATE OF a`
      : tx.raw.sql`SELECT a.id, a."tokenHash", a."operatorId", a."authorizerId", u.name AS "authorizerName", a."authorizerRole", u.active AS "authorizerActive",
            u.role AS "authorizerCurrentRole", a."sellerId", a."cashSessionId", a."approvalHash",
            to_char(a."expiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt", a."expiresAt" <= clock_timestamp() AS expired,
            a."usedAt"::text AS "usedAt", u."updatedAt" >= a."createdAt" AS "authorizerChanged"
          FROM "PosDiscountAuthorization" a JOIN "User" u ON u.id = a."authorizerId" WHERE a.id = ${id}`;
    const rows = await tx.query(
      q
        .returnsRow({
          id: 'pg/int4@1',
          tokenHash: 'pg/text@1',
          operatorId: 'pg/int4@1',
          authorizerId: 'pg/int4@1',
          authorizerName: 'pg/text@1',
          authorizerRole: 'pg/text@1',
          authorizerActive: 'pg/bool@1',
          authorizerCurrentRole: 'pg/text@1',
          sellerId: 'pg/int4@1',
          cashSessionId: 'pg/int4@1',
          approvalHash: 'pg/text@1',
          expiresAt: 'pg/text@1',
          expired: 'pg/bool@1',
          usedAt: { codecId: 'pg/text@1', nullable: true },
          authorizerChanged: 'pg/bool@1',
        })
        .build(),
    );
    return (rows[0] as AuthorizationRow | undefined) ?? null;
  }
}
