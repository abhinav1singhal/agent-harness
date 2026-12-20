import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { useEffect, useMemo, useState } from "react";
import { buildTree, languageFor, type FlatEntry, type TreeNode } from "../lib/tree";
import type { ViewState } from "../lib/state";

for (const [name, lang] of Object.entries({ bash, css, javascript, json, markdown, sql, typescript, xml, yaml })) hljs.registerLanguage(name, lang);

interface FileData {
  path: string;
  content: string;
  truncated: boolean;
  binary: boolean;
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${r.status})`);
  return (await r.json()) as T;
}

const BADGE = { write: "new/changed", edit: "changed", delete: "deleted" } as const;

/** The project's files exactly as they are in the container, with what changed since the last commit marked (FR-9). */
export function Code({ projectId, state }: { projectId: string; state: ViewState }) {
  const [entries, setEntries] = useState<FlatEntry[]>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [file, setFile] = useState<FileData>();
  const [fileError, setFileError] = useState<string>();
  const version = state.filesVersion;

  // Reload the tree when files change, but not on every keystroke-sized burst.
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      getJson<FlatEntry[]>(`/api/projects/${projectId}/tree`)
        .then((e) => !cancelled && (setEntries(e), setError(undefined)))
        .catch((e: Error) => !cancelled && setError(e.message));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [projectId, version]);

  useEffect(() => {
    setOpen(undefined);
    setFile(undefined);
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getJson<FileData>(`/api/projects/${projectId}/file?path=${encodeURIComponent(open)}`)
      .then((f) => !cancelled && (setFile(f), setFileError(undefined)))
      .catch((e: Error) => !cancelled && (setFile(undefined), setFileError(e.message)));
    return () => {
      cancelled = true;
    };
  }, [projectId, open, version]);

  const deleted = Object.entries(state.changed).filter(([, k]) => k === "delete").map(([p]) => p);
  const tree = useMemo(() => buildTree(entries ?? [], deleted), [entries, deleted.join("\n")]);

  if (error && !entries) return <div className="empty">Could not load the files: {error}</div>;
  if (!entries) return <div className="empty">Loading files…</div>;
  if (!entries.length && !deleted.length) return <div className="empty">No files yet. They appear here as the agent writes them.</div>;

  return (
    <div className="code">
      <nav className="filetree" aria-label="Files">
        <Nodes nodes={tree} depth={0} open={open} onOpen={setOpen} changed={state.changed} />
      </nav>
      <div className="viewer">
        {!open && <div className="empty">Pick a file to read it.</div>}
        {open && <div className="viewer-path">{open}</div>}
        {fileError && <div className="banner bad">{fileError}</div>}
        {file && <Viewer file={file} />}
      </div>
    </div>
  );
}

function Nodes({ nodes, depth, open, onOpen, changed }: { nodes: TreeNode[]; depth: number; open?: string; onOpen: (p: string) => void; changed: ViewState["changed"] }) {
  return (
    <ul>
      {nodes.map((n) =>
        n.type === "dir" ? (
          <Dir key={n.path} node={n} depth={depth} open={open} onOpen={onOpen} changed={changed} />
        ) : (
          <li key={n.path}>
            <button className={`node file${open === n.path ? " active" : ""}${n.deleted ? " deleted" : ""}`} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => !n.deleted && onOpen(n.path)} disabled={n.deleted}>
              {n.name}
              {changed[n.path] && <span className={`badge ${changed[n.path]}`}>{BADGE[changed[n.path]!]}</span>}
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

function Dir({ node, depth, open, onOpen, changed }: { node: TreeNode; depth: number; open?: string; onOpen: (p: string) => void; changed: ViewState["changed"] }) {
  const [expanded, setExpanded] = useState(depth < 1 || (!!open && open.startsWith(node.path + "/")));
  const touched = Object.keys(changed).some((p) => p.startsWith(node.path + "/"));
  return (
    <li>
      <button className="node dir" style={{ paddingLeft: 8 + depth * 14 }} onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
        {expanded ? "▾" : "▸"} {node.name}
        {touched && !expanded && <span className="dot" aria-label="contains changes" />}
      </button>
      {expanded && <Nodes nodes={node.children} depth={depth + 1} open={open} onOpen={onOpen} changed={changed} />}
    </li>
  );
}

function Viewer({ file }: { file: FileData }) {
  const html = useMemo(() => {
    if (file.binary) return "";
    const lang = languageFor(file.path);
    return lang && hljs.getLanguage(lang) ? hljs.highlight(file.content, { language: lang, ignoreIllegals: true }).value : escapeHtml(file.content);
  }, [file]);
  if (file.binary) return <div className="empty">This is a binary file, so it is not shown.</div>;
  return (
    <>
      {file.truncated && <div className="banner warn">This file is large. Showing the first part only.</div>}
      <pre className="source"><code dangerouslySetInnerHTML={{ __html: html }} /></pre>
    </>
  );
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
