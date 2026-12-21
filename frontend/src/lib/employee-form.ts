/**
 * Client-side checks for the staff forms (no imports: tested with node --test).
 * They only give early feedback: the API applies the same rules and is the
 * authority (including unique logins under concurrency).
 */

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;
export const NAME_MAX_LENGTH = 120;
export const LOGIN_PATTERN = /^[a-z0-9._-]{3,64}$/;

/** Same normalization as the server and the login screen. */
export function normalizeLogin(login: string): string {
  return login.trim().toLowerCase();
}

export function collapseName(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ");
}

export function nameError(name: string): string | undefined {
  const n = collapseName(name);
  if (!n) return "Informe o nome completo.";
  if (n.length < 2) return "Informe o nome completo (pelo menos 2 caracteres).";
  if (n.length > NAME_MAX_LENGTH) return `O nome deve ter no máximo ${NAME_MAX_LENGTH} caracteres.`;
  return undefined;
}

export function loginError(login: string): string | undefined {
  const l = normalizeLogin(login);
  if (!l) return "Informe o login.";
  if (!LOGIN_PATTERN.test(l)) return "Use de 3 a 64 caracteres: letras minúsculas sem acento, números, ponto, hífen ou sublinhado.";
  return undefined;
}

export function passwordErrors(password: string, confirmation: string): { password?: string; confirmation?: string } {
  const out: { password?: string; confirmation?: string } = {};
  if (!password) out.password = "Informe a senha.";
  else if (password.length < PASSWORD_MIN_LENGTH) out.password = `A senha deve ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`;
  else if (password.length > PASSWORD_MAX_LENGTH) out.password = `A senha deve ter no máximo ${PASSWORD_MAX_LENGTH} caracteres.`;
  else if (password.trim() !== password) out.password = "A senha não pode começar nem terminar com espaços.";
  if (!confirmation) out.confirmation = "Confirme a senha.";
  else if (confirmation !== password) out.confirmation = "A confirmação não confere com a senha.";
  return out;
}

export const ROLE_HELP: Record<"MANAGER" | "SELLER", string> = {
  MANAGER: "Gerente: catálogo, estoque, PDV e valores financeiros autorizados (custos e margens). Não gerencia funcionários.",
  SELLER: "Vendedor: PDV e consulta de produtos e disponibilidade. Desconto de até 5%. Não vê custos nem margens e não altera catálogo, estoque ou funcionários.",
};
