import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "../../../../components/admin/LoginForm";
import { FullPageLoader } from "../../../../components/admin/ui/States";

export const metadata: Metadata = { title: "Entrar" };

export default function LoginPage() {
  return (
    <Suspense fallback={<FullPageLoader />}>
      <LoginForm />
    </Suspense>
  );
}
