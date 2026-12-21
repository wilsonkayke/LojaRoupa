"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, UNAUTHORIZED_EVENT } from "../../lib/api";
import { fetchSession, logout as apiLogout, type AdminUser } from "../../lib/auth";

type AuthState =
  | { status: "loading"; user: null }
  | { status: "authenticated"; user: AdminUser }
  | { status: "unauthenticated"; user: null; reason: "none" | "expired" | "logout" }
  | { status: "error"; user: null };

interface AuthContextValue {
  state: AuthState;
  /** Re-checks the session with the backend (e.g. retry after the server was down). */
  refresh: () => void;
  /** Stores the user returned by POST /auth/login (no extra /auth/me round trip). */
  signedIn: (user: AdminUser) => void;
  /** Ends every session of the user on the backend. Resolves false if the server could not be reached. */
  signOut: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Revalidate when the tab regains focus, at most this often. */
const REVALIDATE_MS = 5 * 60_000;

// One in-flight /auth/me at a time (also absorbs React Strict Mode double effects).
let inflight: Promise<AdminUser> | null = null;
function probeSession(): Promise<AdminUser> {
  inflight ??= fetchSession().finally(() => {
    inflight = null;
  });
  return inflight;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading", user: null });
  const lastCheck = useRef(0);

  const check = useCallback((quiet: boolean) => {
    lastCheck.current = Date.now();
    probeSession().then(
      (user) => setState({ status: "authenticated", user }),
      (err: unknown) => {
        if (err instanceof ApiError && err.kind === "unauthorized") {
          setState((prev) => ({
            status: "unauthenticated",
            user: null,
            reason: prev.status === "authenticated" ? "expired" : "none",
          }));
        } else if (!quiet) {
          setState({ status: "error", user: null });
        }
        // quiet revalidation + server unreachable: keep the current state.
      },
    );
  }, []);

  useEffect(() => {
    check(false);
  }, [check]);

  useEffect(() => {
    const onUnauthorized = () =>
      setState((prev) => (prev.status === "authenticated" ? { status: "unauthenticated", user: null, reason: "expired" } : prev));
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastCheck.current > REVALIDATE_MS) check(true);
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [check]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      refresh: () => {
        setState({ status: "loading", user: null });
        check(false);
      },
      signedIn: (user) => {
        lastCheck.current = Date.now();
        setState({ status: "authenticated", user });
      },
      signOut: async () => {
        try {
          await apiLogout();
        } catch (err) {
          // 401: the session was already invalid, which is the goal of logging out.
          if (!(err instanceof ApiError && err.kind === "unauthorized")) return false;
        }
        setState({ status: "unauthenticated", user: null, reason: "logout" });
        return true;
      },
    }),
    [state, check],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
