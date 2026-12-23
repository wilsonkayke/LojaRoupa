import { apiFetch } from "./api";

/** Roles defined by the backend contract. Display only: authorization is enforced by the API. */
export type Role = "OWNER" | "MANAGER" | "SELLER";

export interface AdminUser {
  id: number;
  name: string;
  login: string;
  role: Role;
}

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: "Proprietário",
  MANAGER: "Gerente",
  SELLER: "Vendedor",
};

export function roleLabel(role: string): string {
  return ROLE_LABELS[role as Role] ?? "Perfil desconhecido";
}

export function login(loginName: string, password: string): Promise<AdminUser> {
  return apiFetch<AdminUser>("/auth/login", { method: "POST", body: { login: loginName, password }, handleUnauthorized: true });
}

export function fetchSession(): Promise<AdminUser> {
  return apiFetch<AdminUser>("/auth/me", { handleUnauthorized: true });
}

export function logout(): Promise<void> {
  return apiFetch<void>("/auth/logout", { method: "POST", handleUnauthorized: true });
}

/**
 * Post-login destination. Only internal admin paths are accepted, so a crafted
 * ?next= cannot redirect to another site (open redirect).
 */
export function safeAdminPath(next: string | null | undefined): string {
  if (!next || !/^\/admin(\/[A-Za-z0-9_\-/]*)?$/.test(next) || next.includes("//")) return "/admin";
  if (next === "/admin/login" || next.startsWith("/admin/login/")) return "/admin";
  return next;
}
