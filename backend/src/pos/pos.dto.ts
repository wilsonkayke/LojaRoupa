import { Transform, Type } from 'class-transformer';
import { IsObject } from 'class-validator';
import {
  ArrayMaxSize,
  IsBoolean,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from '../catalog/shared/validation.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export const MAX_CART_LINES = 100;
export const MAX_LINE_QUANTITY = 1_000;
export const MAX_KIT_COMPONENTS = 20;
/** Amount or percentage: up to 10 integer digits and 2 decimals (the percentage itself is checked by the service). */
const DISCOUNT_VALUE = /^\d{1,10}(\.\d{1,2})?$/;

export class CartComponentDto {
  @Min(1)
  @IsInt()
  kitComponentId!: number;

  @Min(1)
  @IsInt()
  variantId!: number;
}

/** A cart line as the client describes it: WHAT was chosen, never its price. */
export class CartItemDto {
  @Min(1)
  @IsInt()
  productId!: number;

  @Max(MAX_LINE_QUANTITY)
  @Min(1, { message: 'A quantidade deve ser um número inteiro maior que zero.' })
  @IsInt({ message: 'A quantidade deve ser um número inteiro maior que zero.' })
  quantity!: number;

  /** SIMPLE product: chosen color/size. */
  @IsOptional()
  @Min(1)
  @IsInt()
  variantId?: number;

  /** KIT: one chosen variant per component. */
  @IsOptional()
  @ArrayMaxSize(MAX_KIT_COMPONENTS)
  @ValidateNested({ each: true })
  @Type(() => CartComponentDto)
  @IsArray()
  components?: CartComponentDto[];
}

export class DiscountDto {
  @IsIn(['PERCENT', 'AMOUNT'])
  type!: 'PERCENT' | 'AMOUNT';

  @Matches(DISCOUNT_VALUE, { message: 'Desconto: informe um número com até 2 casas decimais, por exemplo 5 ou 12.50.' })
  @IsString()
  @IsNotEmpty()
  value!: string;
}

export class CartQuoteDto {
  @ArrayMaxSize(MAX_CART_LINES)
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  @IsArray()
  items!: CartItemDto[];

  /** ONE discount per sale (an array, i.e. stacked discounts, is rejected). */
  @IsOptional()
  @ValidateNested()
  @Type(() => DiscountDto)
  @IsObject({ message: 'Desconto: informe um único desconto (percentual ou em reais).' })
  discount?: DiscountDto;
}

/** Client-generated key of ONE recovery attempt (same format as the other idempotency keys). */
export const RESUME_KEY = /^[A-Za-z0-9_-]{16,100}$/;
const RESUME_KEY_MESSAGE = 'Chave da recuperação inválida. Abra novamente a venda em espera.';

export class ResumeDto {
  @Matches(RESUME_KEY, { message: RESUME_KEY_MESSAGE })
  @IsString()
  @IsNotEmpty({ message: RESUME_KEY_MESSAGE })
  resumeKey!: string;

  /** Same operator takes an interrupted recovery back (the previous key stops working). */
  @IsOptional()
  @IsBoolean()
  retake?: boolean;
}

export class ConfirmResumeDto {
  @Matches(RESUME_KEY, { message: RESUME_KEY_MESSAGE })
  @IsString()
  @IsNotEmpty({ message: RESUME_KEY_MESSAGE })
  resumeKey!: string;
}

/** The cart being held again came from this recovery: it is confirmed in the same transaction. */
export class ResumedFromDto extends ConfirmResumeDto {
  @Min(1)
  @IsInt()
  heldSaleId!: number;
}

export class HoldSaleDto extends CartQuoteDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => ResumedFromDto)
  @IsObject()
  resumedFrom?: ResumedFromDto;

  @Min(1)
  @IsInt()
  sellerId!: number;

  @IsOptional()
  @Transform(trim)
  @MaxLength(120)
  @IsString()
  customerName?: string;

  @IsOptional()
  @Transform(trim)
  @MaxLength(20)
  @IsString()
  customerPhone?: string;
}

export class PosProductsQuery {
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
  @Type(() => Number)
  @Min(1)
  @Max(10_000)
  @IsInt()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @Max(60)
  @IsInt()
  pageSize?: number;
}

export class PosLookupQuery {
  @Transform(trim)
  @MaxLength(64)
  @IsString()
  @IsNotEmpty()
  code!: string;
}
