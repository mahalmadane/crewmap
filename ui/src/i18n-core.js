// Partie sans navigateur de la traduction, testable avec node --test.

/** Remplit les trous d'un texte : « {} » dans l'ordre, ou « {0} », « {1} »… quand la traduction change l'ordre. */
export function fill(text, args) {
  if (!args.length) return text;
  let i = 0;
  return text.replace(/\{(\d*)\}/g, (_, n) => String(args[n === "" ? i++ : Number(n)] ?? ""));
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Traducteur des messages du serveur. Chaque clé est la forme française d'une phrase, avec « {} » pour ce qui varie.
 * Un message peut enchaîner plusieurs phrases : la forme la plus précise qui correspond au début, puis la suite.
 * Un texte non reconnu ressort tel quel.
 */
export function makeServerTranslator(dict, words = {}) {
  const rules = Object.entries(dict)
    .map(([fr, en]) => ({ fr, en, fixed: fr.replace(/\{\}/g, "").length, body: fr.split("{}").map(esc).join("([\\s\\S]*?)") }))
    .sort((a, b) => b.fixed - a.fixed)
    .map((r) => ({ ...r, whole: new RegExp(`^${r.body}$`), start: /[.?]$/.test(r.fr) ? new RegExp(`^${r.body}(?= )`) : null }));
  // Un mot seul est un nom (agent, skill, dossier) : il reste tel quel.
  const arg = (a) => (/\s/.test(a) ? a.split(" ; ").map(one).join("; ") : a);
  const list = (a) => a.split(", ").map((w) => (Object.hasOwn(words, w) ? words[w] : w)).join(", ");
  const apply = (r, m) => fill(r.en, m.slice(1).map(/^(Skill m|M)odifiée? : \{\}/.test(r.fr) ? list : arg));
  const find = (msg) => {
    if (Object.hasOwn(dict, msg)) return dict[msg];
    // Une phrase suivie d'une autre d'abord : sinon le dernier « {} » avalerait la suite.
    for (const r of rules) {
      const m = r.start && msg.match(r.start);
      if (!m) continue;
      const next = find(msg.slice(m[0].length).trim());
      if (next != null) return `${apply(r, m)} ${next}`;
    }
    for (const r of rules) { const m = r.fr.includes("{}") && msg.match(r.whole); if (m) return apply(r, m); }
    return null;
  };
  const one = (msg) => {
    const hit = find(msg);
    if (hit != null) return hit;
    // Libellé d'annulation : la même phrase, sans son point final.
    const dotted = msg.endsWith(".") ? null : find(`${msg}.`);
    return dotted != null ? dotted.replace(/\.$/, "") : msg;
  };
  return one;
}
