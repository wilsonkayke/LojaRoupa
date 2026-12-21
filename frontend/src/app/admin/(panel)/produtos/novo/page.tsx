import type { Metadata } from "next";
import { Suspense } from "react";
import { ManagersOnly } from "../../../../../components/admin/catalog/ManagersOnly";
import { ProductForm } from "../../../../../components/admin/catalog/ProductForm";
import { Spinner } from "../../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Novo produto" };

export default function NewProductPage() {
  return (
    <ManagersOnly>
      <Suspense fallback={<Spinner />}>
        <ProductForm />
      </Suspense>
    </ManagersOnly>
  );
}
