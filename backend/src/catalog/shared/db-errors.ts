import { BadRequestException, ConflictException } from '@nestjs/common';

export interface PgFailure {
  sqlState: string;
  /** Constraint name without the hash suffix Prisma 8 appends (e.g. "_9658d66d"). */
  constraint: string;
}

/** Extracts SQLSTATE and base constraint name from a Prisma 8 SqlQueryError. */
export function pgFailure(e: unknown): PgFailure | undefined {
  const err = e as { sqlState?: string; constraint?: string; cause?: { code?: string; constraint?: string } } | null;
  const sqlState = err?.sqlState ?? err?.cause?.code;
  if (!sqlState) return undefined;
  const constraint = (err?.constraint ?? err?.cause?.constraint ?? '').replace(/_[0-9a-f]{8}$/, '');
  return { sqlState, constraint };
}

const UNIQUE_MESSAGES: Record<string, { code: string; message: string }> = {
  ProductVariant_sku_key: { code: 'SKU_TAKEN', message: 'SKU já cadastrado em outra variação.' },
  ProductVariant_barcode_key: { code: 'BARCODE_TAKEN', message: 'Código de barras já cadastrado em outra variação.' },
  ProductVariant_productId_color_size_key: {
    code: 'VARIANT_COMBINATION_TAKEN',
    message: 'Esta combinação de cor e tamanho já existe no produto.',
  },
  Category_name_key: { code: 'CATEGORY_NAME_TAKEN', message: 'Já existe uma categoria com este nome.' },
  stock_reservation_single_active: {
    code: 'RESERVATION_ALREADY_ACTIVE',
    message: 'Este pedido já possui uma reserva ativa para a variação.',
  },
  stock_movement_single_initial: {
    code: 'INITIAL_STOCK_ALREADY_REGISTERED',
    message: 'O estoque inicial desta variação já foi registrado. Use o módulo de estoque para novas entradas.',
  },
};

/**
 * Translates integrity violations into HTTP errors with stable codes. The
 * database is the final authority (concurrent requests included): services
 * pre-validate for friendly messages, but never rely only on prior checks.
 */
export function rethrowCatalogDbError(e: unknown): never {
  const f = pgFailure(e);
  if (f?.sqlState === '23505' && UNIQUE_MESSAGES[f.constraint]) throw new ConflictException(UNIQUE_MESSAGES[f.constraint]);
  if (f?.sqlState === '23514') {
    if (f.constraint === 'product_promo_price_valid') {
      throw new BadRequestException({ code: 'INVALID_PROMOTIONAL_PRICE', message: 'O preço promocional deve ser maior que zero e menor que o preço de venda.' });
    }
    throw new BadRequestException({ code: 'INTEGRITY_CHECK', message: 'Os dados informados violam uma regra de integridade.' });
  }
  throw e;
}
