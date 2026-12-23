import { CircleAlert, Info, LoaderCircle, ServerOff, TriangleAlert } from "lucide-react";
import { Button } from "./Button";

export function Spinner({ label = "Carregando…" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-slate-500">
      <LoaderCircle className="size-5 animate-spin text-indigo-600" aria-hidden />
      <span>{label}</span>
    </div>
  );
}

/** Full-screen placeholder shown while the session is verified (no protected content is rendered). */
export function FullPageLoader({ label }: { label?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100">
      <Spinner label={label} />
    </div>
  );
}

export function ErrorState({
  title = "Servidor indisponível",
  description = "Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.",
  onRetry,
}: {
  title?: string;
  description?: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="mx-auto flex max-w-sm flex-col items-center px-6 text-center">
      <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-red-50 text-red-600">
        <ServerOff className="size-6" aria-hidden />
      </span>
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      <p className="mt-1 text-sm text-slate-600">{description}</p>
      {onRetry && (
        <Button variant="secondary" className="mt-5" onClick={onRetry}>
          Tentar novamente
        </Button>
      )}
    </div>
  );
}

const ALERT_STYLES = {
  error: { box: "border-red-200 bg-red-50 text-red-800", Icon: CircleAlert },
  warning: { box: "border-amber-200 bg-amber-50 text-amber-900", Icon: TriangleAlert },
  info: { box: "border-indigo-200 bg-indigo-50 text-indigo-900", Icon: Info },
} as const;

export function Alert({ tone = "error", children }: { tone?: keyof typeof ALERT_STYLES; children: React.ReactNode }) {
  const { box, Icon } = ALERT_STYLES[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-start gap-2 rounded-md border px-3 py-2.5 text-sm ${box}`}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}
