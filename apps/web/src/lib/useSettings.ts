import { useCallback, useEffect, useState } from "react";
import { settingsApi, type PublicSettings } from "./api";

/** Settings and this month's spend. Refetch after each run so the meter stays true. */
export function useSettings(refreshKey: unknown) {
  const [settings, setSettings] = useState<PublicSettings>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    try {
      setSettings(await settingsApi.get());
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "unknown error");
    }
  }, []);
  useEffect(() => void refresh(), [refresh, refreshKey]);
  return { settings, error, refresh, set: setSettings };
}
