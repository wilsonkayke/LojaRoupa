import type { EmployeeRole } from "../../../lib/employees";
import { Badge } from "../ui/Misc";

export const EMPLOYEE_ROLE_LABEL: Record<EmployeeRole, string> = { MANAGER: "Gerente", SELLER: "Vendedor" };

export function RoleBadge({ role }: { role: EmployeeRole }) {
  return <Badge tone={role === "MANAGER" ? "indigo" : "neutral"}>{EMPLOYEE_ROLE_LABEL[role]}</Badge>;
}

export function EmployeeStatusBadge({ active }: { active: boolean }) {
  return <Badge tone={active ? "green" : "slate"}>{active ? "Ativo" : "Inativo"}</Badge>;
}

export const dateFormat = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
