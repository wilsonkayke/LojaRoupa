import type { ProductDoc, ProductListRow, StockStatus } from './products.types.js';

/**
 * Builds API responses field by field (allow-list). Cost prices are added only
 * when the caller may see them, so they can never leak to SELLER through a
 * nested object. SELLER also sees only active variants and components.
 */
export interface ViewOptions {
  includeCosts: boolean;
  includeInactive: boolean;
}

export function stockStatus(available: number, low: boolean): StockStatus {
  if (available <= 0) return 'out_of_stock';
  return low ? 'low_stock' : 'in_stock';
}

export function serializeProduct(doc: ProductDoc, opt: ViewOptions) {
  const variants = doc.variants
    .filter((v) => opt.includeInactive || v.active)
    .map((v) => {
      const availableStock = v.physicalStock - v.reservedStock;
      const base = {
        id: v.id,
        sku: v.sku,
        barcode: v.barcode,
        color: v.color,
        size: v.size,
        availableStock,
        minimumStock: v.minimumStock,
        lowStock: v.active && availableStock <= v.minimumStock,
        active: v.active,
      };
      return opt.includeCosts
        ? { ...base, costPrice: v.costPrice, physicalStock: v.physicalStock, reservedStock: v.reservedStock, hasHistory: v.hasHistory }
        : base;
    });
  const kitComponents = doc.kitComponents
    .filter((c) => opt.includeInactive || c.active)
    .map((c) => ({
      componentProductId: c.componentProductId,
      name: c.name,
      quantity: c.quantity,
      active: c.active,
      salePrice: c.salePrice,
      availableStock: c.availableStock,
    }));

  const activeVariants = doc.variants.filter((v) => v.active);
  let available: number;
  let low: boolean;
  if (doc.type === 'KIT') {
    const counts = doc.kitComponents.map((c) => (c.active ? Math.floor(Math.max(c.availableStock, 0) / c.quantity) : 0));
    available = counts.length ? Math.min(...counts) : 0;
    low = false;
  } else {
    available = activeVariants.reduce((n, v) => n + v.physicalStock - v.reservedStock, 0);
    low = activeVariants.some((v) => v.physicalStock - v.reservedStock <= v.minimumStock);
  }

  return {
    id: doc.id,
    type: doc.type,
    name: doc.name,
    description: doc.description,
    style: doc.style,
    sleeveType: doc.sleeveType,
    fabric: doc.fabric,
    salePrice: doc.salePrice,
    promotionalPrice: doc.promotionalPrice,
    active: doc.active,
    visibleOnSite: doc.visibleOnSite,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    categories: doc.categories.map((c) => ({ id: c.id, name: c.name, active: c.active })),
    images: doc.images.map((i) => ({ id: i.id, url: i.url, altText: i.altText, color: i.color, position: i.position, isMain: i.isMain })),
    variants,
    kitComponents,
    availableStock: available,
    stockStatus: stockStatus(available, low),
  };
}

export function serializeListItem(r: ProductListRow) {
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    salePrice: r.salePrice,
    promotionalPrice: r.promotionalPrice,
    active: r.active,
    visibleOnSite: r.visibleOnSite,
    availableStock: r.availableStock,
    stockStatus: stockStatus(r.availableStock, r.low),
    variantCount: r.variantCount,
    mainImageUrl: r.mainImageUrl,
    categories: r.categories.map((c) => ({ id: c.id, name: c.name })),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
