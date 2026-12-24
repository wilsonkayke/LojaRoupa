import { ArgumentsHost, BadRequestException, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { fieldLabel } from './validation.js';

const ITEM_LABELS: Record<string, string> = {
  variants: 'Variação',
  newVariants: 'Nova variação',
  variantChanges: 'Alteração de variação',
  images: 'Imagem',
  kitComponents: 'Componente',
  categoryIds: 'Categoria',
  items: 'Item',
  components: 'Componente',
  payments: 'Pagamento',
};

/** "variants.0.costPrice.Preço…" → "Variação 1: Preço…" (Nest prefixes nested messages with their path). */
function translatePath(path: string): string {
  const parts = path.split('.');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const next = parts[i + 1];
    if (next !== undefined && /^\d+$/.test(next)) {
      out.push(`${ITEM_LABELS[p] ?? fieldLabel(p)} ${Number(next) + 1}`);
      i++;
    } else out.push(fieldLabel(p));
  }
  return out.join(' › ');
}

export function translateValidationMessage(raw: string): string {
  let m = /^(?:(.*)\.)?property (\S+) should not exist$/.exec(raw);
  if (m) return `${m[1] ? `${translatePath(m[1])}: ` : ''}o campo "${m[2]}" não é permitido.`;
  m = /^(?:(.*)\.)?nested property (\S+) must be either object or array$/.exec(raw);
  if (m) return `${m[1] ? `${translatePath(m[1])}: ` : ''}${fieldLabel(m[2]!)} está em formato inválido.`;
  if (/numeric string is expected/.test(raw)) return 'Identificador inválido na URL.';
  // Nested decorator messages: a dotted path (identifiers and indexes) before a capitalized message.
  m = /^((?:[A-Za-z]+\.(?:\d+\.)?)+)(\p{Lu}.*)$/u.exec(raw);
  if (m) return `${translatePath(m[1]!.slice(0, -1))}: ${m[2]}`;
  return raw;
}

/**
 * Scoped to the catalog controllers: translates the validation messages
 * produced by the global ValidationPipe (and ParseIntPipe) to pt-BR, keeping
 * the response shape { statusCode, message, error }. Other errors pass through.
 */
@Catch(BadRequestException)
export class CatalogErrorsFilter implements ExceptionFilter {
  catch(exception: BadRequestException, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const body = exception.getResponse();
    if (typeof body !== 'object' || body === null) {
      res.status(400).json({ statusCode: 400, message: translateValidationMessage(String(body)), error: 'Dados inválidos' });
      return;
    }
    const b = body as Record<string, unknown>;
    const message = Array.isArray(b.message)
      ? b.message.map((x) => translateValidationMessage(String(x)))
      : typeof b.message === 'string'
        ? translateValidationMessage(b.message)
        : b.message;
    res.status(400).json({ ...b, message, error: b.code ? b.error : 'Dados inválidos' });
  }
}
