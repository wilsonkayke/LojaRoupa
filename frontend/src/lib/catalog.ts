import { apiFetch } from "./api";

export type ProductType = "SIMPLE" | "KIT";
export type StockStatus = "in_stock" | "low_stock" | "out_of_stock";

export interface Category {
  id: number;
  name: string;
  active: boolean;
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductListItem {
  id: number;
  type: ProductType;
  name: string;
  salePrice: string;
  promotionalPrice: string | null;
  active: boolean;
  visibleOnSite: boolean;
  availableStock: number;
  stockStatus: StockStatus;
  variantCount: number;
  mainImageUrl: string | null;
  categories: { id: number; name: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface ProductPage {
  items: ProductListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Cost and balance fields are present only for OWNER/MANAGER (the API omits them for SELLER). */
export interface ProductVariant {
  id: number;
  sku: string;
  barcode: string | null;
  color: string;
  size: string;
  availableStock: number;
  minimumStock: number;
  lowStock: boolean;
  active: boolean;
  costPrice?: string;
  physicalStock?: number;
  reservedStock?: number;
  hasHistory?: boolean;
}

export interface ProductImage {
  id: number;
  url: string;
  altText: string | null;
  color: string | null;
  position: number;
  isMain: boolean;
}

export interface KitComponent {
  componentProductId: number;
  name: string;
  quantity: number;
  active: boolean;
  salePrice: string;
  availableStock: number;
}

export interface Product {
  id: number;
  type: ProductType;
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
  images: ProductImage[];
  variants: ProductVariant[];
  kitComponents: KitComponent[];
  availableStock: number;
  stockStatus: StockStatus;
}

export interface ProductQuery {
  search?: string;
  categoryId?: number;
  status?: "active" | "inactive" | "all";
  availability?: StockStatus;
  visibility?: "site" | "store_only";
  type?: ProductType;
  sort?: "name" | "salePrice" | "createdAt" | "updatedAt" | "stock";
  order?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export interface VariantInput {
  color: string;
  size: string;
  sku?: string;
  barcode?: string | null;
  costPrice: string;
  minimumStock?: number;
  active?: boolean;
  initialStock?: number;
}

export interface ImageInput {
  id?: number;
  url: string;
  altText?: string | null;
  color?: string | null;
  isMain?: boolean;
}

export interface VariantChange {
  id: number;
  sku?: string;
  barcode?: string | null;
  costPrice?: string;
  minimumStock?: number;
  active?: boolean;
}

export interface ProductInput {
  name: string;
  description?: string | null;
  style?: string | null;
  sleeveType?: string | null;
  fabric?: string | null;
  salePrice: string;
  promotionalPrice?: string | null;
  active?: boolean;
  visibleOnSite?: boolean;
  categoryIds?: number[];
  images?: ImageInput[];
  kitComponents?: { componentProductId: number; quantity: number }[];
}

function query(q: object): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : "";
}

export const catalogApi = {
  listCategories: (q: { search?: string; status?: "active" | "inactive" | "all" } = {}) => apiFetch<Category[]>(`/categories${query(q)}`),
  createCategory: (name: string) => apiFetch<Category>("/categories", { method: "POST", body: { name } }),
  renameCategory: (id: number, name: string) => apiFetch<Category>(`/categories/${id}`, { method: "PATCH", body: { name } }),
  setCategoryActive: (id: number, active: boolean) => apiFetch<Category>(`/categories/${id}/status`, { method: "PATCH", body: { active } }),

  listProducts: (q: ProductQuery) => apiFetch<ProductPage>(`/products${query(q)}`),
  getProduct: (id: number) => apiFetch<Product>(`/products/${id}`),
  createProduct: (body: ProductInput & { type: ProductType; variants?: VariantInput[] }) => apiFetch<Product>("/products", { method: "POST", body }),
  /** One transaction on the server: product data, variant changes and new combinations. */
  updateProduct: (id: number, body: ProductInput & { variantChanges?: VariantChange[]; newVariants?: Omit<VariantInput, "initialStock">[] }) => apiFetch<Product>(`/products/${id}`, { method: "PATCH", body }),
  setProductActive: (id: number, active: boolean) => apiFetch<Product>(`/products/${id}/status`, { method: "PATCH", body: { active } }),
  setProductVisibility: (id: number, visibleOnSite: boolean) =>
    apiFetch<Product>(`/products/${id}/visibility`, { method: "PATCH", body: { visibleOnSite } }),
  duplicateProduct: (id: number) => apiFetch<Product>(`/products/${id}/duplicate`, { method: "POST" }),
  addVariants: (id: number, variants: Omit<VariantInput, "initialStock">[]) =>
    apiFetch<Product>(`/products/${id}/variants`, { method: "POST", body: { variants } }),
  updateVariant: (id: number, variantId: number, body: { sku?: string; barcode?: string | null; costPrice?: string; minimumStock?: number }) =>
    apiFetch<Product>(`/products/${id}/variants/${variantId}`, { method: "PATCH", body }),
  setVariantActive: (id: number, variantId: number, active: boolean) =>
    apiFetch<Product>(`/products/${id}/variants/${variantId}/status`, { method: "PATCH", body: { active } }),
};
