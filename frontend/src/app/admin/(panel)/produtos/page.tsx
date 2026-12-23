import type { Metadata } from "next";
import { Suspense } from "react";
import { ProductList } from "../../../../components/admin/catalog/ProductList";
import { Spinner } from "../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Produtos" };

export default function ProductsPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <ProductList />
    </Suspense>
  );
}
