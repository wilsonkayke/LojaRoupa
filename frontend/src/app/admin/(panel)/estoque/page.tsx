import type { Metadata } from "next";
import { Suspense } from "react";
import { StockPage } from "../../../../components/admin/stock/StockPage";
import { Spinner } from "../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Estoque" };

export default function StockRoute() {
  return (
    <Suspense fallback={<Spinner />}>
      <StockPage />
    </Suspense>
  );
}
