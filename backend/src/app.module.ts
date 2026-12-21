import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { ConfigModule } from './config/config.module.js';
import { CashModule } from './cash/cash.module.js';
import { EmployeesModule } from './employees/employees.module.js';
import { PosModule } from './pos/pos.module.js';

@Module({
  imports: [ConfigModule, AuthModule, CatalogModule, PosModule, EmployeesModule, CashModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
