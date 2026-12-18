// Langue de l'interface : français ou anglais. Le texte français est la clé : tr("Carte") ou tr`Supprimer « ${x} » ?`.
// Sans traduction dans en.js, le français s'affiche tel quel. Changer de langue recharge la page (l'état et les
// brouillons sont gardés), pour que les textes calculés au chargement des modules changent aussi.
import { EN, EN_SERVER, EN_WORDS } from "./en.js";
import { fill, makeServerTranslator } from "./i18n-core.js";

const KEY = "crewmap-lang";
function initial() {
  const saved = localStorage.getItem(KEY);
  if (saved === "fr" || saved === "en") return saved;
  return /^fr\b/i.test(navigator.language ?? "") ? "fr" : "en";
}
export const lang = initial();
export const locale = lang === "fr" ? "fr-FR" : "en-GB";
document.documentElement.lang = lang;

export function setLang(next) {
  localStorage.setItem(KEY, next);
  location.reload();
}


export function tr(text, ...args) {
  const key = Array.isArray(text) ? text.join("{}") : String(text);
  if (lang === "fr") return fill(key, args);
  const [, before, core, after] = key.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const out = fill(EN[core] ?? core, args);
  // Le français met une espace avant « : ; ! ? », l'anglais non.
  return (/^[:;!?]/.test(out) ? before.replace(/ $/, "") : before) + out + after;
}

const server = makeServerTranslator(EN_SERVER, EN_WORDS);
/** Message du serveur (erreur, résumé, problème d'un fichier) : écrit en français par le serveur, reconnu par sa forme. */
export const trServer = (msg) => (lang === "fr" || typeof msg !== "string" ? msg : server(msg));

/** Graphe reçu du serveur, avec les messages de ses problèmes dans la langue de l'interface. */
export function trGraph(g) {
  if (lang === "fr" || !g) return g;
  const issues = (l) => l?.map((i) => ({ ...i, message: trServer(i.message) }));
  return { ...g, issues: issues(g.issues) ?? [], nodes: g.nodes.map((n) => (n.issues?.length ? { ...n, issues: issues(n.issues) } : n)) };
}

/** Réponse brute du serveur contenant des prompts : il y marque les textes collés en français. */
export const trPasted = (json) => (lang === "fr" ? json : json.replaceAll("[texte collé]", "[pasted text]"));
