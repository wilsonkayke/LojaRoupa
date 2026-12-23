#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/1ec1f9b00eba76800efc7462359f924f2957bff27e3f3eca06b6be01fe623cc0/contract';
import startContract from '../../snapshots/1ec1f9b00eba76800efc7462359f924f2957bff27e3f3eca06b6be01fe623cc0/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/7cc899d84457707741ad4121c433e841713ad4edf22a62bbd7af162a00a6e7cc/contract';
import endContract from '../../snapshots/7cc899d84457707741ad4121c433e841713ad4edf22a62bbd7af162a00a6e7cc/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, rawSql, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      // Data compatibility, checked before any DDL: historical RESERVE/RELEASE
      // rows must already satisfy the new rules (verified on 2026-12-21: the
      // main database has none). Nothing is rewritten; incompatible history
      // stops the migration instead of being changed or hidden.
      rawSql({
        id: 'data.StockMovement.reservationHistoryCompatible',
        label: 'Verify existing RESERVE/RELEASE movements satisfy the reservation rules',
        operationClass: 'data',
        target: { id: 'postgres' },
        precheck: [
          {
            description: 'every RESERVE/RELEASE movement has previous balances, the right sign, unchanged physical stock and a matching reserved delta',
            sql: `SELECT NOT EXISTS (SELECT 1 FROM "public"."StockMovement" WHERE "type" IN ('RESERVE', 'RELEASE') AND ("physicalStockBefore" IS NULL OR "physicalStockAfter" <> "physicalStockBefore" OR "reservedStockAfter" - "reservedStockBefore" <> "quantity" OR ("type" = 'RESERVE' AND "quantity" <= 0) OR ("type" = 'RELEASE' AND "quantity" >= 0))) AS "result"`,
          },
        ],
        execute: [],
        postcheck: [],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_release_negative_ff29c2fd',
        expression: sql`"type" <> 'RELEASE' OR "quantity" < 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_reservation_before_required_113c0642',
        expression: sql`"type" NOT IN ('RESERVE', 'RELEASE') OR "physicalStockBefore" IS NOT NULL`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_reservation_physical_unchanged_3dfaebf1',
        expression: sql`"type" NOT IN ('RESERVE', 'RELEASE') OR "physicalStockAfter" = "physicalStockBefore"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_reservation_reserved_delta_0ecc6508',
        expression: sql`"type" NOT IN ('RESERVE', 'RELEASE') OR "reservedStockAfter" - "reservedStockBefore" = "quantity"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_reserve_positive_03e8d22c',
        expression: sql`"type" <> 'RESERVE' OR "quantity" > 0`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
