import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { PosAuthorizationAttempts } from './pos-attempts.js';
import { PosAuthorizationService } from './pos-authorization.service.js';
import { PosCartService } from './pos-cart.service.js';
import { PosHeldSalesService } from './pos-held-sales.service.js';
import { PosController } from './pos.controller.js';
import { PosRepository } from './pos.repository.js';
import { PosSalesRepository } from './pos-sales.repository.js';
import { PosSalesService } from './pos-sales.service.js';
import { PosService } from './pos.service.js';

/**
 * PDV: product search, server-side cart, held sales, manager discount
 * authorization and sale finalization (payments, direct stock exit through
 * StockService, net cash into the open CashSession).
 */
@Module({
  imports: [CatalogModule, AuthModule],
  controllers: [PosController],
  providers: [PosRepository, PosCartService, PosService, PosHeldSalesService, PosAuthorizationAttempts, PosAuthorizationService, PosSalesRepository, PosSalesService],
})
export class PosModule {}
