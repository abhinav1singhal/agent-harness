import type { ProcessView } from "./state";

/** The preview may only show an app on this machine. Anything else from an event is ignored. */
export function safePreviewUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:") return undefined;
    return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export type PreviewView =
  | { kind: "none" }
  | { kind: "starting" }
  | { kind: "running"; url: string }
  | { kind: "crashed"; detail?: string }
  | { kind: "stopped" };

export function previewView(p: ProcessView | undefined): PreviewView {
  if (!p) return { kind: "none" };
  if (p.status === "starting") return { kind: "starting" };
  if (p.status === "crashed") return { kind: "crashed", detail: p.detail };
  if (p.status === "stopped") return { kind: "stopped" };
  const url = safePreviewUrl(p.url);
  return url ? { kind: "running", url } : { kind: "starting" };
}
