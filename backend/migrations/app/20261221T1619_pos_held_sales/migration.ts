#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/44156a8a07609f1390ffda24db19844600fbc280919305f7d324586cba281a36/contract';
import endContract from '../../snapshots/44156a8a07609f1390ffda24db19844600fbc280919305f7d324586cba281a36/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/7cc899d84457707741ad4121c433e841713ad4edf22a62bbd7af162a00a6e7cc/contract';
import startContract from '../../snapshots/7cc899d84457707741ad4121c433e841713ad4edf22a62bbd7af162a00a6e7cc/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'PosHeldSale',
        columns: [
          col('claimedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('claimedById', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('createdById', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('customerName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('customerPhone', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('discountType', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('discountValue', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('itemCount', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('items', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('lastReleasedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('lastReleasedById', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('pieceCount', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('resolvedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('resolvedById', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('resumeKey', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sellerId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('HELD'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('subtotal', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('total', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'PosHeldSale_discountType_check_16f73533',
            sql`"discountType" IN ('PERCENT', 'AMOUNT')`,
          ),
          checkExpression(
            'PosHeldSale_status_check_36756148',
            sql`"status" IN ('HELD', 'RESUMING', 'RESUMED', 'DISCARDED')`,
          ),
          checkExpression(
            'pos_held_sale_claim_consistent_26aa34ea',
            sql`("claimedById" IS NULL) = ("claimedAt" IS NULL) AND ("claimedAt" IS NULL) = ("resumeKey" IS NULL) AND ("status" IN ('RESUMING', 'RESUMED')) = ("claimedById" IS NOT NULL)`,
          ),
          checkExpression(
            'pos_held_sale_counts_positive_a6167f27',
            sql`"itemCount" > 0 AND "pieceCount" >= "itemCount"`,
          ),
          checkExpression(
            'pos_held_sale_customer_valid_43f57b2d',
            sql`("customerName" IS NULL OR (btrim("customerName") <> '' AND char_length("customerName") <= 120)) AND ("customerPhone" IS NULL OR "customerPhone" ~ '^[0-9]{10,13}$')`,
          ),
          checkExpression(
            'pos_held_sale_discount_valid_9219e04a',
            sql`("discountType" IS NULL) = ("discountValue" IS NULL) AND ("discountValue" IS NULL OR "discountValue" > 0) AND ("discountType" IS DISTINCT FROM 'PERCENT' OR "discountValue" <= 100)`,
          ),
          checkExpression(
            'pos_held_sale_items_array_3d92d801',
            sql`json_typeof("items"::json) = 'array'`,
          ),
          checkExpression(
            'pos_held_sale_release_pair_17c95112',
            sql`("lastReleasedById" IS NULL) = ("lastReleasedAt" IS NULL)`,
          ),
          checkExpression(
            'pos_held_sale_resolution_pair_84e24fdc',
            sql`("status" IN ('RESUMED', 'DISCARDED')) = ("resolvedAt" IS NOT NULL) AND ("resolvedAt" IS NULL) = ("resolvedById" IS NULL)`,
          ),
          checkExpression(
            'pos_held_sale_resume_key_format_a7aff500',
            sql`"resumeKey" IS NULL OR "resumeKey" ~ '^[A-Za-z0-9_-]{16,100}$'`,
          ),
          checkExpression(
            'pos_held_sale_resumed_by_claimant_e6e14252',
            sql`"status" <> 'RESUMED' OR "resolvedById" = "claimedById"`,
          ),
          checkExpression(
            'pos_held_sale_totals_valid_911b5501',
            sql`"subtotal" >= 0 AND "total" >= 0 AND "total" <= "subtotal"`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PosHeldSale',
        constraint: 'PosHeldSale_resumeKey_key',
        columns: ['resumeKey'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosHeldSale',
        index: 'PosHeldSale_claimedById_idx_faa627e3',
        columns: ['claimedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosHeldSale',
        index: 'PosHeldSale_createdById_idx_8bf640ed',
        columns: ['createdById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosHeldSale',
        index: 'PosHeldSale_lastReleasedById_idx_1c9c7a0d',
        columns: ['lastReleasedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosHeldSale',
        index: 'PosHeldSale_resolvedById_idx_fc75edc7',
        columns: ['resolvedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosHeldSale',
        index: 'PosHeldSale_sellerId_idx_d71255f2',
        columns: ['sellerId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosHeldSale',
        index: 'PosHeldSale_status_createdAt_idx_58610442',
        columns: ['status', 'createdAt'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosHeldSale',
        foreignKey: {
          name: 'PosHeldSale_sellerId_fkey',
          columns: ['sellerId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosHeldSale',
        foreignKey: {
          name: 'PosHeldSale_createdById_fkey',
          columns: ['createdById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosHeldSale',
        foreignKey: {
          name: 'PosHeldSale_claimedById_fkey',
          columns: ['claimedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosHeldSale',
        foreignKey: {
          name: 'PosHeldSale_lastReleasedById_fkey',
          columns: ['lastReleasedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosHeldSale',
        foreignKey: {
          name: 'PosHeldSale_resolvedById_fkey',
          columns: ['resolvedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      // Held PDV sales: the application role reads, creates and moves them
      // through their states (HELD/RESUMING/RESUMED/DISCARDED). No DELETE:
      // rows are never removed. Skipped when the role does not exist.
      rawSql({
        id: 'grant.PosHeldSale.app',
        label: 'Grant SELECT, INSERT, UPDATE on PosHeldSale to loja_roupa_app',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'grant SELECT, INSERT, UPDATE on PosHeldSale and its sequence usage; no DELETE',
            sql: `DO $grant$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loja_roupa_app') THEN GRANT SELECT, INSERT, UPDATE ON "public"."PosHeldSale" TO loja_roupa_app; REVOKE DELETE ON "public"."PosHeldSale" FROM loja_roupa_app; GRANT USAGE ON SEQUENCE "public"."PosHeldSale_id_seq" TO loja_roupa_app; END IF; END $grant$`,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
