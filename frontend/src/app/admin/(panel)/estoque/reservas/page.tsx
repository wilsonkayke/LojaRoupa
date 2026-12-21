import type { Metadata } from "next";
import { Suspense } from "react";
import { ManagersOnly } from "../../../../../components/admin/catalog/ManagersOnly";
import { ReservationsPage } from "../../../../../components/admin/stock/ReservationsPage";
import { Spinner } from "../../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Reservas de estoque" };

export default function StockReservationsRoute() {
  return (
    <ManagersOnly description="As reservas de estoque são restritas ao proprietário e ao gerente." backHref="/admin/estoque" backLabel="Voltar para o estoque">
      <Suspense fallback={<Spinner />}>
        <ReservationsPage />
      </Suspense>
    </ManagersOnly>
  );
}
