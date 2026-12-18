// Petites règles partagées avec le serveur (src/edit.js garde la validation qui fait foi).

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Outils d'un nœud remis sous leur forme écrite : Agent(a, b), Read… */
export const toolsOf = (n) => (n.tools ?? []).map((t) => (t.args?.length ? `${t.tool}(${t.args.join(", ")})` : t.tool));

/** Outil d'agents d'où vient un nœud (src/harness.js). Claude Code n'est pas marqué : c'est le cas courant. */
export const HARNESS_LABEL = { claude: "Claude Code", cursor: "Cursor", codex: "Codex", gemini: "Gemini CLI", agents: ".agents" };
export const otherHarness = (n) => (n?.harness && n.harness !== "claude" ? n.harness : null);
