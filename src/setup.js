// Relier beaucoup d'agents d'un coup : crewmap installe une skill (/crewmap-link) que l'on lance dans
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

const TEMPLATE = fileURLToPath(new URL("./skill-link.md", import.meta.url));
export const SKILL_NAME = "crewmap-link";
/** Ancien nom de la skill (jusqu'à 0.2) : remplacé à l'installation, enlevé par uninstall, jamais vu comme skill de l'équipe. */
export const OLD_SKILL_NAMES = ["crewmap-relier"];
export const isCrewmapSkill = (name) => name === SKILL_NAME || OLD_SKILL_NAMES.includes(name);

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
export function skillPath(scope, root, name = SKILL_NAME) {
  const base = scope === "global" ? homedir() : root;
  return join(base, ".claude", "skills", name, "SKILL.md");
}
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };

/**
 * Copies de la skill pour les autres outils, quand ils sont utilisés là (le dossier de l'outil existe) :
 * .agents/skills/ est lu par Codex, Cursor et Antigravity, .gemini/skills/ par Gemini CLI. Cursor lit aussi
 * .claude/skills/. `all` : tous les emplacements possibles, pour les enlever.
 */
export async function skillCopies(scope, root, { all = false, name = SKILL_NAME } = {}) {
  const base = scope === "global" ? homedir() : root;
  const out = [];
  const uses = async (...dirs) => { for (const d of dirs) if (await exists(join(base, d))) return true; return false; };
  if (all || await uses(".agents", ".codex")) out.push(join(base, ".agents", "skills", name, "SKILL.md"));
  if (all || await uses(".gemini")) out.push(join(base, ".gemini", "skills", name, "SKILL.md"));
  return out;
}

const copyTool = (p) => (/[\\/]\.gemini[\\/]/.test(p) ? "Gemini CLI" : "Codex, Cursor, Antigravity");

/** La skill est-elle déjà disponible pour ce projet ? */
export async function skillStatus(root) {
  const project = skillPath("project", root), global = skillPath("global", root);
  return { name: SKILL_NAME, project: await exists(project), global: await exists(global), paths: { project, global } };
}

/** Installe (ou met à jour) la skill dans `root` (ou dans ~ avec scope « global »). Annulable avec ⌘Z. */
export async function installSkill(root, { command, scope = "project" }) {
  const path = skillPath(scope, root);
  const text = (await readFile(TEMPLATE, "utf8")).replaceAll("{{CREWMAP}}", command);
  let old = null;
  try { old = await readFile(path, "utf8"); } catch { /* pas encore installée */ }
  const replaced = await removeOldSkills(scope, root);
  const copies = [];
  for (const c of await skillCopies(scope, root)) {
    let before = null;
    try { before = await readFile(c, "utf8"); } catch { /* absente */ }
    if (before === text) continue;
    await mkdir(dirname(c), { recursive: true });
    await writeFile(c, text);
    noteWrite(c, before, text);
    copies.push(c);
  }
  if (old === text) return { path, status: copies.length ? "updated" : "same", replaced, copies };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  noteWrite(path, old, text);
  const where = scope === "global" ? "pour tous tes projets (~/.claude/skills)" : "dans ce projet";
  return { path, scope, status: old == null ? "created" : "updated", file: path, replaced, copies,
    summary: `Skill /${SKILL_NAME} ${old == null ? "installée" : "mise à jour"} ${where}.${copies.length ? ` Copiée aussi pour ${copies.map(copyTool).join(", ")}.` : ""} Dans Claude Code, tape /${SKILL_NAME}.` };
}

/** L'ancienne skill (/crewmap-relier) au même endroit : son SKILL.md est enlevé, et son dossier s'il est vide. */
async function removeOldSkills(scope, root) {
  const gone = [];
  for (const name of OLD_SKILL_NAMES) {
    const path = skillPath(scope, root, name);
    let old;
    try { old = await readFile(path, "utf8"); } catch { continue; }
    if (!new RegExp(`^---\\nname: ${name}\\n`).test(old)) continue; // pas la nôtre
    await rm(path, { force: true });
    noteWrite(path, old, null);
    try { await rmdir(dirname(path)); } catch { /* l'utilisateur y a mis autre chose */ }
    gone.push(name);
  }
  return gone;
}

/**
 * Ce que `crewmap uninstall` enlèverait, sans rien toucher : la skill du projet (ou celle de ~ avec scope
 * « global »), et avec `purge` les fichiers de travail de crewmap dans le projet. Les agents, les skills de
 * l'utilisateur et les champs `crewmap:` n'en font jamais partie.
 */
export async function uninstallPlan(root, { scope = "project", purge = false } = {}) {
  const list = [SKILL_NAME, ...OLD_SKILL_NAMES].map((name) => ({ kind: "skill", path: dirname(skillPath(scope, root, name)) }));
  for (const c of await skillCopies(scope, root, { all: true })) list.push({ kind: "skill", path: dirname(c) });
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
  // .claude/ (ou .agents/, .gemini/) créé par `crewmap setup` et redevenu vide ; jamais ceux du dossier personnel.
  for (const { path } of plan) for (const d of [".claude", ".agents", ".gemini"]) {
    const at = path.lastIndexOf(`${sep}${d}${sep}`);
    const dir = path.slice(0, at + 1 + d.length);
    if (at >= 0 && dir !== join(homedir(), d)) await dropIfEmpty(dir);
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

/**
 * Faut-il annoncer la skill au lancement ? Oui quand le dossier a au moins deux agents et que la skill n'est ni dans
 * le projet ni dans ~/.claude. La carte le propose dans une fenêtre d'accueil (le « plus tard » y est retenu).
 */
export async function setupOffer(root, opts = {}) {
  const status = await skillStatus(root);
  if (status.project || status.global) return null;
  const g = await buildGraph(root, opts);
  const agents = g.nodes.filter((n) => n.kind === "agent" && n.scope !== "global").length;
  return agents >= 2 ? { agents, status } : null;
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
      id: n.id, name: n.ref ?? n.id, project: n.project ?? "", harness: n.harness ?? "claude", linkable: n.harness === "claude" || !!n.linkable,
      file: n.file, description: cut(n.description, 300),
      model: n.model, tools: [...new Set((n.tools ?? []).map((t) => t.tool))], skills: n.skills ?? [], mcpServers: n.mcpServers ?? [], teams: n.teams,
      prompt: cut(n.preview, 400),
    })),
    // crewmap-link est l'outil qui relie, pas une skill de l'équipe.
    skills: g.nodes.filter((n) => n.kind === "skill" && !isCrewmapSkill(n.ref)).map((n) => ({ id: n.id, name: n.ref ?? n.id, project: n.project ?? "", harness: n.harness ?? "claude", file: n.file, description: cut(n.description, 300) })),
    mcp: g.nodes.filter((n) => n.kind === "mcp").map((n) => ({ id: n.id, name: n.ref ?? n.label, project: n.project ?? "", harness: n.harness ?? "claude" })),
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

