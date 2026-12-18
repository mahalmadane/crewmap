// Relier beaucoup d'agents d'un coup : crewmap installe une skill (/crewmap-relier) que l'on lance dans
// Claude Code. Claude lit la liste courte (--brief), propose les liens, et écrit ceux que l'utilisateur
// valide avec `crewmap link`. crewmap lui-même n'utilise pas d'IA.
import { readFile, writeFile, mkdir, realpath, stat, lstat, rm, rmdir, unlink } from "node:fs/promises";
import { join, dirname, sep } from "node:path";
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

/**
 * Ce que `crewmap uninstall` enlèverait, sans rien toucher : la skill du projet (ou celle de ~ avec scope
 * « global »), et avec `purge` les fichiers de travail de crewmap dans le projet. Les agents, les skills de
 * l'utilisateur et les champs `crewmap:` n'en font jamais partie.
 */
export async function uninstallPlan(root, { scope = "project", purge = false } = {}) {
  const list = [{ kind: "skill", path: dirname(skillPath(scope, root)) }];
  if (scope === "global") list.push({ kind: "state", path: dirname(statePath()) });
  if (purge && scope === "project") list.push(
    { kind: "config", path: join(root, ".claude", "crewmap.json") },
    { kind: "data", path: join(root, ".claude", ".crewmap") });
  const found = [];
  for (const x of list) try { await lstat(x.path); found.push(x); } catch { /* absent */ }
  return found;
}

/** Enlève ce que uninstallPlan a listé. Renvoie les chemins enlevés, et les dossiers gardés car ils contiennent autre chose. */
export async function uninstall(plan) {
  const removed = [], kept = [];
  const dropIfEmpty = async (dir) => { try { await rmdir(dir); return true; } catch { return false; } };
  for (const { kind, path } of plan) {
    if (kind !== "skill") { await rm(path, { recursive: true, force: true }); removed.push(path); continue; }
    // Un lien symbolique : seul le lien est enlevé, pas ce qu'il désigne.
    if ((await lstat(path)).isSymbolicLink()) { await unlink(path); removed.push(path); continue; }
    await rm(join(path, "SKILL.md"), { force: true });
    // Un fichier ajouté à côté par l'utilisateur reste là.
    if (await dropIfEmpty(path)) { removed.push(path); await dropIfEmpty(dirname(path)); }
    else { removed.push(join(path, "SKILL.md")); kept.push(path); }
  }
  // .claude/ créé par `crewmap setup` et redevenu vide ; jamais ~/.claude.
  for (const { path } of plan) {
    const at = path.lastIndexOf(`${sep}.claude${sep}`);
    const dir = path.slice(0, at + 8);
    if (at >= 0 && dir !== join(homedir(), ".claude")) await dropIfEmpty(dir);
  }
  return { removed, kept };
}

const npm = (args, stdio) => new Promise((ok) => {
  const p = spawn("npm", args, { stdio, shell: process.platform === "win32" });
  let out = ""; p.stdout?.on("data", (d) => (out += d));
  p.on("close", (code) => ok({ code, out: out.trim() })); p.on("error", () => ok({ code: 1, out: "" }));
});
/** Le paquet npm global de crewmap est-il installé ? */
export async function globalPackage() {
  const { out } = await npm(["root", "-g"], ["ignore", "pipe", "ignore"]);
  if (!out) return null;
  const path = join(out, "crewmap");
  try { await lstat(path); return path; } catch { return null; }
}
export const removeGlobalPackage = async () => (await npm(["uninstall", "-g", "crewmap"], "inherit")).code === 0;

// Fichier des « plus tard » donnés à la question du premier lancement, hors des projets.
const statePath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "crewmap", "state.json");
async function readState() { try { return JSON.parse(await readFile(statePath(), "utf8")); } catch { return {}; } }

/**
 * Faut-il proposer la skill au lancement de crewmap ? Oui quand le dossier a au moins deux agents, que la skill
 * n'est ni dans le projet ni dans ~/.claude, et que l'utilisateur n'a pas déjà répondu « plus tard » pour ce dossier.
 */
export async function setupOffer(root, opts = {}) {
  const status = await skillStatus(root);
  if (status.project || status.global) return null;
  if ((await readState()).later?.includes(root)) return null;
  const g = await buildGraph(root, opts);
  const agents = g.nodes.filter((n) => n.kind === "agent" && n.scope !== "global").length;
  return agents >= 2 ? { agents, status } : null;
}

/** « Plus tard » : la question ne revient plus pour ce dossier (`crewmap setup` reste possible). */
export async function setupLater(root) {
  const s = await readState();
  s.later = [...new Set([...(s.later ?? []), root])];
  await mkdir(dirname(statePath()), { recursive: true });
  await writeFile(statePath(), JSON.stringify(s, null, 2) + "\n");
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
      model: n.model, tools: [...new Set((n.tools ?? []).map((t) => t.tool))], skills: n.skills ?? [], mcpServers: n.mcpServers ?? [], teams: n.teams,
      prompt: cut(n.preview, 400),
    })),
    // crewmap-relier est l'outil qui relie, pas une skill de l'équipe.
    skills: g.nodes.filter((n) => n.kind === "skill" && n.ref !== SKILL_NAME).map((n) => ({ id: n.id, name: n.ref ?? n.id, project: n.project ?? "", file: n.file, description: cut(n.description, 300) })),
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

