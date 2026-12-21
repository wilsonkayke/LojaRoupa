"use client";

import { useCallback, useEffect, useState } from "react";
import { cashApi, type CurrentCash } from "../../../lib/cash";
import { errorMessage } from "../../../lib/errors";

/** Current cash session as the API allows this operator to see it. */
export function useCurrentCash() {
  const [data, setData] = useState<CurrentCash | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let alive = true;
    cashApi.current().then(
      (r) => {
        if (!alive) return;
        setData(r);
        setError(null);
      },
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  return { data, error, reload };
}
