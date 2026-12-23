#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/d54e673f8bb63980fccf403bae3da8cb51d322857c635309155e85efc6e3c1c7/contract';
import endContract from '../../snapshots/d54e673f8bb63980fccf403bae3da8cb51d322857c635309155e85efc6e3c1c7/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<never, End> {
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createSchema({ schema: 'public' }),
      this.createTable({
        schema: 'public',
        table: 'Category',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'Customer',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('email', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('phone', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'DeliveryZone',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('city', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('fee', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('neighborhood', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('state', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('delivery_zone_fee_non_negative_3ecb21bc', sql`"fee" >= 0`),
          checkExpression(
            'delivery_zone_location_not_blank_b2939891',
            sql`btrim("city") <> '' AND btrim("neighborhood") <> ''`,
          ),
          checkExpression('delivery_zone_state_uf_5ba3feed', sql`"state" ~ '^[A-Z]{2}$'`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'KitComponent',
        columns: [
          col('componentProductId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('kitProductId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('quantity', 'int4', {
            notNull: true,
            default: lit(1),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'kit_component_not_self_1fb02178',
            sql`"kitProductId" <> "componentProductId"`,
          ),
          checkExpression('kit_component_quantity_positive_fc510296', sql`"quantity" > 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Order',
        columns: [
          col('acceptedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('acceptedById', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('canceledAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('cashierId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('channel', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('customerId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('customerName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('customerPhone', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveredAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('deliveryCity', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryComplement', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryFee', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('deliveryFeeStatus', 'text', {
            notNull: true,
            default: lit('NOT_APPLICABLE'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('deliveryMethod', 'text', {
            notNull: true,
            default: lit('PICKUP'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('deliveryNeighborhood', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryNumber', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryReference', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryState', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryStatus', 'text', {
            notNull: true,
            default: lit('PENDING'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('deliveryStreet', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryZipCode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('deliveryZoneId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('discountTotal', 'numeric(12,2)', {
            notNull: true,
            default: lit('0.00'),
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('notes', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('paymentStatus', 'text', {
            notNull: true,
            default: lit('UNPAID'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('sellerId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('PENDING'),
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
            'Order_channel_check_db22dcb0',
            sql`"channel" IN ('SITE', 'WHATSAPP', 'PDV')`,
          ),
          checkExpression(
            'Order_deliveryFeeStatus_check_20b8e61b',
            sql`"deliveryFeeStatus" IN ('NOT_APPLICABLE', 'CALCULATED', 'FREE', 'PENDING_NEGOTIATION', 'NEGOTIATED')`,
          ),
          checkExpression(
            'Order_deliveryMethod_check_888ccd66',
            sql`"deliveryMethod" IN ('PICKUP', 'DELIVERY')`,
          ),
          checkExpression(
            'Order_deliveryStatus_check_ae5f76ae',
            sql`"deliveryStatus" IN ('PENDING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELED')`,
          ),
          checkExpression(
            'Order_paymentStatus_check_ad5a6e53',
            sql`"paymentStatus" IN ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'REFUNDED')`,
          ),
          checkExpression(
            'Order_status_check_35d2a102',
            sql`"status" IN ('PENDING', 'ACCEPTED', 'PREPARING', 'READY', 'COMPLETED', 'CANCELED', 'EXPIRED')`,
          ),
          checkExpression(
            'order_acceptance_pair_cdc17380',
            sql`("acceptedAt" IS NULL) = ("acceptedById" IS NULL)`,
          ),
          checkExpression(
            'order_delivery_consistency_07f82119',
            sql`("deliveryMethod" = 'PICKUP' AND "deliveryFeeStatus" = 'NOT_APPLICABLE' AND "deliveryFee" IS NULL) OR ("deliveryMethod" = 'DELIVERY' AND "deliveryFeeStatus" <> 'NOT_APPLICABLE' AND btrim(coalesce("deliveryStreet", '')) <> '' AND btrim(coalesce("deliveryNumber", '')) <> '' AND btrim(coalesce("deliveryNeighborhood", '')) <> '' AND btrim(coalesce("deliveryCity", '')) <> '' AND "deliveryState" IS NOT NULL)`,
          ),
          checkExpression(
            'order_delivery_fee_non_negative_0b3a677b',
            sql`"deliveryFee" IS NULL OR "deliveryFee" >= 0`,
          ),
          checkExpression(
            'order_delivery_fee_status_812aff9e',
            sql`("deliveryFeeStatus" IN ('NOT_APPLICABLE', 'PENDING_NEGOTIATION') AND "deliveryFee" IS NULL) OR ("deliveryFeeStatus" = 'FREE' AND "deliveryFee" IS NOT NULL AND "deliveryFee" = 0) OR ("deliveryFeeStatus" IN ('CALCULATED', 'NEGOTIATED') AND "deliveryFee" IS NOT NULL)`,
          ),
          checkExpression(
            'order_delivery_state_uf_b867d5dc',
            sql`"deliveryState" IS NULL OR "deliveryState" ~ '^[A-Z]{2}$'`,
          ),
          checkExpression(
            'order_remote_requires_buyer_contact_e9a3a826',
            sql`"channel" = 'PDV' OR ("customerName" IS NOT NULL AND btrim("customerName") <> '' AND "customerPhone" IS NOT NULL AND btrim("customerPhone") <> '')`,
          ),
          checkExpression(
            'order_totals_non_negative_0335b596',
            sql`"subtotal" >= 0 AND "discountTotal" >= 0 AND "total" >= 0`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'OrderItem',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('orderId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('productId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('productName', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('quantity', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('totalPrice', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('unitPrice', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('OrderItem_type_check_c8f071fd', sql`"type" IN ('SIMPLE', 'KIT')`),
          checkExpression(
            'order_item_prices_non_negative_56809b5f',
            sql`"unitPrice" >= 0 AND "totalPrice" >= 0`,
          ),
          checkExpression('order_item_quantity_positive_fc510296', sql`"quantity" > 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'OrderItemVariant',
        columns: [
          col('allocatedTotal', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('color', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('kitComponentId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('orderItemId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('productName', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('quantity', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('size', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sku', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('unitCost', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('variantId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'order_item_variant_allocated_non_negative_07586b49',
            sql`"allocatedTotal" >= 0`,
          ),
          checkExpression('order_item_variant_cost_non_negative_7df7007f', sql`"unitCost" >= 0`),
          checkExpression('order_item_variant_quantity_positive_fc510296', sql`"quantity" > 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Payment',
        columns: [
          col('amount', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('changeAmount', 'numeric(12,2)', {
            notNull: true,
            default: lit('0.00'),
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('externalId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('idempotencyKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('installments', 'int4', {
            notNull: true,
            default: lit(1),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('method', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('orderId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('paidAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('receivedAmount', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('receivedById', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('PENDING'),
            codecRef: { codecId: 'pg/text@1' },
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
            'Payment_method_check_73cfce42',
            sql`"method" IN ('PIX', 'CASH', 'CREDIT', 'DEBIT')`,
          ),
          checkExpression(
            'Payment_status_check_65aabe9a',
            sql`"status" IN ('PENDING', 'CONFIRMED', 'FAILED', 'REFUNDED', 'CANCELED')`,
          ),
          checkExpression('payment_amount_positive_ed0d10ac', sql`"amount" > 0`),
          checkExpression(
            'payment_cash_change_f6458f3a',
            sql`("method" = 'CASH' AND "receivedAmount" IS NOT NULL AND "receivedAmount" >= "amount" AND "changeAmount" = "receivedAmount" - "amount") OR ("method" <> 'CASH' AND "changeAmount" = 0)`,
          ),
          checkExpression('payment_change_non_negative_cfdb4402', sql`"changeAmount" >= 0`),
          checkExpression(
            'payment_installments_1b767de6',
            sql`"installments" >= 1 AND ("method" = 'CREDIT' OR "installments" = 1)`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'PrintJob',
        columns: [
          col('attempts', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('lastAttemptAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('lastError', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('maxAttempts', 'int4', {
            notNull: true,
            default: lit(3),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('orderId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('printedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('requestedById', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('QUEUED'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('type', 'text', {
            notNull: true,
            default: lit('ORIGINAL'),
            codecRef: { codecId: 'pg/text@1' },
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
            'PrintJob_status_check_78a0835e',
            sql`"status" IN ('QUEUED', 'PRINTING', 'PRINTED', 'FAILED', 'CANCELED')`,
          ),
          checkExpression('PrintJob_type_check_43031d16', sql`"type" IN ('ORIGINAL', 'REPRINT')`),
          checkExpression(
            'print_job_attempts_valid_c11f1b39',
            sql`"attempts" >= 0 AND "maxAttempts" >= 1`,
          ),
          checkExpression(
            'print_job_printed_at_0f989920',
            sql`"status" <> 'PRINTED' OR "printedAt" IS NOT NULL`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'Product',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('description', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('fabric', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('promotionalPrice', 'numeric(12,2)', {
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('salePrice', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('sleeveType', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('style', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('type', 'text', {
            notNull: true,
            default: lit('SIMPLE'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('Product_type_check_c8f071fd', sql`"type" IN ('SIMPLE', 'KIT')`),
          checkExpression(
            'product_promo_price_kit_only_9658d66d',
            sql`"promotionalPrice" IS NULL OR ("type" = 'KIT' AND "promotionalPrice" >= 0)`,
          ),
          checkExpression('product_sale_price_non_negative_175df1e8', sql`"salePrice" >= 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'ProductCategory',
        columns: [
          col('categoryId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('productId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [primaryKey(['productId', 'categoryId'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'ProductImage',
        columns: [
          col('altText', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('isMain', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('position', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('productId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('url', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('product_image_position_non_negative_f43e8efc', sql`"position" >= 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'ProductVariant',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('color', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('costPrice', 'numeric(12,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric@1', typeParams: { precision: 12, scale: 2 } },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('physicalStock', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('productId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('reservedStock', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('size', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sku', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('variant_cost_non_negative_76e3f7b1', sql`"costPrice" >= 0`),
          checkExpression('variant_physical_non_negative_3fc39a52', sql`"physicalStock" >= 0`),
          checkExpression(
            'variant_reserved_le_physical_9ff4c218',
            sql`"reservedStock" <= "physicalStock"`,
          ),
          checkExpression('variant_reserved_non_negative_628b31a7', sql`"reservedStock" >= 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'StockMovement',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('orderId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('physicalStockAfter', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('quantity', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('reason', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reservationId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('reservedStockAfter', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('type', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('variantId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'StockMovement_type_check_6ad85c71',
            sql`"type" IN ('PURCHASE', 'SALE', 'RETURN', 'ADJUSTMENT', 'LOSS', 'RESERVE', 'RELEASE')`,
          ),
          checkExpression(
            'stock_movement_balance_valid_db7d3470',
            sql`"physicalStockAfter" >= 0 AND "reservedStockAfter" >= 0 AND "reservedStockAfter" <= "physicalStockAfter"`,
          ),
          checkExpression('stock_movement_quantity_non_zero_846f9dc1', sql`"quantity" <> 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'StockReservation',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('expiresAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`(now() + '00:30:00'::interval)`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('orderId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('quantity', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('resolvedAt', 'timestamptz(3)', {
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('ACTIVE'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('variantId', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'StockReservation_status_check_e4d0c47e',
            sql`"status" IN ('ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED')`,
          ),
          checkExpression(
            'stock_reservation_expiry_after_creation_ba6ba4ee',
            sql`"expiresAt" > "createdAt"`,
          ),
          checkExpression('stock_reservation_quantity_positive_fc510296', sql`"quantity" > 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'User',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'SERIAL', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('login', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('passwordHash', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('role', 'text', {
            notNull: true,
            default: lit('SELLER'),
            codecRef: { codecId: 'pg/text@1' },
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
            'User_role_check_a60edfff',
            sql`"role" IN ('OWNER', 'MANAGER', 'SELLER')`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Category',
        constraint: 'Category_name_key',
        columns: ['name'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Customer',
        constraint: 'Customer_phone_key',
        columns: ['phone'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'DeliveryZone',
        constraint: 'DeliveryZone_state_city_neighborhood_key',
        columns: ['state', 'city', 'neighborhood'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'KitComponent',
        constraint: 'KitComponent_kitProductId_componentProductId_key',
        columns: ['kitProductId', 'componentProductId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Order',
        constraint: 'Order_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'Payment',
        constraint: 'Payment_idempotencyKey_key',
        columns: ['idempotencyKey'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'ProductImage',
        constraint: 'ProductImage_productId_position_key',
        columns: ['productId', 'position'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'ProductVariant',
        constraint: 'ProductVariant_sku_key',
        columns: ['sku'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'ProductVariant',
        constraint: 'ProductVariant_productId_color_size_key',
        columns: ['productId', 'color', 'size'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'User',
        constraint: 'User_login_key',
        columns: ['login'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Customer',
        index: 'Customer_name_idx_ce87e6ba',
        columns: ['name'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'KitComponent',
        index: 'KitComponent_componentProductId_idx_fae5b33f',
        columns: ['componentProductId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'KitComponent',
        index: 'KitComponent_kitProductId_idx_30024ed6',
        columns: ['kitProductId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_acceptedById_idx_718fa3c6',
        columns: ['acceptedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_cashierId_idx_f55c4cfd',
        columns: ['cashierId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_channel_createdAt_idx_b5828ecb',
        columns: ['channel', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_customerId_idx_b2a8a46c',
        columns: ['customerId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_customerPhone_idx_1a740fd5',
        columns: ['customerPhone'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_deliveryZoneId_idx_fa6533d8',
        columns: ['deliveryZoneId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_paymentStatus_idx_6874c030',
        columns: ['paymentStatus'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_sellerId_idx_d71255f2',
        columns: ['sellerId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Order',
        index: 'Order_status_createdAt_idx_58610442',
        columns: ['status', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OrderItem',
        index: 'OrderItem_orderId_idx_d284871b',
        columns: ['orderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OrderItem',
        index: 'OrderItem_productId_idx_5858600a',
        columns: ['productId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OrderItemVariant',
        index: 'OrderItemVariant_kitComponentId_idx_0b9213f5',
        columns: ['kitComponentId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OrderItemVariant',
        index: 'OrderItemVariant_orderItemId_idx_99e2d9f7',
        columns: ['orderItemId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'OrderItemVariant',
        index: 'OrderItemVariant_variantId_idx_e16bb45d',
        columns: ['variantId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Payment',
        index: 'Payment_method_createdAt_idx_57c495f2',
        columns: ['method', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Payment',
        index: 'Payment_orderId_idx_d284871b',
        columns: ['orderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Payment',
        index: 'Payment_receivedById_idx_78db0ce0',
        columns: ['receivedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PrintJob',
        index: 'PrintJob_orderId_idx_d284871b',
        columns: ['orderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PrintJob',
        index: 'PrintJob_requestedById_idx_f9a56c66',
        columns: ['requestedById'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PrintJob',
        index: 'PrintJob_status_createdAt_idx_58610442',
        columns: ['status', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'PrintJob',
        index: 'print_job_single_original_d9a3ac93',
        columns: ['orderId'],
        extras: { where: sql`("type" = 'ORIGINAL')`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'Product',
        index: 'Product_type_active_idx_f4386428',
        columns: ['type', 'active'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'ProductCategory',
        index: 'ProductCategory_categoryId_idx_15c304f2',
        columns: ['categoryId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'ProductCategory',
        index: 'ProductCategory_productId_idx_5858600a',
        columns: ['productId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'ProductImage',
        index: 'ProductImage_productId_idx_5858600a',
        columns: ['productId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'ProductImage',
        index: 'product_image_single_main_2d4fdb89',
        columns: ['productId'],
        extras: { where: sql`("isMain" = true)`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'ProductVariant',
        index: 'ProductVariant_productId_idx_5858600a',
        columns: ['productId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'StockMovement_orderId_idx_d284871b',
        columns: ['orderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'StockMovement_reservationId_idx_868923bb',
        columns: ['reservationId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'StockMovement_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'StockMovement_variantId_createdAt_idx_9c9bb9f7',
        columns: ['variantId', 'createdAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockMovement',
        index: 'StockMovement_variantId_idx_e16bb45d',
        columns: ['variantId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockReservation',
        index: 'StockReservation_orderId_idx_d284871b',
        columns: ['orderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockReservation',
        index: 'StockReservation_status_expiresAt_idx_c206f415',
        columns: ['status', 'expiresAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockReservation',
        index: 'StockReservation_variantId_idx_e16bb45d',
        columns: ['variantId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockReservation',
        index: 'StockReservation_variantId_status_idx_411d83f9',
        columns: ['variantId', 'status'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'StockReservation',
        index: 'stock_reservation_single_active_76da5e81',
        columns: ['orderId', 'variantId'],
        extras: { where: sql`("status" = 'ACTIVE')`, unique: true },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'KitComponent',
        foreignKey: {
          name: 'KitComponent_kitProductId_fkey',
          columns: ['kitProductId'],
          references: { schema: 'public', table: 'Product', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'KitComponent',
        foreignKey: {
          name: 'KitComponent_componentProductId_fkey',
          columns: ['componentProductId'],
          references: { schema: 'public', table: 'Product', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Order',
        foreignKey: {
          name: 'Order_customerId_fkey',
          columns: ['customerId'],
          references: { schema: 'public', table: 'Customer', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Order',
        foreignKey: {
          name: 'Order_sellerId_fkey',
          columns: ['sellerId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Order',
        foreignKey: {
          name: 'Order_cashierId_fkey',
          columns: ['cashierId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Order',
        foreignKey: {
          name: 'Order_acceptedById_fkey',
          columns: ['acceptedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Order',
        foreignKey: {
          name: 'Order_deliveryZoneId_fkey',
          columns: ['deliveryZoneId'],
          references: { schema: 'public', table: 'DeliveryZone', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'OrderItem',
        foreignKey: {
          name: 'OrderItem_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'Order', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'OrderItem',
        foreignKey: {
          name: 'OrderItem_productId_fkey',
          columns: ['productId'],
          references: { schema: 'public', table: 'Product', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'OrderItemVariant',
        foreignKey: {
          name: 'OrderItemVariant_orderItemId_fkey',
          columns: ['orderItemId'],
          references: { schema: 'public', table: 'OrderItem', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'OrderItemVariant',
        foreignKey: {
          name: 'OrderItemVariant_variantId_fkey',
          columns: ['variantId'],
          references: { schema: 'public', table: 'ProductVariant', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'OrderItemVariant',
        foreignKey: {
          name: 'OrderItemVariant_kitComponentId_fkey',
          columns: ['kitComponentId'],
          references: { schema: 'public', table: 'KitComponent', columns: ['id'] },
          onDelete: 'setNull',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Payment',
        foreignKey: {
          name: 'Payment_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'Order', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Payment',
        foreignKey: {
          name: 'Payment_receivedById_fkey',
          columns: ['receivedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PrintJob',
        foreignKey: {
          name: 'PrintJob_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'Order', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'PrintJob',
        foreignKey: {
          name: 'PrintJob_requestedById_fkey',
          columns: ['requestedById'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'ProductCategory',
        foreignKey: {
          name: 'ProductCategory_productId_fkey',
          columns: ['productId'],
          references: { schema: 'public', table: 'Product', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'ProductCategory',
        foreignKey: {
          name: 'ProductCategory_categoryId_fkey',
          columns: ['categoryId'],
          references: { schema: 'public', table: 'Category', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'ProductImage',
        foreignKey: {
          name: 'ProductImage_productId_fkey',
          columns: ['productId'],
          references: { schema: 'public', table: 'Product', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'ProductVariant',
        foreignKey: {
          name: 'ProductVariant_productId_fkey',
          columns: ['productId'],
          references: { schema: 'public', table: 'Product', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockMovement',
        foreignKey: {
          name: 'StockMovement_variantId_fkey',
          columns: ['variantId'],
          references: { schema: 'public', table: 'ProductVariant', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockMovement',
        foreignKey: {
          name: 'StockMovement_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockMovement',
        foreignKey: {
          name: 'StockMovement_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'Order', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockMovement',
        foreignKey: {
          name: 'StockMovement_reservationId_fkey',
          columns: ['reservationId'],
          references: { schema: 'public', table: 'StockReservation', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockReservation',
        foreignKey: {
          name: 'StockReservation_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'Order', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'StockReservation',
        foreignKey: {
          name: 'StockReservation_variantId_fkey',
          columns: ['variantId'],
          references: { schema: 'public', table: 'ProductVariant', columns: ['id'] },
          onDelete: 'restrict',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
