#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/1ec1f9b00eba76800efc7462359f924f2957bff27e3f3eca06b6be01fe623cc0/contract';
import endContract from '../../snapshots/1ec1f9b00eba76800efc7462359f924f2957bff27e3f3eca06b6be01fe623cc0/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/7efdcaa849b0c1054a9063956663af5c0440cc7b791ab7850dae9981346b48c8/contract';
import startContract from '../../snapshots/7efdcaa849b0c1054a9063956663af5c0440cc7b791ab7850dae9981346b48c8/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
  checkExpression,
  col,
  fn,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'StockMovement_type_check_190dbd08',
      }),
      this.createTable({
        schema: 'public',
        table: 'StockOperation',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('kind', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('note', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('requestHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'StockOperation_kind_check_1d6586ac',
            sql`"kind" IN ('INITIAL', 'PURCHASE', 'MANUAL_OUT', 'SALE', 'RETURN', 'ADJUSTMENT', 'LOSS', 'RESERVE', 'RELEASE')`,
          ),
          checkExpression(
            'stock_operation_hash_format_680698f6',
            sql`"requestHash" ~ '^[0-9a-f]{64}$'`,
          ),
          checkExpression(
            'stock_operation_key_format_27e44be2',
            sql`"idempotencyKey" ~ '^[A-Za-z0-9_-]{16,100}$'`,
          ),
          checkExpression(
            'stock_operation_manual_kind_a8a2b884',
            sql`"kind" IN ('PURCHASE', 'MANUAL_OUT', 'LOSS', 'ADJUSTMENT')`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('averageCostAfter', 'numeric(12,2)', {
          codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('averageCostBefore', 'numeric(12,2)', {
          codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('note', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('operationId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('outReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('physicalStockBefore', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('reservedStockBefore', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'StockMovement',
        column: col('unitCost', 'numeric(12,2)', {
          codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'StockMovement_outReason_check_c320525a',
        expression: sql`"outReason" IN ('DAMAGE', 'LOSS', 'THEFT', 'INTERNAL_USE', 'GIFT', 'OTHER')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'StockMovement_type_check_97a5fad3',
        expression: sql`"type" IN ('INITIAL', 'PURCHASE', 'MANUAL_OUT', 'SALE', 'RETURN', 'ADJUSTMENT', 'LOSS', 'RESERVE', 'RELEASE')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_before_pair_bf0c4e0a',
        expression: sql`("physicalStockBefore" IS NULL) = ("reservedStockBefore" IS NULL)`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_before_valid_63c094c6',
        expression: sql`"physicalStockBefore" IS NULL OR ("physicalStockBefore" >= 0 AND "reservedStockBefore" >= 0 AND "reservedStockBefore" <= "physicalStockBefore")`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_costs_non_negative_b677c635',
        expression: sql`("unitCost" IS NULL OR "unitCost" >= 0) AND ("averageCostBefore" IS NULL OR "averageCostBefore" >= 0) AND ("averageCostAfter" IS NULL OR "averageCostAfter" >= 0)`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_entry_positive_63d86bb1',
        expression: sql`"type" NOT IN ('PURCHASE', 'RETURN') OR "quantity" > 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_exit_negative_90bd2d95',
        expression: sql`"type" NOT IN ('MANUAL_OUT', 'LOSS', 'SALE') OR "quantity" < 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_out_reason_required_4d03ddbf',
        expression: sql`"type" NOT IN ('MANUAL_OUT', 'LOSS') OR "outReason" IS NOT NULL`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_physical_delta_7cf9bcbd',
        expression: sql`"physicalStockBefore" IS NULL OR "type" IN ('RESERVE', 'RELEASE') OR "physicalStockAfter" - "physicalStockBefore" = "quantity"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_purchase_cost_required_39428c94',
        expression: sql`"type" <> 'PURCHASE' OR "unitCost" IS NOT NULL`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'StockMovement',
        constraint: 'stock_movement_reason_not_blank_87b7fb92',
        expression: sql`btrim("reason") <> ''`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'StockOperation',
        constraint: 'StockOperation_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'StockMovement_createdAt_idx_9575dbd7',
        columns: ['createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'StockMovement_operationId_idx_b7fd3ea8',
        columns: ['operationId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockOperation',
        index: 'StockOperation_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockOperation',
        foreignKey: {
          name: 'StockOperation_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockMovement',
        foreignKey: {
          name: 'StockMovement_operationId_fkey',
          columns: ['operationId'],
          references: { schema: 'public', table: 'StockOperation', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      // Backfill (safe, deterministic): INITIAL is the first movement of a
      // variant and never touches reservations, so the balances before it are
      // after − quantity and the reserved balance after it. Costs of old rows
      // are NOT backfilled: they cannot be determined safely.
      rawSql({
        id: 'data.StockMovement.initialBeforeBalances',
        label: 'Backfill previous balances of INITIAL movements',
        operationClass: 'data',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'fill physicalStockBefore/reservedStockBefore of INITIAL movements',
            sql: `UPDATE "public"."StockMovement" SET "physicalStockBefore" = "physicalStockAfter" - "quantity", "reservedStockBefore" = "reservedStockAfter" WHERE "type" = 'INITIAL' AND "physicalStockBefore" IS NULL`,
          },
        ],
        postcheck: [
          {
            description: 'verify every INITIAL movement has previous balances',
            sql: `SELECT NOT EXISTS (SELECT 1 FROM "public"."StockMovement" WHERE "type" = 'INITIAL' AND "physicalStockBefore" IS NULL) AS "result"`,
          },
        ],
      }),
      // The application role gets the same append-only access it has on
      // StockMovement (SELECT, INSERT; never UPDATE/DELETE). Skipped when the
      // role does not exist (e.g. another environment naming its role differently).
      rawSql({
        id: 'grant.StockOperation.app',
        label: 'Grant append-only access on StockOperation to loja_roupa_app',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'grant SELECT, INSERT on StockOperation and its sequence usage',
            sql: `DO $grant$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loja_roupa_app') THEN GRANT SELECT, INSERT ON "public"."StockOperation" TO loja_roupa_app; GRANT USAGE ON SEQUENCE "public"."StockOperation_id_seq" TO loja_roupa_app; END IF; END $grant$`,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
