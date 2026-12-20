export interface FlatEntry {
  path: string;
  type: "file" | "dir";
  size: number;
}
export interface TreeNode {
  name: string;
  path: string;
  type: "file" | "dir";
  children: TreeNode[];
  deleted?: boolean;
}

/** Folders first, then files, each A to Z. Deleted files from this session are kept in place, marked. */
export function buildTree(entries: FlatEntry[], deleted: string[] = []): TreeNode[] {
  const root: TreeNode = { name: "", path: "", type: "dir", children: [] };
  const ensureDir = (parts: string[]): TreeNode => {
    let cur = root;
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let next = cur.children.find((c) => c.path === path);
      if (!next) cur.children.push((next = { name, path, type: "dir", children: [] }));
      cur = next;
    });
    return cur;
  };
  const addFile = (path: string, isDeleted: boolean) => {
    const parts = path.split("/");
    const dir = ensureDir(parts.slice(0, -1));
    if (!dir.children.some((c) => c.path === path)) dir.children.push({ name: parts.at(-1)!, path, type: "file", children: [], deleted: isDeleted || undefined });
  };
  for (const e of entries) (e.type === "dir" ? ensureDir(e.path.split("/")) : addFile(e.path, false));
  for (const p of deleted) addFile(p, true);
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

const LANGS: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", css: "css", html: "xml", xml: "xml", svg: "xml", sql: "sql", md: "markdown", sh: "bash", yml: "yaml", yaml: "yaml",
};
export function languageFor(path: string): string | undefined {
  const name = path.split("/").at(-1)!;
  if (name === "Dockerfile") return "dockerfile";
  const ext = name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "";
  return LANGS[ext];
}
