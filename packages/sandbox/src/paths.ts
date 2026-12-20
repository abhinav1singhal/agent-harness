import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { posix } from "node:path";
import { SandboxError } from "./types";

/**
 * Resolve a workspace-relative path on the host and refuse anything that leaves the workspace,
 * including through `..`, absolute paths and symlinks. Writes to .git are refused (FR-15).
 */
export function guardLocalPath(root: string, rel: string, opts: { write?: boolean } = {}): string {
  if (rel.includes("\0")) throw new SandboxError("Path contains a null byte");
  const realRoot = realpathSync(root);
  const abs = resolve(realRoot, isAbsolute(rel) ? "." + sep + rel : rel);
  if (abs !== realRoot && !abs.startsWith(realRoot + sep)) throw new SandboxError(`Path escapes the workspace: ${rel}`);
  // The deepest existing ancestor must resolve (through symlinks) to somewhere inside the workspace.
  let probe = abs;
  while (!existsSync(probe)) probe = dirname(probe);
  const realProbe = realpathSync(probe);
  if (realProbe !== realRoot && !realProbe.startsWith(realRoot + sep)) {
    throw new SandboxError(`Path escapes the workspace through a link: ${rel}`);
  }
  if (opts.write) assertNotGit(abs.slice(realRoot.length + 1));
  return abs;
}

function assertNotGit(relFromRoot: string) {
  const first = relFromRoot.split(sep)[0];
  if (first === ".git") throw new SandboxError("Writing inside .git is not allowed");
}

/** Same rules for a path inside a container, where the workspace is a fixed directory. */
export function guardPosixPath(root: string, rel: string, opts: { write?: boolean } = {}): string {
  if (rel.includes("\0")) throw new SandboxError("Path contains a null byte");
  const abs = posix.resolve(root, posix.isAbsolute(rel) ? "." + rel : rel);
  if (abs !== root && !abs.startsWith(root + "/")) throw new SandboxError(`Path escapes the workspace: ${rel}`);
  if (opts.write) assertNotGit(abs.slice(root.length + 1).replaceAll("/", sep));
  return abs;
}

export const joinWorkspace = join;
