// Petites règles partagées avec le serveur (src/edit.js garde la validation qui fait foi).

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Outils d'un nœud remis sous leur forme écrite : Agent(a, b), Read… */
export const toolsOf = (n) => (n.tools ?? []).map((t) => (t.args?.length ? `${t.tool}(${t.args.join(", ")})` : t.tool));

/** Outils d'agents (src/harness.js), dans l'ordre du sélecteur. */
export const HARNESS_LABEL = { claude: "Claude Code", cursor: "Cursor", codex: "Codex", gemini: "Gemini CLI", antigravity: "Antigravity" };
/** Le fichier du nœud n'est pas celui de Claude Code : crewmap l'affiche sans le modifier. */
export const otherHarness = (n) => (n?.harness && n.harness !== "claude" ? n.harness : null);
/** L'outil choisi ne lit pas ce nœud : il est marqué du nom de son outil sur la carte. */
export const foreign = (n, current) => (n?.harness && current && !(n.readBy ?? [n.harness]).includes(current) ? n.harness : null);
