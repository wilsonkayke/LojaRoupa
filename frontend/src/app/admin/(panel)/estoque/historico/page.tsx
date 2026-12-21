import type { Metadata } from "next";
import { Suspense } from "react";
import { ManagersOnly } from "../../../../../components/admin/catalog/ManagersOnly";
import { StockHistory } from "../../../../../components/admin/stock/StockHistory";
import { Spinner } from "../../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Histórico de estoque" };

export default function StockHistoryRoute() {
  return (
    <ManagersOnly description="O histórico de movimentações é restrito ao proprietário e ao gerente." backHref="/admin/estoque" backLabel="Voltar para o estoque">
      <Suspense fallback={<Spinner />}>
        <StockHistory />
      </Suspense>
    </ManagersOnly>
  );
}
