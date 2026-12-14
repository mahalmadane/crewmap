// Relier beaucoup d'agents d'un coup : crewmap installe une skill (/crewmap-relier) que l'on lance dans
// Claude Code. Claude lit la liste courte (--brief), propose les liens, et écrit ceux que l'utilisateur
// valide avec `crewmap link`. crewmap lui-même n'utilise pas d'IA.
import { readFile, writeFile, mkdir, realpath, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { noteWrite } from "./journal.js";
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

const BIN = fileURLToPath(new URL("../bin/crewmap.js", import.meta.url));
const which = (name) => new Promise((ok) => {
  const p = spawn(process.platform === "win32" ? "where" : "which", [name], { stdio: ["ignore", "pipe", "ignore"] });
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", () => ok(out.split("\n")[0].trim()));
  p.on("error", () => ok(""));
});
const same = async (a, b) => { try { return (await realpath(a)) === (await realpath(b)); } catch { return false; } };

/** Commande de ce crewmap-ci, vue depuis le shell de Claude Code (CLI et interface s'en servent). */
export async function detectCommand(binPath = BIN) {
  // « crewmap » seulement si celui du PATH est bien ce fichier : un ancien crewmap global ne connaît pas --brief ni link.
  const found = await which("crewmap");
  const onPath = !!found && await same(found, binPath);
  // Node : le lien stable du PATH (/opt/homebrew/bin/node…) plutôt que le chemin versionné, qui casse à la mise à jour.
  const nodeOnPath = await which("node");
  const node = nodeOnPath && await same(nodeOnPath, process.execPath) ? nodeOnPath : process.execPath;
  return commandFor(binPath, { onPath, node });
}

/**
 * Où vit la skill : dans le projet (`<root>/.claude/skills`), ou pour tous les projets (`~/.claude/skills`,
 * que Claude Code lit partout). Le dossier .claude/ est créé s'il manque.
 */
export function skillPath(scope, root) {
  const base = scope === "global" ? homedir() : root;
  return join(base, ".claude", "skills", SKILL_NAME, "SKILL.md");
}
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
/** La skill est-elle déjà disponible pour ce projet ? */
export async function skillStatus(root) {
  const project = skillPath("project", root), global = skillPath("global", root);
  return { name: SKILL_NAME, project: await exists(project), global: await exists(global), paths: { project, global } };
}

/** Installe (ou met à jour) la skill dans `root` (ou dans ~ avec scope « global »). Annulable avec ⌘Z. */
export async function installSkill(root, { command, scope = "project" }) {
  const path = scope === "global" ? skillPath("global") : join(root, ".claude", "skills", SKILL_NAME, "SKILL.md");
  const text = (await readFile(TEMPLATE, "utf8")).replaceAll("{{CREWMAP}}", command);
  let old = null;
  try { old = await readFile(path, "utf8"); } catch { /* pas encore installée */ }
  if (old === text) return { path, status: "same" };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  noteWrite(path, old, text);
  const where = scope === "global" ? "pour tous tes projets (~/.claude/skills)" : "dans ce projet";
  return { path, scope, status: old == null ? "created" : "updated", file: path,
    summary: `Skill /${SKILL_NAME} ${old == null ? "installée" : "mise à jour"} ${where}. Dans Claude Code, tape /${SKILL_NAME}.` };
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

