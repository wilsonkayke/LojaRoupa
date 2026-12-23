import type { Metadata } from "next";
import { CategoriesPage } from "../../../../components/admin/catalog/CategoriesPage";

export const metadata: Metadata = { title: "Categorias" };

export default function CategoriesRoute() {
  return <CategoriesPage />;
}
