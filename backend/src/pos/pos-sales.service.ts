import { BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CatalogDb } from '../catalog/shared/catalog-db.js';
import { normalizeMoney } from '../catalog/shared/money.js';
import { MAX_ID } from '../catalog/shared/validation.js';
import { ReservationService } from '../catalog/stock/reservation.service.js';
import { StockService, type VariantStock } from '../catalog/stock/stock.service.js';
import type { Tx } from '../prisma/db-types.js';
import { SALE_KEY, type FinalizeSaleDto, type ListSalesQuery } from './pos.dto.js';
import { PosAuthorizationService } from './pos-authorization.service.js';
import { groupLines, PosCartService, type CartEvaluation, type CartLineInput, type CartQuote } from './pos-cart.service.js';
import { ELECTRONIC, METHOD_TEXT, money, cents, PaymentRuleError, planPayments, splitInstallments, type PaymentInput, type PaymentPlan } from './pos-payments.js';
import { maskPhone, normalizePhone, normalizeReason, type DiscountInput } from './pos-pricing.js';
import { PosSalesRepository, type SaleDoc, type SaleSummary } from './pos-sales.repository.js';
import { canSeeAllSales } from './pos.permissions.js';
import { cashLimitError } from '../cash/cash-math.js';

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) => new ConflictException({ code, message, ...extra });
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const collapse = (v: string) => v.replace(/\s+/g, ' ').trim();

/** Request to finalize, normalized once (also the base of the idempotency hash). */
interface NormalizedSale {
  key: string;
  cashSessionId: number;
  sellerId: number;
  customerName: string | null;
  customerPhone: string | null;
  items: CartLineInput[];
  discount: DiscountInput | null;
  authorization: { id: number; token: string } | null;
  payments: PaymentInput[];
  expectedFingerprint: string;
  expectedTotal: string;
}

/**
 * Finalization of in-store sales (PDV), in ONE PostgreSQL transaction: the
 * order, its lines and sold variants, the direct exit of AVAILABLE stock
 * (SALE movements, average cost kept), the payments, the net cash receipt of
 * the drawer and the consumption of a discount authorization commit together
 * or not at all.
 *
 * Lock order (deterministic, compatible with the other services):
 *   0. advisory lock of the attempt key (only same-key work contends: a resend,
 *      or the recovery lookup, which only tries it and never waits);
 *   1. CashSession (FOR UPDATE) — the same first lock of every cash
 *      operation: sales and the closing of a session are serialized, so a
 *      sale never lands in a session closed concurrently;
 *   2. User rows of operator and seller (FOR SHARE, ascending id) — a
 *      concurrent deactivation waits or is seen;
 *   3. PosDiscountAuthorization (FOR UPDATE) and its authorizer (FOR SHARE);
 *   4. ReservationService.sweepAndLock: overdue orders (SKIP LOCKED) →
 *      their reservations → ProductVariant (FOR NO KEY UPDATE, ascending id),
 *      exactly the order of the stock and reservation services.
 * Nothing locks a CashSession after variants, so no cycle exists.
 *
 * Idempotency: client key (Order.idempotencyKey) + SHA-256 of the normalized
 * request (operator included). Same key + same request → the original sale
 * (`replayed: true`), even after the cash session was closed; same key with
 * other data → 409. The key is re-checked after the session lock, so a
 * simultaneous resend waits and then replays.
 *
 * The client never sends prices or totals to be trusted: the cart is priced
 * again under the locks and must match the fingerprint/total the operator
 * confirmed, otherwise 409 SALE_REVIEW_REQUIRED (with the new quote) and
 * nothing is written.
 */
@Injectable()
export class PosSalesService {
  /**
   * Keys of finalizations this process has received and not answered yet
   * (count per key). Registered BEFORE waiting for a database connection, so
   * the recovery lookup answers IN_PROGRESS even while the original request is
   * still queued for the pool, i.e. before it holds the advisory lock. Per
   * process (like the rate limits): with several instances only the advisory
   * lock is shared.
   */
  private static readonly inFlight = new Map<string, number>();

  constructor(
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(PosSalesRepository) private readonly repo: PosSalesRepository,
    @Inject(PosCartService) private readonly cart: PosCartService,
    @Inject(PosAuthorizationService) private readonly authorizations: PosAuthorizationService,
    @Inject(ReservationService) private readonly reservations: ReservationService,
    @Inject(StockService) private readonly stock: StockService,
  ) {}

  async finalize(dto: FinalizeSaleDto, user: AuthenticatedUser) {
    const sale = this.normalize(dto);
    const requestHash = sha256(JSON.stringify({ op: 'PDV_SALE', operatorId: user.id, ...sale, authorization: sale.authorization?.id ?? null, key: undefined }));
    const confirmedExternal = sale.payments.filter((p) => ELECTRONIC.has(p.method) && p.confirmed === true);
    // Payment rules are checked against the total the operator confirmed (re-checked below against the server total).
    const plan = this.plan(cents(sale.expectedTotal), sale.payments);

    const flight = PosSalesService.inFlight;
    flight.set(sale.key, (flight.get(sale.key) ?? 0) + 1);
    try {
      return await this.db.run((tx) => this.finalizeIn(tx, sale, plan, requestHash, user));
    } catch (e) {
      // Pix/card already confirmed by the operator and the sale was NOT recorded: say so explicitly.
      if (confirmedExternal.length && e instanceof HttpException && !(e instanceof ConflictException && (e.getResponse() as { code?: string }).code === 'IDEMPOTENCY_KEY_CONFLICT')) {
        const body = e.getResponse();
        throw new HttpException(
          {
            ...(typeof body === 'object' ? body : { message: body }),
            reconciliation: {
              required: true,
              methods: confirmedExternal.map((p) => p.method),
              message: `A venda NÃO foi registrada, mas ${confirmedExternal.map((p) => METHOD_TEXT[p.method]).join(' e ')} já foi confirmado pelo operador. Não cobre novamente: revise a venda e conclua aproveitando o recebimento, ou faça a devolução/estorno manual e registre a ocorrência.`,
            },
          },
          e.getStatus(),
        );
      }
      throw e;
    } finally {
      const n = (flight.get(sale.key) ?? 1) - 1;
      if (n > 0) flight.set(sale.key, n);
      else flight.delete(sale.key);
    }
  }

  /**
   * Recovery of a finalization whose response was lost (refresh, dropped
   * connection): what happened to the attempt with this key. Read only — it
   * never finalizes, charges or retries anything.
   *  - IN_PROGRESS: a finalization with this key is still running (its
   *    advisory lock is held): ask again in a moment;
   *  - COMPLETED: the sale exists (the operator's own) — returned as on
   *    finalization, even if its cash session was closed since;
   *  - NOT_FOUND: no running finalization and no sale with this key: nothing
   *    was recorded (every finalization is all-or-nothing).
   * Another operator's attempt is refused without revealing the sale.
   */
  async attempt(key: string, user: AuthenticatedUser) {
    if (!SALE_KEY.test(key)) throw bad('SALE_KEY_INVALID', 'Identificador da tentativa inválido.');
    const inProgress = { status: 'IN_PROGRESS' as const, message: 'A finalização desta venda ainda está em processamento. Aguarde alguns segundos e consulte novamente.' };
    if (PosSalesService.inFlight.has(key)) return inProgress;
    return this.db.run(async (tx) => {
      if (!(await this.repo.tryLockAttempt(tx, key))) return inProgress;
      const existing = await this.repo.findByKey(tx, key);
      if (!existing) {
        return { status: 'NOT_FOUND' as const, message: 'Nenhuma venda foi registrada com esta tentativa.' };
      }
      const doc = existing.channel === 'PDV' ? await this.repo.sale(tx, existing.id) : null;
      if (!doc || doc.operator.id !== user.id) {
        throw new ForbiddenException({ code: 'SALE_ATTEMPT_FORBIDDEN', message: 'Esta tentativa de venda pertence a outro operador. Somente quem a registrou pode recuperá-la.' });
      }
      const change = doc.payments.reduce((s, p) => s + cents(p.changeAmount), 0n);
      return { status: 'COMPLETED' as const, sale: this.saleView(doc, user), change: money(change) };
    });
  }

  async list(q: ListSalesQuery, user: AuthenticatedUser) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    if (q.from && q.to && q.from > q.to) throw bad('INVALID_PERIOD', 'A data inicial deve ser anterior ou igual à final.');
    const all = canSeeAllSales(user);
    return this.db.run(async (tx) => {
      const r = await this.repo.list(tx, {
        from: q.from ?? null,
        to: q.to ?? null,
        sellerId: q.sellerId ?? null,
        operatorId: q.operatorId ?? null,
        method: q.method ?? null,
        scopeUserId: all ? null : user.id,
        page,
        pageSize,
      });
      return {
        items: r.items.map((s) => this.summaryView(s)),
        total: r.total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(r.total / pageSize)),
        // Totals of the filtered sales: OWNER/MANAGER only (no global figures for SELLER).
        ...(all ? { totalSold: r.sum ?? '0.00' } : {}),
      };
    });
  }

  async detail(id: number, user: AuthenticatedUser) {
    if (!Number.isInteger(id) || id < 1 || id > MAX_ID) throw bad('SALE_ID_INVALID', 'Identificador da venda inválido.');
    const doc = await this.db.run((tx) => this.repo.sale(tx, id));
    if (!doc || !this.canSee(doc, user)) throw new NotFoundException({ code: 'SALE_NOT_FOUND', message: 'Venda não encontrada.' });
    return this.saleView(doc, user);
  }

  // ------------------------------------------------------------- internals

  private async finalizeIn(tx: Tx, sale: NormalizedSale, plan: PaymentPlan, requestHash: string, user: AuthenticatedUser) {
    // 0. The attempt itself: "in progress" for the recovery lookup until this transaction ends.
    await this.repo.lockAttempt(tx, sale.key);
    const replay = await this.replay(tx, sale.key, requestHash, user);
    if (replay) return replay;

    // 1. Cash session.
    const session = await this.repo.lockSession(tx, sale.cashSessionId);
    if (!session) throw new NotFoundException({ code: 'CASH_SESSION_NOT_FOUND', message: 'Caixa não encontrado. Atualize o PDV.' });
    const again = await this.replay(tx, sale.key, requestHash, user); // a simultaneous resend committed meanwhile
    if (again) return again;
    if (session.status !== 'OPEN') {
      throw conflict('CASH_SESSION_CLOSED', 'O caixa desta venda foi fechado. Abra um novo caixa e revise a venda antes de concluir.');
    }

    // 2. Operator and seller.
    const users = await this.repo.lockUsers(tx, [user.id, sale.sellerId]);
    if (!users.get(user.id)?.active) throw new ForbiddenException({ code: 'OPERATOR_INACTIVE', message: 'Seu acesso foi desativado. Entre novamente.' });
    const seller = users.get(sale.sellerId);
    if (!seller?.active || !['OWNER', 'MANAGER', 'SELLER'].includes(seller.role)) throw bad('SELLER_INVALID', 'Selecione um vendedor ativo.');

    // 3. Authorization (if any), then 4. stock locks; the cart is priced only after the variants are locked.
    const binding = { operatorId: user.id, sellerId: seller.id, cashSessionId: session.id };
    const cartInput = { items: sale.items, discount: sale.discount };
    let authorizationId: number | null = null;
    let evaluation: CartEvaluation;
    let variants: Map<number, VariantStock>;
    if (sale.authorization) {
      const pre = await this.authorizations.check(tx, sale.authorization, binding, cartInput, user, { lock: true });
      if (!pre.check.ok) PosAuthorizationService.raise(pre.check);
      const authorizer = (await this.repo.lockUsers(tx, [pre.check.row.authorizerId])).get(pre.check.row.authorizerId);
      if (!authorizer?.active || authorizer.role !== pre.check.row.authorizerRole) {
        throw new ForbiddenException({ code: 'AUTHORIZATION_INVALID', message: 'O autorizador não está mais ativo ou teve o perfil alterado. Solicite uma nova autorização.' });
      }
      authorizationId = pre.check.row.id;
      variants = await this.lockStock(tx, sale.items);
      const post = await this.authorizations.check(tx, sale.authorization, binding, cartInput, user, { lock: false });
      if (!post.check.ok) PosAuthorizationService.raise(post.check);
      evaluation = post.evaluation!;
    } else {
      variants = await this.lockStock(tx, sale.items);
      evaluation = await this.cart.evaluate(tx, cartInput, user);
    }
    const quote = evaluation.quote;

    const tooLarge = quote.lines.flatMap((l) => l.issues).find((i) => i.code === 'AMOUNT_LIMIT');
    if (tooLarge) throw bad('AMOUNT_OUT_OF_RANGE', tooLarge.message);
    if (plan.cashNetCents > 0n) {
      const t = await this.repo.sessionTotals(tx, session.id);
      const limit = cashLimitError(cents(session.openingAmount), { SUPPLY: cents(t.supplies), WITHDRAWAL: cents(t.withdrawals), SALE: cents(t.sales) }, { type: 'SALE', cents: plan.cashNetCents });
      if (limit) throw bad('CASH_AMOUNT_OUT_OF_RANGE', limit);
    }
    const d = quote.discount?.error;
    if (d?.code === 'DISCOUNT_REQUIRES_AUTHORIZATION') throw new ForbiddenException({ code: d.code, message: d.message, requiredRole: quote.discount!.requiredRole });
    if (d) throw bad(d.code, d.message);
    const issue = quote.lines.find((l) => l.issues.length);
    if (issue) {
      throw conflict('SALE_REVIEW_REQUIRED', `${issue.name}: ${issue.issues[0]!.message} Revise a venda.`, { reason: 'CART_ISSUES', quote: this.publicQuote(quote) });
    }
    if (quote.fingerprint !== sale.expectedFingerprint || quote.total !== sale.expectedTotal) {
      throw conflict('SALE_REVIEW_REQUIRED', `Preços, promoções ou o total mudaram desde a sua conferência (agora R$ ${quote.total.replace('.', ',')}). Revise a venda antes de concluir.`, {
        reason: 'PRICES_CHANGED',
        quote: this.publicQuote(quote),
      });
    }

    // Writes.
    const orderId = await this.repo.insertOrder(tx, {
      idempotencyKey: sale.key,
      requestHash,
      cashSessionId: session.id,
      sellerId: seller.id,
      cashierId: user.id,
      customerName: sale.customerName,
      customerPhone: sale.customerPhone,
      subtotal: quote.subtotal,
      discountTotal: quote.discountTotal,
      total: quote.total,
      discountType: quote.discount ? quote.discount.type : null,
      discountValue: quote.discount ? normalizeMoney(quote.discount.value) : null,
      discountReason: quote.discount ? quote.discount.reason : null,
    });
    if (orderId === null) throw conflict('IDEMPOTENCY_KEY_CONFLICT', 'Esta chave já pertence a outro pedido. Recarregue o PDV para iniciar uma nova venda.');

    await this.writeItems(tx, orderId, quote, variants);
    for (const id of [...evaluation.needs.keys()].sort((a, b) => a - b)) {
      await this.stock.sellAvailable(tx, variants.get(id)!, evaluation.needs.get(id)!, { userId: user.id, reason: `Venda PDV #${orderId}`, orderId });
    }
    await this.writePayments(tx, orderId, session.id, plan, sale.key, requestHash, user);
    if (authorizationId !== null) await this.authorizations.consume(tx, authorizationId, { orderId });
    // Seal the sale, then run the database's financial integrity check now (it runs again at COMMIT).
    await this.repo.complete(tx, orderId);
    await this.repo.checkIntegrity(tx);

    const doc = (await this.repo.sale(tx, orderId))!;
    return { sale: this.saleView(doc, user), change: money(plan.changeCents), replayed: false };
  }

  private async replay(tx: Tx, key: string, requestHash: string, user: AuthenticatedUser) {
    const existing = await this.repo.findByKey(tx, key);
    if (!existing) return null;
    if (existing.requestHash !== requestHash) {
      throw conflict('IDEMPOTENCY_KEY_CONFLICT', 'Esta venda já foi registrada com outros dados. Confira o histórico de vendas antes de registrar de novo.');
    }
    const doc = (await this.repo.sale(tx, existing.id))!;
    const change = doc.payments.reduce((s, p) => s + cents(p.changeAmount), 0n);
    return { sale: this.saleView(doc, user), change: money(change), replayed: true };
  }

  /** Expires overdue reservations of these SKUs, then locks them (ascending id). */
  private async lockStock(tx: Tx, items: readonly CartLineInput[]): Promise<Map<number, VariantStock>> {
    const ids = [...new Set(items.flatMap((l) => [...(l.variantId ? [l.variantId] : []), ...(l.components ?? []).map((c) => c.variantId)]))];
    if (!ids.length) throw bad('CART_INVALID', 'Selecione a cor e o tamanho dos itens antes de concluir.');
    try {
      return await this.reservations.sweepAndLock(tx, ids);
    } catch (e) {
      if (e instanceof NotFoundException || (e instanceof BadRequestException && (e.getResponse() as { code?: string }).code === 'KIT_HAS_NO_STOCK')) {
        throw conflict('SALE_REVIEW_REQUIRED', 'Um item do carrinho não existe mais no catálogo. Revise a venda.', { reason: 'CART_ISSUES' });
      }
      throw e;
    }
  }

  /** `costs`: the locked variants (their average cost is the historical cost of the sale). */
  private async writeItems(tx: Tx, orderId: number, quote: CartQuote, costs: Map<number, VariantStock>) {
    const kitComponentIds = quote.lines.flatMap((l) => l.components.map((c) => c.kitComponentId));
    const prices = await this.repo.componentPrices(tx, kitComponentIds);
    for (const l of quote.lines) {
      const itemId = await this.repo.insertItem(tx, {
        orderId,
        type: l.type!,
        quantity: l.quantity,
        unitPrice: l.unitPrice!,
        totalPrice: l.lineTotal,
        listPrice: l.salePrice!,
        promotionalPrice: l.onPromotion ? l.unitPrice! : null,
        productName: l.name,
        productId: l.productId,
      });
      if (l.type === 'SIMPLE') {
        const v = l.variant!;
        await this.repo.insertItemVariant(tx, {
          orderItemId: itemId,
          quantity: l.quantity,
          sku: v.sku,
          productName: l.name,
          color: v.color,
          size: v.size,
          unitCost: costs.get(v.id)!.costPrice,
          allocatedTotal: l.lineTotal,
          variantId: v.id,
          kitComponentId: null,
        });
        continue;
      }
      // Kit price split by the components' sale price × quantity; the rounding rest goes to the last one.
      const weights = l.components.map((c) => cents(prices.get(c.kitComponentId) ?? '0.00') * BigInt(c.quantityPerKit));
      const totalWeight = weights.reduce((s, w) => s + w, 0n);
      const lineCents = cents(l.lineTotal);
      let given = 0n;
      for (const [i, c] of l.components.entries()) {
        const last = i === l.components.length - 1;
        const share = last ? lineCents - given : totalWeight > 0n ? (lineCents * weights[i]!) / totalWeight : lineCents / BigInt(l.components.length);
        given += share;
        await this.repo.insertItemVariant(tx, {
          orderItemId: itemId,
          quantity: l.quantity * c.quantityPerKit,
          sku: c.variant!.sku,
          productName: c.name,
          color: c.variant!.color,
          size: c.variant!.size,
          unitCost: costs.get(c.variant!.id)!.costPrice,
          allocatedTotal: money(share),
          variantId: c.variant!.id,
          kitComponentId: c.kitComponentId,
        });
      }
    }
  }

  private async writePayments(tx: Tx, orderId: number, sessionId: number, plan: PaymentPlan, key: string, requestHash: string, user: AuthenticatedUser) {
    for (const p of plan.lines) {
      const derived = `pdv_${sha256(`${key}|${p.method}`).slice(0, 40)}`;
      const paymentId = await this.repo.insertPayment(tx, {
        orderId,
        idempotencyKey: derived,
        method: p.method,
        amount: money(p.amountCents),
        receivedAmount: p.receivedCents === null ? null : money(p.receivedCents),
        changeAmount: money(p.changeCents),
        installments: p.installments,
        externalId: p.reference,
        receivedById: user.id,
      });
      if (p.method === 'CASH') {
        await this.repo.insertCashReceipt(tx, { sessionId, amount: money(p.amountCents), reason: `Venda PDV #${orderId}`, userId: user.id, key: derived, hash: requestHash, orderId, paymentId });
      }
    }
  }

  private plan(totalCents: bigint, payments: readonly PaymentInput[]) {
    try {
      return planPayments(totalCents, payments);
    } catch (e) {
      if (e instanceof PaymentRuleError) throw bad(e.code, e.message);
      throw e;
    }
  }

  private normalize(dto: FinalizeSaleDto): NormalizedSale {
    if (!dto.items.length) throw bad('CART_EMPTY', 'Adicione itens ao carrinho antes de concluir a venda.');
    const customerPhone = normalizePhone(dto.customerPhone);
    if (customerPhone === undefined) throw bad('INVALID_PHONE', 'Telefone do cliente inválido: informe DDD e número (10 a 13 dígitos).');
    const name = dto.customerName ? collapse(dto.customerName) : '';
    return {
      key: dto.idempotencyKey,
      cashSessionId: dto.cashSessionId,
      sellerId: dto.sellerId,
      customerName: name || null,
      customerPhone,
      items: groupLines(dto.items as CartLineInput[]),
      discount: dto.discount ? { type: dto.discount.type, value: dto.discount.value, reason: normalizeReason(dto.discount.reason) } : null,
      authorization: dto.authorization ? { id: dto.authorization.id, token: dto.authorization.token } : null,
      payments: [...dto.payments]
        .map((p) => ({
          method: p.method,
          amount: p.amount,
          ...(p.installments !== undefined ? { installments: p.installments } : {}),
          ...(p.confirmed !== undefined ? { confirmed: p.confirmed } : {}),
          ...(p.reference !== undefined ? { reference: p.reference } : {}),
        }))
        .sort((a, b) => a.method.localeCompare(b.method)),
      expectedFingerprint: dto.expectedFingerprint,
      expectedTotal: normalizeMoney(dto.expectedTotal),
    };
  }

  /** Quote returned in a review conflict (same shape as POST /pos/cart/quote). */
  private publicQuote(q: CartQuote) {
    return q;
  }

  private canSee(s: SaleSummary, user: AuthenticatedUser) {
    return canSeeAllSales(user) || s.seller.id === user.id || s.operator.id === user.id;
  }

  private summaryView(s: SaleSummary) {
    return { ...s, number: s.id, customerPhone: undefined, customerPhoneMasked: maskPhone(s.customerPhone), fullyDiscounted: s.total === '0.00' };
  }

  /** Sale as returned by the API: never costs; full customer phone only for OWNER/MANAGER. */
  private saleView(doc: SaleDoc, user: AuthenticatedUser) {
    const all = canSeeAllSales(user);
    const cashReceived = doc.payments.reduce((s, p) => s + (p.receivedAmount ? cents(p.receivedAmount) : 0n), 0n);
    return {
      ...doc,
      number: doc.id,
      channel: 'PDV' as const,
      customerPhone: all ? doc.customerPhone : null,
      customerPhoneMasked: maskPhone(doc.customerPhone),
      fullyDiscounted: doc.total === '0.00',
      payments: doc.payments.map((p) => ({
        ...p,
        installmentAmounts: p.method === 'CREDIT' ? splitInstallments(cents(p.amount), p.installments).map(money) : [],
      })),
      cashReceived: money(cashReceived),
      change: money(doc.payments.reduce((s, p) => s + cents(p.changeAmount), 0n)),
    };
  }
}
