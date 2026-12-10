// État de connexion des serveurs MCP, lu dans les journaux que Claude Code écrit lui-même :
//   <cache>/claude-cli-nodejs/<projet>/mcp-logs-<serveur>/<horodatage>.jsonl
// crewmap ne lance aucun serveur : il lit seulement ce qui s'est passé à la dernière connexion.
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

const slug = (s) => s.replace(/[^A-Za-z0-9]/g, "-");

export function cacheDir(root) {
  const base = process.platform === "darwin" ? join(homedir(), "Library", "Caches")
    : process.platform === "win32" ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
    : (process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"));
  return join(base, "claude-cli-nodejs", slug(root));
}

/** Nom de dossier de journal d'un serveur : « claude.ai Gmail » → « claude-ai-Gmail ». */
export const logName = (server) => slug(server);

// Les journaux peuvent contenir des jetons : on les masque avant de les montrer.
function redact(s) {
  return s.replace(/(bearer\s+)[\w.~+/-]+=*/gi, "$1•••")
    .replace(/([?&](?:key|token|apikey|api_key|access_token|v)=)[^&\s"]+/gi, "$1•••")
    .replace(/\b(sk|ghp|gho|xox[abp]|glpat)[-_][\w-]{8,}/g, "$1-•••");
}

function hint(msg) {
  if (/auth|unauthori[sz]ed|401|403|oauth/i.test(msg)) return "Authentification requise : connecte-toi avec /mcp dans Claude Code (ou dans les réglages des connecteurs claude.ai).";
  if (/ENOENT|not found|command not found|spawn/i.test(msg)) return "Commande introuvable : vérifie la commande du serveur (npx, uvx, chemin…) dans .mcp.json.";
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|getaddrinfo|network/i.test(msg)) return "Le serveur ne répond pas : vérifie l'adresse et qu'il est bien démarré.";
  if (/timeout|timed out/i.test(msg)) return "Délai dépassé : le serveur a mis trop de temps à répondre.";
  if (/closed|exit|terminated/i.test(msg)) return "Le serveur s'est arrêté : lance sa commande dans un terminal pour voir son message d'erreur.";
  return "Ouvre /mcp dans Claude Code pour plus de détails, ou consulte le journal ci-dessous.";
}

// Lecture d'un journal, mise en cache tant que le fichier ne change pas.
const cache = new Map();
async function analyse(file) {
  const st = await stat(file);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.value;

  const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  let status = "unknown", message = null, at = null, transport = null, sessionId = null;
  for (const x of lines) {
    const text = String(x.debug ?? x.error ?? "");
    sessionId = x.sessionId ?? sessionId;
    const ok = text.match(/Successfully connected(?: \(transport: ([\w-]+)\))?/);
    if (ok) { status = "ok"; message = null; at = x.timestamp; transport = ok[1] ?? transport; continue; }
    if (status === "unknown" && /Starting connection/.test(text)) { status = "connecting"; at = x.timestamp; continue; }
    // Fermeture normale à la fin d'une session : pas une panne.
    if (/closed[^\n]*cleanly|Closing (?:connection|transport)|shutting down/i.test(text)) continue;
    const failed = x.error != null || /Connection failed|failed to connect|Connection closed|Error connecting|timed out|Authentication required|needs-auth/i.test(text);
    if (failed) {
      // On garde le message le plus parlant (une ligne « debug » explique souvent mieux que la pile d'erreur).
      const first = text.split("\n")[0].replace(/^[\w.]*Error:\s*/, "");
      if (status !== "error" || x.debug) message = redact(first).slice(0, 300);
      status = "error"; at = x.timestamp;
    }
  }
  const value = { status, message, at, transport, sessionId,
    kind: status === "error" ? (/auth/i.test(message ?? "") ? "auth" : "connection") : null,
    // « cached needs-auth » : Claude Code n'essaie même plus tant qu'on ne s'est pas authentifié.
    hint: status === "error" ? hint(message ?? "") : null };
  cache.set(file, { mtimeMs: st.mtimeMs, value });
  return value;
}

/** État de chaque serveur vu par Claude Code dans ce projet, le plus récent d'abord. */
export async function mcpHealth(root) {
  const dir = cacheDir(root);
  let entries = [];
  try { entries = (await readdir(dir)).filter((d) => d.startsWith("mcp-logs-")); } catch { return { dir, servers: [] }; }
  const servers = [];
  for (const d of entries) {
    try {
      const files = (await readdir(join(dir, d))).filter((f) => f.endsWith(".jsonl") || f.endsWith(".txt")).sort();
      if (!files.length) continue;
      const file = join(dir, d, files.at(-1)); // les noms sont des horodatages : le dernier est le plus récent
      servers.push({ log: d.slice("mcp-logs-".length), file: file.replace(homedir(), "~"), ...(await analyse(file)) });
    } catch { /* dossier illisible : on l'ignore */ }
  }
  servers.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
  return { dir: dir.replace(homedir(), "~"), servers };
}
