import type { Metadata } from "next";
import { Suspense } from "react";
import { ProductList } from "../../../../components/admin/catalog/ProductList";
import { Spinner } from "../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Produtos" };

/** Reads searchParams to be rendered per request: see useUrlFilters (a static page brings old filters back from the menu). */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await searchParams;
  return (
    <Suspense fallback={<Spinner />}>
      <ProductList />
    </Suspense>
  );
}
