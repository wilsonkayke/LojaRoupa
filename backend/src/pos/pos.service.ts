import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { ProductsRepository } from '../catalog/products/products.repository.js';
import { stockStatus } from '../catalog/products/products.serializer.js';
import { CatalogDb } from '../catalog/shared/catalog-db.js';
import type { CartQuoteDto, PosProductsQuery } from './pos.dto.js';
import { PosCartService } from './pos-cart.service.js';
import { centsToMoney, effectiveUnitCents } from './pos-pricing.js';
import { PosRepository } from './pos.repository.js';

const effective = (sale: string, promo: string | null) => centsToMoney(effectiveUnitCents(sale, promo));

export type LookupResult =
  | { status: 'match'; productId: number; variantId: number; name: string; sku: string; barcode: string | null; color: string; size: string; availableStock: number }
  | { status: 'not_found' | 'ambiguous' | 'inactive'; message: string };

/**
 * Catalog reads for the PDV. Only ACTIVE products are sellable; visibility
 * on the online store does not matter (active + hidden = in-store only, and
 * is sold normally here). Responses are built field by field and never
 * include cost prices, margins or physical/reserved balances — the same
 * payload for every role.
 */
@Injectable()
export class PosService {
  constructor(
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(ProductsRepository) private readonly products: ProductsRepository,
    @Inject(PosRepository) private readonly repo: PosRepository,
    @Inject(PosCartService) private readonly cart: PosCartService,
  ) {}

  async search(q: PosProductsQuery) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 24;
    const result = await this.db.run((tx) =>
      this.products.list(tx, {
        search: q.search ? q.search : null,
        categoryId: q.categoryId ?? null,
        status: 'active',
        availability: null,
        visibility: null,
        type: null,
        sort: 'name',
        order: 'asc',
        page,
        pageSize,
      }),
    );
    return {
      items: result.items.map((r) => ({
        id: r.id,
        type: r.type,
        name: r.name,
        salePrice: r.salePrice,
        promotionalPrice: r.promotionalPrice,
        price: effective(r.salePrice, r.promotionalPrice),
        availableStock: Math.max(0, r.availableStock),
        stockStatus: stockStatus(r.availableStock, r.low),
        imageUrl: r.mainImageUrl,
        variantCount: r.variantCount,
        categories: r.categories.map((c) => ({ id: c.id, name: c.name })),
      })),
      page,
      pageSize,
      total: result.total,
      totalPages: Math.max(1, Math.ceil(result.total / pageSize)),
    };
  }

  /** Picker data: active variants (color/size) with availability; for kits, each component's variants. */
  async product(id: number) {
    const doc = await this.db.run((tx) => this.repo.detail(tx, id));
    if (!doc || !doc.active) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: 'Produto não encontrado ou inativo.' });
    const variant = (v: { id: number; sku: string; color: string; size: string; available: number }) => ({
      id: v.id,
      sku: v.sku,
      color: v.color,
      size: v.size,
      availableStock: Math.max(0, v.available),
    });
    return {
      id: doc.id,
      type: doc.type,
      name: doc.name,
      salePrice: doc.salePrice,
      promotionalPrice: doc.promotionalPrice,
      price: effective(doc.salePrice, doc.promotionalPrice),
      images: doc.images.map((i) => ({ url: i.url, altText: i.altText, color: i.color, isMain: i.isMain })),
      variants: doc.type === 'SIMPLE' ? doc.variants.map((v) => ({ ...variant(v), barcode: v.barcode })) : [],
      components:
        doc.type === 'KIT'
          ? doc.components.map((c) => ({
              kitComponentId: c.kitComponentId,
              productId: c.productId,
              name: c.name,
              quantity: c.quantity,
              active: c.active,
              variants: c.active ? c.variants.map(variant) : [],
            }))
          : [],
    };
  }

  /**
   * Barcode scanner / typed code: an exact, unambiguous SKU or barcode match
   * of an active variant of an active product. Anything else is reported,
   * never guessed.
   */
  async lookup(rawCode: string): Promise<LookupResult> {
    const code = rawCode.trim().toUpperCase();
    const rows = await this.db.run((tx) => this.repo.lookup(tx, code));
    if (!rows.length) return { status: 'not_found', message: `Nenhum produto com o código "${code}".` };
    if (rows.length > 1) return { status: 'ambiguous', message: `O código "${code}" corresponde a mais de uma variação. Selecione o produto na lista.` };
    const r = rows[0]!;
    if (!r.productActive || !r.variantActive || r.type !== 'SIMPLE') {
      return { status: 'inactive', message: `"${r.name}" (${r.sku}) está inativo e não pode ser vendido.` };
    }
    return {
      status: 'match',
      productId: r.productId,
      variantId: r.variantId,
      name: r.name,
      sku: r.sku,
      barcode: r.barcode,
      color: r.color,
      size: r.size,
      availableStock: Math.max(0, r.available),
    };
  }

  sellers() {
    return this.db.run((tx) => this.repo.sellers(tx));
  }

  quote(dto: CartQuoteDto, user: AuthenticatedUser) {
    return this.db.run((tx) => this.cart.quote(tx, { items: dto.items, discount: dto.discount ?? null }, user));
  }
}
