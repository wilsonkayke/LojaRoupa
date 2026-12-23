import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../auth/password.service.js';

/**
 * Password rules for accounts created or reset by the owner: the same policy
 * as the first-owner bootstrap (scripts/create-owner.ts). Returns the pt-BR
 * message of the first broken rule, or null. Never logs nor echoes the value.
 */
export function passwordPolicyError(password: string, confirmation: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `A senha deve ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`;
  if (password.length > PASSWORD_MAX_LENGTH) return `A senha deve ter no máximo ${PASSWORD_MAX_LENGTH} caracteres.`;
  if (password.trim() !== password) return 'A senha não pode começar nem terminar com espaços.';
  if (password !== confirmation) return 'A confirmação não confere com a senha.';
  return null;
}
