import { apiFetch } from "./api";

/** Profiles managed by this module. The owner is never listed, created nor edited here. */
export type EmployeeRole = "MANAGER" | "SELLER";

export interface Employee {
  id: number;
  name: string;
  login: string;
  role: EmployeeRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  /** Sent back on every change: a concurrent edit is refused instead of overwritten. */
  version: string;
}

export interface EmployeeStats {
  total: number;
  active: number;
  inactive: number;
  managers: number;
  sellers: number;
}

export interface EmployeePage {
  items: Employee[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  stats: EmployeeStats;
}

export interface EmployeeQuery {
  search?: string;
  role?: EmployeeRole | "all";
  status?: "active" | "inactive" | "all";
  page?: number;
  pageSize?: number;
}

function query(q: object): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : "";
}

const id = (n: number) => encodeURIComponent(String(n));

/** Staff management API (OWNER only — enforced by the backend). Passwords go only in request bodies. */
export const employeesApi = {
  list: (q: EmployeeQuery) => apiFetch<EmployeePage>(`/employees${query(q)}`),
  get: (employeeId: number) => apiFetch<Employee>(`/employees/${id(employeeId)}`),
  create: (body: { name: string; login: string; role: EmployeeRole; password: string; passwordConfirmation: string }) =>
    apiFetch<Employee>("/employees", { method: "POST", body }),
  update: (employeeId: number, body: { name: string; login: string; role: EmployeeRole; version: string; confirmRoleChange?: boolean }) =>
    apiFetch<Employee>(`/employees/${id(employeeId)}`, { method: "PATCH", body }),
  deactivate: (e: Employee) => apiFetch<Employee>(`/employees/${id(e.id)}/deactivate`, { method: "POST", body: { version: e.version } }),
  activate: (e: Employee) => apiFetch<Employee>(`/employees/${id(e.id)}/activate`, { method: "POST", body: { version: e.version } }),
  resetPassword: (employeeId: number, body: { password: string; passwordConfirmation: string }) =>
    apiFetch<Employee>(`/employees/${id(employeeId)}/password`, { method: "POST", body }),
};
