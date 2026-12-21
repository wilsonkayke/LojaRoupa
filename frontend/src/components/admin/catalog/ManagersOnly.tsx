"use client";

import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { EmptyState } from "../ui/Misc";

/** UX gate for management screens. The API enforces the same rule on every request. */
export function ManagersOnly({
  children,
  description = "Somente proprietário e gerente podem cadastrar ou editar produtos.",
  backHref = "/admin/produtos",
  backLabel = "Voltar para produtos",
}: {
  children: React.ReactNode;
  description?: string;
  backHref?: string;
  backLabel?: string;
}) {
  const { state } = useAuth();
  if (state.status !== "authenticated") return null;
  if (state.user.role === "SELLER") {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Acesso restrito"
        description={description}
        action={
          <Link href={backHref} className="text-sm font-medium text-indigo-700 hover:underline">
            {backLabel}
          </Link>
        }
      />
    );
  }
  return <>{children}</>;
}
