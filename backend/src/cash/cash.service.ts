import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CatalogDb } from '../catalog/shared/catalog-db.js';
import { normalizeMoney } from '../catalog/shared/money.js';
import type { Tx } from '../prisma/db-types.js';
import { canWithdraw, cashLimitError, centsToMoney, closingSummary, expectedCents, toCents } from './cash-math.js';
import type { CashMovementDto, CloseCashDto, ListCashSessionsQuery, OpenCashDto } from './cash.dto.js';
import { canManageCash } from './cash.permissions.js';
import { CashRepository, type MovementView, type SessionView } from './cash.repository.js';

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const hashOf = (payload: unknown) => createHash('sha256').update(JSON.stringify(payload)).digest('hex');
const text = (v: string | undefined) => (v ? v.replace(/\s+/g, ' ').trim() || null : null);

/** What a SELLER may see of a session: no amount, no total, no difference, no history. */
export interface SellerSessionView {
  id: number;
  status: 'OPEN' | 'CLOSED';
  openedBy: { id: number; name: string };
  openedAt: string;
  businessDate: string;
  fromPreviousDay: boolean;
  closedAt: string | null;
}

/**
 * Cash drawer sessions of the store (one OPEN at a time, enforced by the
 * database). The operator is always the authenticated user; amounts and the
 * expected balance are computed here, never taken from the client.
 *
 * Concurrency: every operation on a session locks its row (FOR UPDATE) first,
 * then checks the idempotency key, then the state — so concurrent supplies,
 * withdrawals and closings of one session run one at a time and each sees the
 * previous result. Opening relies on unique indexes (key and single OPEN).
 * Movements and closings name the session (URL): a stale request for a session
 * that was closed meanwhile is refused and never lands on a newer session.
 *
 * Idempotency: client key + SHA-256 of the normalized request (operation,
 * session, operator, data). Same key + same request → the original result
 * (`replayed: true`); same key + other data → 409 IDEMPOTENCY_KEY_CONFLICT.
 *
 * SELLER: opens and closes "blind". A blind closing always requires a
 * conference note (whatever the difference), so neither the response nor any
 * error message depends on the expected amount; the seller never receives the
 * expected amount, totals or difference.
 */
@Injectable()
export class CashService {
  constructor(
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(CashRepository) private readonly repo: CashRepository,
  ) {}

  current(user: AuthenticatedUser) {
    return this.db.run(async (tx) => {
      const id = await this.repo.openSessionId(tx);
      if (id === null) return { open: false as const, session: null };
      const session = (await this.repo.session(tx, id))!;
      if (!canManageCash(user)) return { open: true as const, session: forSeller(session) };
      return { open: true as const, session, movements: await this.repo.movements(tx, id) };
    });
  }

  open(dto: OpenCashDto, user: AuthenticatedUser) {
    const openingAmount = normalizeMoney(dto.openingAmount);
    const note = text(dto.note);
    const hash = hashOf({ op: 'OPEN', userId: user.id, openingAmount, note });
    return this.db.run(async (tx) => {
      const byKey = await this.repo.findByOpenKey(tx, dto.idempotencyKey);
      if (byKey) return this.view(tx, this.sameHash(byKey.openHash, hash, byKey.id), user, true);
      const id = await this.repo.insertSession(tx, { openingAmount, note, userId: user.id, key: dto.idempotencyKey, hash });
      if (id !== null) return this.view(tx, id, user, false);
      // Refused by a unique rule after the concurrent transaction finished: same key, or another open session.
      const winner = await this.repo.findByOpenKey(tx, dto.idempotencyKey);
      if (winner) return this.view(tx, this.sameHash(winner.openHash, hash, winner.id), user, true);
      throw conflict('CASH_ALREADY_OPEN', 'Já existe um caixa aberto. Use o caixa atual ou feche-o antes de abrir outro.');
    });
  }

  supply(sessionId: number, dto: CashMovementDto, user: AuthenticatedUser) {
    return this.movement(sessionId, 'SUPPLY', dto, user);
  }

  withdraw(sessionId: number, dto: CashMovementDto, user: AuthenticatedUser) {
    return this.movement(sessionId, 'WITHDRAWAL', dto, user);
  }

  close(sessionId: number, dto: CloseCashDto, user: AuthenticatedUser) {
    const manager = canManageCash(user);
    const countedAmount = normalizeMoney(dto.countedAmount);
    const note = text(dto.note);
    // Blind closing: the note is required BEFORE anything is compared.
    if (!manager && !note) throw bad('CLOSING_NOTE_REQUIRED', 'Informe a observação da conferência antes de fechar o caixa.');
    const hash = hashOf({ op: 'CLOSE', sessionId, userId: user.id, countedAmount, note });
    return this.db.run(async (tx) => {
      const s = await this.lock(tx, sessionId);
      if (s.closingKey === dto.idempotencyKey) {
        this.sameHash(s.closingHash!, hash, s.id);
        return this.closedView(tx, s.id, user, true);
      }
      if (s.status !== 'OPEN') throw this.closed();
      const totals = await this.repo.totals(tx, s.id);
      const summary = closingSummary(s.openingAmount, totals.supplies, totals.withdrawals, countedAmount, totals.sales);
      if (manager && summary.result !== 'EXACT' && !note) {
        const kind = summary.result === 'SHORTAGE' ? 'falta' : 'sobra';
        throw bad('CLOSING_NOTE_REQUIRED', `Há ${kind} de R$ ${summary.difference.replace('-', '')} em relação ao saldo esperado. Justifique a divergência para fechar.`);
      }
      const ok = await this.repo.close(tx, s.id, { userId: user.id, key: dto.idempotencyKey, hash, ...summary, cashSalesTotal: normalizeMoney(totals.sales), note, blind: !manager });
      if (!ok) throw this.closed();
      return this.closedView(tx, s.id, user, false);
    });
  }

  list(q: ListCashSessionsQuery) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    if (q.from && q.to && q.from > q.to) throw bad('INVALID_PERIOD', 'A data inicial deve ser anterior ou igual à final.');
    return this.db.run(async (tx) => {
      const { items, total } = await this.repo.sessions(tx, {
        status: q.status && q.status !== 'all' ? q.status : null,
        from: q.from ?? null,
        to: q.to ?? null,
        divergent: q.result === 'divergent' ? true : q.result === 'exact' ? false : null,
        page,
        pageSize,
      });
      return { items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
    });
  }

  detail(id: number) {
    return this.db.run(async (tx) => {
      const session = await this.repo.session(tx, id);
      if (!session) throw this.notFound();
      return { session, movements: await this.repo.movements(tx, id) };
    });
  }

  // --------------------------------------------------------------- helpers

  private movement(sessionId: number, type: 'SUPPLY' | 'WITHDRAWAL', dto: CashMovementDto, user: AuthenticatedUser) {
    const amount = normalizeMoney(dto.amount);
    const reason = text(dto.reason);
    if (!reason) throw bad('REASON_REQUIRED', 'Informe a justificativa.');
    if (toCents(amount) <= 0n) throw bad('AMOUNT_NOT_POSITIVE', 'O valor deve ser maior que zero.');
    const hash = hashOf({ op: type, sessionId, userId: user.id, amount, reason });
    return this.db.run(async (tx) => {
      const s = await this.lock(tx, sessionId);
      // Key checked AFTER the lock: a concurrent retry waits here and then sees the first result.
      const byKey = await this.repo.findMovementByKey(tx, dto.idempotencyKey);
      if (byKey) {
        this.sameHash(byKey.requestHash, hash, byKey.id);
        return this.movementResult(tx, byKey.id, true);
      }
      if (s.status !== 'OPEN') throw this.closed();
      const totals = await this.repo.totals(tx, s.id);
      const sums = { SUPPLY: toCents(totals.supplies), WITHDRAWAL: toCents(totals.withdrawals), SALE: toCents(totals.sales) };
      if (type === 'WITHDRAWAL') {
        const expected = expectedCents(toCents(s.openingAmount), sums);
        if (!canWithdraw(expected, toCents(amount))) {
          throw conflict('INSUFFICIENT_CASH', `Sangria acima do saldo esperado em dinheiro (R$ ${centsToMoney(expected)}).`);
        }
      }
      const limit = cashLimitError(toCents(s.openingAmount), sums, { type, cents: toCents(amount) });
      if (limit) throw bad('CASH_AMOUNT_OUT_OF_RANGE', limit);
      const id = await this.repo.insertMovement(tx, { sessionId: s.id, type, amount, reason, userId: user.id, key: dto.idempotencyKey, hash });
      return this.movementResult(tx, id, false);
    });
  }

  private async movementResult(tx: Tx, movementId: number, replayed: boolean) {
    const sessionId = await this.repo.movementSession(tx, movementId);
    const [movement] = await this.repo.movements(tx, sessionId, movementId);
    return { movement: movement as MovementView, session: (await this.repo.session(tx, sessionId))!, replayed };
  }

  private async view(tx: Tx, id: number, user: AuthenticatedUser, replayed: boolean) {
    const session = (await this.repo.session(tx, id))!;
    return { session: canManageCash(user) ? session : forSeller(session), replayed };
  }

  private async closedView(tx: Tx, id: number, user: AuthenticatedUser, replayed: boolean) {
    const session = (await this.repo.session(tx, id))!;
    if (canManageCash(user)) return { session, replayed };
    // Blind: only the fact that it is closed (and by whom/when).
    return { session: { ...forSeller(session), closedBy: session.closedBy ? { id: session.closedBy.id, name: session.closedBy.name } : null }, replayed };
  }

  private async lock(tx: Tx, id: number) {
    const s = await this.repo.lockSession(tx, id);
    if (!s) throw this.notFound();
    return s;
  }

  private sameHash(stored: string, hash: string, id: number): number {
    if (stored !== hash) {
      throw conflict('IDEMPOTENCY_KEY_CONFLICT', 'Esta operação já foi registrada com outros dados. Recarregue o formulário para registrar uma nova operação.');
    }
    return id;
  }

  private closed() {
    return conflict('CASH_SESSION_CLOSED', 'Este caixa já foi fechado. Atualize a tela para ver o caixa atual.');
  }

  private notFound() {
    return new NotFoundException({ code: 'CASH_SESSION_NOT_FOUND', message: 'Caixa não encontrado.' });
  }
}

export function forSeller(s: SessionView): SellerSessionView {
  return {
    id: s.id,
    status: s.status,
    openedBy: { id: s.openedBy.id, name: s.openedBy.name },
    openedAt: s.openedAt,
    businessDate: s.businessDate,
    fromPreviousDay: s.fromPreviousDay,
    closedAt: s.closedAt,
  };
}
