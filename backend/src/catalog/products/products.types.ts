/** Raw documents as built by the SQL queries (money as decimal strings). */
export interface ProductDoc {
  id: number;
  type: 'SIMPLE' | 'KIT';
  name: string;
  description: string | null;
  style: string | null;
  sleeveType: string | null;
  fabric: string | null;
  salePrice: string;
  promotionalPrice: string | null;
  active: boolean;
  visibleOnSite: boolean;
  createdAt: string;
  updatedAt: string;
  categories: { id: number; name: string; active: boolean }[];
  images: { id: number; url: string; altText: string | null; color: string | null; position: number; isMain: boolean }[];
  variants: {
    id: number;
    sku: string;
    barcode: string | null;
    color: string;
    size: string;
    costPrice: string;
    physicalStock: number;
    reservedStock: number;
    minimumStock: number;
    active: boolean;
    hasHistory: boolean;
  }[];
  kitComponents: { componentProductId: number; name: string; quantity: number; active: boolean; salePrice: string; availableStock: number }[];
}

export interface ProductListRow {
  id: number;
  type: 'SIMPLE' | 'KIT';
  name: string;
  salePrice: string;
  promotionalPrice: string | null;
  active: boolean;
  visibleOnSite: boolean;
  availableStock: number;
  low: boolean;
  variantCount: number;
  mainImageUrl: string | null;
  categories: { id: number; name: string }[];
  createdAt: string;
  updatedAt: string;
}

export type StockStatus = 'in_stock' | 'low_stock' | 'out_of_stock';
