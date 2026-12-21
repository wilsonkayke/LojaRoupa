#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0b999e5304fa2ad0fd91115ccd18e2d7956354854fdbd670ead0648d97a0a32d/contract';
import endContract from '../../snapshots/0b999e5304fa2ad0fd91115ccd18e2d7956354854fdbd670ead0648d97a0a32d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/44156a8a07609f1390ffda24db19844600fbc280919305f7d324586cba281a36/contract';
import startContract from '../../snapshots/44156a8a07609f1390ffda24db19844600fbc280919305f7d324586cba281a36/contract.json' with { type: 'json' };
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
        table: 'CashMovement',
        columns: [
          col('amount', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reason', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('requestHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sessionId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'CashMovement_type_check_d163f325',
            sql`"type" IN ('SUPPLY', 'WITHDRAWAL')`,
          ),
          checkExpression('cash_movement_amount_positive_ed0d10ac', sql`"amount" > 0`),
          checkExpression(
            'cash_movement_key_format_e3d81d51',
            sql`"idempotencyKey" ~ '^[A-Za-z0-9_-]{16,100}$' AND "requestHash" ~ '^[0-9a-f]{64}$'`,
          ),
          checkExpression(
            'cash_movement_reason_valid_26874c4d',
            sql`btrim("reason") <> '' AND char_length("reason") <= 500`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'CashSession',
        columns: [
          col('blindClose', 'bool', { codecRef: { codecId: 'pg/bool@1' } }),
          col('closedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('closedById', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('closingHash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('closingKey', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('closingNote', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('countedAmount', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('difference', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('expectedAmount', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('openHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('openKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('openedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('openedById', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('openingAmount', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('openingNote', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('OPEN'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('suppliesTotal', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('withdrawalsTotal', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('CashSession_status_check_32214e16', sql`"status" IN ('OPEN', 'CLOSED')`),
          checkExpression(
            'cash_session_closing_complete_2b5da5f6',
            sql`("status" = 'OPEN') = ("closedAt" IS NULL) AND ("closedAt" IS NULL) = ("closedById" IS NULL) AND ("closedAt" IS NULL) = ("closingKey" IS NULL) AND ("closedAt" IS NULL) = ("closingHash" IS NULL) AND ("closedAt" IS NULL) = ("suppliesTotal" IS NULL) AND ("closedAt" IS NULL) = ("withdrawalsTotal" IS NULL) AND ("closedAt" IS NULL) = ("expectedAmount" IS NULL) AND ("closedAt" IS NULL) = ("countedAmount" IS NULL) AND ("closedAt" IS NULL) = ("difference" IS NULL) AND ("closedAt" IS NULL) = ("blindClose" IS NULL)`,
          ),
          checkExpression(
            'cash_session_closing_key_format_4c8f8081',
            sql`"closedAt" IS NULL OR ("closingKey" ~ '^[A-Za-z0-9_-]{16,100}$' AND "closingHash" ~ '^[0-9a-f]{64}$' AND "closedAt" >= "openedAt")`,
          ),
          checkExpression(
            'cash_session_closing_math_b63dcad3',
            sql`"closedAt" IS NULL OR ("suppliesTotal" >= 0 AND "withdrawalsTotal" >= 0 AND "countedAmount" >= 0 AND "expectedAmount" >= 0 AND "expectedAmount" = "openingAmount" + "suppliesTotal" - "withdrawalsTotal" AND "difference" = "countedAmount" - "expectedAmount")`,
          ),
          checkExpression(
            'cash_session_closing_note_required_e7659162',
            sql`"closedAt" IS NULL OR (("difference" = 0 AND "blindClose" = false) OR "closingNote" IS NOT NULL)`,
          ),
          checkExpression(
            'cash_session_closing_note_valid_20cd5595',
            sql`"closingNote" IS NULL OR (btrim("closingNote") <> '' AND char_length("closingNote") <= 500)`,
          ),
          checkExpression(
            'cash_session_open_key_format_ac4d6a00',
            sql`"openKey" ~ '^[A-Za-z0-9_-]{16,100}$' AND "openHash" ~ '^[0-9a-f]{64}$'`,
          ),
          checkExpression('cash_session_opening_non_negative_94a185dc', sql`"openingAmount" >= 0`),
          checkExpression(
            'cash_session_opening_note_valid_8cda4082',
            sql`"openingNote" IS NULL OR (btrim("openingNote") <> '' AND char_length("openingNote") <= 500)`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CashMovement',
        constraint: 'CashMovement_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CashSession',
        constraint: 'CashSession_openKey_key',
        columns: ['openKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'CashSession',
        constraint: 'CashSession_closingKey_key',
        columns: ['closingKey'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashMovement',
        index: 'CashMovement_sessionId_createdAt_idx_9c04f880',
        columns: ['sessionId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashMovement',
        index: 'CashMovement_sessionId_idx_29f415d4',
        columns: ['sessionId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashMovement',
        index: 'CashMovement_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashSession',
        index: 'CashSession_closedById_idx_3fbe6e44',
        columns: ['closedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashSession',
        index: 'CashSession_openedAt_idx_64a04fed',
        columns: ['openedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashSession',
        index: 'CashSession_openedById_idx_40bfe2c9',
        columns: ['openedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashSession',
        index: 'cash_session_single_open_39ca486a',
        columns: ['status'],
        extras: { where: sql`("status" = 'OPEN')`, unique: true },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CashMovement',
        foreignKey: {
          name: 'CashMovement_sessionId_fkey',
          columns: ['sessionId'],
          references: { schema: 'public', table: 'CashSession', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CashMovement',
        foreignKey: {
          name: 'CashMovement_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CashSession',
        foreignKey: {
          name: 'CashSession_openedById_fkey',
          columns: ['openedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CashSession',
        foreignKey: {
          name: 'CashSession_closedById_fkey',
          columns: ['closedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      // Minimal privileges for the application role (skipped when the role
      // does not exist). Sessions: no DELETE. Movements: insert-only history.
      rawSql({
        id: 'grant.CashSession.app',
        label: 'Grant SELECT, INSERT, UPDATE on CashSession to loja_roupa_app (no DELETE)',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'grant SELECT, INSERT, UPDATE on CashSession and its sequence usage; no DELETE',
            sql: `DO $grant$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loja_roupa_app') THEN GRANT SELECT, INSERT, UPDATE ON "public"."CashSession" TO loja_roupa_app; REVOKE DELETE, TRUNCATE ON "public"."CashSession" FROM loja_roupa_app; GRANT USAGE ON SEQUENCE "public"."CashSession_id_seq" TO loja_roupa_app; END IF; END $grant$`,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'grant.CashMovement.app',
        label: 'Grant SELECT, INSERT on CashMovement to loja_roupa_app (immutable history)',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'grant SELECT, INSERT on CashMovement and its sequence usage; no UPDATE/DELETE',
            sql: `DO $grant$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loja_roupa_app') THEN GRANT SELECT, INSERT ON "public"."CashMovement" TO loja_roupa_app; REVOKE UPDATE, DELETE, TRUNCATE ON "public"."CashMovement" FROM loja_roupa_app; GRANT USAGE ON SEQUENCE "public"."CashMovement_id_seq" TO loja_roupa_app; END IF; END $grant$`,
          },
        ],
        postcheck: [],
      }),
      // Database-level guards, independent of the application's own checks:
      //  - a CLOSED session never changes again (no reopening, no edits) and
      //    the opening data of an OPEN session is immutable;
      //  - sessions and movements are never deleted;
      //  - a movement only enters an OPEN session and is never updated.
      rawSql({
        id: 'trigger.CashSession.guard',
        label: 'Trigger: closed cash sessions are immutable; no deletion',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'create function and trigger cash_session_guard',
            sql: `CREATE FUNCTION "public"."cash_session_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cash sessions are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'cash_session_guard';
  END IF;
  IF OLD."status" = 'CLOSED' THEN
    RAISE EXCEPTION 'closed cash session % is immutable', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'cash_session_guard';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."openingAmount" IS DISTINCT FROM OLD."openingAmount"
     OR NEW."openingNote" IS DISTINCT FROM OLD."openingNote" OR NEW."openedById" IS DISTINCT FROM OLD."openedById"
     OR NEW."openedAt" IS DISTINCT FROM OLD."openedAt" OR NEW."openKey" IS DISTINCT FROM OLD."openKey"
     OR NEW."openHash" IS DISTINCT FROM OLD."openHash" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'opening data of cash session % is immutable', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'cash_session_guard';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "cash_session_guard" BEFORE UPDATE OR DELETE ON "public"."CashSession" FOR EACH ROW EXECUTE FUNCTION "public"."cash_session_guard"();`,
          },
        ],
        postcheck: [{ description: 'trigger cash_session_guard exists', sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cash_session_guard' AND NOT tgisinternal) AS "result"` }],
      }),
      rawSql({
        id: 'trigger.CashMovement.guard',
        label: 'Trigger: cash movements only into open sessions; never updated or deleted',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'create function and trigger cash_movement_guard',
            sql: `CREATE FUNCTION "public"."cash_movement_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'cash movements are immutable' USING ERRCODE = '55000', CONSTRAINT = 'cash_movement_guard';
  END IF;
  -- FOR SHARE: a concurrent close waits for this insert (and vice versa).
  PERFORM 1 FROM "public"."CashSession" WHERE "id" = NEW."sessionId" AND "status" = 'OPEN' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash session % is not open', NEW."sessionId" USING ERRCODE = '55000', CONSTRAINT = 'cash_movement_guard';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "cash_movement_guard" BEFORE INSERT OR UPDATE OR DELETE ON "public"."CashMovement" FOR EACH ROW EXECUTE FUNCTION "public"."cash_movement_guard"();`,
          },
        ],
        postcheck: [{ description: 'trigger cash_movement_guard exists', sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cash_movement_guard' AND NOT tgisinternal) AS "result"` }],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
