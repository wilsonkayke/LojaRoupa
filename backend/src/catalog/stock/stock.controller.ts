import { Body, Controller, Get, HttpCode, Inject, Post, Query, UseFilters } from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { Roles } from '../../auth/decorators/roles.decorator.js';
import { CatalogErrorsFilter } from '../shared/catalog-errors.filter.js';
import { CreateAdjustmentDto, CreateEntryDto, CreateExitDto, ListMovementsQuery, ListReservationsQuery, ListStockQuery } from './stock.dto.js';
import { StockOperationsService } from './stock-operations.service.js';

/**
 * Reads: every authenticated role (SELLER gets commercial availability only).
 * History and movements: OWNER and MANAGER. The responsible user always comes
 * from the session, never from the request body.
 */
@UseFilters(CatalogErrorsFilter)
@Controller('stock')
export class StockController {
  constructor(@Inject(StockOperationsService) private readonly ops: StockOperationsService) {}

  @Get('summary')
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.ops.summary(user);
  }

  @Get('variants')
  variants(@Query() q: ListStockQuery, @CurrentUser() user: AuthenticatedUser) {
    return this.ops.listVariants(q, user);
  }

  @Get('options')
  options(@CurrentUser() user: AuthenticatedUser) {
    return this.ops.options(user);
  }

  @Roles('OWNER', 'MANAGER')
  @Get('movements')
  movements(@Query() q: ListMovementsQuery) {
    return this.ops.movements(q);
  }

  @Roles('OWNER', 'MANAGER')
  @Post('entries')
  @HttpCode(200)
  entry(@Body() dto: CreateEntryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ops.entry(dto, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Post('exits')
  @HttpCode(200)
  exit(@Body() dto: CreateExitDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ops.exit(dto, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Post('adjustments')
  @HttpCode(200)
  adjust(@Body() dto: CreateAdjustmentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ops.adjust(dto, user);
  }

  /** Read-only view of reservations. Reservations are created only by order finalization (no endpoint here). */
  @Roles('OWNER', 'MANAGER')
  @Get('reservations')
  reservations(@Query() q: ListReservationsQuery) {
    return this.ops.listReservations(q);
  }

  @Roles('OWNER', 'MANAGER')
  @Get('reservations/summary')
  reservationSummary() {
    return this.ops.reservationSummary();
  }
}
