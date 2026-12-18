// Appels au serveur local. Les erreurs du serveur (en français) remontent dans la langue de l'interface.
import { tr, trServer } from "./i18n.js";

// Niveau d'API attendu par cette interface : voir API_LEVEL dans src/server.js.
export const API_LEVEL = 5;
export const STALE = tr("Le serveur crewmap a été lancé avant la dernière mise à jour : arrête-le (Ctrl+C dans son terminal) et relance « node bin/crewmap.js ».");

async function call(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 404 && /Route inconnue/.test(data.error ?? "")) throw new Error(STALE);
  if (!r.ok) throw new Error(trServer(data.error) ?? `${r.status} ${r.statusText}`);
  // Chaque écriture réussie peut être annulée avec ⌘Z : la carte l'ajoute à son historique.
  if (method !== "GET" && !/\/api\/(undo|redo)$/.test(url)) window.dispatchEvent(new CustomEvent("crewmap:write", { detail: data }));
  return data;
}

export const api = {
  meta: () => call("GET", "./api/meta"),
  readAgent: (id) => call("GET", `./api/agents/${encodeURIComponent(id)}`),
  createAgent: (input) => call("POST", "./api/agents", input),
  updateAgent: (id, patch) => call("PATCH", `./api/agents/${encodeURIComponent(id)}`, patch),
  moveAgent: (id, project) => call("POST", `./api/agents/${encodeURIComponent(id)}/move`, { project }),
  deleteAgent: (id) => call("DELETE", `./api/agents/${encodeURIComponent(id)}`, {}),
  readSkill: (id) => call("GET", `./api/skills/${encodeURIComponent(id)}`),
  createSkill: (input) => call("POST", "./api/skills", input),
  updateSkill: (id, patch) => call("PATCH", `./api/skills/${encodeURIComponent(id)}`, patch),
  deleteSkill: (id) => call("DELETE", `./api/skills/${encodeURIComponent(id)}`, {}),
  createMcp: (input) => call("POST", "./api/mcp", input),
  updateMcp: (name, input) => call("PUT", `./api/mcp/${encodeURIComponent(name)}`, input),
  deleteMcp: (name) => call("DELETE", `./api/mcp/${encodeURIComponent(name)}`, {}),
  addLink: (link) => call("POST", "./api/links", link),
  setupStatus: () => call("GET", "./api/setup"),
  installSetup: (scope) => call("POST", "./api/setup", { scope }),
  setHarness: (harness) => call("PUT", "./api/harness", { harness }),
  setProjectColor: (project, color) => call("PUT", "./api/projects/color", { project, color }),
  removeLink: (id) => call("DELETE", "./api/links", { id }),
  duplicate: (items) => call("POST", "./api/duplicate", { items }),
  undo: () => call("POST", "./api/undo", {}),
  redo: () => call("POST", "./api/redo", {}),
};

// Ce que la suppression d'un lien va changer, dit avant de le faire.
export function removalEffect(e) {
  if (e.source === "deduced") return tr("Ce lien est deviné à partir du texte : aucun agent n'est modifié. Il sera masqué et noté dans .claude/crewmap.json.");
  const where = e.file;
  switch (e.type) {
    case "calls": case "next": return tr`« ${e.to} » sera retiré de crewmap.${e.type} dans ${where}.`;
    case "skill": return tr`« ${e.to} » sera retiré de skills dans ${where} : l'agent ne chargera plus cette skill.`;
    case "spawn": return tr`« ${e.to} » sera retiré de Agent(...) dans ${where}. Si c'était le dernier nom, l'outil Agent est retiré.`;
    case "mcp": return tr`L'accès au serveur MCP « ${e.to.replace(/^mcp:/, "")} » sera retiré de ${where}.`;
    default: return tr`Le lien sera retiré de ${where}.`;
  }
}
