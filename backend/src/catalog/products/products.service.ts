import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import type { Tx } from '../../prisma/db-types.js';
import { CatalogDb } from '../shared/catalog-db.js';
import { normalizeMoney, toCents } from '../shared/money.js';
import { collapseSpaces, normalizeBarcode, normalizeColor, normalizeSize, normalizeSku, optionalText } from '../shared/normalize.js';
import { canManageCatalog, canSeeCosts } from '../shared/permissions.js';
import { StockService } from '../stock/stock.service.js';
import { IMAGE_POLICY, validateImageUrl } from './image-policy.js';
import {
  LIMITS,
  type AddVariantsDto,
  type CreateProductDto,
  type CreateVariantDto,
  type ImageInputDto,
  type KitComponentInputDto,
  type ListProductsQuery,
  type UpdateProductDto,
  type UpdateVariantDto,
  type VariantFieldsDto,
} from './products.dto.js';
import { ProductsRepository, type ImageWrite, type ProductWrite, type VariantWrite } from './products.repository.js';
import { serializeListItem, serializeProduct } from './products.serializer.js';

export const DEFAULT_MINIMUM_STOCK = 2;
export const INITIAL_STOCK_REASON = 'Estoque inicial no cadastro do produto';

const bad = (code: string, message: string) => new BadRequestException({ code, message });
const notFound = () => new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: 'Produto não encontrado.' });

@Injectable()
export class ProductsService {
  constructor(
    @Inject(CatalogDb) private readonly catalog: CatalogDb,
    @Inject(ProductsRepository) private readonly repo: ProductsRepository,
    @Inject(StockService) private readonly stock: StockService,
  ) {}

  // ---------------------------------------------------------------- reads

  async list(q: ListProductsQuery, user: AuthenticatedUser) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const sort = q.sort ?? 'name';
    const result = await this.catalog.run((tx) =>
      this.repo.list(tx, {
        search: q.search ? q.search : null,
        categoryId: q.categoryId ?? null,
        // SELLER only ever sees active products.
        status: canManageCatalog(user) ? (q.status ?? 'all') : 'active',
        availability: q.availability ?? null,
        visibility: q.visibility ?? null,
        type: q.type ?? null,
        sort,
        order: q.order ?? (sort === 'name' ? 'asc' : 'desc'),
        page,
        pageSize,
      }),
    );
    return {
      items: result.items.map(serializeListItem),
      page,
      pageSize,
      total: result.total,
      totalPages: Math.max(1, Math.ceil(result.total / pageSize)),
    };
  }

  async get(id: number, user: AuthenticatedUser) {
    const doc = await this.catalog.run((tx) => this.repo.detail(tx, id));
    if (!doc || (!canManageCatalog(user) && !doc.active)) throw notFound();
    return this.view(doc, user);
  }

  // ---------------------------------------------------------------- writes

  /**
   * Creates the product, its links, variants (balances at zero) and the
   * initial stock entries in ONE transaction: any failure undoes everything.
   */
  async create(dto: CreateProductDto, user: AuthenticatedUser) {
    const info = this.productInfo(dto, { active: true, visibleOnSite: false });
    const categoryIds = unique(dto.categoryIds ?? []);
    const variants = this.normalizeVariants(dto.variants ?? []);
    const components = this.normalizeComponents(dto.kitComponents ?? []);

    if (dto.type === 'SIMPLE') {
      if (!variants.length) throw bad('VARIANTS_REQUIRED', 'Cadastre ao menos uma combinação de cor e tamanho.');
      if (components.length) throw bad('COMPONENTS_NOT_ALLOWED', 'Somente conjuntos possuem componentes.');
    } else {
      if (variants.length) throw bad('VARIANTS_NOT_ALLOWED', 'Conjuntos não possuem variações nem estoque próprio.');
      if (!components.length) throw bad('COMPONENTS_REQUIRED', 'Selecione ao menos um produto componente do conjunto.');
    }
    const colors = new Set(variants.map((v) => v.write.color));
    const images = this.normalizeImages(dto.images ?? [], colors);

    const doc = await this.catalog.run(async (tx) => {
      await this.assertCategories(tx, categoryIds, []);
      if (dto.type === 'KIT') await this.assertComponents(tx, components, null);

      const id = await this.repo.insert(tx, dto.type, info);
      await this.repo.setCategories(tx, id, categoryIds);
      for (const v of variants) {
        const { id: variantId } = await this.repo.insertVariant(tx, id, v.write);
        if (v.initialStock > 0) {
          await this.stock.registerEntry(tx, { variantId, quantity: v.initialStock, type: 'INITIAL', reason: INITIAL_STOCK_REASON, userId: user.id });
        }
      }
      if (images.length) await this.repo.setImages(tx, id, images);
      if (components.length) await this.repo.setKitComponents(tx, id, components);
      return (await this.repo.detail(tx, id))!;
    });
    return this.view(doc, user);
  }

  /** Edits product data. Type, variants and stock balances are not editable here. */
  async update(id: number, dto: UpdateProductDto, user: AuthenticatedUser) {
    const doc = await this.catalog.run(async (tx) => {
      const current = await this.repo.lock(tx, id);
      if (!current) throw notFound();
      const info = this.productInfo(dto, { active: current.active, visibleOnSite: current.visibleOnSite });
      await this.repo.update(tx, id, info);

      if (dto.categoryIds) {
        const ids = unique(dto.categoryIds);
        await this.assertCategories(tx, ids, await this.repo.linkedCategoryIds(tx, id));
        await this.repo.setCategories(tx, id, ids);
      }
      if (dto.kitComponents) {
        const components = this.normalizeComponents(dto.kitComponents);
        if (current.type !== 'KIT') {
          if (components.length) throw bad('COMPONENTS_NOT_ALLOWED', 'Somente conjuntos possuem componentes.');
        } else {
          if (!components.length) throw bad('COMPONENTS_REQUIRED', 'Selecione ao menos um produto componente do conjunto.');
          await this.assertComponents(tx, components, id);
          await this.repo.setKitComponents(tx, id, components);
        }
      }
      const changes = dto.variantChanges ?? [];
      const added = this.normalizeVariants(dto.newVariants ?? []);
      if (current.type !== 'SIMPLE' && (changes.length || added.length)) {
        throw bad('VARIANTS_NOT_ALLOWED', 'Conjuntos não possuem variações nem estoque próprio.');
      }
      if (new Set(changes.map((c) => c.id)).size !== changes.length) throw bad('DUPLICATE_VARIANT', 'Variação repetida na lista de alterações.');
      const locked = await this.repo.lockVariants(tx, id, changes.map((c) => c.id));
      for (const c of changes) await this.applyVariantChange(tx, id, c, locked.get(c.id));
      for (const v of added) await this.repo.insertVariant(tx, id, v.write);

      if (dto.images) {
        const images = this.normalizeImages(dto.images, new Set(await this.repo.variantColors(tx, id)));
        const existing = new Set(await this.repo.activeImageIds(tx, id));
        if (images.some((i) => i.id && !existing.has(i.id))) throw bad('IMAGE_NOT_FOUND', 'Imagem não encontrada neste produto.');
        await this.repo.setImages(tx, id, images);
      }
      return (await this.repo.detail(tx, id))!;
    });
    return this.view(doc, user);
  }

  async setStatus(id: number, active: boolean, user: AuthenticatedUser) {
    return this.setFlags(id, { active }, user);
  }

  async setVisibility(id: number, visibleOnSite: boolean, user: AuthenticatedUser) {
    return this.setFlags(id, { visibleOnSite }, user);
  }

  /**
   * Copies commercial data, categories, variant structure (new SKUs, no
   * barcodes, zero balances), image references and kit composition. Movements
   * and orders are never copied. The copy starts inactive and hidden.
   */
  async duplicate(id: number, user: AuthenticatedUser) {
    const doc = await this.catalog.run(async (tx) => {
      const src = await this.repo.detail(tx, id);
      if (!src) throw notFound();
      const copyId = await this.repo.insert(tx, src.type, {
        name: copyName(src.name),
        description: src.description,
        style: src.style,
        sleeveType: src.sleeveType,
        fabric: src.fabric,
        salePrice: src.salePrice,
        promotionalPrice: src.promotionalPrice,
        active: false,
        visibleOnSite: false,
      });
      await this.repo.setCategories(tx, copyId, src.categories.map((c) => c.id));
      for (const v of src.variants) {
        await this.repo.insertVariant(tx, copyId, {
          color: v.color,
          size: v.size,
          sku: null,
          barcode: null,
          costPrice: v.costPrice,
          minimumStock: v.minimumStock,
          active: v.active,
        });
      }
      if (src.images.length) {
        await this.repo.setImages(
          tx,
          copyId,
          src.images.map((i) => ({ url: i.url, altText: i.altText, color: i.color, isMain: i.isMain })),
        );
      }
      if (src.kitComponents.length) {
        await this.repo.setKitComponents(
          tx,
          copyId,
          src.kitComponents.map((c) => ({ componentProductId: c.componentProductId, quantity: c.quantity })),
        );
      }
      return (await this.repo.detail(tx, copyId))!;
    });
    return this.view(doc, user);
  }

  /** Adds combinations to a SIMPLE product. New variants start with zero balances (stock changes: task 07). */
  async addVariants(id: number, dto: AddVariantsDto, user: AuthenticatedUser) {
    const variants = this.normalizeVariants(dto.variants);
    if (!variants.length) throw bad('VARIANTS_REQUIRED', 'Informe ao menos uma combinação.');
    const doc = await this.catalog.run(async (tx) => {
      const product = await this.repo.lock(tx, id);
      if (!product) throw notFound();
      if (product.type !== 'SIMPLE') throw bad('VARIANTS_NOT_ALLOWED', 'Conjuntos não possuem variações nem estoque próprio.');
      for (const v of variants) await this.repo.insertVariant(tx, id, v.write);
      await this.touch(tx, id);
      return (await this.repo.detail(tx, id))!;
    });
    return this.view(doc, user);
  }

  /**
   * Color and size are immutable. The SKU can change only while the variant
   * has no stock movement or sale (history references it).
   */
  async updateVariant(id: number, variantId: number, dto: UpdateVariantDto, user: AuthenticatedUser) {
    const doc = await this.catalog.run(async (tx) => {
      if (!(await this.repo.lock(tx, id))) throw notFound();
      const locked = await this.repo.lockVariants(tx, id, [variantId]);
      await this.applyVariantChange(tx, id, { id: variantId, sku: dto.sku, barcode: dto.barcode, costPrice: dto.costPrice, minimumStock: dto.minimumStock }, locked.get(variantId));
      await this.touch(tx, id);
      return (await this.repo.detail(tx, id))!;
    });
    return this.view(doc, user);
  }

  /** Shared by the variant endpoint and the atomic product edit. `variant`: the row as read under its lock (see lockVariants). */
  private async applyVariantChange(
    tx: Tx,
    productId: number,
    c: UpdateVariantDto & { id: number; active?: boolean },
    variant: { sku: string; costPrice: string; hasHistory: boolean } | undefined,
  ) {
    const sku = c.sku === undefined ? undefined : this.manualSku(c.sku);
    const barcode = c.barcode === undefined ? undefined : this.barcode(c.barcode);
    if (!variant) throw new NotFoundException({ code: 'VARIANT_NOT_FOUND', message: 'Variação não encontrada.' });
    const skuChange = sku !== undefined && sku !== null && sku !== variant.sku ? sku : undefined;
    if (skuChange && variant.hasHistory) {
      throw new ConflictException({
        code: 'SKU_LOCKED',
        message: 'O SKU não pode ser alterado: a variação já possui movimentações de estoque ou vendas.',
      });
    }
    const costChange = c.costPrice === undefined ? undefined : normalizeMoney(c.costPrice);
    if (costChange !== undefined && costChange !== variant.costPrice && variant.hasHistory) {
      // After any movement the cost is the moving average kept by the stock module.
      throw new ConflictException({
        code: 'COST_LOCKED',
        message: 'O custo desta variação é o custo médio calculado pelo estoque (ela já possui movimentações) e não pode ser alterado no cadastro.',
      });
    }
    await this.repo.updateVariant(tx, c.id, {
      sku: skuChange,
      barcode,
      costPrice: costChange,
      minimumStock: c.minimumStock,
    });
    if (c.active !== undefined) await this.repo.setVariantActive(tx, productId, c.id, c.active);
  }

  async setVariantStatus(id: number, variantId: number, active: boolean, user: AuthenticatedUser) {
    const doc = await this.catalog.run(async (tx) => {
      if (!(await this.repo.lock(tx, id))) throw notFound();
      if (!(await this.repo.setVariantActive(tx, id, variantId, active))) {
        throw new NotFoundException({ code: 'VARIANT_NOT_FOUND', message: 'Variação não encontrada.' });
      }
      await this.touch(tx, id);
      return (await this.repo.detail(tx, id))!;
    });
    return this.view(doc, user);
  }

  // ---------------------------------------------------------------- helpers

  private async setFlags(id: number, flags: { active?: boolean; visibleOnSite?: boolean }, user: AuthenticatedUser) {
    const doc = await this.catalog.run(async (tx) => {
      if (!(await this.repo.setFlags(tx, id, flags))) throw notFound();
      return (await this.repo.detail(tx, id))!;
    });
    return this.view(doc, user);
  }

  private touch(tx: Tx, id: number) {
    return this.repo.setFlags(tx, id, {});
  }

  private view(doc: NonNullable<Awaited<ReturnType<ProductsRepository['detail']>>>, user: AuthenticatedUser) {
    return serializeProduct(doc, { includeCosts: canSeeCosts(user), includeInactive: canManageCatalog(user) });
  }

  private productInfo(dto: CreateProductDto | UpdateProductDto, current: { active: boolean; visibleOnSite: boolean }): ProductWrite {
    const name = collapseSpaces(dto.name);
    if (!name) throw bad('NAME_REQUIRED', 'Informe o nome do produto.');
    const salePrice = normalizeMoney(dto.salePrice);
    const promotionalPrice = dto.promotionalPrice ? normalizeMoney(dto.promotionalPrice) : null;
    if (promotionalPrice !== null) {
      const promo = toCents(promotionalPrice);
      if (promo <= 0n || promo >= toCents(salePrice)) {
        throw bad('INVALID_PROMOTIONAL_PRICE', 'O preço promocional deve ser maior que zero e menor que o preço de venda.');
      }
    }
    return {
      name,
      description: dto.description?.trim() ? dto.description.trim() : null,
      style: optionalText(dto.style),
      sleeveType: optionalText(dto.sleeveType),
      fabric: optionalText(dto.fabric),
      salePrice,
      promotionalPrice,
      active: dto.active ?? current.active,
      visibleOnSite: dto.visibleOnSite ?? current.visibleOnSite,
    };
  }

  private manualSku(raw: string): string | null {
    if (raw.trim() === '') return null;
    const sku = normalizeSku(raw);
    if (!sku) throw bad('INVALID_SKU', `SKU inválido: "${raw}". Use letras, números, ponto, hífen ou sublinhado (até 64).`);
    return sku;
  }

  private barcode(raw: string | null): string | null {
    const value = normalizeBarcode(raw);
    if (value === undefined) throw bad('INVALID_BARCODE', 'Código de barras inválido: use apenas dígitos, letras e hífen (até 64).');
    return value;
  }

  private normalizeVariants(input: (VariantFieldsDto | CreateVariantDto)[]): { write: VariantWrite; initialStock: number }[] {
    const combos = new Set<string>();
    const skus = new Set<string>();
    const barcodes = new Set<string>();
    return input.map((v) => {
      const color = normalizeColor(v.color);
      const size = normalizeSize(v.size);
      if (!color || !size) throw bad('INVALID_VARIANT', 'Cor e tamanho são obrigatórios.');
      const combo = `${color.toLocaleLowerCase('pt-BR')}|${size}`;
      if (combos.has(combo)) throw bad('DUPLICATE_VARIANT', `Combinação repetida: ${color} / ${size}.`);
      combos.add(combo);
      const sku = v.sku === undefined ? null : this.manualSku(v.sku);
      if (sku) {
        if (skus.has(sku)) throw bad('DUPLICATE_SKU', `SKU repetido no cadastro: ${sku}.`);
        skus.add(sku);
      }
      const barcode = v.barcode === undefined ? null : this.barcode(v.barcode);
      if (barcode) {
        if (barcodes.has(barcode)) throw bad('DUPLICATE_BARCODE', `Código de barras repetido no cadastro: ${barcode}.`);
        barcodes.add(barcode);
      }
      const initialStock = 'initialStock' in v && v.initialStock !== undefined ? v.initialStock : 0;
      if (!Number.isSafeInteger(initialStock) || initialStock < 0 || initialStock > LIMITS.stock) {
        throw bad('INVALID_INITIAL_STOCK', 'O estoque inicial deve ser um número inteiro não negativo.');
      }
      return {
        write: {
          color,
          size,
          sku,
          barcode,
          costPrice: normalizeMoney(v.costPrice),
          minimumStock: v.minimumStock ?? DEFAULT_MINIMUM_STOCK,
          active: v.active ?? true,
        },
        initialStock,
      };
    });
  }

  private normalizeImages(input: ImageInputDto[], variantColors: Set<string>): ImageWrite[] {
    if (input.length > IMAGE_POLICY.maxImages) throw bad('TOO_MANY_IMAGES', `Máximo de ${IMAGE_POLICY.maxImages} imagens por produto.`);
    const ids = new Set<number>();
    const images = input.map((img) => {
      if (img.id) {
        if (ids.has(img.id)) throw bad('DUPLICATE_IMAGE', 'Imagem repetida na lista.');
        ids.add(img.id);
      }
      const color = img.color ? normalizeColor(img.color) : null;
      if (color && !variantColors.has(color)) {
        throw bad('IMAGE_COLOR_UNKNOWN', `A cor "${color}" da imagem não corresponde a nenhuma variação do produto.`);
      }
      return { id: img.id, url: validateImageUrl(img.url), altText: optionalText(img.altText), color, isMain: img.isMain === true };
    });
    const mains = images.filter((i) => i.isMain).length;
    if (mains > 1) throw bad('MULTIPLE_MAIN_IMAGES', 'Selecione apenas uma imagem principal.');
    if (images.length && mains === 0) images[0]!.isMain = true;
    return images;
  }

  private normalizeComponents(input: KitComponentInputDto[]) {
    const seen = new Set<number>();
    for (const c of input) {
      if (seen.has(c.componentProductId)) throw bad('DUPLICATE_COMPONENT', 'Produto repetido na composição do conjunto.');
      seen.add(c.componentProductId);
    }
    return input.map((c) => ({ componentProductId: c.componentProductId, quantity: c.quantity }));
  }

  /** New links require active categories; links that already exist may stay even if the category was deactivated. */
  private async assertCategories(tx: Tx, ids: number[], alreadyLinked: number[]) {
    const found = new Map((await this.repo.categories(tx, ids)).map((c) => [c.id, c.active]));
    for (const id of ids) {
      if (!found.has(id)) throw bad('CATEGORY_NOT_FOUND', 'Categoria não encontrada.');
      if (!found.get(id) && !alreadyLinked.includes(id)) throw bad('CATEGORY_INACTIVE', 'Categorias inativas não podem ser vinculadas.');
    }
  }

  /**
   * Components must be existing, active SIMPLE products and never the kit
   * itself. Since kits only contain SIMPLE products and the type is immutable,
   * no cycle (direct or indirect) can be formed.
   */
  private async assertComponents(tx: Tx, components: { componentProductId: number }[], kitId: number | null) {
    const ids = components.map((c) => c.componentProductId);
    if (kitId !== null && ids.includes(kitId)) throw bad('COMPONENT_SELF', 'Um conjunto não pode conter a si mesmo.');
    const found = new Map((await this.repo.productsBasic(tx, ids)).map((p) => [p.id, p]));
    const current = kitId === null ? [] : await this.repo.activeComponentIds(tx, kitId);
    for (const id of ids) {
      const p = found.get(id);
      if (!p) throw bad('COMPONENT_NOT_FOUND', 'Produto componente não encontrado.');
      if (p.type !== 'SIMPLE') throw bad('COMPONENT_NOT_SIMPLE', 'Somente produtos simples podem compor um conjunto.');
      if (!p.active && !current.includes(id)) throw bad('COMPONENT_INACTIVE', 'Produtos inativos não podem ser adicionados ao conjunto.');
    }
  }
}

function unique(ids: number[]): number[] {
  return [...new Set(ids)];
}

function copyName(name: string): string {
  const suffix = ' (cópia)';
  return name.slice(0, LIMITS.name - suffix.length) + suffix;
}
