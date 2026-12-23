"use client";

import { Menu } from "lucide-react";
import type { AdminUser } from "../../lib/auth";
import { UserMenu } from "./UserMenu";

export function Header({
  user,
  onOpenMobile,
  onLogout,
  loggingOut,
}: {
  user: AdminUser;
  onOpenMobile: () => void;
  onLogout: () => void;
  loggingOut: boolean;
}) {
  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 lg:px-6">
      <button
        type="button"
        onClick={onOpenMobile}
        className="-ml-1 rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
        aria-label="Abrir menu"
        aria-controls="admin-sidebar"
      >
        <Menu className="size-5" aria-hidden />
      </button>
      <div className="ml-auto">
        <UserMenu user={user} onLogout={onLogout} loggingOut={loggingOut} />
      </div>
    </header>
  );
}
