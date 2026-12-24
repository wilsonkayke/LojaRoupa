import type { Metadata } from "next";
import { Suspense } from "react";
import { StockPage } from "../../../../components/admin/stock/StockPage";
import { Spinner } from "../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Estoque" };

/** Reads searchParams to be rendered per request: see useUrlFilters (a static page brings old filters back from the menu). */
export default async function StockRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await searchParams;
  return (
    <Suspense fallback={<Spinner />}>
      <StockPage />
    </Suspense>
  );
}
