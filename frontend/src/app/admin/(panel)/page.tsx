import type { Metadata } from "next";
import { Dashboard } from "../../../components/admin/Dashboard";

export const metadata: Metadata = { title: "Visão geral" };

export default function AdminHomePage() {
  return <Dashboard />;
}
