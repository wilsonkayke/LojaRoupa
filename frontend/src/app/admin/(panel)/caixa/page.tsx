import type { Metadata } from "next";
import { CashPage } from "../../../../components/admin/cash/CashPage";

export const metadata: Metadata = { title: "Caixa" };

/** OWNER, MANAGER and SELLER. Financial data is filtered by the API per profile. */
export default function CashRoute() {
  return <CashPage />;
}
