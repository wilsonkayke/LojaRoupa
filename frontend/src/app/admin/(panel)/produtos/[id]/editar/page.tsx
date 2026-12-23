import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ManagersOnly } from "../../../../../../components/admin/catalog/ManagersOnly";
import { ProductForm } from "../../../../../../components/admin/catalog/ProductForm";
import { Spinner } from "../../../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Editar produto" };

export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[1-9]\d{0,9}$/.test(id)) notFound();
  return (
    <ManagersOnly>
      <Suspense fallback={<Spinner />}>
        <ProductForm productId={Number(id)} />
      </Suspense>
    </ManagersOnly>
  );
}
