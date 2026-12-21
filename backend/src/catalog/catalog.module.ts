import { Module } from '@nestjs/common';
import { CategoriesController } from './categories/categories.controller.js';
import { CategoriesService } from './categories/categories.service.js';
import { ProductsController } from './products/products.controller.js';
import { ProductsRepository } from './products/products.repository.js';
import { ProductsService } from './products/products.service.js';
import { CatalogDb, PrismaCatalogDb } from './shared/catalog-db.js';
import { OrderDraftService } from './stock/order-draft.service.js';
import { ReservationExpiryJob } from './stock/reservation-expiry.job.js';
import { ReservationService } from './stock/reservation.service.js';
import { StockOperationsService } from './stock/stock-operations.service.js';
import { StockController } from './stock/stock.controller.js';
import { StockRepository } from './stock/stock.repository.js';
import { StockService } from './stock/stock.service.js';

/** Categories, products and stock. Authentication and role guards are global (AuthModule). */
@Module({
  controllers: [CategoriesController, ProductsController, StockController],
  providers: [
    { provide: CatalogDb, useFactory: () => new PrismaCatalogDb() },
    CategoriesService,
    ProductsRepository,
    ProductsService,
    StockService,
    StockRepository,
    StockOperationsService,
    ReservationService,
    OrderDraftService,
    ReservationExpiryJob,
  ],
  // ReservationService / OrderDraftService: internal API for the future checkout and orders module.
  // CatalogDb / ProductsRepository: read access for the PDV module.
  exports: [StockService, ReservationService, OrderDraftService, CatalogDb, ProductsRepository],
})
export class CatalogModule {}
