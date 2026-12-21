import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { EmployeesController } from './employees.controller.js';
import { EmployeesRepository } from './employees.repository.js';
import { EmployeesService } from './employees.service.js';

/** Staff accounts (MANAGER/SELLER), managed by the OWNER. Reuses the User table, PasswordService and CatalogDb. */
@Module({
  imports: [AuthModule, CatalogModule],
  controllers: [EmployeesController],
  providers: [EmployeesRepository, EmployeesService],
})
export class EmployeesModule {}
