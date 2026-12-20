import { useCallback, useEffect, useState } from "react";
import { api, type ProjectView } from "./api";

/** The project list, refreshed while any project is still being set up. */
export function useProjects() {
  const [projects, setProjects] = useState<ProjectView[]>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    try {
      setProjects(await api.projects());
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "unknown error");
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);
  const anyCreating = projects?.some((p) => p.status === "creating");
  useEffect(() => {
    if (!anyCreating) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
  }, [anyCreating, refresh]);
  return { projects, error, refresh };
}
