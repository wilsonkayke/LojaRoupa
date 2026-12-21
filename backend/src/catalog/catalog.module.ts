import { Module } from '@nestjs/common';
import { CategoriesController } from './categories/categories.controller.js';
import { CategoriesService } from './categories/categories.service.js';
import { ProductsController } from './products/products.controller.js';
import { ProductsRepository } from './products/products.repository.js';
import { ProductsService } from './products/products.service.js';
import { CatalogDb, PrismaCatalogDb } from './shared/catalog-db.js';
import { StockService } from './stock/stock.service.js';

/** Categories and products. Authentication and role guards are global (AuthModule). */
@Module({
  controllers: [CategoriesController, ProductsController],
  providers: [
    { provide: CatalogDb, useFactory: () => new PrismaCatalogDb() },
    CategoriesService,
    ProductsRepository,
    ProductsService,
    StockService,
  ],
  exports: [StockService],
})
export class CatalogModule {}
