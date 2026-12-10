// Lecture d'un fichier Markdown à frontmatter YAML, sans jamais toucher au corps.
import { parseDocument } from "yaml";

/**
 * Sépare le frontmatter et le corps.
 * Retourne { data, body, bodyStartLine, error } ; bodyStartLine est 1-indexé.
 * error est rempli si le YAML est illisible (Claude Code ignore alors le fichier).
 */
export function parseFrontmatter(text) {
  const src = text.replace(/^﻿/, "");
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!m) {
    return { data: {}, body: src, bodyStartLine: 1, hasFrontmatter: false, error: null };
  }
  const fmText = m[1];
  const bodyStartLine = fmText.split("\n").length + 3; // ligne ---, lignes yaml, ligne ---
  const body = src.slice(m[0].length);
  const doc = parseDocument(fmText, { prettyErrors: true });
  if (doc.errors.length) {
    const e = doc.errors[0];
    const line = e.linePos?.[0]?.line ? e.linePos[0].line + 1 : null;
    return { data: {}, body, bodyStartLine, hasFrontmatter: true,
      error: { message: e.message.split("\n")[0], line } };
  }
  const data = doc.toJS() ?? {};
  return { data: typeof data === "object" && !Array.isArray(data) ? data : {}, body, bodyStartLine,
    hasFrontmatter: true, error: null };
}

/** Normalise une valeur « liste » : "A, B" ou ["A", "B"] → ["A", "B"]. */
export function toList(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return splitTopLevel(String(v));
}

/** Découpe sur les virgules qui ne sont pas entre parenthèses : "Agent(a, b), Read" → 2 éléments. */
function splitTopLevel(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** "Agent(worker, researcher)" → { tool: "Agent", args: ["worker", "researcher"] } */
export function parseTool(entry) {
  const m = String(entry).match(/^\s*([\w.-]+)\s*(?:\((.*)\))?\s*$/);
  if (!m) return { tool: String(entry).trim(), args: [] };
  return { tool: m[1], args: m[2] ? m[2].split(",").map((x) => x.trim()).filter(Boolean) : [] };
}

/** Une entrée de calls/next : "test-runner" ou "test-runner: run tests" ou { test-runner: "run tests" }. */
export function parseLinkEntry(entry) {
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const [k, v] = Object.entries(entry)[0] ?? [];
    return k ? { target: String(k).trim(), note: v == null ? null : String(v) } : null;
  }
  const s = String(entry ?? "").trim();
  if (!s) return null;
  const i = s.indexOf(":");
  if (i === -1) return { target: s, note: null };
  return { target: s.slice(0, i).trim(), note: s.slice(i + 1).trim() || null };
}
