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

export interface Budget {
  maxTurns: number;
  maxTokens: number;
  maxWallMs: number;
  maxCostUsd: number;
}
export interface SpendState {
  spentUsd: number;
  ceilingUsd: number;
  remainingUsd: number;
  fraction: number;
  warn: boolean;
  blocked: boolean;
}
export interface PublicSettings {
  apiKeySet: boolean;
  apiKeyHint?: string;
  apiKeySource?: "settings" | "environment";
  model: string;
  models: string[];
  monthlyCeilingUsd: number;
  perRun: Budget;
  spend: SpendState;
}
export interface SettingsPatch {
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string;
  monthlyCeilingUsd?: number;
  perRun?: Partial<Budget>;
}

export const settingsApi = {
  get: () => request<PublicSettings>("/api/settings"),
  update: (patch: SettingsPatch) => request<PublicSettings>("/api/settings", { method: "PATCH", body: JSON.stringify(patch) }),
};
