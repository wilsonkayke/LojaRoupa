import type { Metadata } from "next";
import { AuthProvider } from "../../components/admin/AuthProvider";

export const metadata: Metadata = {
  title: { default: "Painel administrativo", template: "%s · Painel administrativo" },
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

/** Admin area: independent of the public site (no navbar, footer or WhatsApp button). */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-100 font-sans text-slate-900 antialiased [color-scheme:light]">
      <AuthProvider>{children}</AuthProvider>
    </div>
  );
}
