"use client";

import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { EmptyState } from "../ui/Misc";

/** UX gate for management screens. The API enforces the same rule on every request. */
export function ManagersOnly({ children }: { children: React.ReactNode }) {
  const { state } = useAuth();
  if (state.status !== "authenticated") return null;
  if (state.user.role === "SELLER") {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Acesso restrito"
        description="Somente proprietário e gerente podem cadastrar ou editar produtos."
        action={
          <Link href="/admin/produtos" className="text-sm font-medium text-indigo-700 hover:underline">
            Voltar para produtos
          </Link>
        }
      />
    );
  }
  return <>{children}</>;
}
