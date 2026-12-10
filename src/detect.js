// Détection des liens dans le texte : un nom d'agent ou de skill cité dans la description ou le corps.
// Sans IA. Chaque lien garde sa phrase-preuve, le fichier et la ligne.

const VERBS = [
  // français
  "délègue", "délégue", "déléguer", "confie", "confier", "appelle", "appeler", "demande", "demander",
  "renvoie", "renvoyer", "transmet", "transmettre", "passe la main", "lance", "lancer", "utilise", "utiliser",
  "sollicite", "fait appel",
  // anglais
  "delegate", "delegates", "hand off", "hands off", "handoff", "call", "calls", "invoke", "invokes",
  "ask", "asks", "send", "sends", "pass", "passes", "use", "uses", "run", "runs", "spawn", "spawns", "route", "routes",
];
const NEGATIONS = [/\bne\b[^.]{0,40}\bjamais\b/i, /\bjamais\b/i, /\bne\b[^.]{0,30}\bpas\b/i,
  /\bnever\b/i, /\bdo not\b/i, /\bdon['’]t\b/i, /\bnot\b/i];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Suffixe optionnel pour les conjugaisons courantes : renvoie/renvoies, délègue/délèguent, call/calls.
const VERB_RE = new RegExp(`(?<![\\p{L}])((?:${VERBS.map(esc).join("|")})(?:s|nt|z|r|ez|ed|ing)?)(?![\\p{L}])`, "iu");

/** Coupe une ligne en phrases, en gardant la ponctuation. */
function sentences(line) {
  return line.split(/(?<=[.!?;])\s+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * @param {object} node  nœud source { id, description, body, bodyStartLine, file }
 * @param {string[]} targets  noms de nœuds candidats
 * @returns {Array<{from,to,evidence,line,verb,negated,confidence}>}
 */
export function detectMentions(node, targets) {
  const found = [];
  const seen = new Set();
  const others = targets.filter((t) => t && t !== node.id);
  if (!others.length) return found;
  const nameRes = others.map((t) => [t, new RegExp(`(?<![\\p{L}\\p{N}_-])${esc(t)}(?![\\p{L}\\p{N}_-])`, "iu")]);

  const sources = [];
  if (node.description) sources.push({ text: node.description, line: null, where: "description" });
  (node.body ?? "").split("\n").forEach((l, i) => {
    if (l.trim()) sources.push({ text: l, line: node.bodyStartLine + i, where: "body" });
  });

  for (const src of sources) {
    for (const sentence of sentences(src.text)) {
      for (const [target, re] of nameRes) {
        if (!re.test(sentence)) continue;
        const key = `${target}|${sentence}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const verb = sentence.match(VERB_RE)?.[1]?.toLowerCase() ?? null;
        const negated = NEGATIONS.some((n) => n.test(sentence));
        let confidence = verb ? 0.8 : 0.5;
        if (negated) confidence = 0.3;
        found.push({ from: node.id, to: target, evidence: sentence, line: src.line, where: src.where,
          verb, negated, confidence });
      }
    }
  }
  return found;
}
