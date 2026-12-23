#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/a54e59562ca3416c76cdebc83578d9b87111be3f54adaf5d94d888653a4973fb/contract';
import endContract from '../../snapshots/a54e59562ca3416c76cdebc83578d9b87111be3f54adaf5d94d888653a4973fb/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/d54e673f8bb63980fccf403bae3da8cb51d322857c635309155e85efc6e3c1c7/contract';
import startContract from '../../snapshots/d54e673f8bb63980fccf403bae3da8cb51d322857c635309155e85efc6e3c1c7/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, lit, sql } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropConstraint({
        schema: 'public',
        table: 'ProductImage',
        constraint: 'ProductImage_productId_position_key',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'Product',
        constraint: 'product_promo_price_kit_only_9658d66d',
      }),
      this.dropIndex({
        schema: 'public',
        table: 'ProductImage',
        index: 'product_image_single_main_2d4fdb89',
      }),
      this.addColumn({
        schema: 'public',
        table: 'KitComponent',
        column: col('removedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'Product',
        column: col('visibleOnSite', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'ProductCategory',
        column: col('removedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'ProductImage',
        column: col('color', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'ProductImage',
        column: col('removedAt', 'timestamptz(3)', {
          codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'ProductVariant',
        column: col('barcode', 'text', { codecRef: { codecId: 'pg/text@1' } }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'ProductVariant',
        column: col('minimumStock', 'int4', {
          notNull: true,
          default: lit(2),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Product',
        constraint: 'product_name_not_blank_7a98821b',
        expression: sql`btrim("name") <> ''`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'Product',
        constraint: 'product_promo_price_valid_a9590e37',
        expression: sql`"promotionalPrice" IS NULL OR ("promotionalPrice" > 0 AND "promotionalPrice" < "salePrice")`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'ProductImage',
        constraint: 'product_image_color_normalized_baf4ca63',
        expression: sql`"color" IS NULL OR ("color" = btrim("color") AND "color" <> '')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'ProductImage',
        constraint: 'product_image_removed_not_main_b21a9be0',
        expression: sql`"removedAt" IS NULL OR "isMain" = false`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'ProductVariant',
        constraint: 'variant_barcode_format_628005a7',
        expression: sql`"barcode" IS NULL OR "barcode" ~ '^[0-9A-Z-]{1,64}$'`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'ProductVariant',
        constraint: 'variant_color_size_trimmed_6125cf12',
        expression: sql`"color" = btrim("color") AND "color" <> '' AND "size" = btrim("size") AND "size" <> ''`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'ProductVariant',
        constraint: 'variant_minimum_stock_non_negative_99e3bb6c',
        expression: sql`"minimumStock" >= 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'ProductVariant',
        constraint: 'variant_sku_no_whitespace_36bfb511',
        expression: sql`"sku" <> '' AND "sku" !~ '\\s'`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'ProductVariant',
        constraint: 'ProductVariant_barcode_key',
        columns: ['barcode'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Product',
        index: 'Product_active_visibleOnSite_idx_ff290b66',
        columns: ['active', 'visibleOnSite'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'ProductImage',
        index: 'product_image_active_position_276a9d23',
        columns: ['productId', 'position'],
        extras: { where: sql`("removedAt" IS NULL)`, unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'ProductImage',
        index: 'product_image_single_main_3bcf97ab',
        columns: ['productId'],
        extras: { where: sql`("isMain" = true AND "removedAt" IS NULL)`, unique: true },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
