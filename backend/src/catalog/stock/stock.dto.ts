import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from '../shared/validation.js';
import { MONEY_PATTERN } from '../shared/money.js';
import { MAX_STOCK_QUANTITY } from './stock.service.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MAX_ITEMS = 300;
const KEY = /^[A-Za-z0-9_-]{16,100}$/;
const KEY_MESSAGE = 'Chave da operação inválida. Recarregue o formulário.';
const MONEY_MESSAGE = 'Informe um valor em reais com até 2 casas decimais, por exemplo 25.90.';

export const OUT_REASONS = ['DAMAGE', 'LOSS', 'THEFT', 'INTERNAL_USE', 'GIFT', 'OTHER'] as const;
export const MOVEMENT_TYPES = ['INITIAL', 'PURCHASE', 'MANUAL_OUT', 'SALE', 'RETURN', 'ADJUSTMENT', 'LOSS', 'RESERVE', 'RELEASE'] as const;

/** Every manual operation carries a client-generated key (one per form submission). */
class OperationDto {
  @Matches(KEY, { message: KEY_MESSAGE })
  @IsString()
  @IsNotEmpty({ message: KEY_MESSAGE })
  idempotencyKey!: string;

  @IsOptional()
  @Transform(trim)
  @MaxLength(500)
  @IsString()
  note?: string;
}

export class EntryItemDto {
  @Min(1)
  @IsInt()
  variantId!: number;

  @Max(MAX_STOCK_QUANTITY)
  @Min(1, { message: 'A quantidade recebida deve ser maior que zero.' })
  @IsInt()
  quantity!: number;

  @Matches(MONEY_PATTERN, { message: MONEY_MESSAGE })
  @IsString()
  @IsNotEmpty({ message: 'Informe o custo unitário de aquisição.' })
  unitCost!: string;
}

/** Entry of goods (PURCHASE), one or many variants, one transaction. */
export class CreateEntryDto extends OperationDto {
  @ArrayMaxSize(MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => EntryItemDto)
  @IsArray()
  items!: EntryItemDto[];
}

export class ExitItemDto {
  @Min(1)
  @IsInt()
  variantId!: number;

  @Max(MAX_STOCK_QUANTITY)
  @Min(1, { message: 'A quantidade da saída deve ser maior que zero.' })
  @IsInt()
  quantity!: number;
}

/** Manual exit or loss. SALE is never accepted here. */
export class CreateExitDto extends OperationDto {
  @IsIn(OUT_REASONS)
  @IsNotEmpty({ message: 'Selecione o tipo da saída.' })
  outReason!: (typeof OUT_REASONS)[number];

  @Transform(trim)
  @MaxLength(500)
  @IsString()
  @IsNotEmpty({ message: 'Informe a justificativa da saída.' })
  reason!: string;

  @ArrayMaxSize(MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => ExitItemDto)
  @IsArray()
  items!: ExitItemDto[];
}

export class AdjustmentItemDto {
  @Min(1)
  @IsInt()
  variantId!: number;

  @Max(MAX_STOCK_QUANTITY)
  @Min(0, { message: 'A quantidade contada não pode ser negativa.' })
  @IsInt()
  countedQuantity!: number;

  /** stockVersion read when the form was opened (last movement id). */
  @Min(0)
  @IsInt()
  stockVersion!: number;
}

export class CreateAdjustmentDto extends OperationDto {
  @Transform(trim)
  @MaxLength(500)
  @IsString()
  @IsNotEmpty({ message: 'Informe o motivo do ajuste.' })
  reason!: string;

  @ArrayMaxSize(MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => AdjustmentItemDto)
  @IsArray()
  items!: AdjustmentItemDto[];
}

export class ListStockQuery {
  @IsOptional()
  @Transform(trim)
  @MaxLength(120)
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  productId?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  categoryId?: number;

  @IsOptional()
  @Transform(trim)
  @MaxLength(40)
  @IsString()
  color?: string;

  @IsOptional()
  @Transform(trim)
  @MaxLength(20)
  @IsString()
  size?: string;

  @IsOptional()
  @IsIn(['available', 'low', 'out'])
  availability?: 'available' | 'low' | 'out';

  @IsOptional()
  @IsIn(['active', 'inactive', 'all'])
  status?: 'active' | 'inactive' | 'all';

  @IsOptional()
  @Type(() => Number)
  @Max(10_000)
  @Min(1)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @Max(300)
  @Min(1)
  @IsInt()
  pageSize?: number;
}

export class ListMovementsQuery {
  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  productId?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  variantId?: number;

  /** Product name, SKU or barcode. */
  @IsOptional()
  @Transform(trim)
  @MaxLength(120)
  @IsString()
  search?: string;

  @IsOptional()
  @Transform(trim)
  @MaxLength(40)
  @IsString()
  color?: string;

  @IsOptional()
  @Transform(trim)
  @MaxLength(20)
  @IsString()
  size?: string;

  @IsOptional()
  @IsIn(MOVEMENT_TYPES)
  type?: (typeof MOVEMENT_TYPES)[number];

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  userId?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  orderId?: number;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @Max(10_000)
  @Min(1)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @Max(100)
  @Min(1)
  @IsInt()
  pageSize?: number;
}

export const RESERVATION_STATES = ['ACTIVE', 'CONSUMED', 'RELEASED', 'EXPIRED'] as const;

export class ListReservationsQuery {
  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @IsInt()
  orderId?: number;

  /** Product name, SKU or barcode. */
  @IsOptional()
  @Transform(trim)
  @MaxLength(120)
  @IsString()
  search?: string;

  @IsOptional()
  @IsIn(RESERVATION_STATES)
  status?: (typeof RESERVATION_STATES)[number];

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @Max(10_000)
  @Min(1)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @Max(100)
  @Min(1)
  @IsInt()
  pageSize?: number;
}
