#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/0b999e5304fa2ad0fd91115ccd18e2d7956354854fdbd670ead0648d97a0a32d/contract';
import startContract from '../../snapshots/0b999e5304fa2ad0fd91115ccd18e2d7956354854fdbd670ead0648d97a0a32d/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/29594fd1c40c66dbc285d986a50724ae6e2ea84d167d5dd9f2e7a9e1c6a63958/contract';
import endContract from '../../snapshots/29594fd1c40c66dbc285d986a50724ae6e2ea84d167d5dd9f2e7a9e1c6a63958/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  primaryKey,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'CashMovement',
        constraint: 'CashMovement_type_check_d163f325',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'CashSession',
        constraint: 'cash_session_closing_math_b63dcad3',
      }),
      this.createTable({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        columns: [
          col('approvalHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('authorizerId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('authorizerRole', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('cashSessionId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('discountAmount', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('discountReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('discountType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('discountValue', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('expiresAt', 'timestamptz(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('heldSaleId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('operatorId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('orderId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('sellerId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('subtotal', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('tokenHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('usedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('usedFor', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'PosDiscountAuthorization_authorizerRole_check_1f4db583',
            sql`"authorizerRole" IN ('OWNER', 'MANAGER', 'SELLER')`,
          ),
          checkExpression(
            'PosDiscountAuthorization_discountType_check_16f73533',
            sql`"discountType" IN ('PERCENT', 'AMOUNT')`,
          ),
          checkExpression(
            'PosDiscountAuthorization_usedFor_check_eafa6ee4',
            sql`"usedFor" IN ('SALE', 'HELD_SALE')`,
          ),
          checkExpression(
            'pos_authorization_above_manager_limit_57cd2554',
            sql`"discountAmount" * 5 <= "subtotal" OR ("authorizerRole" = 'OWNER' AND "discountReason" IS NOT NULL)`,
          ),
          checkExpression(
            'pos_authorization_authorizer_valid_ac7a7cf2',
            sql`"authorizerRole" IN ('OWNER', 'MANAGER') AND "authorizerId" <> "operatorId"`,
          ),
          checkExpression(
            'pos_authorization_discount_valid_9670eda2',
            sql`"discountValue" > 0 AND ("discountType" <> 'PERCENT' OR "discountValue" <= 100) AND "discountAmount" > 0 AND "discountAmount" <= "subtotal"`,
          ),
          checkExpression(
            'pos_authorization_expiry_window_9401596f',
            sql`"expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '2 minutes'`,
          ),
          checkExpression(
            'pos_authorization_hash_format_007fd8c2',
            sql`"tokenHash" ~ '^[0-9a-f]{64}$' AND "approvalHash" ~ '^[0-9a-f]{64}$'`,
          ),
          checkExpression(
            'pos_authorization_reason_valid_33e4ba0e',
            sql`"discountReason" IS NULL OR (btrim("discountReason") <> '' AND char_length("discountReason") <= 500)`,
          ),
          checkExpression(
            'pos_authorization_use_consistent_40211070',
            sql`("usedAt" IS NULL) = ("usedFor" IS NULL) AND ("usedFor" = 'SALE') = ("orderId" IS NOT NULL) AND ("usedFor" = 'HELD_SALE') = ("heldSaleId" IS NOT NULL) AND ("usedAt" IS NULL OR "usedAt" <= "expiresAt")`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'CashMovement',
        column: col('orderId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CashMovement',
        column: col('paymentId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'CashSession',
        column: col('cashSalesTotal', 'numeric(12,2)', {
          codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Order',
        column: col('cashSessionId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Order',
        column: col('completedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Order',
        column: col('discountReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Order',
        column: col('discountType', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Order',
        column: col('discountValue', 'numeric(12,2)', {
          codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Order',
        column: col('requestHash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'OrderItem',
        column: col('listPrice', 'numeric(12,2)', {
          codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'OrderItem',
        column: col('promotionalPrice', 'numeric(12,2)', {
          codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'PosHeldSale',
        column: col('discountReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CashMovement',
        constraint: 'CashMovement_type_check_835f17cc',
        expression: sql`"type" IN ('SUPPLY', 'WITHDRAWAL', 'SALE')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CashMovement',
        constraint: 'cash_movement_sale_link_1e30eec6',
        expression: sql`("type" = 'SALE') = ("orderId" IS NOT NULL) AND ("type" = 'SALE') = ("paymentId" IS NOT NULL)`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'CashMovement',
        constraint: 'CashMovement_paymentId_key',
        columns: ['paymentId'],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CashSession',
        constraint: 'cash_session_cash_sales_valid_8cefebaf',
        expression: sql`"cashSalesTotal" IS NULL OR ("closedAt" IS NOT NULL AND "cashSalesTotal" >= 0)`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'CashSession',
        constraint: 'cash_session_closing_math_fb5d3574',
        expression: sql`"closedAt" IS NULL OR ("suppliesTotal" >= 0 AND "withdrawalsTotal" >= 0 AND "countedAmount" >= 0 AND "expectedAmount" >= 0 AND "expectedAmount" = "openingAmount" + "suppliesTotal" + coalesce("cashSalesTotal", 0) - "withdrawalsTotal" AND "difference" = "countedAmount" - "expectedAmount")`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Order',
        constraint: 'Order_discountType_check_16f73533',
        expression: sql`"discountType" IN ('PERCENT', 'AMOUNT')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Order',
        constraint: 'order_discount_input_valid_69f9cc39',
        expression: sql`("discountType" IS NULL) = ("discountValue" IS NULL) AND ("discountValue" IS NULL OR "discountValue" > 0) AND ("discountType" IS DISTINCT FROM 'PERCENT' OR "discountValue" <= 100) AND ("cashSessionId" IS NULL OR ("discountType" IS NULL) = ("discountTotal" = 0))`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Order',
        constraint: 'order_discount_reason_valid_3a9d9729',
        expression: sql`("discountReason" IS NULL OR (btrim("discountReason") <> '' AND char_length("discountReason") <= 500)) AND ("cashSessionId" IS NULL OR "discountTotal" * 5 <= "subtotal" OR "discountReason" IS NOT NULL)`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Order',
        constraint: 'order_pdv_sale_consistent_285313e6',
        expression: sql`"cashSessionId" IS NULL OR ("channel" = 'PDV' AND "cashierId" IS NOT NULL AND "sellerId" IS NOT NULL AND "completedAt" IS NOT NULL AND "requestHash" ~ '^[0-9a-f]{64}$' AND "discountTotal" <= "subtotal" AND "total" = "subtotal" - "discountTotal")`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'OrderItem',
        constraint: 'order_item_list_price_valid_a61021fe',
        expression: sql`("listPrice" IS NULL OR "listPrice" >= "unitPrice") AND ("promotionalPrice" IS NULL OR ("listPrice" IS NOT NULL AND "promotionalPrice" = "unitPrice" AND "promotionalPrice" < "listPrice"))`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Payment',
        constraint: 'payment_confirmed_paid_at_9302a125',
        expression: sql`"status" <> 'CONFIRMED' OR "paidAt" IS NOT NULL`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Payment',
        constraint: 'payment_external_id_valid_f04f1317',
        expression: sql`"externalId" IS NULL OR ("method" <> 'CASH' AND btrim("externalId") <> '' AND char_length("externalId") <= 60 AND "externalId" !~ '[0-9]{13,}')`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        constraint: 'PosDiscountAuthorization_tokenHash_key',
        columns: ['tokenHash'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        constraint: 'PosDiscountAuthorization_orderId_key',
        columns: ['orderId'],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'PosHeldSale',
        constraint: 'pos_held_sale_discount_reason_valid_cb6640a0',
        expression: sql`"discountReason" IS NULL OR ("discountType" IS NOT NULL AND btrim("discountReason") <> '' AND char_length("discountReason") <= 500)`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'CashMovement',
        index: 'CashMovement_orderId_idx_d284871b',
        columns: ['orderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_cashSessionId_idx_8e4e935f',
        columns: ['cashSessionId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_completedAt_idx_1f655b9e',
        columns: ['completedAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        index: 'PosDiscountAuthorization_authorizerId_idx_044e6c37',
        columns: ['authorizerId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        index: 'PosDiscountAuthorization_cashSessionId_idx_8e4e935f',
        columns: ['cashSessionId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        index: 'PosDiscountAuthorization_heldSaleId_idx_0105090d',
        columns: ['heldSaleId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        index: 'PosDiscountAuthorization_operatorId_createdAt_idx_260173cc',
        columns: ['operatorId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        index: 'PosDiscountAuthorization_operatorId_idx_a95ad064',
        columns: ['operatorId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        index: 'PosDiscountAuthorization_sellerId_idx_d71255f2',
        columns: ['sellerId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CashMovement',
        foreignKey: {
          name: 'CashMovement_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'Order', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'CashMovement',
        foreignKey: {
          name: 'CashMovement_paymentId_fkey',
          columns: ['paymentId'],
          references: { schema: 'public', table: 'Payment', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Order',
        foreignKey: {
          name: 'Order_cashSessionId_fkey',
          columns: ['cashSessionId'],
          references: { schema: 'public', table: 'CashSession', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        foreignKey: {
          name: 'PosDiscountAuthorization_operatorId_fkey',
          columns: ['operatorId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        foreignKey: {
          name: 'PosDiscountAuthorization_authorizerId_fkey',
          columns: ['authorizerId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        foreignKey: {
          name: 'PosDiscountAuthorization_sellerId_fkey',
          columns: ['sellerId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        foreignKey: {
          name: 'PosDiscountAuthorization_cashSessionId_fkey',
          columns: ['cashSessionId'],
          references: { schema: 'public', table: 'CashSession', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        foreignKey: {
          name: 'PosDiscountAuthorization_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'Order', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PosDiscountAuthorization',
        foreignKey: {
          name: 'PosDiscountAuthorization_heldSaleId_fkey',
          columns: ['heldSaleId'],
          references: { schema: 'public', table: 'PosHeldSale', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      // ---------------------------------------------------------------------
      // Hand-written operations (not derivable from the contract).
      // Minimal privileges for the application role (skipped when the role does
      // not exist): authorizations are consumed once (UPDATE) and never deleted.
      rawSql({
        id: 'grant.PosDiscountAuthorization.app',
        label: 'Grant SELECT, INSERT, UPDATE on PosDiscountAuthorization to loja_roupa_app (no DELETE)',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'grant SELECT, INSERT, UPDATE on PosDiscountAuthorization and its sequence usage; no DELETE',
            sql: `DO $grant$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loja_roupa_app') THEN GRANT SELECT, INSERT, UPDATE ON "public"."PosDiscountAuthorization" TO loja_roupa_app; REVOKE DELETE, TRUNCATE ON "public"."PosDiscountAuthorization" FROM loja_roupa_app; GRANT USAGE ON SEQUENCE "public"."PosDiscountAuthorization_id_seq" TO loja_roupa_app; END IF; END $grant$`,
          },
        ],
        postcheck: [],
      }),
      // cash_session_guard v2 (same trigger, function replaced): keeps every
      // previous rule (no DELETE, CLOSED immutable, opening data immutable) and
      // adds: a closing must record cashSalesTotal and its totals must equal the
      // session's movements (supplies, withdrawals, net cash sales). Sessions
      // closed before this migration are untouched (they can never be updated).
      rawSql({
        id: 'trigger.CashSession.guard.v2',
        label: 'Trigger: cash_session_guard also verifies closing totals against the movements',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [{ description: 'cash_session_guard exists', sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cash_session_guard' AND NOT tgisinternal) AS "result"` }],
        execute: [
          {
            description: 'replace function cash_session_guard',
            sql: `CREATE OR REPLACE FUNCTION "public"."cash_session_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  t record;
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
  IF NEW."status" = 'CLOSED' THEN
    SELECT coalesce(sum("amount") FILTER (WHERE "type" = 'SUPPLY'), 0) AS supplies,
           coalesce(sum("amount") FILTER (WHERE "type" = 'WITHDRAWAL'), 0) AS withdrawals,
           coalesce(sum("amount") FILTER (WHERE "type" = 'SALE'), 0) AS sales
      INTO t FROM "public"."CashMovement" WHERE "sessionId" = OLD."id";
    IF NEW."cashSalesTotal" IS NULL OR NEW."cashSalesTotal" <> t.sales OR NEW."suppliesTotal" <> t.supplies OR NEW."withdrawalsTotal" <> t.withdrawals THEN
      RAISE EXCEPTION 'closing totals of cash session % do not match its movements', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'cash_session_guard';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;`,
          },
        ],
        postcheck: [{ description: 'cash_session_guard checks the totals', sql: `SELECT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'cash_session_guard' AND prosrc LIKE '%cashSalesTotal%') AS "result"` }],
      }),
      // cash_movement_guard v2: keeps the previous rules (insert-only; only into
      // an OPEN session, FOR SHARE) and adds: a SALE movement is the net cash of
      // ONE confirmed CASH payment of a PDV sale of the SAME session that is still
      // in construction (status PENDING: only its own finalization transaction can
      // see it so, see order_pdv_sale_guard and pdv_sale_integrity).
      rawSql({
        id: 'trigger.CashMovement.guard.v2',
        label: 'Trigger: cash_movement_guard also validates sale receipts',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [{ description: 'cash_movement_guard exists', sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'cash_movement_guard' AND NOT tgisinternal) AS "result"` }],
        execute: [
          {
            description: 'replace function cash_movement_guard',
            sql: `CREATE OR REPLACE FUNCTION "public"."cash_movement_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'cash movements are immutable' USING ERRCODE = '55000', CONSTRAINT = 'cash_movement_guard';
  END IF;
  -- FOR SHARE: a concurrent close waits for this insert (and vice versa).
  PERFORM 1 FROM "public"."CashSession" WHERE "id" = NEW."sessionId" AND "status" = 'OPEN' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash session % is not open', NEW."sessionId" USING ERRCODE = '55000', CONSTRAINT = 'cash_movement_guard';
  END IF;
  IF NEW."type" = 'SALE' THEN
    PERFORM 1 FROM "public"."Payment" p JOIN "public"."Order" o ON o."id" = p."orderId"
      WHERE p."id" = NEW."paymentId" AND p."orderId" = NEW."orderId" AND p."method" = 'CASH' AND p."status" = 'CONFIRMED'
        AND p."amount" = NEW."amount" AND o."cashSessionId" = NEW."sessionId" AND o."status" = 'PENDING';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'sale cash movement does not match a cash payment of this session' USING ERRCODE = '55000', CONSTRAINT = 'cash_movement_guard';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;`,
          },
        ],
        postcheck: [{ description: 'cash_movement_guard validates sales', sql: `SELECT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'cash_movement_guard' AND prosrc LIKE '%paymentId%') AS "result"` }],
      }),
      // PDV sales (Order.cashSessionId set): created only in an OPEN session, IN
      // CONSTRUCTION (status PENDING, completedAt = the server's transaction time)
      // and sealed once (PENDING → COMPLETED), never back. pdv_sale_integrity
      // refuses the COMMIT of a PDV sale that is not COMPLETED, so a PENDING sale
      // exists only inside its own finalization transaction: that state, not a
      // clock, is what lets the child guards accept its rows. History immutable
      // (only status, paymentStatus, deliveryStatus, canceledAt, notes and
      // updatedAt may change, for future cancellations); never deleted. Orders of
      // other channels are not affected.
      rawSql({
        id: 'trigger.Order.pdvSaleGuard',
        label: 'Trigger: PDV sales only in an open cash session, built then sealed once; immutable history',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'create function and trigger order_pdv_sale_guard',
            sql: `CREATE FUNCTION "public"."order_pdv_sale_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."cashSessionId" IS NOT NULL THEN
      RAISE EXCEPTION 'PDV sales are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'order_pdv_sale_guard';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."cashSessionId" IS NOT NULL THEN
      PERFORM 1 FROM "public"."CashSession" WHERE "id" = NEW."cashSessionId" AND "status" = 'OPEN' FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'cash session % is not open', NEW."cashSessionId" USING ERRCODE = '55000', CONSTRAINT = 'order_pdv_sale_guard';
      END IF;
      IF NEW."status" <> 'PENDING' THEN
        RAISE EXCEPTION 'a PDV sale is created in construction (PENDING) and sealed by its finalization' USING ERRCODE = '55000', CONSTRAINT = 'order_pdv_sale_guard';
      END IF;
      -- Server timestamp, never a client one (now() rounded like the column). Not an identity check.
      IF NEW."completedAt" IS DISTINCT FROM now()::timestamptz(3) THEN
        RAISE EXCEPTION 'completedAt of a PDV sale is the server transaction time' USING ERRCODE = '55000', CONSTRAINT = 'order_pdv_sale_guard';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."cashSessionId" IS NOT NULL OR NEW."cashSessionId" IS NOT NULL THEN
    IF (NEW."id", NEW."idempotencyKey", NEW."requestHash", NEW."channel", NEW."cashSessionId", NEW."customerId", NEW."customerName", NEW."customerPhone",
        NEW."sellerId", NEW."cashierId", NEW."acceptedById", NEW."acceptedAt", NEW."subtotal", NEW."discountTotal", NEW."total",
        NEW."discountType", NEW."discountValue", NEW."discountReason", NEW."completedAt", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."id", OLD."idempotencyKey", OLD."requestHash", OLD."channel", OLD."cashSessionId", OLD."customerId", OLD."customerName", OLD."customerPhone",
        OLD."sellerId", OLD."cashierId", OLD."acceptedById", OLD."acceptedAt", OLD."subtotal", OLD."discountTotal", OLD."total",
        OLD."discountType", OLD."discountValue", OLD."discountReason", OLD."completedAt", OLD."createdAt") THEN
      RAISE EXCEPTION 'PDV sale % is immutable', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'order_pdv_sale_guard';
    END IF;
    IF (OLD."status" = 'PENDING' AND NEW."status" NOT IN ('PENDING', 'COMPLETED')) OR (OLD."status" <> 'PENDING' AND NEW."status" = 'PENDING') THEN
      RAISE EXCEPTION 'PDV sale % goes from construction to completed once, never back', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'order_pdv_sale_guard';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "order_pdv_sale_guard" BEFORE INSERT OR UPDATE OR DELETE ON "public"."Order" FOR EACH ROW EXECUTE FUNCTION "public"."order_pdv_sale_guard"();`,
          },
        ],
        postcheck: [{ description: 'trigger order_pdv_sale_guard exists', sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'order_pdv_sale_guard' AND NOT tgisinternal) AS "result"` }],
      }),
      // Lines and sold variants of a PDV sale: inserted only while the sale is in
      // construction (status PENDING, i.e. inside its own finalization), never
      // updated or deleted. An INSERT whose order is not visible (another
      // transaction still creating it) is refused, so no row can slip in while
      // the sale is being sealed elsewhere.
      rawSql({
        id: 'trigger.OrderItem.pdvSaleGuard',
        label: 'Trigger: items of PDV sales are written only by their finalization and never changed',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'create function pos_sale_items_guard and triggers on OrderItem and OrderItemVariant',
            sql: `CREATE FUNCTION "public"."pos_sale_items_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  sale boolean;
  building boolean;
BEGIN
  IF TG_TABLE_NAME = 'OrderItem' THEN
    SELECT o."cashSessionId" IS NOT NULL, o."status" = 'PENDING' INTO sale, building FROM "public"."Order" o
      WHERE o."id" = CASE WHEN TG_OP = 'INSERT' THEN NEW."orderId" ELSE OLD."orderId" END;
  ELSE
    SELECT o."cashSessionId" IS NOT NULL, o."status" = 'PENDING' INTO sale, building FROM "public"."OrderItem" i JOIN "public"."Order" o ON o."id" = i."orderId"
      WHERE i."id" = CASE WHEN TG_OP = 'INSERT' THEN NEW."orderItemId" ELSE OLD."orderItemId" END;
  END IF;
  IF TG_OP = 'INSERT' AND NOT FOUND THEN
    RAISE EXCEPTION 'the order of this item is not visible to this transaction' USING ERRCODE = '23503', CONSTRAINT = 'pos_sale_items_guard';
  END IF;
  IF coalesce(sale, false) AND (TG_OP <> 'INSERT' OR NOT coalesce(building, false)) THEN
    RAISE EXCEPTION 'items of PDV sales are immutable' USING ERRCODE = '55000', CONSTRAINT = 'pos_sale_items_guard';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$fn$;
CREATE TRIGGER "pos_sale_items_guard" BEFORE INSERT OR UPDATE OR DELETE ON "public"."OrderItem" FOR EACH ROW EXECUTE FUNCTION "public"."pos_sale_items_guard"();
CREATE TRIGGER "pos_sale_item_variants_guard" BEFORE INSERT OR UPDATE OR DELETE ON "public"."OrderItemVariant" FOR EACH ROW EXECUTE FUNCTION "public"."pos_sale_items_guard"();`,
          },
        ],
        postcheck: [
          {
            description: 'triggers pos_sale_items_guard exist',
            sql: `SELECT (SELECT count(*) FROM pg_trigger WHERE tgname IN ('pos_sale_items_guard', 'pos_sale_item_variants_guard') AND NOT tgisinternal) = 2 AS "result"`,
          },
        ],
      }),
      // Payments of PDV sales: inserted only while the sale is in construction
      // (status PENDING, inside its own finalization; an order not visible is
      // refused); values never change and rows are never deleted; only
      // status/updatedAt may change (future refunds as compensating records).
      rawSql({
        id: 'trigger.Payment.pdvSaleGuard',
        label: 'Trigger: payments of PDV sales are written only by their finalization; immutable (status only)',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'create function and trigger payment_pdv_sale_guard',
            sql: `CREATE FUNCTION "public"."payment_pdv_sale_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  sale boolean;
  building boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT o."cashSessionId" IS NOT NULL, o."status" = 'PENDING' INTO sale, building FROM "public"."Order" o WHERE o."id" = NEW."orderId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the order of this payment is not visible to this transaction' USING ERRCODE = '23503', CONSTRAINT = 'payment_pdv_sale_guard';
    END IF;
    IF coalesce(sale, false) AND NOT coalesce(building, false) THEN
      RAISE EXCEPTION 'payments cannot be added to a completed PDV sale' USING ERRCODE = '55000', CONSTRAINT = 'payment_pdv_sale_guard';
    END IF;
    RETURN NEW;
  END IF;
  SELECT o."cashSessionId" IS NOT NULL INTO sale FROM "public"."Order" o WHERE o."id" = OLD."orderId";
  IF coalesce(sale, false) AND (TG_OP = 'DELETE' OR
     (NEW."id", NEW."idempotencyKey", NEW."method", NEW."amount", NEW."receivedAmount", NEW."changeAmount", NEW."installments",
      NEW."externalId", NEW."paidAt", NEW."orderId", NEW."receivedById", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."idempotencyKey", OLD."method", OLD."amount", OLD."receivedAmount", OLD."changeAmount", OLD."installments",
      OLD."externalId", OLD."paidAt", OLD."orderId", OLD."receivedById", OLD."createdAt")) THEN
    RAISE EXCEPTION 'payments of PDV sales are immutable' USING ERRCODE = '55000', CONSTRAINT = 'payment_pdv_sale_guard';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$fn$;
CREATE TRIGGER "payment_pdv_sale_guard" BEFORE INSERT OR UPDATE OR DELETE ON "public"."Payment" FOR EACH ROW EXECUTE FUNCTION "public"."payment_pdv_sale_guard"();`,
          },
        ],
        postcheck: [{ description: 'trigger payment_pdv_sale_guard exists', sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'payment_pdv_sale_guard' AND NOT tgisinternal) AS "result"` }],
      }),
      // Financial integrity of a PDV sale, on the FINAL state of its transaction:
      // a constraint trigger DEFERRABLE INITIALLY DEFERRED, queued once per sale
      // (AFTER INSERT on Order, only rows with cashSessionId) and run at COMMIT —
      // or earlier with SET CONSTRAINTS ... IMMEDIATE, as the finalization does
      // (an event already run is not run again). It reads the sale as stored
      // (never NEW's copy) with one aggregate per table, all on indexed foreign
      // keys. Any inconsistency raises 23514 and the whole transaction is undone.
      rawSql({
        id: 'trigger.Order.pdvSaleIntegrity',
        label: 'Deferred constraint trigger: a PDV sale commits only sealed and with consistent items, stock exits, payments and drawer receipt',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'create function and deferred constraint trigger pdv_sale_integrity',
            sql: `CREATE FUNCTION "public"."pdv_sale_integrity"() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  o record;
  i record;
  p record;
  m record;
  stock_mismatch integer;
  problem text;
BEGIN
  SELECT "id", "status", "cashSessionId", "subtotal", "discountTotal", "total" INTO o FROM "public"."Order" WHERE "id" = NEW."id";
  -- Lines: positive quantities, total = unit price × quantity, allocations add up to the line,
  -- SIMPLE = exactly one variant of the same quantity, KIT = component quantities multiple of the line's.
  SELECT count(*) AS lines, coalesce(sum(x."totalPrice"), 0) AS amount,
         count(*) FILTER (WHERE x."totalPrice" <> x."unitPrice" * x."quantity" OR x.vn = 0 OR x.alloc IS DISTINCT FROM x."totalPrice" OR x.badq > 0
                           OR (x."type" = 'SIMPLE' AND (x.vn <> 1 OR x.vq <> x."quantity"))) AS bad
    INTO i
    FROM (SELECT it."id", it."type", it."quantity", it."unitPrice", it."totalPrice", count(v."id") AS vn, sum(v."allocatedTotal") AS alloc,
                 sum(v."quantity") AS vq, count(v."id") FILTER (WHERE v."quantity" % it."quantity" <> 0) AS badq
            FROM "public"."OrderItem" it LEFT JOIN "public"."OrderItemVariant" v ON v."orderItemId" = it."id"
           WHERE it."orderId" = o."id" GROUP BY it."id") x;
  -- Stock: the SALE movements of the order are exactly the sold variants (per variant, consolidated).
  SELECT count(*) INTO stock_mismatch
    FROM (SELECT v."variantId", sum(v."quantity") AS q FROM "public"."OrderItem" it JOIN "public"."OrderItemVariant" v ON v."orderItemId" = it."id"
           WHERE it."orderId" = o."id" GROUP BY v."variantId") a
    FULL JOIN (SELECT s."variantId", -sum(s."quantity") AS q FROM "public"."StockMovement" s
                WHERE s."orderId" = o."id" AND s."type" = 'SALE' GROUP BY s."variantId") b ON b."variantId" = a."variantId"
   WHERE a.q IS DISTINCT FROM b.q;
  -- Payments: one per method, confirmed, positive; cash received − change = applied; electronic: no change, nothing received.
  SELECT count(*) AS n, count(DISTINCT "method") AS methods, coalesce(sum("amount"), 0) AS applied,
         count(*) FILTER (WHERE "method" = 'CASH') AS cash_n, coalesce(sum("amount") FILTER (WHERE "method" = 'CASH'), 0) AS cash_amount,
         count(*) FILTER (WHERE "status" <> 'CONFIRMED' OR "amount" <= 0 OR "paidAt" IS NULL
                           OR ("method" = 'CASH' AND ("receivedAmount" IS NULL OR "receivedAmount" - "changeAmount" <> "amount" OR "installments" <> 1))
                           OR ("method" <> 'CASH' AND ("changeAmount" <> 0 OR "receivedAmount" IS NOT NULL))
                           OR "installments" NOT BETWEEN 1 AND 12 OR ("method" <> 'CREDIT' AND "installments" <> 1)
                           OR "amount" * 100 < "installments") AS bad
    INTO p FROM "public"."Payment" WHERE "orderId" = o."id";
  -- Drawer: only SALE receipts of this order's CASH payment, same session, same (net) amount.
  SELECT count(*) AS n, coalesce(sum(cm."amount"), 0) AS amount,
         count(*) FILTER (WHERE cm."type" <> 'SALE' OR cm."sessionId" <> o."cashSessionId" OR pp."id" IS NULL OR pp."orderId" <> o."id"
                           OR pp."method" <> 'CASH' OR cm."amount" <> pp."amount") AS bad
    INTO m FROM "public"."CashMovement" cm LEFT JOIN "public"."Payment" pp ON pp."id" = cm."paymentId" WHERE cm."orderId" = o."id";

  problem := CASE
    WHEN o."id" IS NULL THEN 'sale not found'
    WHEN o."status" <> 'COMPLETED' THEN 'sale was not sealed (status ' || o."status" || ')'
    WHEN o."total" <> o."subtotal" - o."discountTotal" THEN 'total <> subtotal - discount'
    WHEN i.lines = 0 THEN 'sale without items'
    WHEN i.bad > 0 THEN 'item quantities, prices or allocations are inconsistent'
    WHEN i.amount <> o."subtotal" THEN 'items do not add up to the subtotal'
    WHEN stock_mismatch > 0 THEN 'stock exits do not match the sold variants'
    WHEN o."total" = 0 AND (p.n > 0 OR m.n > 0) THEN 'a fully discounted sale has no payment and no drawer entry'
    WHEN o."total" > 0 AND p.n = 0 THEN 'sale without payment'
    WHEN p.methods <> p.n THEN 'more than one payment of the same method'
    WHEN p.bad > 0 THEN 'invalid payment (status, change, received amount or installments)'
    WHEN p.applied <> o."total" THEN 'payments do not add up to the total'
    WHEN m.bad > 0 THEN 'drawer entry not matching a cash payment of this sale and session'
    WHEN m.n <> p.cash_n OR m.amount <> p.cash_amount THEN 'drawer entries do not match the net cash paid'
  END;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'PDV sale %: %', NEW."id", problem USING ERRCODE = '23514', CONSTRAINT = 'pdv_sale_integrity';
  END IF;
  RETURN NULL;
END
$fn$;
CREATE CONSTRAINT TRIGGER "pdv_sale_integrity" AFTER INSERT ON "public"."Order" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."cashSessionId" IS NOT NULL) EXECUTE FUNCTION "public"."pdv_sale_integrity"();`,
          },
        ],
        postcheck: [
          {
            description: 'pdv_sale_integrity is a deferrable, initially deferred constraint trigger',
            sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'pdv_sale_integrity' AND NOT tgisinternal AND tgconstraint <> 0 AND tgdeferrable AND tginitdeferred) AS "result"`,
          },
        ],
      }),
      // Discount authorizations: never deleted; immutable except ONE consumption
      // (usedAt/usedFor/orderId|heldSaleId), only while still valid (database clock).
      rawSql({
        id: 'trigger.PosDiscountAuthorization.guard',
        label: 'Trigger: discount authorizations are single-use, time-limited and immutable',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'create function and trigger pos_discount_authorization_guard',
            sql: `CREATE FUNCTION "public"."pos_discount_authorization_guard"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'discount authorizations are never deleted' USING ERRCODE = '55000', CONSTRAINT = 'pos_discount_authorization_guard';
  END IF;
  IF OLD."usedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'discount authorization % was already used', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'pos_discount_authorization_guard';
  END IF;
  IF NEW."usedAt" IS NULL OR clock_timestamp() > OLD."expiresAt" THEN
    RAISE EXCEPTION 'discount authorization % expired or not consumed', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'pos_discount_authorization_guard';
  END IF;
  IF (NEW."id", NEW."tokenHash", NEW."operatorId", NEW."authorizerId", NEW."authorizerRole", NEW."sellerId", NEW."cashSessionId", NEW."approvalHash",
      NEW."subtotal", NEW."discountType", NEW."discountValue", NEW."discountAmount", NEW."discountReason", NEW."expiresAt", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tokenHash", OLD."operatorId", OLD."authorizerId", OLD."authorizerRole", OLD."sellerId", OLD."cashSessionId", OLD."approvalHash",
      OLD."subtotal", OLD."discountType", OLD."discountValue", OLD."discountAmount", OLD."discountReason", OLD."expiresAt", OLD."createdAt") THEN
    RAISE EXCEPTION 'discount authorization % is immutable', OLD."id" USING ERRCODE = '55000', CONSTRAINT = 'pos_discount_authorization_guard';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "pos_discount_authorization_guard" BEFORE UPDATE OR DELETE ON "public"."PosDiscountAuthorization" FOR EACH ROW EXECUTE FUNCTION "public"."pos_discount_authorization_guard"();`,
          },
        ],
        postcheck: [
          {
            description: 'trigger pos_discount_authorization_guard exists',
            sql: `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'pos_discount_authorization_guard' AND NOT tgisinternal) AS "result"`,
          },
        ],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
