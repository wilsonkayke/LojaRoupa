import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, ParseIntPipe, Post, Query, UseFilters } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { CatalogErrorsFilter } from '../catalog/shared/catalog-errors.filter.js';
import { AuthorizeDiscountDto, ConfirmResumeDto, FinalizeSaleDto, HoldSaleDto, ListSalesQuery, PosLookupQuery, PosProductsQuery, PosQuoteDto, ResumeDto } from './pos.dto.js';
import { PosAuthorizationService } from './pos-authorization.service.js';
import { PosHeldSalesService } from './pos-held-sales.service.js';
import { PosSalesService } from './pos-sales.service.js';
import { POS_ROLES } from './pos.permissions.js';
import { PosService } from './pos.service.js';

/**
 * PDV (in-store counter). OWNER, MANAGER and SELLER; the operator is always
 * the authenticated session. Payloads carry commercial data only (effective
 * prices and availability): never costs, margins or profit, for any role.
 * Stock and money change ONLY in POST /pos/sales (finalization, one
 * transaction); every other route is read only or limited to held sales.
 */
@UseFilters(CatalogErrorsFilter)
@Roles(...POS_ROLES)
@Controller('pos')
export class PosController {
  constructor(
    @Inject(PosService) private readonly pos: PosService,
    @Inject(PosHeldSalesService) private readonly held: PosHeldSalesService,
    @Inject(PosSalesService) private readonly sales: PosSalesService,
    @Inject(PosAuthorizationService) private readonly authorizations: PosAuthorizationService,
  ) {}

  @Get('products')
  products(@Query() q: PosProductsQuery) {
    return this.pos.search(q);
  }

  @Get('products/:id')
  product(@Param('id', ParseIntPipe) id: number) {
    return this.pos.product(id);
  }

  @Get('lookup')
  lookup(@Query() q: PosLookupQuery) {
    return this.pos.lookup(q.code);
  }

  @Get('sellers')
  sellers() {
    return this.pos.sellers();
  }

  /** Server-side cart: prices, availability and discount recomputed. Read only. */
  @Post('cart/quote')
  @HttpCode(200)
  quote(@Body() dto: PosQuoteDto, @CurrentUser() user: AuthenticatedUser) {
    return this.pos.quote(dto, user);
  }

  /**
   * Manager authorization of the discount of this cart, inside the PDV: the
   * authorizer's credentials are checked and discarded; no session is issued.
   * Returns a single-use token valid for 2 minutes (kept in memory by the client).
   */
  @Post('discount-authorizations')
  @Header('Cache-Control', 'no-store')
  authorize(@Body() dto: AuthorizeDiscountDto, @CurrentUser() user: AuthenticatedUser) {
    return this.authorizations.authorize(dto, user);
  }

  /** Sale finalization: order, items, stock exit, payments and drawer cash in ONE transaction (idempotent). */
  @Post('sales')
  @Header('Cache-Control', 'no-store')
  finalize(@Body() dto: FinalizeSaleDto, @CurrentUser() user: AuthenticatedUser) {
    return this.sales.finalize(dto, user);
  }

  /**
   * Recovery after a lost finalization response (page refresh, dropped
   * connection): IN_PROGRESS | COMPLETED (with the sale) | NOT_FOUND. Only the
   * operator who sent the attempt; read only (never finalizes or charges).
   */
  @Get('sale-attempts/:key')
  @Header('Cache-Control', 'no-store')
  saleAttempt(@Param('key') key: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sales.attempt(key, user);
  }

  /** PDV sales: OWNER/MANAGER all; SELLER only the ones they operated or that are attributed to them. */
  @Get('sales')
  @Header('Cache-Control', 'no-store')
  salesList(@Query() q: ListSalesQuery, @CurrentUser() user: AuthenticatedUser) {
    return this.sales.list(q, user);
  }

  @Get('sales/:id')
  @Header('Cache-Control', 'no-store')
  sale(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.sales.detail(id, user);
  }

  @Get('held-sales')
  heldSales() {
    return this.held.list();
  }

  @Post('held-sales')
  hold(@Body() dto: HoldSaleDto, @CurrentUser() user: AuthenticatedUser) {
    return this.held.hold(dto, user);
  }

  /** Revalidation preview (does not claim the held sale). */
  @Get('held-sales/:id')
  preview(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.held.preview(id, user);
  }

  /**
   * Phase 1 of the recovery: claims the sale for the authenticated operator
   * with the client's key and returns the revalidated cart (full customer
   * data). Same key + same operator = same recovery (safe to retry).
   */
  @Post('held-sales/:id/resume')
  @HttpCode(200)
  resume(@Param('id', ParseIntPipe) id: number, @Body() dto: ResumeDto, @CurrentUser() user: AuthenticatedUser) {
    return this.held.resume(id, dto.resumeKey, user, { retake: dto.retake === true });
  }

  /** Phase 2: the cart was loaded; closes the recovery (idempotent). */
  @Post('held-sales/:id/confirm')
  @HttpCode(200)
  confirm(@Param('id', ParseIntPipe) id: number, @Body() dto: ConfirmResumeDto, @CurrentUser() user: AuthenticatedUser) {
    return this.held.confirm(id, dto.resumeKey, user);
  }

  /** Interrupted recovery back to the waiting list (claiming operator, OWNER or MANAGER). */
  @Post('held-sales/:id/release')
  @HttpCode(200)
  release(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.held.release(id, user);
  }

  @Delete('held-sales/:id')
  discard(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.held.discard(id, user);
  }
}
