import { describe, expect, it } from "vitest";
import { buildTree, languageFor } from "../src/lib/tree";

const f = (path: string) => ({ path, type: "file" as const, size: 1 });
const d = (path: string) => ({ path, type: "dir" as const, size: 0 });
const shape = (nodes: ReturnType<typeof buildTree>): unknown[] => nodes.map((n) => (n.type === "dir" ? { [n.name + "/"]: shape(n.children) } : n.name + (n.deleted ? " (deleted)" : "")));

describe("file tree", () => {
  it("nests paths, folders first, then A to Z", () => {
    const t = buildTree([f("package.json"), d("src"), f("src/server.ts"), f("src/db.ts"), d("web"), f("web/src/App.tsx"), f("README.md")]);
    expect(shape(t)).toEqual([{ "src/": ["db.ts", "server.ts"] }, { "web/": [{ "src/": ["App.tsx"] }] }, "package.json", "README.md"]);
  });
  it("creates missing parent folders, and keeps files deleted in this session, marked", () => {
    const t = buildTree([f("a/b/c.ts")], ["a/old.ts", "gone.txt"]);
    expect(shape(t)).toEqual([{ "a/": [{ "b/": ["c.ts"] }, "old.ts (deleted)"] }, "gone.txt (deleted)"]);
  });
  it("does not list a file twice", () => {
    expect(shape(buildTree([f("x.ts")], ["x.ts"]))).toEqual(["x.ts"]);
  });
  it("picks a language from the file name", () => {
    expect(languageFor("src/App.tsx")).toBe("typescript");
    expect(languageFor("migrations/0001_init.sql")).toBe("sql");
    expect(languageFor("scripts/verify.sh")).toBe("bash");
    expect(languageFor("Dockerfile")).toBe("dockerfile");
    expect(languageFor("LICENSE")).toBeUndefined();
    expect(languageFor(".gitignore")).toBeUndefined();
  });
});
