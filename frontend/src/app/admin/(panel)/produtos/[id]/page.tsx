import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ProductDetail } from "../../../../../components/admin/catalog/ProductDetail";
import { Spinner } from "../../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Produto" };

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[1-9]\d{0,9}$/.test(id)) notFound();
  return (
    <Suspense fallback={<Spinner />}>
      <ProductDetail productId={Number(id)} />
    </Suspense>
  );
}
