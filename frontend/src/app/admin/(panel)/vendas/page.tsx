import type { Metadata } from "next";
import { Suspense } from "react";
import { SalesPage } from "../../../../components/admin/pos/SalesPage";
import { Spinner } from "../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Vendas" };

/**
 * OWNER, MANAGER and SELLER: the API scopes the list (SELLER sees only their own sales, without totals).
 *
 * Reading searchParams renders the route per request. As a static page, Next 16.2 keeps the address of the first
 * load (e.g. ?forma=PIX after F5) as the canonical one, and the "Vendas" menu link would bring old filters back.
 */
export default async function SalesRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await searchParams;
  return (
    <Suspense fallback={<Spinner />}>
      <SalesPage />
    </Suspense>
  );
}
