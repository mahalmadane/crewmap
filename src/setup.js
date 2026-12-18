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
import { HARNESS_IDS, SKILL_HOME, skillCommand, harnessById, statePath } from "./harness.js";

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
 * Où vit la skill pour un outil : dans le projet, ou pour tous les projets (dossier personnel). Claude Code lit
 * .claude/skills/, Cursor, Codex et Antigravity .agents/skills/, Gemini CLI .gemini/skills/ (voir SKILL_HOME).
 * Le dossier (.claude/, .agents/…) est créé s'il manque.
 */
export function skillPath(scope, root, name = SKILL_NAME, harness = "claude") {
  const base = scope === "global" ? homedir() : root;
  return join(base, SKILL_HOME[harness][scope === "global" ? "global" : "project"], name, "SKILL.md");
}
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };

// Dossiers qui montrent qu'un outil est utilisé là.
const USES = { claude: [".claude"], cursor: [".cursor"], codex: [".codex"], antigravity: [".agents"], gemini: [".gemini"] };

/**
 * Où écrire la skill : chez l'outil choisi d'abord, puis chez chaque autre outil utilisé dans ce dossier, pour
 * qu'elle soit là quel que soit l'outil ouvert. `all` : tous les emplacements possibles, pour les enlever.
 */
export async function skillTargets(scope, root, harness = "claude", { all = false, name = SKILL_NAME } = {}) {
  const base = scope === "global" ? homedir() : root;
  const out = [{ harness, path: skillPath(scope, root, name, harness) }];
  for (const h of HARNESS_IDS) {
    if (h === harness) continue;
    let used = all;
    for (const d of USES[h]) if (!used && await exists(join(base, d))) used = true;
    if (used) out.push({ harness: h, path: skillPath(scope, root, name, h) });
  }
  const seen = new Set();
  return out.filter((t) => !seen.has(t.path) && seen.add(t.path));
}
const LABEL = Object.fromEntries(HARNESS_IDS.map((h) => [h, harnessById.get(h).label]));

/** La skill est-elle déjà disponible pour l'outil choisi, dans ce projet ou pour tous les projets ? */
export async function skillStatus(root, harness = "claude") {
  const project = skillPath("project", root, SKILL_NAME, harness), global = skillPath("global", root, SKILL_NAME, harness);
  return { name: SKILL_NAME, harness, tool: LABEL[harness], command: skillCommand(harness, SKILL_NAME),
    project: await exists(project), global: await exists(global), paths: { project, global } };
}

/** Installe (ou met à jour) la skill pour l'outil choisi, et une copie pour chaque autre outil utilisé. Annulable avec ⌘Z. */
export async function installSkill(root, { command, scope = "project", harness = "claude" }) {
  const text = (await readFile(TEMPLATE, "utf8")).replaceAll("{{CREWMAP}}", command);
  const replaced = await removeOldSkills(scope, root);
  const written = [];
  let status = "same";
  const targets = await skillTargets(scope, root, harness);
  for (const [i, t] of targets.entries()) {
    let before = null;
    try { before = await readFile(t.path, "utf8"); } catch { /* absente */ }
    if (before === text) continue;
    await mkdir(dirname(t.path), { recursive: true });
    await writeFile(t.path, text);
    noteWrite(t.path, before, text);
    if (i === 0) status = before == null ? "created" : "updated";
    else { written.push(t); if (status === "same") status = "updated"; }
  }
  const path = targets[0].path;
  const copies = written.map((t) => t.path);
  if (status === "same") return { path, status, replaced, copies };
  const where = scope === "global" ? `pour tous tes projets (~/${SKILL_HOME[harness].global})` : "dans ce projet";
  const others = [...new Set(written.map((t) => LABEL[t.harness]))];
  return { path, scope, status, file: path, replaced, copies,
    summary: `Skill ${skillCommand(harness, SKILL_NAME)} ${status === "created" ? "installée" : "mise à jour"} ${where}.${others.length ? ` Copiée aussi pour ${others.join(", ")}.` : ""} Dans ${LABEL[harness]}, tape ${skillCommand(harness, SKILL_NAME)}.` };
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
  for (const t of await skillTargets(scope, root, "claude", { all: true })) list.push({ kind: "skill", path: dirname(t.path) });
  const seen = new Set();
  for (let i = list.length - 1; i >= 0; i--) if (seen.has(list[i].path)) list.splice(i, 1); else seen.add(list[i].path);
  // Hors des projets : l'outil choisi pour chaque dossier (~/.config/crewmap).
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
  const g = await buildGraph(root, opts);
  const status = await skillStatus(root, g.harness.current);
  if (status.project || status.global) return null;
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
    harness: g.harness.current, // l'outil utilisé dans ce dossier (détecté ou choisi dans l'interface)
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

