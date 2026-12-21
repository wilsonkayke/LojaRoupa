import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { PosCartService } from './pos-cart.service.js';
import { PosHeldSalesService } from './pos-held-sales.service.js';
import { PosController } from './pos.controller.js';
import { PosRepository } from './pos.repository.js';
import { PosService } from './pos.service.js';

/**
 * PDV, step 1: product search, server-side cart and held sales. Payments,
 * cash register and finalization (order + reservation via OrderDraftService)
 * come in later sprints and plug into PosCartService.quote.
 */
@Module({
  imports: [CatalogModule],
  controllers: [PosController],
  providers: [PosRepository, PosCartService, PosService, PosHeldSalesService],
})
export class PosModule {}
