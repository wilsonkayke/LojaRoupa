"use client";

import { useCallback, useEffect, useState } from "react";
import { patchSearch } from "../../lib/url-filters";

/** Returns false when the address was already that one. */
function goTo(search: string) {
  if (search === window.location.search) return false;
  window.history.replaceState(null, "", `${window.location.pathname}${search}`);
  return true;
}

/**
 * Changes the filters kept in the query string; Next keeps useSearchParams in sync with the History API.
 *
 * Not router.replace: after opening or reloading a page with filters, Next 16.2 could take that address as the
 * canonical one of the route and silently send every later replace back to it. For the same reason the route's
 * page.tsx must read searchParams. Always starts from location, so quick consecutive changes are never lost.
 */
export function useUrlFilters() {
  /** Goes back to the first page, unless the patch sets the page. */
  const update = useCallback((patch: Record<string, string | null>) => goTo(patchSearch(window.location.search, { pagina: null, ...patch })), []);
  /** Removes every parameter. */
  const clear = useCallback(() => goTo(""), []);
  return { update, clear };
}

/**
 * Text of a typed field (search, number or date), sent after a pause in typing. Follows the URL when it changes for another reason
 * (menu link, back button, cleared filters), and never overwrites what is being typed.
 */
export function useSearchText(current: string, send: (text: string) => void, delay: number) {
  const [state, setState] = useState({ url: current, sent: current, text: current });
  if (state.url !== current) setState({ url: current, sent: current, text: current === state.sent ? state.text : current });

  const text = state.text;
  const typed = text.trim();
  useEffect(() => {
    if (typed === current) return;
    const t = setTimeout(() => {
      setState((s) => ({ ...s, sent: typed }));
      send(typed);
    }, delay);
    return () => clearTimeout(t);
  }, [typed, current, send, delay]);

  const setText = useCallback((value: string) => setState((s) => ({ ...s, text: value })), []);
  return [text, setText] as const;
}
