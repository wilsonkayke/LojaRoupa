import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseIntPipe, Post, Query, UseFilters } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { CatalogErrorsFilter } from '../catalog/shared/catalog-errors.filter.js';
import { CartQuoteDto, ConfirmResumeDto, HoldSaleDto, PosLookupQuery, PosProductsQuery, ResumeDto } from './pos.dto.js';
import { PosHeldSalesService } from './pos-held-sales.service.js';
import { POS_ROLES } from './pos.permissions.js';
import { PosService } from './pos.service.js';

/**
 * PDV (in-store counter). OWNER, MANAGER and SELLER; the operator is always
 * the authenticated session. Payloads carry commercial data only (effective
 * prices and availability): never costs, margins or profit, for any role.
 * Nothing here changes stock: no reservation, withdrawal or movement.
 */
@UseFilters(CatalogErrorsFilter)
@Roles(...POS_ROLES)
@Controller('pos')
export class PosController {
  constructor(
    @Inject(PosService) private readonly pos: PosService,
    @Inject(PosHeldSalesService) private readonly held: PosHeldSalesService,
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
  quote(@Body() dto: CartQuoteDto, @CurrentUser() user: AuthenticatedUser) {
    return this.pos.quote(dto, user);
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
