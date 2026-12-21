import { Body, Controller, Get, Header, HttpCode, Inject, Param, ParseIntPipe, Post, Query, UseFilters } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { CatalogErrorsFilter } from '../catalog/shared/catalog-errors.filter.js';
import { CashMovementDto, CloseCashDto, ListCashSessionsQuery, OpenCashDto } from './cash.dto.js';
import { CASH_MANAGERS, CASH_ROLES } from './cash.permissions.js';
import { CashService } from './cash.service.js';

/**
 * PDV cash drawer. The operator is always the session user (no user id is
 * read from the request). Financial data is filtered in CashService for SELLER;
 * supplies, withdrawals and history are OWNER/MANAGER only.
 */
@UseFilters(CatalogErrorsFilter)
@Roles(...CASH_ROLES)
@Controller('cash')
export class CashController {
  constructor(@Inject(CashService) private readonly cash: CashService) {}

  @Get('current')
  @Header('Cache-Control', 'no-store')
  current(@CurrentUser() user: AuthenticatedUser) {
    return this.cash.current(user);
  }

  @Post('sessions')
  @Header('Cache-Control', 'no-store')
  open(@Body() dto: OpenCashDto, @CurrentUser() user: AuthenticatedUser) {
    return this.cash.open(dto, user);
  }

  @Roles(...CASH_MANAGERS)
  @Post('sessions/:id/supplies')
  @Header('Cache-Control', 'no-store')
  supply(@Param('id', ParseIntPipe) id: number, @Body() dto: CashMovementDto, @CurrentUser() user: AuthenticatedUser) {
    return this.cash.supply(id, dto, user);
  }

  @Roles(...CASH_MANAGERS)
  @Post('sessions/:id/withdrawals')
  @Header('Cache-Control', 'no-store')
  withdraw(@Param('id', ParseIntPipe) id: number, @Body() dto: CashMovementDto, @CurrentUser() user: AuthenticatedUser) {
    return this.cash.withdraw(id, dto, user);
  }

  @Post('sessions/:id/close')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  close(@Param('id', ParseIntPipe) id: number, @Body() dto: CloseCashDto, @CurrentUser() user: AuthenticatedUser) {
    return this.cash.close(id, dto, user);
  }

  @Roles(...CASH_MANAGERS)
  @Get('sessions')
  @Header('Cache-Control', 'no-store')
  list(@Query() q: ListCashSessionsQuery) {
    return this.cash.list(q);
  }

  @Roles(...CASH_MANAGERS)
  @Get('sessions/:id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('id', ParseIntPipe) id: number) {
    return this.cash.detail(id);
  }
}
