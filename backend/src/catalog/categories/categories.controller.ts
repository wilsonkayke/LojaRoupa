import { Body, Controller, Get, Inject, Param, ParseIntPipe, Patch, Post, Query, UseFilters } from '@nestjs/common';
import { CatalogErrorsFilter } from '../shared/catalog-errors.filter.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { Roles } from '../../auth/decorators/roles.decorator.js';
import { canManageCatalog } from '../shared/permissions.js';
import { CategoryNameDto, CategoryStatusDto, ListCategoriesQuery } from './categories.dto.js';
import { CategoriesService } from './categories.service.js';

@UseFilters(CatalogErrorsFilter)
@Controller('categories')
export class CategoriesController {
  constructor(@Inject(CategoriesService) private readonly categories: CategoriesService) {}

  /** SELLER sees active categories only. */
  @Get()
  list(@Query() q: ListCategoriesQuery, @CurrentUser() user: AuthenticatedUser) {
    const status = canManageCatalog(user) ? (q.status ?? 'all') : 'active';
    return this.categories.list({ search: q.search, status });
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.categories.get(id, !canManageCatalog(user));
  }

  @Roles('OWNER', 'MANAGER')
  @Post()
  create(@Body() dto: CategoryNameDto) {
    return this.categories.create(dto.name);
  }

  @Roles('OWNER', 'MANAGER')
  @Patch(':id')
  rename(@Param('id', ParseIntPipe) id: number, @Body() dto: CategoryNameDto) {
    return this.categories.rename(id, dto.name);
  }

  @Roles('OWNER', 'MANAGER')
  @Patch(':id/status')
  setStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: CategoryStatusDto) {
    return this.categories.setActive(id, dto.active);
  }
}
