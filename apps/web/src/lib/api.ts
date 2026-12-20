export interface ProjectView {
  id: string;
  name: string;
  createdAt: number;
  status: "creating" | "ready" | "failed";
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  const body = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(body.error ?? `Request failed (${r.status})`);
  return body as T;
}

export const api = {
  projects: () => request<ProjectView[]>("/api/projects"),
  createProject: (name: string) => request<ProjectView>("/api/projects", { method: "POST", body: JSON.stringify({ name }) }),
  exportUrl: (id: string) => `/api/projects/${encodeURIComponent(id)}/export.zip`,
  traceUrl: (id: string) => `/api/projects/${encodeURIComponent(id)}/trace.jsonl`,
};
