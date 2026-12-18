// Les outils d'agents (« harnais ») que crewmap sait lire, et où chacun range ses agents, skills et serveurs MCP.
// Chemins relevés en décembre 2026 dans la documentation de chaque outil :
//   Claude Code  .claude/agents/*.md, .claude/skills/<nom>/SKILL.md, .mcp.json
//   Cursor       .cursor/agents/*.md, .cursor/skills/, .cursor/mcp.json (Cursor lit aussi .claude/ et .agents/)
//   Codex        .codex/agents/*.toml, .codex/config.toml [mcp_servers.<nom>] ; skills dans .agents/skills/
//   Gemini CLI   .gemini/agents/*.md, .gemini/skills/, .gemini/settings.json { mcpServers }
//   Antigravity  .agents/skills/, .agents/mcp_config.json { mcpServers }, .agents/workflows/ (ancien format)
// .agents/skills/ est partagé : Codex, Cursor et Antigravity le lisent tous les trois.
// Claude Code reste le seul outil dont crewmap modifie les fichiers et suit les sessions en direct ; les autres
// sont lus, affichés et vérifiés, et reçoivent les liens `crewmap:` (calls, next) quand leurs agents sont en Markdown.
import { readFile } from "node:fs/promises";
import { parse as parseToml } from "smol-toml";

export const HARNESSES = [
  { id: "claude", label: "Claude Code", agents: ".claude/agents", skills: ".claude/skills",
    mcp: { file: ".mcp.json", format: "json" } },
  { id: "cursor", label: "Cursor", agents: ".cursor/agents", skills: ".cursor/skills",
    mcp: { file: ".cursor/mcp.json", format: "json" } },
  { id: "codex", label: "Codex", agents: ".codex/agents", agentFormat: "toml",
    mcp: { file: ".codex/config.toml", format: "toml" } },
  { id: "gemini", label: "Gemini CLI", agents: ".gemini/agents", skills: ".gemini/skills",
    mcp: { file: ".gemini/settings.json", format: "json" } },
  { id: "agents", label: "Antigravity · Codex · Cursor", short: ".agents", skills: ".agents/skills", workflows: ".agents/workflows",
    mcp: { file: ".agents/mcp_config.json", format: "json" } },
];
export const harnessById = new Map(HARNESSES.map((h) => [h.id, h]));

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
