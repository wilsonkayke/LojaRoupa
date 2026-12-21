import { Body, Controller, Get, Inject, Param, ParseIntPipe, Patch, Post, Query, UseFilters } from '@nestjs/common';
import { CatalogErrorsFilter } from '../shared/catalog-errors.filter.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { Roles } from '../../auth/decorators/roles.decorator.js';
import {
  AddVariantsDto,
  CreateProductDto,
  ListProductsQuery,
  StatusDto,
  UpdateProductDto,
  UpdateVariantDto,
  VisibilityDto,
} from './products.dto.js';
import { ProductsService } from './products.service.js';

/** Reads: every authenticated role (SELLER gets a reduced view). Writes: OWNER and MANAGER. */
@UseFilters(CatalogErrorsFilter)
@Controller('products')
export class ProductsController {
  constructor(@Inject(ProductsService) private readonly products: ProductsService) {}

  @Get()
  list(@Query() q: ListProductsQuery, @CurrentUser() user: AuthenticatedUser) {
    return this.products.list(q, user);
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.products.get(id, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Post()
  create(@Body() dto: CreateProductDto, @CurrentUser() user: AuthenticatedUser) {
    return this.products.create(dto, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProductDto, @CurrentUser() user: AuthenticatedUser) {
    return this.products.update(id, dto, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Patch(':id/status')
  setStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: StatusDto, @CurrentUser() user: AuthenticatedUser) {
    return this.products.setStatus(id, dto.active, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Patch(':id/visibility')
  setVisibility(@Param('id', ParseIntPipe) id: number, @Body() dto: VisibilityDto, @CurrentUser() user: AuthenticatedUser) {
    return this.products.setVisibility(id, dto.visibleOnSite, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Post(':id/duplicate')
  duplicate(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.products.duplicate(id, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Post(':id/variants')
  addVariants(@Param('id', ParseIntPipe) id: number, @Body() dto: AddVariantsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.products.addVariants(id, dto, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Patch(':id/variants/:variantId')
  updateVariant(
    @Param('id', ParseIntPipe) id: number,
    @Param('variantId', ParseIntPipe) variantId: number,
    @Body() dto: UpdateVariantDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.products.updateVariant(id, variantId, dto, user);
  }

  @Roles('OWNER', 'MANAGER')
  @Patch(':id/variants/:variantId/status')
  setVariantStatus(
    @Param('id', ParseIntPipe) id: number,
    @Param('variantId', ParseIntPipe) variantId: number,
    @Body() dto: StatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.products.setVariantStatus(id, variantId, dto.active, user);
  }
}
