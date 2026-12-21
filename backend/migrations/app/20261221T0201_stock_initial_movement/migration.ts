#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/7efdcaa849b0c1054a9063956663af5c0440cc7b791ab7850dae9981346b48c8/contract';
import endContract from '../../snapshots/7efdcaa849b0c1054a9063956663af5c0440cc7b791ab7850dae9981346b48c8/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/a54e59562ca3416c76cdebc83578d9b87111be3f54adaf5d94d888653a4973fb/contract';
import startContract from '../../snapshots/a54e59562ca3416c76cdebc83578d9b87111be3f54adaf5d94d888653a4973fb/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'StockMovement_type_check_6ad85c71',
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'StockMovement_type_check_190dbd08',
        expression: sql`"type" IN ('INITIAL', 'PURCHASE', 'SALE', 'RETURN', 'ADJUSTMENT', 'LOSS', 'RESERVE', 'RELEASE')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_initial_positive_83ec9680',
        expression: sql`"type" <> 'INITIAL' OR "quantity" > 0`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'stock_movement_single_initial_5a060f0f',
        columns: ['variantId'],
        extras: { where: sql`("type" = 'INITIAL')`, unique: true },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
