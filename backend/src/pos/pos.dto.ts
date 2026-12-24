import { Transform, Type } from 'class-transformer';
import { IsObject } from 'class-validator';
import { LOGIN_MAX_LENGTH } from '../auth/dto/login.dto.js';
import { PASSWORD_MAX_LENGTH } from '../auth/password.service.js';
import { DISCOUNT_REASON_MAX } from './pos-pricing.js';
import { MAX_INSTALLMENTS, REFERENCE_MAX } from './pos-payments.js';
import {
  ArrayMaxSize,
  IsBoolean,
  IsArray,
  IsCalendarDate,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MAX_ID,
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

  /** Justification: required above 20% of the subtotal (checked by the service). */
  @IsOptional()
  @MaxLength(DISCOUNT_REASON_MAX)
  @IsString()
  reason?: string;
}

/** Client-side handle of a manager authorization: id + secret token (kept in memory only). */
export class AuthorizationRefDto {
  @Min(1)
  @IsInt()
  id!: number;

  @Matches(/^[A-Za-z0-9_-]{43}$/, { message: 'Autorização inválida. Solicite uma nova autorização.' })
  @IsString()
  token!: string;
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

/** Quote endpoint: optionally with the seller and an authorization to evaluate the discount with. */
export class PosQuoteDto extends CartQuoteDto {
  @IsOptional()
  @Min(1)
  @IsInt()
  sellerId?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => AuthorizationRefDto)
  @IsObject()
  authorization?: AuthorizationRefDto;
}

/** Manager authorization of the discount of THIS cart (credentials of the authorizer, never stored). */
export class AuthorizeDiscountDto extends CartQuoteDto {
  @Min(1)
  @IsInt()
  sellerId!: number;

  @MaxLength(LOGIN_MAX_LENGTH)
  @IsString()
  @IsNotEmpty()
  login!: string;

  @MaxLength(PASSWORD_MAX_LENGTH)
  @IsString()
  @IsNotEmpty()
  password!: string;
}

const MONEY = /^\d{1,10}(\.\d{1,2})?$/;
const MONEY_MESSAGE = 'informe um valor com até 2 casas decimais, por exemplo 79.90.';

export class PaymentDto {
  @IsIn(['CASH', 'PIX', 'DEBIT', 'CREDIT'])
  method!: 'CASH' | 'PIX' | 'DEBIT' | 'CREDIT';

  /** CASH: amount received from the customer. Others: amount charged. */
  @Matches(MONEY, { message: `Valor do pagamento: ${MONEY_MESSAGE}` })
  @IsString()
  amount!: string;

  @IsOptional()
  @Max(MAX_INSTALLMENTS)
  @Min(1)
  @IsInt()
  installments?: number;

  /** Electronic payments: explicit confirmation by the operator (bank account / card machine). */
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;

  @IsOptional()
  @MaxLength(REFERENCE_MAX)
  @IsString()
  reference?: string;
}

export const SALE_KEY = /^[A-Za-z0-9_-]{16,100}$/;

/** Finalization of a PDV sale. Prices, totals and change are computed by the server. */
export class FinalizeSaleDto extends CartQuoteDto {
  /** One key per logical sale attempt, kept until its result is known. */
  @Matches(SALE_KEY, { message: 'Chave da venda inválida. Recarregue o PDV.' })
  @IsString()
  idempotencyKey!: string;

  /** The cash session the operator saw open: a stale request for another session is refused. */
  @Min(1)
  @IsInt()
  cashSessionId!: number;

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

  @IsOptional()
  @ValidateNested()
  @Type(() => AuthorizationRefDto)
  @IsObject()
  authorization?: AuthorizationRefDto;

  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => PaymentDto)
  @IsArray()
  payments!: PaymentDto[];

  /** CartQuote.fingerprint of the quote the operator reviewed and confirmed. */
  @Matches(/^[0-9a-f]{64}$/, { message: 'Revise a venda antes de concluir.' })
  @IsString()
  expectedFingerprint!: string;

  @Matches(MONEY, { message: `Total conferido: ${MONEY_MESSAGE}` })
  @IsString()
  expectedTotal!: string;
}

export class ListSalesQuery {
  @IsOptional()
  @IsCalendarDate()
  from?: string;

  @IsOptional()
  @IsCalendarDate()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @Max(MAX_ID)
  @Min(1)
  @IsInt()
  sellerId?: number;

  @IsOptional()
  @Type(() => Number)
  @Max(MAX_ID)
  @Min(1)
  @IsInt()
  operatorId?: number;

  @IsOptional()
  @IsIn(['CASH', 'PIX', 'DEBIT', 'CREDIT', 'NONE'])
  method?: 'CASH' | 'PIX' | 'DEBIT' | 'CREDIT' | 'NONE';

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
  /** Authorization of the discount: used once here; the recovery will require a new one. */
  @IsOptional()
  @ValidateNested()
  @Type(() => AuthorizationRefDto)
  @IsObject()
  authorization?: AuthorizationRefDto;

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
