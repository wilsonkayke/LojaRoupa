import { ApiError } from "./api";

/** User-facing message for any failed request. */
export function errorMessage(err: unknown, fallback = "Não foi possível concluir a operação."): string {
  if (err instanceof ApiError) {
    if (err.kind === "network") return "Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.";
    if (err.kind === "forbidden") return "Você não tem permissão para realizar esta ação.";
    if (err.kind === "unauthorized") return "Sua sessão expirou. Entre novamente.";
    if (err.kind === "rate_limited") return "Muitas requisições em sequência. Aguarde um instante e tente novamente.";
    if (err.kind === "server") return "O servidor encontrou um problema. Tente novamente em instantes.";
    if (err.messages.length) return err.messages.join(" ");
    if (err.kind === "not_found") return "Registro não encontrado.";
  }
  return fallback;
}
