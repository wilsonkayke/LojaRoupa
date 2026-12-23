import { Transform, Type } from 'class-transformer';
import { MONEY_PATTERN } from '../catalog/shared/money.js';
import { IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from '../catalog/shared/validation.js';

/** Same key format as the other idempotent operations (stock, PDV recovery). */
export const CASH_KEY = /^[A-Za-z0-9_-]{16,100}$/;
export const CASH_TEXT_MAX = 500;

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const KEY_MESSAGE = 'Chave da operação inválida. Recarregue a página.';
const MONEY_MESSAGE = 'informe um valor em reais com até duas casas decimais (ex.: 150.00).';

class Keyed {
  @Matches(CASH_KEY, { message: KEY_MESSAGE })
  @IsString()
  @IsNotEmpty({ message: KEY_MESSAGE })
  idempotencyKey!: string;
}

export class OpenCashDto extends Keyed {
  @Matches(MONEY_PATTERN, { message: `Saldo inicial: ${MONEY_MESSAGE}` })
  @IsString()
  @IsNotEmpty({ message: 'Informe o saldo inicial (pode ser 0).' })
  openingAmount!: string;

  @IsOptional()
  @Transform(trim)
  @MaxLength(CASH_TEXT_MAX)
  @IsString()
  note?: string;
}

export class CashMovementDto extends Keyed {
  @Matches(MONEY_PATTERN, { message: `Valor: ${MONEY_MESSAGE}` })
  @IsString()
  @IsNotEmpty({ message: 'Informe o valor.' })
  amount!: string;

  @Transform(trim)
  @MaxLength(CASH_TEXT_MAX)
  @IsString()
  @IsNotEmpty({ message: 'Informe a justificativa.' })
  reason!: string;
}

export class CloseCashDto extends Keyed {
  @Matches(MONEY_PATTERN, { message: `Valor contado: ${MONEY_MESSAGE}` })
  @IsString()
  @IsNotEmpty({ message: 'Informe o dinheiro contado na gaveta (pode ser 0).' })
  countedAmount!: string;

  @IsOptional()
  @Transform(trim)
  @MaxLength(CASH_TEXT_MAX)
  @IsString()
  note?: string;
}

export class ListCashSessionsQuery {
  @IsOptional()
  @IsIn(['OPEN', 'CLOSED', 'all'])
  status?: 'OPEN' | 'CLOSED' | 'all';

  /** Business day (America/Bahia), inclusive: YYYY-MM-DD. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601()
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601()
  to?: string;

  @IsOptional()
  @IsIn(['all', 'divergent', 'exact'])
  result?: 'all' | 'divergent' | 'exact';

  @IsOptional()
  @Type(() => Number)
  @Max(10000)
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
