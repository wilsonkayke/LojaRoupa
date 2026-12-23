import { Body, Controller, Get, Header, HttpCode, Inject, Param, ParseIntPipe, Patch, Post, Query, UseFilters } from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { CatalogErrorsFilter } from '../catalog/shared/catalog-errors.filter.js';
import { CreateEmployeeDto, EmployeeVersionDto, ListEmployeesQuery, ResetPasswordDto, UpdateEmployeeDto } from './employees.dto.js';
import { EmployeesService } from './employees.service.js';

/**
 * Staff management: OWNER only, for every route (MANAGER and SELLER get 403,
 * anonymous requests 401 — global AuthGuard + RolesGuard). Passwords travel
 * only in request bodies (never in URLs) and are never returned.
 */
@UseFilters(CatalogErrorsFilter)
@Roles('OWNER')
@Controller('employees')
export class EmployeesController {
  constructor(@Inject(EmployeesService) private readonly employees: EmployeesService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Query() q: ListEmployeesQuery) {
    return this.employees.list(q);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.employees.get(id);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@Body() dto: CreateEmployeeDto) {
    return this.employees.create(dto);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateEmployeeDto) {
    return this.employees.update(id, dto);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  deactivate(@Param('id', ParseIntPipe) id: number, @Body() dto: EmployeeVersionDto) {
    return this.employees.setActive(id, false, dto.version);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  activate(@Param('id', ParseIntPipe) id: number, @Body() dto: EmployeeVersionDto) {
    return this.employees.setActive(id, true, dto.version);
  }

  @Post(':id/password')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  resetPassword(@Param('id', ParseIntPipe) id: number, @Body() dto: ResetPasswordDto) {
    return this.employees.resetPassword(id, dto.password, dto.passwordConfirmation);
  }
}
