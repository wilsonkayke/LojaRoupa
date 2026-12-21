import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from '../shared/validation.js';
import { MONEY_PATTERN } from '../shared/money.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MONEY_MESSAGE = 'Valor monetário inválido: use até 2 casas decimais, por exemplo 129.90.';

export const LIMITS = {
  name: 120,
  description: 2000,
  attribute: 60,
  color: 40,
  size: 20,
  categories: 20,
  images: 12,
  variants: 300,
  kitComponents: 20,
  stock: 100_000,
  kitQuantity: 99,
} as const;

/**
 * Stock balances (physicalStock / reservedStock) are deliberately absent from
 * every DTO: forbidNonWhitelisted rejects them, so they can only change
 * through the stock service.
 */
export class VariantFieldsDto {
  @Transform(trim)
  @MaxLength(LIMITS.color)
  @IsString()
  @IsNotEmpty({ message: 'Informe a cor.' })
  color!: string;

  @Transform(trim)
  @MaxLength(LIMITS.size)
  @IsString()
  @IsNotEmpty({ message: 'Informe o tamanho.' })
  size!: string;

  /** Optional: generated when omitted or blank. */
  @IsOptional()
  @MaxLength(64)
  @IsString()
  sku?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(64)
  @IsString()
  barcode?: string | null;

  @Matches(MONEY_PATTERN, { message: MONEY_MESSAGE })
  @IsString()
  costPrice!: string;

  @IsOptional()
  @Min(0)
  @Max(LIMITS.stock)
  @IsInt()
  minimumStock?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

/** Variant at product creation: may carry an initial stock entry. */
export class CreateVariantDto extends VariantFieldsDto {
  @IsOptional()
  @Min(0, { message: 'O estoque inicial não pode ser negativo.' })
  @Max(LIMITS.stock)
  @IsInt({ message: 'O estoque inicial deve ser um número inteiro.' })
  initialStock?: number;
}

export class ImageInputDto {
  /** Existing image id (kept / reordered); omitted for a new image. */
  @IsOptional()
  @Min(1)
  @IsInt()
  id?: number;

  @MaxLength(2048)
  @IsString()
  @IsNotEmpty()
  url!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(160)
  @IsString()
  altText?: string | null;

  /** null/omitted = general image; otherwise one of the product's variant colors. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(LIMITS.color)
  @IsString()
  color?: string | null;

  @IsOptional()
  @IsBoolean()
  isMain?: boolean;
}

export class KitComponentInputDto {
  @Min(1)
  @IsInt()
  componentProductId!: number;

  @Min(1)
  @Max(LIMITS.kitQuantity)
  @IsInt()
  quantity!: number;
}

class ProductInfoDto {
  @Transform(trim)
  @MaxLength(LIMITS.name)
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome do produto.' })
  name!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(LIMITS.description)
  @IsString()
  description?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(LIMITS.attribute)
  @IsString()
  style?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(LIMITS.attribute)
  @IsString()
  sleeveType?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(LIMITS.attribute)
  @IsString()
  fabric?: string | null;

  @Matches(MONEY_PATTERN, { message: MONEY_MESSAGE })
  @IsString()
  salePrice!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(MONEY_PATTERN, { message: MONEY_MESSAGE })
  @IsString()
  promotionalPrice?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsBoolean()
  visibleOnSite?: boolean;

  @IsOptional()
  @ArrayMaxSize(LIMITS.categories)
  @Min(1, { each: true })
  @IsArray()
  @IsInt({ each: true })
  categoryIds?: number[];

  @IsOptional()
  @ArrayMaxSize(LIMITS.images)
  @ValidateNested({ each: true })
  @Type(() => ImageInputDto)
  @IsArray()
  images?: ImageInputDto[];

  @IsOptional()
  @ArrayMaxSize(LIMITS.kitComponents)
  @ValidateNested({ each: true })
  @Type(() => KitComponentInputDto)
  @IsArray()
  kitComponents?: KitComponentInputDto[];
}

export class CreateProductDto extends ProductInfoDto {
  @IsIn(['SIMPLE', 'KIT'])
  type!: 'SIMPLE' | 'KIT';

  @IsOptional()
  @ArrayMaxSize(LIMITS.variants)
  @ValidateNested({ each: true })
  @Type(() => CreateVariantDto)
  @IsArray()
  variants?: CreateVariantDto[];
}

/** Change to an existing variant inside a product edit (color, size and balances are immutable). */
export class VariantChangeDto {
  @Min(1)
  @IsInt()
  id!: number;

  @IsOptional()
  @MaxLength(64)
  @IsString()
  sku?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(64)
  @IsString()
  barcode?: string | null;

  @IsOptional()
  @Matches(MONEY_PATTERN, { message: MONEY_MESSAGE })
  @IsString()
  costPrice?: string;

  @IsOptional()
  @Min(0)
  @Max(LIMITS.stock)
  @IsInt()
  minimumStock?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

/**
 * Edits the product in ONE transaction: product data, lists (categories,
 * images, components: they replace the current ones, removed links are
 * soft-removed) and, for SIMPLE products, changes to existing variants plus
 * new combinations (zero balances). Type and balances are not editable.
 */
export class UpdateProductDto extends ProductInfoDto {
  @IsOptional()
  @ArrayMaxSize(LIMITS.variants)
  @ValidateNested({ each: true })
  @Type(() => VariantChangeDto)
  @IsArray()
  variantChanges?: VariantChangeDto[];

  @IsOptional()
  @ArrayMaxSize(LIMITS.variants)
  @ValidateNested({ each: true })
  @Type(() => VariantFieldsDto)
  @IsArray()
  newVariants?: VariantFieldsDto[];
}

export class AddVariantsDto {
  @ArrayMaxSize(LIMITS.variants)
  @ValidateNested({ each: true })
  @Type(() => VariantFieldsDto)
  @IsArray()
  variants!: VariantFieldsDto[];
}

/** Color and size are immutable (history and image association rely on them). */
export class UpdateVariantDto {
  @IsOptional()
  @MaxLength(64)
  @IsString()
  sku?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @MaxLength(64)
  @IsString()
  barcode?: string | null;

  @IsOptional()
  @Matches(MONEY_PATTERN, { message: MONEY_MESSAGE })
  @IsString()
  costPrice?: string;

  @IsOptional()
  @Min(0)
  @Max(LIMITS.stock)
  @IsInt()
  minimumStock?: number;
}

export class StatusDto {
  @IsBoolean()
  active!: boolean;
}

export class VisibilityDto {
  @IsBoolean()
  visibleOnSite!: boolean;
}

export const PRODUCT_SORTS = ['name', 'salePrice', 'createdAt', 'updatedAt', 'stock'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export class ListProductsQuery {
  @IsOptional()
  @Transform(trim)
  @MaxLength(120)
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  categoryId?: number;

  @IsOptional()
  @IsIn(['active', 'inactive', 'all'])
  status?: 'active' | 'inactive' | 'all';

  @IsOptional()
  @IsIn(['in_stock', 'low_stock', 'out_of_stock'])
  availability?: 'in_stock' | 'low_stock' | 'out_of_stock';

  @IsOptional()
  @IsIn(['site', 'store_only'])
  visibility?: 'site' | 'store_only';

  @IsOptional()
  @IsIn(['SIMPLE', 'KIT'])
  type?: 'SIMPLE' | 'KIT';

  @IsOptional()
  @IsIn(PRODUCT_SORTS)
  sort?: ProductSort;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @Max(10_000)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @Max(100)
  @IsInt()
  pageSize?: number;
}
