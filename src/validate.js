// Validation : signaler ce que Claude Code ignorera ou ce qui ne marchera pas à l'exécution.
// Champs d'agent connus d'après https://code.claude.com/docs/en/sub-agents (lu le 10/12/2026).

export const KNOWN_AGENT_FIELDS = [
  "name", "description", "tools", "disallowedTools", "model", "permissionMode", "maxTurns",
  "autoCompactWindow", "skills", "mcpServers", "hooks", "memory", "background", "omitClaudeMd",
  "effort", "isolation", "color", "initialPrompt", "experimental",
  "crewmap", // notre champ : ignoré par Claude Code
];

export const CREWMAP_KEYS = ["team", "calls", "next"];

function levenshtein(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

export function suggestField(field, known = KNOWN_AGENT_FIELDS) {
  let best = null, bestD = Infinity;
  for (const k of known) {
    const d = levenshtein(field, k);
    if (d < bestD) { best = k; bestD = d; }
  }
  return bestD <= 2 ? best : null;
}

const issue = (severity, code, message, extra = {}) => ({ severity, code, message, ...extra });

/** Problèmes propres à un fichier d'agent. */
export function validateAgentFile(parsed, file) {
  const out = [];
  if (parsed.error) {
    out.push(issue("error", "yaml", `Frontmatter illisible${parsed.error.line ? `, ligne ${parsed.error.line}` : ""} : ${parsed.error.message}. Claude Code ignorera cet agent.`, { file, line: parsed.error.line }));
    return out;
  }
  if (!parsed.hasFrontmatter) {
    out.push(issue("error", "no-frontmatter", "Pas de frontmatter YAML : Claude Code ignorera cet agent.", { file }));
    return out;
  }
  const d = parsed.data;
  if (!d.name) out.push(issue("error", "missing-name", "Champ name manquant : Claude Code ne chargera pas cet agent.", { file }));
  if (!d.description) out.push(issue("error", "missing-description", "Champ description manquant : Claude Code ne chargera pas cet agent.", { file }));
  for (const k of Object.keys(d)) {
    if (KNOWN_AGENT_FIELDS.includes(k)) continue;
    const s = suggestField(k);
    out.push(issue("warning", "unknown-field",
      s ? `Champ inconnu « ${k} » : vouliez-vous dire « ${s} » ? Claude Code l'ignore sans erreur.`
        : `Champ inconnu « ${k} » : Claude Code l'ignore sans erreur.`, { file, field: k }));
  }
  const am = d.crewmap;
  if (am != null) {
    if (typeof am !== "object" || Array.isArray(am)) {
      out.push(issue("error", "crewmap-shape", "Le champ crewmap doit contenir des clés (team, calls, next).", { file }));
    } else {
      for (const k of Object.keys(am)) {
        if (!CREWMAP_KEYS.includes(k)) {
          const s = suggestField(k, CREWMAP_KEYS);
          out.push(issue("warning", "crewmap-unknown-key",
            s ? `Clé crewmap inconnue « ${k} » : vouliez-vous dire « ${s} » ?` : `Clé crewmap inconnue « ${k} » (attendu : team, calls, next).`, { file }));
        }
      }
    }
  }
  return out;
}

/** Problèmes qui demandent de connaître tout le graphe (liens vers des agents inexistants, etc.). */
export function validateGraph(nodes, declared) {
  const out = [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const e of declared) {
    const src = byId.get(e.from);
    const dst = byId.get(e.to);
    if (!dst) {
      out.push(issue("warning", "dead-link", `${e.type} vers « ${e.to} » : agent introuvable.`, { file: src?.file, node: e.from }));
      continue;
    }
    if (e.type === "calls" && src && !src.tools.some((t) => t.tool === "Agent") && src.tools.length > 0) {
      out.push(issue("warning", "calls-without-agent-tool",
        `« ${e.from} » déclare appeler « ${e.to} », mais l'outil Agent n'est pas dans ses tools : l'appel est impossible à l'exécution.`,
        { file: src.file, node: e.from }));
    }
  }
  return out;
}
