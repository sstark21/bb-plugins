// Data of the page: loaded once per key and again when the server says it changed.
import { useCallback, useEffect, useState } from "react";
import { useRealtime } from "@get-bb/plugin-sdk/app";

export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [data, setData] = useState<{ key: string; value: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    load().then(
      (value) => (setData({ key, value }), setError(null)),
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(reload, [reload]);
  useRealtime("changed", reload);
  return { data: data?.key === key ? data.value : null, error, reload };
}
