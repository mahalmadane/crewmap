// Relier beaucoup d'agents d'un coup : crewmap installe une skill (/crewmap-relier) que l'on lance dans
// Claude Code. Claude lit la liste courte (--brief), propose les liens, et écrit ceux que l'utilisateur
// valide avec `crewmap link`. crewmap lui-même n'utilise pas d'IA.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "./graph.js";
import { addLink, EditError } from "./edit.js";

const TEMPLATE = fileURLToPath(new URL("./skill-relier.md", import.meta.url));
export const SKILL_NAME = "crewmap-relier";

/**
 * Commande à écrire dans la skill pour relancer ce crewmap-ci : `crewmap` s'il est installé, `npx` s'il a été
 * lancé par npx (dossier temporaire), sinon le chemin de ce fichier (copie locale, développement).
 */
export function commandFor(binPath, { onPath = false, node = process.execPath } = {}) {
  if (onPath) return "crewmap";
  if (/[\\/]_npx[\\/]/.test(binPath)) return "npx -y crewmap@latest";
  // Chemin complet de Node : `node` n'est pas toujours dans le PATH du shell de Claude Code (nvm…).
  const q = (p) => (/\s/.test(p) ? `"${p}"` : p);
  return `${q(node)} ${q(binPath)}`;
}

/** Installe (ou met à jour) .claude/skills/crewmap-relier/SKILL.md dans `root`. */
export async function installSkill(root, { command }) {
  const path = join(root, ".claude", "skills", SKILL_NAME, "SKILL.md");
  const text = (await readFile(TEMPLATE, "utf8")).replaceAll("{{CREWMAP}}", command);
  let old = null;
  try { old = await readFile(path, "utf8"); } catch { /* pas encore installée */ }
  if (old === text) return { path, status: "same" };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return { path, status: old == null ? "created" : "updated" };
}

/** Vue courte du dossier, pour qu'un modèle juge les liens sans lire chaque fichier. */
export async function brief(root, opts = {}) {
  const g = await buildGraph(root, opts);
  const cut = (t, n) => { const x = String(t ?? "").replace(/\s+/g, " ").trim(); return x.length > n ? x.slice(0, n) + "…" : x; };
  const agents = g.nodes.filter((n) => n.kind === "agent");
  return {
    root: g.root,
    projects: g.projects.map((p) => p.key),
    agents: agents.map((n) => ({
      id: n.id, name: n.ref ?? n.id, project: n.project ?? "", file: n.file, description: cut(n.description, 300),
      model: n.model, tools: [...new Set((n.tools ?? []).map((t) => t.tool))], teams: n.teams,
      prompt: cut(n.preview, 400),
    })),
    skills: g.nodes.filter((n) => n.kind === "skill").map((n) => ({ id: n.id, name: n.ref ?? n.id, project: n.project ?? "", file: n.file, description: cut(n.description, 300) })),
    mcp: g.nodes.filter((n) => n.kind === "mcp").map((n) => ({ id: n.id, name: n.ref ?? n.label, project: n.project ?? "" })),
    links: g.edges.filter((e) => e.source !== "deduced").map((e) => ({ from: e.from, to: e.to, type: e.type })),
    suggestions: g.edges.filter((e) => e.source === "deduced").map((e) => ({ from: e.from, to: e.to,
      phrase: cut(e.mentions?.[0]?.evidence, 200), negative: !!e.mentions?.every((m) => m.negated) })),
    problems: g.issues.map((i) => ({ severity: i.severity, node: i.node ?? null, message: i.message })),
  };
}

/** `crewmap link <de> <vers> --type …` : écrit un lien comme l'interface le ferait. */
export async function linkFromCli(root, { from, to, type, note }, opts = {}) {
  const g = await buildGraph(root, opts);
  const target = g.nodes.find((n) => n.id === to) ?? g.nodes.find((n) => n.id === `mcp:${to}`);
  const kind = type ?? (target?.kind === "skill" ? "skill" : target?.kind === "mcp" ? "mcp" : "calls");
  const real = kind === "mcp" && target ? target.id : to;
  try {
    return await addLink(root, g, { from, to: real, type: kind, note });
  } catch (e) {
    if (e instanceof EditError) throw new Error(e.message);
    throw e;
  }
}

