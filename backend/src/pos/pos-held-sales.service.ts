import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CatalogDb } from '../catalog/shared/catalog-db.js';
import { pgFailure } from '../catalog/shared/db-errors.js';
import { collapseSpaces } from '../catalog/shared/normalize.js';
import { canManageCatalog } from '../catalog/shared/permissions.js';
import type { Tx } from '../prisma/db-types.js';
import type { HoldSaleDto } from './pos.dto.js';
import { PosAuthorizationService } from './pos-authorization.service.js';
import { PosCartService, STRUCTURAL_ISSUES, type CartLineInput, type CartQuote } from './pos-cart.service.js';
import { maskPhone, normalizePhone, type DiscountInput } from './pos-pricing.js';
import { PosRepository, type HeldSaleRow } from './pos.repository.js';

/** Held sales open at the same time (waiting or being recovered). */
export const MAX_HELD_SALES = 50;

interface StoredLine extends CartLineInput {
  name: string;
  unitPrice: string | null;
}

export type Divergence =
  | { kind: 'PRICE_CHANGED'; name: string; before: string; after: string }
  | { kind: 'ITEM_UNAVAILABLE'; name: string; message: string }
  | { kind: 'DISCOUNT_REMOVED'; message: string }
  /** The held discount is above this operator's limit: a NEW manager authorization is required to reapply it. */
  | { kind: 'DISCOUNT_NEEDS_AUTHORIZATION'; message: string; requiredRole: string | null }
  | { kind: 'SELLER_UNAVAILABLE'; message: string }
  | { kind: 'TOTAL_CHANGED'; before: string; after: string };

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const hhmm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }) : '');

/**
 * Sales put on hold at the PDV. A held sale is NOT an order: it reserves no
 * stock, withdraws nothing, records no payment and is never seen by the
 * reservation expiry (it lives in its own table).
 *
 * Recovery is a two-phase, server-persisted protocol, so a dropped
 * connection never loses the attendance:
 *
 *  1. resume(id, resumeKey): HELD → RESUMING, bound to the authenticated
 *     operator and to the client's key; returns the cart revalidated by the
 *     server (prices, availability, discount) with the full customer data.
 *     Repeating it with the same key and operator returns the same recovery
 *     (replayed: true) — the client retries freely after a network failure.
 *  2. confirm(id, resumeKey): RESUMING → RESUMED once the cart is loaded.
 *     Idempotent for the same key and operator.
 *
 * If phase 2 never arrives, the sale stays RESUMING and visible as an
 * interrupted recovery: the SAME operator can take it back (retake rotates
 * the key, so an older tab or request can no longer confirm it), and the
 * operator or a manager can explicitly release it back to HELD. Nothing is
 * ever handed automatically to another operator, and another operator can
 * never resume, confirm or discard it while it is RESUMING.
 *
 * Every transition locks the row (FOR UPDATE) and is a conditional UPDATE:
 * concurrent resume/resume or resume/discard on one sale serialize, and only
 * one of them can change it.
 */
@Injectable()
export class PosHeldSalesService {
  constructor(
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(PosRepository) private readonly repo: PosRepository,
    @Inject(PosCartService) private readonly cart: PosCartService,
    // Optional so the held-sale suites can build the service without the authorization flow.
    @Optional() @Inject(PosAuthorizationService) private readonly authorizations?: PosAuthorizationService,
  ) {}

  hold(dto: HoldSaleDto, user: AuthenticatedUser) {
    const customerName = dto.customerName ? collapseSpaces(dto.customerName) || null : null;
    const customerPhone = normalizePhone(dto.customerPhone);
    if (customerPhone === undefined) throw bad('INVALID_PHONE', 'Telefone do cliente inválido: informe DDD e número (10 a 13 dígitos).');
    if (!dto.items.length) throw bad('CART_EMPTY', 'Adicione itens ao carrinho antes de colocar a venda em espera.');

    return this.db.run(async (tx) => {
      // A recovered cart held again closes its recovery in the SAME transaction:
      // the original can never come back as a second, duplicated attendance.
      if (dto.resumedFrom) await this.confirmIn(tx, dto.resumedFrom.heldSaleId, dto.resumedFrom.resumeKey, user);

      const seller = await this.repo.seller(tx, dto.sellerId);
      if (!seller) throw bad('SELLER_INVALID', 'Selecione um vendedor ativo.');
      const cartInput = { items: dto.items as CartLineInput[], discount: (dto.discount as DiscountInput | undefined) ?? null };
      let quote = await this.cart.quote(tx, cartInput, user);
      // A discount above the operator's limit may be held with a manager authorization,
      // which is CONSUMED here: the recovery will require a new one.
      let authorizationId: number | null = null;
      if (dto.authorization && quote.discount?.error?.code === 'DISCOUNT_REQUIRES_AUTHORIZATION' && this.authorizations) {
        const cashSessionId = await this.authorizations.openSession(tx);
        const r = await this.authorizations.check(tx, dto.authorization, { operatorId: user.id, sellerId: seller.id, cashSessionId }, cartInput, user, { lock: true });
        if (!r.check.ok) PosAuthorizationService.raise(r.check);
        quote = r.evaluation!.quote;
        authorizationId = r.check.row.id;
      }
      const broken = quote.lines.find((l) => l.issues.some((i) => STRUCTURAL_ISSUES.has(i.code)));
      if (broken) throw bad('CART_INVALID', `${broken.name}: ${broken.issues[0]!.message}`);
      this.assertDiscount(quote);
      if ((await this.repo.countHeld(tx)) >= MAX_HELD_SALES) {
        throw conflict('HELD_SALES_LIMIT', `Limite de ${MAX_HELD_SALES} vendas em espera atingido. Recupere ou exclua alguma antes.`);
      }
      const items: StoredLine[] = quote.lines.map((l) => ({ ...l.input, name: l.name, unitPrice: l.unitPrice }));
      const id = await this.repo.insertHeld(tx, {
        sellerId: seller.id,
        createdById: user.id,
        customerName,
        customerPhone,
        discountType: quote.discount ? quote.discount.type : null,
        discountValue: quote.discount ? quote.discount.value : null,
        discountReason: quote.discount ? quote.discount.reason : null,
        items: JSON.stringify(items),
        itemCount: quote.itemCount,
        pieceCount: quote.pieceCount,
        subtotal: quote.subtotal,
        total: quote.total,
      });
      if (authorizationId !== null) await this.authorizations!.consume(tx, authorizationId, { heldSaleId: id });
      return this.summary((await this.repo.findHeld(tx, id))!);
    });
  }

  /** Waiting and in-recovery sales. Phones are masked: the full number is sent only by resume. */
  async list() {
    const rows = await this.db.run((tx) => this.repo.listOpen(tx));
    return { items: rows.map((r) => this.summary(r)) };
  }

  /** Revalidation WITHOUT claiming (masked customer data). */
  preview(id: number, user: AuthenticatedUser) {
    return this.db.run(async (tx) => {
      const row = await this.repo.findHeld(tx, id);
      if (!row) throw this.notFound();
      if (row.status !== 'HELD' && row.status !== 'RESUMING') throw this.alreadyResolved(id);
      return this.revalidate(tx, row, user, false);
    });
  }

  /** Phase 1 (idempotent per key and operator). */
  resume(id: number, resumeKey: string, user: AuthenticatedUser, opts: { retake?: boolean } = {}) {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, id);
      let replayed = false;
      if (row.status === 'HELD') {
        await this.withKey(() => this.repo.claim(tx, id, user.id, resumeKey));
      } else if (row.status === 'RESUMING') {
        if (row.claimedById !== user.id) throw this.claimedByOther(row);
        if (row.resumeKey === resumeKey) replayed = true;
        else if (opts.retake) await this.withKey(() => this.repo.rotateKey(tx, id, user.id, resumeKey));
        else {
          throw conflict(
            'HELD_SALE_RESUME_IN_PROGRESS',
            `A venda em espera #${id} já está sendo recuperada por você desde ${hhmm(row.claimedAt)}. Use "Retomar" para continuar a recuperação.`,
          );
        }
      } else throw this.alreadyResolved(id);

      const fresh = (await this.repo.findHeld(tx, id))!;
      return { ...(await this.revalidate(tx, fresh, user, true)), resumeKey, status: fresh.status, replayed };
    });
  }

  /** Phase 2: the cart is loaded on the client (idempotent per key and operator). */
  confirm(id: number, resumeKey: string, user: AuthenticatedUser) {
    return this.db.run((tx) => this.confirmIn(tx, id, resumeKey, user));
  }

  /** Interrupted recovery back to HELD: by the operator who started it, or by OWNER/MANAGER. */
  release(id: number, user: AuthenticatedUser) {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, id);
      if (row.status === 'HELD') return { id, status: 'HELD' as const, replayed: true };
      if (row.status !== 'RESUMING') throw this.alreadyResolved(id);
      if (row.claimedById !== user.id && !canManageCatalog(user)) {
        throw new ForbiddenException({
          code: 'HELD_SALE_RELEASE_FORBIDDEN',
          message: `Somente ${row.claimedByName ?? 'quem iniciou a recuperação'}, o gerente ou o proprietário podem devolver esta venda à espera.`,
        });
      }
      await this.repo.release(tx, id, user.id);
      return { id, status: 'HELD' as const, replayed: false };
    });
  }

  discard(id: number, user: AuthenticatedUser) {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, id);
      if (row.status === 'RESUMING') {
        throw conflict('HELD_SALE_RESUME_IN_PROGRESS', `A venda em espera #${id} está sendo recuperada por ${row.claimedByName ?? 'outro operador'} e não pode ser excluída.`);
      }
      if (row.status !== 'HELD') throw this.alreadyResolved(id);
      await this.repo.discard(tx, id, user.id);
      return { id, status: 'DISCARDED' as const };
    });
  }

  // --------------------------------------------------------------- helpers

  private async confirmIn(tx: Tx, id: number, resumeKey: string, user: AuthenticatedUser) {
    const row = await this.lock(tx, id);
    if (row.status === 'RESUMING') {
      if (row.claimedById !== user.id) throw this.claimedByOther(row);
      if (row.resumeKey !== resumeKey) {
        throw conflict('RESUME_KEY_SUPERSEDED', `A recuperação da venda #${id} foi retomada em outra tela ou requisição. Use a recuperação mais recente.`);
      }
      await this.repo.confirm(tx, id, user.id, resumeKey);
      return { id, status: 'RESUMED' as const, replayed: false };
    }
    if (row.status === 'RESUMED' && row.resolvedById === user.id && row.resumeKey === resumeKey) {
      return { id, status: 'RESUMED' as const, replayed: true };
    }
    if (row.status === 'HELD') {
      throw conflict('HELD_SALE_RESUME_RELEASED', `A recuperação da venda #${id} foi cancelada e ela voltou para a espera. Recupere-a novamente.`);
    }
    throw this.alreadyResolved(id);
  }

  private async lock(tx: Tx, id: number): Promise<HeldSaleRow> {
    const row = await this.repo.lockHeld(tx, id);
    if (!row) throw this.notFound();
    return row;
  }

  /** A key already used for another held sale is a client bug or a replay attempt: refuse it. */
  private async withKey(fn: () => Promise<boolean>) {
    try {
      if (!(await fn())) throw conflict('HELD_SALE_STATE_CHANGED', 'A venda em espera foi alterada por outra operação. Atualize a lista.');
    } catch (e) {
      const f = pgFailure(e);
      if (f?.sqlState === '23505' && f.constraint.startsWith('PosHeldSale_resumeKey')) {
        throw conflict('RESUME_KEY_CONFLICT', 'Esta chave de recuperação já foi usada em outra venda em espera.');
      }
      throw e;
    }
  }

  private assertDiscount(quote: CartQuote) {
    const err = quote.discount?.error;
    if (!err) return;
    if (err.code === 'DISCOUNT_REQUIRES_AUTHORIZATION') throw new ForbiddenException({ code: err.code, message: err.message });
    throw bad(err.code, err.message);
  }

  private notFound() {
    return new NotFoundException({ code: 'HELD_SALE_NOT_FOUND', message: 'Venda em espera não encontrada.' });
  }

  private alreadyResolved(id: number) {
    return conflict('HELD_SALE_ALREADY_RESOLVED', `A venda em espera #${id} já foi recuperada ou excluída.`);
  }

  private claimedByOther(row: HeldSaleRow) {
    return conflict(
      'HELD_SALE_CLAIMED_BY_OTHER',
      `A venda em espera #${row.id} está sendo recuperada por ${row.claimedByName ?? 'outro operador'} desde ${hhmm(row.claimedAt)}. Ela só pode ser devolvida à espera por esse operador, pelo gerente ou pelo proprietário.`,
    );
  }

  private async revalidate(tx: Tx, row: HeldSaleRow, user: AuthenticatedUser, fullCustomer: boolean) {
    const stored = JSON.parse(row.items) as StoredLine[];
    const items: CartLineInput[] = stored.map(({ productId, quantity, variantId, components }) => ({
      productId,
      quantity,
      ...(variantId !== undefined ? { variantId } : {}),
      ...(components ? { components } : {}),
    }));
    const discount: DiscountInput | null =
      row.discountType && row.discountValue ? { type: row.discountType, value: row.discountValue, ...(row.discountReason ? { reason: row.discountReason } : {}) } : null;
    let quote = await this.cart.quote(tx, { items, discount }, user);

    const divergences: Divergence[] = [];
    for (const [i, line] of quote.lines.entries()) {
      const before = stored[i];
      if (before?.unitPrice && line.unitPrice && before.unitPrice !== line.unitPrice) {
        divergences.push({ kind: 'PRICE_CHANGED', name: line.name, before: before.unitPrice, after: line.unitPrice });
      }
      for (const issue of line.issues) divergences.push({ kind: 'ITEM_UNAVAILABLE', name: line.name, message: issue.message });
    }
    let keptDiscount = discount;
    // Above this operator's limit: not reapplied, but offered back pending a NEW authorization
    // (an authorization is never stored with the held sale, so it can never be reused).
    let pendingDiscount: (DiscountInput & { requiredRole: string | null }) | null = null;
    if (quote.discount?.error) {
      divergences.push({ kind: 'DISCOUNT_REMOVED', message: `Desconto não reaplicado: ${quote.discount.error.message}` });
      if (quote.discount.error.code === 'DISCOUNT_REQUIRES_AUTHORIZATION' && discount) {
        pendingDiscount = { ...discount, requiredRole: quote.discount.requiredRole };
        divergences.push({ kind: 'DISCOUNT_NEEDS_AUTHORIZATION', message: 'O desconto desta venda exige nova autorização gerencial para ser reaplicado.', requiredRole: quote.discount.requiredRole });
      }
      keptDiscount = null;
      quote = await this.cart.quote(tx, { items, discount: null }, user);
    }
    if (!row.sellerActive) {
      divergences.push({ kind: 'SELLER_UNAVAILABLE', message: `O vendedor ${row.sellerName} não está mais ativo. Selecione outro vendedor.` });
    }
    if (quote.total !== row.total) divergences.push({ kind: 'TOTAL_CHANGED', before: row.total, after: quote.total });

    return {
      heldSale: this.summary(row),
      seller: row.sellerActive ? { id: row.sellerId, name: row.sellerName } : null,
      customerName: row.customerName,
      // Full phone only in the authorized recovery (resume); masked everywhere else.
      customerPhone: fullCustomer ? row.customerPhone : null,
      customerPhoneMasked: maskPhone(row.customerPhone),
      items: quote.lines.map((l) => l.input),
      discount: keptDiscount,
      pendingDiscount,
      quote,
      divergences,
    };
  }

  /** List/summary view: never the full phone, never the resume key. */
  private summary(r: HeldSaleRow) {
    const stored = JSON.parse(r.items) as StoredLine[];
    return {
      id: r.id,
      status: r.status,
      seller: { id: r.sellerId, name: r.sellerName },
      createdBy: { id: r.createdById, name: r.createdByName },
      claimedBy: r.claimedById !== null ? { id: r.claimedById, name: r.claimedByName ?? '' } : null,
      claimedAt: r.claimedAt,
      customerName: r.customerName,
      customerPhoneMasked: maskPhone(r.customerPhone),
      discountType: r.discountType,
      discountValue: r.discountValue,
      itemCount: r.itemCount,
      pieceCount: r.pieceCount,
      subtotal: r.subtotal,
      total: r.total,
      createdAt: r.createdAt,
      preview: stored.slice(0, 3).map((l) => ({ name: l.name, quantity: l.quantity })),
    };
  }
}
