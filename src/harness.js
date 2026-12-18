// Les outils d'agents (« harnais ») que crewmap sait lire, et où chacun range ses agents, skills et serveurs MCP.
// Chemins relevés en décembre 2026 dans la documentation de chaque outil :
//   Claude Code  .claude/agents/*.md, .claude/skills/<nom>/SKILL.md, .mcp.json
//   Cursor       .cursor/agents/*.md, .cursor/skills/, .cursor/mcp.json (Cursor lit aussi .claude/ et .agents/)
//   Codex        .codex/agents/*.toml, .codex/config.toml [mcp_servers.<nom>] ; skills dans .agents/skills/
//   Gemini CLI   .gemini/agents/*.md, .gemini/skills/, .gemini/settings.json { mcpServers }
//   Antigravity  .agents/skills/, .agents/mcp_config.json { mcpServers }, .agents/workflows/ (ancien format) ;
//                ses agents ne sont pas encore lus (emplacement pas documenté clairement)
// .agents/skills/ est partagé : Codex, Cursor et Antigravity le lisent tous les trois.
// Au lancement, crewmap détecte l'outil utilisé (detectHarness) ; l'interface permet d'en choisir un autre.
// Claude Code reste le seul outil dont crewmap modifie les fichiers et suit les sessions en direct ; les autres
// sont lus, affichés et vérifiés, et reçoivent les liens `crewmap:` (calls, next) quand leurs agents sont en Markdown.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { parse as parseToml } from "smol-toml";

// `readBy` : les outils qui lisent cet emplacement (Cursor lit aussi .claude/ et .codex/agents, .agents/skills est
// partagé). Un nœud n'est marqué d'un autre outil que si l'outil choisi ne le lit pas.
export const HARNESSES = [
  { id: "claude", label: "Claude Code", agents: ".claude/agents", skills: ".claude/skills",
    mcp: { file: ".mcp.json", format: "json" }, readBy: { agents: ["claude", "cursor"], skills: ["claude", "cursor"], mcp: ["claude"] } },
  { id: "cursor", label: "Cursor", agents: ".cursor/agents", skills: ".cursor/skills",
    mcp: { file: ".cursor/mcp.json", format: "json" }, readBy: { agents: ["cursor"], skills: ["cursor"], mcp: ["cursor"] } },
  { id: "codex", label: "Codex", agents: ".codex/agents", agentFormat: "toml",
    mcp: { file: ".codex/config.toml", format: "toml" }, readBy: { agents: ["codex", "cursor"], mcp: ["codex"] } },
  { id: "gemini", label: "Gemini CLI", agents: ".gemini/agents", skills: ".gemini/skills",
    mcp: { file: ".gemini/settings.json", format: "json" }, readBy: { agents: ["gemini"], skills: ["gemini"], mcp: ["gemini"] } },
  { id: "antigravity", label: "Antigravity", skills: ".agents/skills", workflows: ".agents/workflows",
    mcp: { file: ".agents/mcp_config.json", format: "json" },
    readBy: { skills: ["antigravity", "codex", "cursor"], workflows: ["antigravity"], mcp: ["antigravity"] } },
];
export const harnessById = new Map(HARNESSES.map((h) => [h.id, h]));
export const HARNESS_IDS = HARNESSES.map((h) => h.id);

/**
 * Où chaque outil trouve la skill crewmap-link : dans le projet, et pour tous les projets (dossier personnel).
 * Cursor et Codex lisent .agents/skills/ ; Claude Code seulement .claude/skills/.
 */
export const SKILL_HOME = {
  claude: { project: ".claude/skills", global: ".claude/skills" },
  cursor: { project: ".agents/skills", global: ".agents/skills" },
  codex: { project: ".agents/skills", global: ".agents/skills" },
  antigravity: { project: ".agents/skills", global: ".gemini/config/skills" },
  gemini: { project: ".gemini/skills", global: ".gemini/skills" },
};
/** Comment on lance une skill dans chaque outil : `$nom` dans Codex, `/nom` ailleurs. */
export const skillCommand = (harness, name) => (harness === "codex" ? `$${name}` : `/${name}`);

/**
 * L'outil le plus présent dans le dossier : celui qui a le plus d'agents (puis de skills et serveurs MCP).
 * À égalité, ou sans rien, Claude Code.
 */
export function detectHarness(nodes) {
  const score = Object.fromEntries(HARNESS_IDS.map((id) => [id, 0]));
  for (const n of nodes) if (n.scope !== "global" && score[n.harness] != null) score[n.harness] += n.kind === "agent" ? 3 : 1;
  let best = "claude";
  for (const id of HARNESS_IDS) if (score[id] > score[best]) best = id;
  return { detected: best, scores: score };
}

// Choix de l'outil fait dans l'interface, par dossier, hors des projets (rien n'est écrit chez l'utilisateur).
export const statePath = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "crewmap", "state.json");
async function readState() { try { return JSON.parse(await readFile(statePath(), "utf8")); } catch { return {}; } }
export async function chosenHarness(root) {
  const id = (await readState()).harness?.[root];
  return HARNESS_IDS.includes(id) ? id : null;
}
/** Retient l'outil choisi pour ce dossier ; `null` revient à la détection. */
export async function chooseHarness(root, id) {
  if (id != null && !HARNESS_IDS.includes(id)) throw new Error(`Outil inconnu : ${id}.`);
  const s = await readState();
  s.harness = { ...(s.harness ?? {}) };
  if (id == null) delete s.harness[root]; else s.harness[root] = id;
  await mkdir(dirname(statePath()), { recursive: true });
  await writeFile(statePath(), JSON.stringify(s, null, 2) + "\n");
}

/** Fichiers ou dossiers dont la présence fait d'un sous-dossier un projet. */
export const PROJECT_MARKERS = [...new Set(HARNESSES.flatMap((h) => [h.agents, h.skills, h.workflows, h.mcp?.file]).filter(Boolean))];

/**
 * Serveurs MCP d'un fichier de configuration, ramenés à la même forme : { nom: { type, command, args, url, envKeys, headerKeys } }.
 * Les valeurs des variables d'environnement et des en-têtes ne sortent jamais : elles contiennent souvent des secrets.
 */
export async function readMcpServers(abs, format) {
  let raw;
  try { raw = await readFile(abs, "utf8"); } catch { return null; }
  let servers;
  try {
    servers = format === "toml" ? parseToml(raw).mcp_servers : JSON.parse(raw).mcpServers;
  } catch (e) { return { error: e.message, servers: {} }; }
  const out = {};
  for (const [name, def] of Object.entries(servers ?? {})) {
    const d = def && typeof def === "object" ? def : {};
    const url = d.url ?? d.httpUrl ?? d.serverUrl ?? null;
    out[name] = {
      type: d.type ?? (url ? "http" : "stdio"), command: d.command ?? null,
      args: Array.isArray(d.args) ? d.args.map(String) : [], url,
      envKeys: Object.keys(d.env ?? {}), headerKeys: Object.keys(d.headers ?? d.http_headers ?? {}),
    };
  }
  return { servers: out };
}

/**
 * Agent Codex (.codex/agents/<nom>.toml) : name, description, developer_instructions, model.
 * Renvoie les mêmes champs qu'un frontmatter, et les instructions comme corps.
 */
export function parseCodexAgent(text) {
  try {
    const d = parseToml(text);
    const body = typeof d.developer_instructions === "string" ? d.developer_instructions : "";
    return { data: d, body, bodyStartLine: 1, error: null };
  } catch (e) {
    return { data: {}, body: "", bodyStartLine: 1, error: { message: e.message, line: e.line ?? null } };
  }
}
