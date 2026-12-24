/**
 * class-validator decorators with pt-BR messages for the catalog DTOs. Same
 * names and signatures as class-validator, so DTOs only change their import.
 * The path of nested fields (variants.0.…) is translated by CatalogErrorsFilter.
 */
import * as cv from 'class-validator';
import type { ValidationArguments, ValidationOptions } from 'class-validator';

export { IsOptional, ValidateIf, ValidateNested } from 'class-validator';

const LABELS: Record<string, string> = {
  name: 'Nome',
  description: 'Descrição',
  style: 'Estilo',
  sleeveType: 'Tipo de manga',
  fabric: 'Tecido',
  type: 'Tipo do produto',
  salePrice: 'Preço de venda',
  promotionalPrice: 'Preço promocional',
  costPrice: 'Preço de custo',
  active: 'Situação',
  visibleOnSite: 'Visibilidade no site',
  categoryIds: 'Categorias',
  images: 'Imagens',
  url: 'Endereço da imagem',
  altText: 'Texto alternativo',
  color: 'Cor',
  size: 'Tamanho',
  isMain: 'Imagem principal',
  variants: 'Variações',
  newVariants: 'Novas variações',
  variantChanges: 'Alterações de variações',
  sku: 'SKU',
  barcode: 'Código de barras',
  minimumStock: 'Estoque mínimo',
  initialStock: 'Estoque inicial',
  kitComponents: 'Componentes do conjunto',
  componentProductId: 'Produto componente',
  quantity: 'Quantidade',
  id: 'Identificador',
  search: 'Pesquisa',
  categoryId: 'Categoria',
  status: 'Situação',
  availability: 'Disponibilidade',
  visibility: 'Visibilidade',
  sort: 'Ordenação',
  order: 'Direção da ordenação',
  page: 'Página',
  pageSize: 'Itens por página',
  idempotencyKey: 'Chave da operação',
  items: 'Itens',
  variantId: 'Variação',
  unitCost: 'Custo unitário',
  countedQuantity: 'Quantidade contada',
  stockVersion: 'Versão do saldo',
  outReason: 'Tipo de saída',
  reason: 'Motivo',
  note: 'Observação',
  productId: 'Produto',
  userId: 'Responsável',
  from: 'Data inicial',
  to: 'Data final',
  sellerId: 'Vendedor',
  customerName: 'Nome do cliente',
  customerPhone: 'Telefone do cliente',
  discount: 'Desconto',
  value: 'Valor',
  components: 'Componentes',
  kitComponentId: 'Componente do conjunto',
  code: 'Código',
  resumeKey: 'Chave da recuperação',
  retake: 'Retomar recuperação',
  resumedFrom: 'Venda recuperada',
  heldSaleId: 'Venda em espera',
  login: 'Login',
  role: 'Perfil',
  password: 'Senha',
  passwordConfirmation: 'Confirmação da senha',
  version: 'Versão do cadastro',
  confirmRoleChange: 'Confirmação da mudança de perfil',
  openingAmount: 'Saldo inicial',
  amount: 'Valor',
  countedAmount: 'Valor contado',
  result: 'Resultado',
  authorization: 'Autorização',
  token: 'Token da autorização',
  cashSessionId: 'Caixa',
  payments: 'Pagamentos',
  method: 'Forma de pagamento',
  installments: 'Parcelas',
  confirmed: 'Confirmação do pagamento',
  reference: 'Referência da transação',
  expectedFingerprint: 'Conferência da venda',
  expectedTotal: 'Total conferido',
  operatorId: 'Operador',
};

export const fieldLabel = (property: string) => LABELS[property] ?? property;

type Msg = (label: string, args: ValidationArguments) => string;
const msg = (fn: Msg) => (args: ValidationArguments) => fn(fieldLabel(args.property), args);
const withMessage = (fn: Msg, opts?: ValidationOptions): ValidationOptions => ({ message: msg(fn), ...opts });

export const IsString = (opts?: ValidationOptions) => cv.IsString(withMessage((l) => `${l}: informe um texto.`, opts));
export const IsNotEmpty = (opts?: ValidationOptions) => cv.IsNotEmpty(withMessage((l) => `${l} é obrigatório.`, opts));
export const IsBoolean = (opts?: ValidationOptions) => cv.IsBoolean(withMessage((l) => `${l}: informe verdadeiro ou falso.`, opts));
export const IsArray = (opts?: ValidationOptions) => cv.IsArray(withMessage((l) => `${l}: informe uma lista.`, opts));
export const IsInt = (opts?: ValidationOptions) => cv.IsInt(withMessage((l) => `${l}: informe um número inteiro.`, opts));

export const Min = (min: number, opts?: ValidationOptions) =>
  cv.Min(
    min,
    withMessage((l) => (min === 0 ? `${l} não pode ser negativo.` : `${l} deve ser no mínimo ${min}.`), opts),
  );
export const Max = (max: number, opts?: ValidationOptions) =>
  cv.Max(max, withMessage((l) => `${l} deve ser no máximo ${max.toLocaleString('pt-BR')}.`, opts));
export const MaxLength = (max: number, opts?: ValidationOptions) =>
  cv.MaxLength(max, withMessage((l) => `${l} deve ter no máximo ${max} caracteres.`, opts));
export const ArrayMaxSize = (max: number, opts?: ValidationOptions) =>
  cv.ArrayMaxSize(max, withMessage((l) => `${l}: no máximo ${max} itens.`, opts));
export const IsIn = (values: readonly unknown[], opts?: ValidationOptions) =>
  cv.IsIn(values as unknown[], withMessage((l) => `${l}: valor inválido. Opções: ${values.join(', ')}.`, opts));
export const Matches = (pattern: RegExp, opts?: ValidationOptions) =>
  cv.Matches(pattern, withMessage((l) => `${l}: formato inválido.`, opts));

/** Largest value of an `int4` column (every id): above it PostgreSQL fails with an overflow (HTTP 500). */
export const MAX_ID = 2_147_483_647;

/** A day that exists (YYYY-MM-DD): the format alone accepts 2026-02-31, which PostgreSQL refuses (HTTP 500). */
export function isCalendarDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}
export const IsCalendarDate = (opts?: ValidationOptions) =>
  cv.ValidateBy({ name: 'isCalendarDate', validator: { validate: isCalendarDate } }, withMessage((l) => `${l}: informe uma data existente no formato AAAA-MM-DD.`, opts));

export const IsISO8601 = (opts?: ValidationOptions) => cv.IsISO8601({}, withMessage((l) => `${l}: informe uma data válida.`, opts));
