// Interface en deux langues : chaque texte a sa version anglaise, et les messages du serveur sont reconnus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fill, makeServerTranslator } from "../ui/src/i18n-core.js";
import { EN, EN_SERVER, EN_WORDS } from "../ui/src/en.js";

const UI = new URL("../ui/src/", import.meta.url);
const one = makeServerTranslator(EN_SERVER, EN_WORDS);

/** Clés d'un fichier : tr("…") et tr`… ${x} …`, gabarits imbriqués compris. */
function keysOf(src) {
  const keys = [...src.matchAll(/\btr\(("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
  for (const m of src.matchAll(/\btr`/g)) {
    let i = m.index + 3, key = "";
    while (src[i] !== "`") {
      if (src[i] === "$" && src[i + 1] === "{") {
        let depth = 1; i += 2;
        while (depth) { if (src[i] === "{") depth++; else if (src[i] === "}") depth--; i++; }
        key += "{}";
      } else key += src[i++];
    }
    keys.push(key);
  }
  return keys.map((k) => k.trim());
}

test("chaque texte de l'interface a une traduction anglaise", async () => {
  const missing = [];
  let seen = 0;
  for (const f of await readdir(UI)) {
    if (!/\.jsx?$/.test(f) || /^(i18n|en\b)/.test(f)) continue;
    for (const k of keysOf(await readFile(new URL(f, UI), "utf8"))) {
      seen++;
      if (/\p{L}/u.test(k.replace(/\{\}/g, "")) && !Object.hasOwn(EN, k)) missing.push(`${f} : ${k}`);
    }
  }
  assert.ok(seen > 400, `${seen} textes trouvés`);
  assert.deepEqual(missing, []);
});

test("une traduction garde tous les trous de l'original, ou les numérote", () => {
  for (const [fr, en] of [...Object.entries(EN), ...Object.entries(EN_SERVER)]) {
    const count = (s) => (s.match(/\{\}/g) ?? []).length;
    if (/\{\d\}/.test(en)) assert.equal(count(en), 0, en);
    else assert.equal(count(en), count(fr), fr);
  }
});

test("fill remplit dans l'ordre ou par numéro", () => {
  assert.equal(fill("{} → {}", ["a", "b"]), "a → b");
  assert.equal(fill("{1} de {0}", ["a", "b"]), "b de a");
});

test("messages du serveur : phrases enchaînées, listes, et libellés d'annulation", () => {
  assert.equal(one("Agent « dev » déplacé dans la corbeille. 2 liens retirés : a, b. Non modifiés (agents globaux) : c."),
    "Agent “dev” moved to the trash. 2 links removed: a, b. Not changed (global agents): c.");
  assert.equal(one("Serveur MCP « gh » ajouté, accessible à a, b. Claude Code demandera de l'approuver au prochain lancement."),
    "MCP server “gh” added, available to a, b. Claude Code will ask you to approve it at the next start.");
  assert.equal(one("Modifié : name, équipes, outils."), "Changed: name, teams, tools.");
  assert.equal(one("Annulé : Agent « dev » créé."), "Undone: Agent “dev” created.");
  assert.equal(one("Agent « x » déplacé vers la racine. À vérifier : x → y : visait y (api), ne trouve plus sa cible ; z (racine) → x ne le trouve plus."),
    "Agent “x” moved to the root. To check: x → y: pointed to y (api), no longer finds its target; z (root) → x no longer finds it.");
  assert.equal(one("Frontmatter illisible, ligne 3 : bad indentation. Claude Code ignorera cet agent."),
    "Unreadable frontmatter, line 3: bad indentation. Claude Code will ignore this agent.");
  assert.equal(one("Agent « outils » créé."), "Agent “outils” created.", "le nom d'un agent n'est pas traduit");
  assert.equal(one("spawn npx ENOENT"), "spawn npx ENOENT");
});
