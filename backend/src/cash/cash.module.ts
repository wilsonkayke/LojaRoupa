import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { CashController } from './cash.controller.js';
import { CashRepository } from './cash.repository.js';
import { CashService } from './cash.service.js';

/** PDV cash drawer sessions (CashSession, CashMovement). Reuses CatalogDb for transactions. */
@Module({
  imports: [CatalogModule],
  controllers: [CashController],
  providers: [CashRepository, CashService],
})
export class CashModule {}
