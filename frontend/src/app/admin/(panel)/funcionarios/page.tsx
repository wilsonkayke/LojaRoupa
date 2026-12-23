import type { Metadata } from "next";
import { EmployeesRoute } from "../../../../components/admin/employees/EmployeesPage";

export const metadata: Metadata = { title: "Funcionários" };

/** OWNER only. The API authorizes every /employees request on its own. */
export default function EmployeesPageRoute() {
  return <EmployeesRoute />;
}
