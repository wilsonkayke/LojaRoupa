import type { Metadata } from "next";
import { Suspense } from "react";
import { ManagersOnly } from "../../../../../components/admin/catalog/ManagersOnly";
import { ReservationsPage } from "../../../../../components/admin/stock/ReservationsPage";
import { Spinner } from "../../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Reservas de estoque" };

/** Reads searchParams to be rendered per request: see useUrlFilters (a static page brings old filters back from the links). */
export default async function StockReservationsRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await searchParams;
  return (
    <ManagersOnly description="As reservas de estoque são restritas ao proprietário e ao gerente." backHref="/admin/estoque" backLabel="Voltar para o estoque">
      <Suspense fallback={<Spinner />}>
        <ReservationsPage />
      </Suspense>
    </ManagersOnly>
  );
}
