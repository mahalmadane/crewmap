// Écriture des fichiers d'agents. Règles :
//  - seul le frontmatter est modifié, sauf quand l'utilisateur édite le prompt lui-même ;
//  - une copie de sauvegarde est faite avant chaque écriture (.claude/.crewmap/backups) ;
//  - écriture atomique (fichier temporaire puis renommage) ;
//  - le résultat est relu et validé avant d'être écrit ; s'il est illisible, rien n'est écrit ;
//  - un agent supprimé est déplacé dans .claude/.crewmap/trash, jamais effacé.
import { readFile, writeFile, rename, mkdir, stat, cp } from "node:fs/promises";
import { noteWrite, noteMove } from "./journal.js";
import { join, resolve, basename, dirname, sep } from "node:path";
import { createHash } from "node:crypto";
import { parseDocument, isSeq, isMap, isScalar } from "yaml";
import { parseFrontmatter, toList, parseTool, parseLinkEntry } from "./parse.js";
import { buildGraph } from "./graph.js";
import { harnessById } from "./harness.js";

export class EditError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const TEAM_RE = /^[\p{L}\p{N}_ .-]{1,40}$/u;
const TOOL_RE = /^[\w.-]+(\([^()\n]*\))?$/;
const MODEL_RE = /^[\w.[\]-]{1,80}$/;
const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export const hashText = (t) => createHash("sha1").update(t).digest("hex").slice(0, 12);
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "");
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };

// Une seule écriture à la fois, pour éviter que deux requêtes se marchent dessus.
let queue = Promise.resolve();
export function serialized(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

function split(text) {
  const src = text.replace(/^﻿/, "");
  const m = src.match(FM_RE);
  return m ? { fm: m[1], body: src.slice(m[0].length) } : { fm: "", body: src };
}
const join3 = (fm, body) => `---\n${fm.trimEnd()}\n---\n${body}`;
const yamlText = (doc) => doc.toString({ flowCollectionPadding: false, lineWidth: 0 });

// Plusieurs projets sur une même carte : chaque agent ou skill est écrit dans le .claude/ de son projet
// (`project` : chemin relatif à la racine, "" pour la racine elle-même).
function agentsDir(root, project = "") { return join(root, project, ".claude", "agents"); }
function skillsDir(root, project = "") { return join(root, project, ".claude", "skills"); }
/** Projet visé par une création : la racine par défaut, sinon un projet connu de la carte. */
function projectOf(graph, input) {
  const key = String(input?.project ?? "");
  if (key && !(graph.projects ?? []).some((p) => p.key === key)) throw new EditError(`Projet « ${key} » inconnu.`, 404);
  return key;
}
/** Nom déjà pris par un agent ou une skill du même projet (deux projets peuvent avoir chacun leur « reviewer »). */
const taken = (graph, project, name, exceptId) =>
  graph.nodes.some((n) => (n.kind === "agent" || n.kind === "skill") && (n.ref ?? n.id) === name && (n.project ?? "") === project && n.id !== exceptId);
/** Nom écrit dans les fichiers pour un nœud (son identifiant peut être « nom@projet »). */
const refOf = (graph, id) => graph.nodes.find((n) => n.id === id)?.ref ?? String(id).replace(/^mcp:/, "");
function crewDir(root, sub) { return join(root, ".claude", ".crewmap", sub); }
const rel = (root, p) => p.slice(root.length + 1);

/**
 * Trouve le fichier d'un agent du projet. Les agents globaux (~/.claude) restent en lecture seule.
 * Les agents des autres outils (Cursor, Gemini CLI…) ne reçoivent que les liens crewmap (`links`), et seulement
 * s'ils sont en Markdown : leurs autres champs appartiennent à leur outil.
 */
function locate(root, graph, id, { links = false } = {}) {
  const n = graph.nodes.find((x) => x.kind === "agent" && x.id === id);
  if (!n) throw new EditError(`Agent « ${id} » introuvable.`, 404);
  if (n.scope !== "project") throw new EditError(`« ${id} » est un agent global : il n'est pas modifiable depuis ce projet.`, 403);
  const abs = resolve(root, n.file);
  const h = harnessById.get(n.harness ?? "claude");
  if (h.id !== "claude") {
    if (!links) throw new EditError(`« ${id} » est un agent ${h.label} : crewmap l'affiche sans le modifier. Ouvre son fichier (${n.file}) dans ${h.label}.`, 403);
    if (!n.linkable) throw new EditError(`« ${id} » est un agent ${h.label} en TOML : crewmap n'y écrit pas de liens.`, 403);
    if (!abs.startsWith(join(root, n.project ?? "", h.agents) + sep) || !abs.endsWith(".md")) throw new EditError("Chemin de fichier refusé.", 403);
    return { node: n, abs };
  }
  if (!abs.startsWith(agentsDir(root, n.project ?? "") + sep) || !abs.endsWith(".md")) throw new EditError("Chemin de fichier refusé.", 403);
  return { node: n, abs };
}
const LINK_ONLY = new Set(["calls", "next"]);

async function backup(root, abs, text) {
  const dir = crewDir(root, "backups");
  await mkdir(dir, { recursive: true });
  // SKILL.md : on garde le nom du dossier, sinon toutes les sauvegardes de skills s'appelleraient pareil.
  const name = basename(abs) === "SKILL.md" ? `${basename(dirname(abs))}-SKILL.md` : basename(abs);
  const p = join(dir, `${stamp()}-${name}`);
  await writeFile(p, text);
  return rel(root, p);
}

async function atomicWrite(abs, text) {
  let before = null;
  try { before = await readFile(abs, "utf8"); } catch { /* fichier nouveau */ }
  noteWrite(abs, before, text); // pour ⌘Z
  const tmp = `${abs}.crewmap-${process.pid}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, abs);
}

/** Lit un agent, applique `mutate(doc, parts)` au frontmatter, valide et écrit. */
function modify(root, graph, id, mutate, opts = {}) {
  return modifyAt(root, locate(root, graph, id, { links: opts.links }).abs, mutate, opts);
}

/** Même chose pour n'importe quel fichier Markdown à frontmatter (agent ou skill). */
async function modifyAt(root, abs, mutate, { baseHash } = {}) {
  const old = await readFile(abs, "utf8");
  if (baseHash && baseHash !== hashText(old)) {
    throw new EditError("Le fichier a été modifié ailleurs depuis son ouverture. Recharge-le avant d'enregistrer.", 409);
  }
  const parts = split(old);
  const doc = parseDocument(parts.fm);
  if (doc.errors.length) throw new EditError(`Frontmatter illisible : corrige-le à la main d'abord (${doc.errors[0].message.split("\n")[0]}).`, 422);
  if (!isMap(doc.contents) && doc.contents != null) throw new EditError("Le frontmatter n'est pas un dictionnaire YAML.", 422);
  const summary = mutate(doc, parts);
  const next = join3(yamlText(doc), parts.body);
  const check = parseFrontmatter(next);
  if (check.error) throw new EditError(`Écriture annulée : le résultat ne serait pas lisible (${check.error.message}).`, 500);
  if (next === old) return { file: rel(root, abs), unchanged: true, summary };
  const saved = await backup(root, abs, old);
  await atomicWrite(abs, next);
  return { file: rel(root, abs), backup: saved, summary, hash: hashText(next) };
}

// ---------- Listes : conserver la forme d'origine (« a, b » ou liste YAML) ----------

function readList(doc, path) {
  const node = doc.getIn(path, true);
  if (node == null) return [];
  return isSeq(node) ? node.items.map((i) => i.toJSON?.() ?? i) : toList(isScalar(node) ? node.value : node);
}

function writeList(doc, path, items, { flow } = {}) {
  const node = doc.getIn(path, true);
  if (!items.length) { doc.deleteIn(path); return; }
  if (isScalar(node) && typeof node.value === "string") { doc.setIn(path, items.join(", ")); return; }
  const seq = doc.createNode(items);
  seq.flow = isSeq(node) ? node.flow : (flow ?? false);
  doc.setIn(path, seq);
}

/** Retire le bloc crewmap s'il est vide. */
function tidyCrewmap(doc) {
  const cm = doc.get("crewmap", true);
  if (isMap(cm) && cm.items.length === 0) doc.delete("crewmap");
}

// ---------- Validation des entrées ----------

function cleanDescription(v) {
  const s = String(v ?? "").trim();
  if (!s) throw new EditError("La description est obligatoire : sans elle, Claude Code ne charge pas l'agent.");
  if (s.length > 1500) throw new EditError("Description trop longue (1500 caractères maximum).");
  return s;
}
function cleanTeams(v) {
  const list = (Array.isArray(v) ? v : toList(v)).map((t) => String(t).trim()).filter(Boolean);
  for (const t of list) if (!TEAM_RE.test(t)) throw new EditError(`Nom d'équipe refusé : « ${t} ».`);
  return [...new Set(list)];
}
function cleanTools(v) {
  const list = (Array.isArray(v) ? v : toList(v)).map((t) => String(t).trim()).filter(Boolean);
  for (const t of list) if (!TOOL_RE.test(t)) throw new EditError(`Outil refusé : « ${t} ».`);
  return [...new Set(list)];
}
const REF_RE = /^[\w.-]{1,64}$/;
function cleanNames(v, what) {
  const list = (Array.isArray(v) ? v : toList(v)).map((t) => String(t).trim()).filter(Boolean);
  for (const t of list) if (!REF_RE.test(t)) throw new EditError(`Nom de ${what} refusé : « ${t} ».`);
  return [...new Set(list)];
}

/** Réécrit mcpServers en gardant les définitions en ligne des serveurs conservés. */
function setMcpServers(doc, names) {
  const node = doc.get("mcpServers", true);
  if (!names.length) { doc.delete("mcpServers"); return; }
  if (isMap(node)) {
    const missing = names.filter((n) => !mcpNames(node).includes(n));
    if (missing.length) throw new EditError("mcpServers est un dictionnaire dans cet agent : ajoute les serveurs à la main.", 422);
    node.items = node.items.filter((p) => names.includes(String(p.key?.value ?? p.key)));
    return;
  }
  const kept = isSeq(node) ? node.items.filter((i) => {
    const v = i.toJSON?.() ?? i;
    return names.includes(typeof v === "string" ? v : Object.keys(v ?? {})[0]);
  }) : [];
  const seq = doc.createNode([]);
  seq.items = kept;
  for (const n of names) if (!kept.some((i) => { const v = i.toJSON?.() ?? i; return (typeof v === "string" ? v : Object.keys(v ?? {})[0]) === n; })) seq.items.push(doc.createNode(n));
  seq.flow = isSeq(node) ? node.flow : false;
  doc.set("mcpServers", seq);
}

function cleanModel(v) {
  const s = String(v ?? "").trim();
  if (s && !MODEL_RE.test(s)) throw new EditError(`Modèle refusé : « ${s} ».`);
  return s;
}
function cleanPrompt(v) {
  const s = String(v ?? "");
  if (s.length > 200_000) throw new EditError("Prompt trop long.");
  return s.endsWith("\n") ? s : s + "\n";
}

// ---------- Opérations ----------

/** Contenu complet d'un agent, pour l'éditeur. */
export async function readAgent(root, graph, id) {
  const { node, abs } = locate(root, graph, id);
  const text = await readFile(abs, "utf8");
  const { fm, body } = split(text);
  return { id, file: node.file, frontmatter: fm, prompt: body, hash: hashText(text), extra: extraOf(fm, AGENT_KEYS) };
}

export async function createAgent(root, graph, input) {
  const name = String(input.name ?? "").trim();
  if (!NAME_RE.test(name)) throw new EditError("Nom invalide : minuscules, chiffres et tirets, par exemple « api-tester ».");
  const project = projectOf(graph, input);
  if (taken(graph, project, name)) throw new EditError(`Un agent ou une skill s'appelle déjà « ${name} »${project ? ` dans ${project}` : ""}.`, 409);
  const abs = join(agentsDir(root, project), `${name}.md`);
  if (await exists(abs)) throw new EditError(`Le fichier ${rel(root, abs)} existe déjà.`, 409);

  const description = cleanDescription(input.description);
  const tools = cleanTools(input.tools ?? []);
  const model = cleanModel(input.model);
  const teams = cleanTeams(input.teams ?? []);
  const prompt = cleanPrompt(input.prompt?.trim() ? input.prompt : `Tu es ${name}. ${description}\n`);

  const doc = parseDocument("{}");
  doc.contents = doc.createNode({});
  doc.set("name", name);
  doc.set("description", description);
  if (tools.length) doc.set("tools", tools.join(", "));
  if (model) doc.set("model", model);
  if (teams.length) {
    const seq = doc.createNode(teams); seq.flow = true;
    doc.setIn(["crewmap", "team"], teams.length === 1 ? teams[0] : seq);
  }
  const text = join3(yamlText(doc), prompt);
  if (parseFrontmatter(text).error) throw new EditError("Écriture annulée : frontmatter invalide.", 500);
  await mkdir(agentsDir(root, project), { recursive: true });
  await writeFile(abs, text, { flag: "wx" });
  noteWrite(abs, null, text);
  return { file: rel(root, abs), summary: `Agent « ${name} » créé.` };
}

export async function updateAgent(root, graph, id, patch) {
  const allowed = ["name", "description", "model", "tools", "teams", "skills", "mcpServers", "prompt", "extra", "baseHash"];
  for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw new EditError(`Champ non modifiable : « ${k} ».`);
  const changes = [];
  let newName = null;
  if ("name" in patch) {
    // On ajoute un name manquant ; renommer un agent qui en a déjà un casserait les liens des autres.
    newName = String(patch.name ?? "").trim();
    if (!NAME_RE.test(newName)) throw new EditError("Nom invalide : minuscules, chiffres et tirets, par exemple « api-tester ».");
    const self = graph.nodes.find((n) => n.id === id);
    if (taken(graph, self?.project ?? "", newName, id)) throw new EditError(`Un agent ou une skill s'appelle déjà « ${newName} ».`, 409);
  }
  return modify(root, graph, id, (doc, parts) => {
    if (newName) {
      const cur = doc.get("name");
      if (cur && String(cur) !== newName) throw new EditError("Cet agent a déjà un name : le renommer n'est pas possible depuis crewmap.");
      if (!cur) {
        // name en tête du frontmatter, comme Claude Code l'écrit.
        doc.set("name", newName);
        const items = doc.contents.items;
        items.unshift(items.pop());
        changes.push("name");
      }
    }
    if ("description" in patch) { doc.set("description", cleanDescription(patch.description)); changes.push("description"); }
    if ("model" in patch) {
      const m = cleanModel(patch.model);
      if (m) doc.set("model", m); else doc.delete("model");
      changes.push("model");
    }
    if ("tools" in patch) { writeList(doc, ["tools"], cleanTools(patch.tools)); changes.push("tools"); }
    if ("teams" in patch) {
      const teams = cleanTeams(patch.teams);
      if (!teams.length) doc.deleteIn(["crewmap", "team"]);
      else if (teams.length === 1) doc.setIn(["crewmap", "team"], teams[0]);
      else writeList(doc, ["crewmap", "team"], teams, { flow: true });
      tidyCrewmap(doc);
      changes.push("équipes");
    }
    if ("skills" in patch) { writeList(doc, ["skills"], cleanNames(patch.skills, "skill")); changes.push("skills"); }
    if ("mcpServers" in patch) { setMcpServers(doc, cleanNames(patch.mcpServers, "serveur MCP")); changes.push("serveurs MCP"); }
    if ("extra" in patch) { applyExtra(doc, patch.extra, AGENT_KEYS); changes.push("autres champs"); }
    if ("prompt" in patch) { parts.body = cleanPrompt(patch.prompt); changes.push("prompt"); }
    return `Modifié : ${changes.join(", ") || "rien"}.`;
  }, { baseHash: patch.baseHash });
}

export async function deleteAgent(root, graph, id) {
  const { abs } = locate(root, graph, id);
  const cut = await cutIncoming(root, graph, id);
  const dir = crewDir(root, "trash");
  await mkdir(dir, { recursive: true });
  const dest = join(dir, `${stamp()}-${basename(abs)}`);
  await rename(abs, dest);
  noteMove(abs, dest);
  return { file: rel(root, abs), trash: rel(root, dest), ...cut, summary: `Agent « ${id} » déplacé dans la corbeille.${cascadeText(cut)}` };
}

/**
 * Déplace un agent vers un autre projet de la carte : son fichier passe dans le .claude/agents/ de ce projet,
 * tel quel. Les noms écrits dans les fichiers ne changent pas ; comme un nom se résout d'abord dans son propre
 * projet, certains liens peuvent viser un autre agent après le déplacement : le résumé les liste.
 */
export async function moveAgent(root, graph, id, input) {
  const { node, abs } = locate(root, graph, id);
  const project = projectOf(graph, input);
  const from = node.project ?? "";
  if (project === from) throw new EditError(`« ${id} » est déjà dans ce projet.`);
  const name = node.ref ?? id;
  if (taken(graph, project, name)) throw new EditError(`Un agent ou une skill s'appelle déjà « ${name} » dans ${project || "la racine"}.`, 409);
  const dest = join(agentsDir(root, project), basename(abs));
  if (await exists(dest)) throw new EditError(`Le fichier ${rel(root, dest)} existe déjà.`, 409);

  const linked = (g, nid) => g.edges.filter((e) => e.source !== "deduced" && (e.from === nid || e.to === nid));
  const before = linked(graph, id).map((e) => ({ e, other: e.from === id ? e.to : e.from, out: e.from === id }));
  await mkdir(dirname(dest), { recursive: true });
  await rename(abs, dest);
  noteMove(abs, dest);

  const g = await freshGraph(root, graph);
  const moved = g.nodes.find((n) => n.kind === "agent" && n.file === rel(root, dest));
  const newId = moved?.id ?? name;
  const after = linked(g, newId);
  const changed = [];
  for (const { e, other, out } of before) {
    const still = after.some((x) => x.type === e.type && (out ? x.from === newId && x.ref === e.ref && x.to === other : x.to === newId && x.from === other));
    if (still) continue;
    const now = out ? after.find((x) => x.type === e.type && x.from === newId && x.ref === e.ref)?.to : null;
    const desc = (gr, nid) => { const n = gr.nodes.find((x) => x.id === nid); return n ? `${n.ref ?? nid} (${n.project || "racine"})` : nid; };
    changed.push(out ? `${name} → ${e.ref ?? other} : visait ${desc(graph, other)}, ${now ? `vise maintenant ${desc(g, now)}` : "ne trouve plus sa cible"}`
      : `${desc(graph, other)} → ${name} ne le trouve plus`);
  }
  const where = project || "la racine";
  return {
    id: newId, file: rel(root, dest), from, project, changed,
    summary: `Agent « ${name} » déplacé vers ${where}.` + (changed.length ? ` À vérifier : ${changed.join(" ; ")}.` : ""),
  };
}

export async function addLink(root, graph, { from, to, type, note }) {
  if (type === "skill") return addSkillToAgent(root, graph, from, to);
  if (type === "mcp") return addMcpToAgent(root, graph, from, String(to).startsWith("mcp:") ? refOf(graph, to) : String(to));
  if (!["calls", "next"].includes(type)) throw new EditError("Type de lien inconnu (calls, next, skill ou mcp).");
  if (from === to) throw new EditError("Un agent ne peut pas être relié à lui-même.");
  if (!graph.nodes.some((n) => n.kind === "agent" && n.id === to)) throw new EditError(`Agent cible « ${to} » introuvable.`, 404);
  if (graph.edges.some((e) => e.from === from && e.to === to && e.type === type)) throw new EditError("Ce lien existe déjà.", 409);
  const target = refOf(graph, to);
  const n = String(note ?? "").trim().replace(/\s+/g, " ");
  if (n.length > 200) throw new EditError("Note trop longue (200 caractères maximum).");
  return modify(root, graph, from, (doc) => {
    const list = readList(doc, ["crewmap", type]);
    list.push(n ? `${target}: ${n}` : target);
    writeList(doc, ["crewmap", type], list, { flow: true });
    return `Lien ${type} ajouté : ${from} → ${to}.`;
  }, { links: true });
}

/** Agent → skill : ajoute le nom dans `skills` (la skill est alors chargée dans le contexte de l'agent). */
function addSkillToAgent(root, graph, from, skillId) {
  if (!graph.nodes.some((n) => n.kind === "skill" && n.id === skillId)) throw new EditError(`Skill « ${skillId} » introuvable.`, 404);
  const skill = refOf(graph, skillId);
  return modify(root, graph, from, (doc) => {
    const list = readList(doc, ["skills"]).map(String);
    if (list.includes(skill)) throw new EditError(`« ${from} » charge déjà « ${skill} ».`, 409);
    writeList(doc, ["skills"], [...list, skill]);
    return `Skill « ${skill} » ajoutée à ${from}.`;
  });
}

/** Agent → serveur MCP : ajoute le nom dans `mcpServers`. */
function addMcpToAgent(root, graph, from, server) {
  if (!graph.nodes.some((n) => n.kind === "mcp" && (n.ref ?? n.id.slice(4)) === server)) throw new EditError(`Serveur MCP « ${server} » introuvable.`, 404);
  return modify(root, graph, from, (doc) => {
    const node = doc.get("mcpServers", true);
    if (isMap(node)) throw new EditError("mcpServers est écrit sous forme de dictionnaire dans cet agent : ajoute le serveur à la main.", 422);
    const names = mcpNames(node);
    if (names.includes(server)) throw new EditError(`« ${from} » a déjà accès à « ${server} ».`, 409);
    if (isSeq(node)) node.add(doc.createNode(server));
    else doc.set("mcpServers", doc.createNode([server]));
    return `Accès au serveur MCP « ${server} » donné à ${from}.`;
  });
}

/** Noms cités dans mcpServers : "github" ou { github: {...} } (définition en ligne). */
function mcpNames(node) {
  if (isMap(node)) return node.items.map((p) => String(p.key?.value ?? p.key));
  if (!isSeq(node)) return [];
  return node.items.map((i) => { const v = i.toJSON?.() ?? i; return typeof v === "string" ? v : Object.keys(v ?? {})[0]; }).filter(Boolean);
}

export async function removeLink(root, graph, edgeId) {
  const e = graph.edges.find((x) => x.id === edgeId);
  if (!e) throw new EditError("Lien introuvable (la carte a peut-être changé).", 404);

  if (e.source === "deduced") return rejectLink(root, e);
  return modify(root, graph, e.from, (doc) => stripEdge(doc, e), { links: LINK_ONLY.has(e.type) });
}

/** Retire un lien écrit du frontmatter de l'agent source. Renvoie le message à afficher. */
function stripEdge(doc, edge, { refsOnly = false } = {}) {
  const e = { ...edge, to: edge.type === "mcp" ? `mcp:${edge.ref ?? edge.to.replace(/^mcp:/, "")}` : edge.ref ?? edge.to };
  switch (e.type) {
    case "calls": case "next": {
      const list = readList(doc, ["crewmap", e.type]).filter((x) => parseLinkEntry(x)?.target !== e.to);
      writeList(doc, ["crewmap", e.type], list, { flow: true });
      tidyCrewmap(doc);
      return `« ${e.to} » retiré de crewmap.${e.type}.`;
    }
    case "skill":
      writeList(doc, ["skills"], readList(doc, ["skills"]).filter((s) => String(s) !== e.to));
      return `« ${e.to} » retiré de skills : la skill ne sera plus chargée par cet agent.`;
    case "spawn": {
      let dropped = false;
      const tools = readList(doc, ["tools"]).flatMap((t) => {
        const p = parseTool(t);
        if (p.tool !== "Agent" || !p.args.includes(e.to)) return [t];
        const args = p.args.filter((a) => a !== e.to);
        if (!args.length) { dropped = true; return []; } // retirer le dernier nom ne doit pas autoriser tous les agents
        return [`Agent(${args.join(", ")})`];
      });
      writeList(doc, ["tools"], tools);
      return dropped ? `Agent(${e.to}) retiré : l'agent ne peut plus lancer de sous-agent.` : `« ${e.to} » retiré de Agent(...).`;
    }
    case "mcp": {
      const server = e.to.replace(/^mcp:/, "");
      if (e.evidence?.startsWith("mcpServers")) {
        const node = doc.get("mcpServers", true);
        // refsOnly : on retire les références par nom, jamais une définition de serveur écrite dans l'agent.
        if (isMap(node)) { if (!refsOnly) node.delete(server); }
        else if (isSeq(node)) node.items = node.items.filter((i) => {
          const v = i.toJSON?.() ?? i;
          return typeof v === "string" ? v !== server : (refsOnly || !Object.keys(v ?? {}).includes(server));
        });
        const after = doc.get("mcpServers", true);
        if ((isMap(after) || isSeq(after)) && !after.items.length) doc.delete("mcpServers");
      } else {
        writeList(doc, ["tools"], readList(doc, ["tools"]).filter((t) => !String(t).startsWith(`mcp__${server}__`)));
      }
      return `Accès au serveur MCP « ${server} » retiré.`;
    }
    default:
      throw new EditError("Ce lien ne peut pas être supprimé ici.");
  }
}

const LINK_LABEL = { calls: "calls", next: "next", spawn: "Agent()", skill: "skills", mcp: "mcp" };

/**
 * Suppression en cascade : retire de tous les agents du projet les liens écrits qui pointent vers `targetId`
 * (calls, next, Agent(nom), skills, mcpServers / outils mcp__). Chaque fichier modifié est sauvegardé ;
 * tous sont vérifiés avant la première écriture. Les agents globaux ne sont jamais touchés.
 * Les liens déduits disparaissent d'eux-mêmes : ils ne visent que des noms existants.
 */
async function cutIncoming(root, graph, targetId) {
  const edges = graph.edges.filter((e) => e.to === targetId && e.from !== targetId && e.source !== "deduced");
  const bySource = new Map();
  for (const e of edges) bySource.set(e.from, [...(bySource.get(e.from) ?? []), e]);
  const removed = [], kept = [], backups = [];
  const writable = [];
  for (const [from, list] of bySource) {
    const src = graph.nodes.find((n) => n.kind === "agent" && n.id === from);
    if (!src || src.scope !== "project" || (src.harness !== "claude" && (!src.linkable || list.some((e) => !LINK_ONLY.has(e.type))))) { kept.push(...list.map((e) => ({ from, type: LINK_LABEL[e.type] ?? e.type }))); continue; }
    const { abs } = locate(root, graph, from, { links: true });
    const doc = parseDocument(split(await readFile(abs, "utf8")).fm);
    if (doc.errors.length) throw new EditError(`Suppression annulée : le frontmatter de « ${from} » est illisible, corrige-le d'abord.`, 422);
    writable.push([from, list]);
  }
  for (const [from, list] of writable) {
    const r = await modify(root, graph, from, (doc) => { for (const e of list) stripEdge(doc, e, { refsOnly: true }); return ""; }, { links: true });
    if (r.backup) backups.push(r.backup);
    removed.push(...list.map((e) => ({ from, type: LINK_LABEL[e.type] ?? e.type })));
  }
  return { removed, kept, backups };
}

/** Phrase qui résume la cascade, ajoutée au message de suppression. */
function cascadeText({ removed, kept }) {
  const fmt = (l) => l.map((x) => `${x.from} (${x.type})`).join(", ");
  let t = removed.length ? ` ${removed.length} lien${removed.length > 1 ? "s" : ""} retiré${removed.length > 1 ? "s" : ""} : ${fmt(removed)}.` : "";
  if (kept.length) t += ` Non modifiés (agents globaux) : ${fmt(kept)}.`;
  return t;
}

/**
 * Couleur du cadre d'un projet, notée dans .claude/crewmap.json (clé "." pour la racine).
 * color : "#rrggbb", "none" (cadre gris) ou null (revenir à la couleur proposée).
 */
export async function setProjectColor(root, graph, { project, color }) {
  const key = projectOf(graph, { project });
  if (color != null && color !== "none" && !/^#[0-9a-f]{6}$/i.test(String(color))) throw new EditError("Couleur invalide : attendu #rrggbb.");
  const p = join(root, ".claude", "crewmap.json");
  let cfg = {}, old = null;
  try { old = await readFile(p, "utf8"); cfg = JSON.parse(old); } catch {
    if (old != null) throw new EditError(".claude/crewmap.json est illisible : corrige-le à la main d'abord.", 422);
  }
  const projects = { ...(cfg.projects ?? {}) };
  if (color == null) delete projects[key || "."]; else projects[key || "."] = String(color).toLowerCase();
  if (Object.keys(projects).length) cfg.projects = projects; else delete cfg.projects;
  const saved = old != null ? await backup(root, p, old) : null;
  await mkdir(join(root, ".claude"), { recursive: true });
  await atomicWrite(p, JSON.stringify(cfg, null, 2) + "\n");
  const name = graph.projects.find((x) => x.key === key)?.label ?? key;
  return { file: ".claude/crewmap.json", backup: saved,
    summary: color == null ? `Couleur du cadre « ${name} » remise par défaut.` : color === "none" ? `Cadre « ${name} » en gris.` : `Cadre « ${name} » en ${String(color).toLowerCase()}.` };
}

/** Un lien déduit n'est écrit dans aucun agent : on le note comme rejeté dans .claude/crewmap.json. */
async function rejectLink(root, e) {
  const p = join(root, ".claude", "crewmap.json");
  let cfg = {};
  let old = null;
  try { old = await readFile(p, "utf8"); cfg = JSON.parse(old); } catch (err) {
    if (old != null) throw new EditError(".claude/crewmap.json est illisible : corrige-le à la main d'abord.", 422);
  }
  cfg.rejected = [...(cfg.rejected ?? []).filter((r) => !(r.from === e.from && r.to === e.to)), { from: e.from, to: e.to }];
  const saved = old != null ? await backup(root, p, old) : null;
  await mkdir(join(root, ".claude"), { recursive: true });
  await atomicWrite(p, JSON.stringify(cfg, null, 2) + "\n");
  return { file: ".claude/crewmap.json", backup: saved, summary: `Lien déduit ${e.from} → ${e.to} masqué (noté dans crewmap.json).` };
}

// =====================================================================
// Skills : .claude/skills/<nom>/SKILL.md
// =====================================================================

function locateSkill(root, graph, id) {
  const n = graph.nodes.find((x) => x.kind === "skill" && x.id === id);
  if (!n) throw new EditError(`Skill « ${id} » introuvable.`, 404);
  if (n.scope !== "project") throw new EditError(`« ${id} » est une skill globale : lecture seule depuis ce projet.`, 403);
  const abs = resolve(root, n.file);
  if (!abs.startsWith(skillsDir(root, n.project ?? "") + sep) || basename(abs) !== "SKILL.md") throw new EditError("Chemin de fichier refusé.", 403);
  return { node: n, abs };
}

export async function readSkill(root, graph, id) {
  const { node, abs } = locateSkill(root, graph, id);
  const text = await readFile(abs, "utf8");
  const { fm, body } = split(text);
  return { id, file: node.file, frontmatter: fm, prompt: body, hash: hashText(text), extra: extraOf(fm, SKILL_KEYS) };
}

export async function createSkill(root, graph, input) {
  const name = String(input.name ?? "").trim();
  if (!NAME_RE.test(name)) throw new EditError("Nom invalide : minuscules, chiffres et tirets, par exemple « rapport-api ».");
  const project = projectOf(graph, input);
  if (taken(graph, project, name)) throw new EditError(`Un agent ou une skill s'appelle déjà « ${name} »${project ? ` dans ${project}` : ""}.`, 409);
  const dir = join(skillsDir(root, project), name);
  if (await exists(dir)) throw new EditError(`Le dossier ${rel(root, dir)} existe déjà.`, 409);
  const description = cleanDescription(input.description);
  const body = cleanPrompt(String(input.prompt ?? "").trim() ? input.prompt : `${description}\n`);
  const doc = parseDocument("{}");
  doc.contents = doc.createNode({ name, description });
  const text = join3(yamlText(doc), body);
  if (parseFrontmatter(text).error) throw new EditError("Écriture annulée : frontmatter invalide.", 500);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), text, { flag: "wx" });
  noteWrite(join(dir, "SKILL.md"), null, text);

  // Option : la charger tout de suite dans des agents.
  const loaded = [];
  for (const agent of cleanNames(input.agents ?? [], "agent")) {
    const g = { ...graph, nodes: [...graph.nodes, { id: name, ref: name, project, kind: "skill" }] };
    await addSkillToAgent(root, g, agent, name);
    loaded.push(agent);
  }
  return { file: rel(root, join(dir, "SKILL.md")),
    summary: `Skill « ${name} » créée${loaded.length ? `, chargée par ${loaded.join(", ")}` : ""}.` };
}

export async function updateSkill(root, graph, id, patch) {
  for (const k of Object.keys(patch)) if (!["description", "prompt", "extra", "baseHash"].includes(k)) throw new EditError(`Champ non modifiable : « ${k} ».`);
  const { abs } = locateSkill(root, graph, id);
  const changes = [];
  return modifyAt(root, abs, (doc, parts) => {
    if ("description" in patch) { doc.set("description", cleanDescription(patch.description)); changes.push("description"); }
    if ("extra" in patch) { applyExtra(doc, patch.extra, SKILL_KEYS); changes.push("autres champs"); }
    if ("prompt" in patch) { parts.body = cleanPrompt(patch.prompt); changes.push("instructions"); }
    return `Skill modifiée : ${changes.join(", ") || "rien"}.`;
  }, { baseHash: patch.baseHash });
}

/** Le dossier entier de la skill part à la corbeille (elle peut contenir d'autres fichiers). */
export async function deleteSkill(root, graph, id) {
  const { abs } = locateSkill(root, graph, id);
  const cut = await cutIncoming(root, graph, id);
  const dir = dirname(abs);
  const trash = crewDir(root, "trash");
  await mkdir(trash, { recursive: true });
  const dest = join(trash, `${stamp()}-skill-${basename(dir)}`);
  await rename(dir, dest);
  noteMove(dir, dest);
  return { file: rel(root, dir), trash: rel(root, dest), ...cut, summary: `Skill « ${id} » déplacée dans la corbeille.${cascadeText(cut)}` };
}

// =====================================================================
// Tous les champs : renommer (en mettant à jour les liens des autres agents) et les autres clés du frontmatter.

// Clés que le formulaire gère lui-même ; le reste du frontmatter s'édite librement en YAML (« autres champs »).
const AGENT_KEYS = ["name", "description", "tools", "model", "skills", "mcpServers", "crewmap"];
const SKILL_KEYS = ["name", "description"];

/** Les clés du frontmatter que le formulaire ne gère pas, en texte YAML. */
function extraOf(fm, managed) {
  const doc = parseDocument(fm);
  if (doc.errors.length || !isMap(doc.contents)) return "";
  const out = parseDocument("{}");
  out.contents = out.createNode({});
  for (const pair of doc.contents.items) {
    const k = String(pair.key?.value ?? pair.key);
    if (!managed.includes(k)) out.contents.items.push(pair);
  }
  return out.contents.items.length ? yamlText(out) : "";
}

/** Remplace les autres clés par celles du texte YAML : modifiées sur place, ajoutées à la fin, retirées si absentes. */
function applyExtra(doc, text, managed) {
  const src = parseDocument(String(text ?? "").trim() || "{}");
  if (src.errors.length) throw new EditError(`Autres champs : YAML invalide (${src.errors[0].message.split("\n")[0]}).`, 422);
  if (src.contents != null && !isMap(src.contents)) throw new EditError("Autres champs : il faut des lignes « clé: valeur ».", 422);
  const pairs = src.contents?.items ?? [];
  const keys = pairs.map((p) => String(p.key?.value ?? p.key));
  const clash = keys.filter((k) => managed.includes(k));
  if (clash.length) throw new EditError(`Autres champs : « ${clash.join(", ")} » se règle avec le formulaire, pas ici.`, 422);
  if (!isMap(doc.contents)) doc.contents = doc.createNode({});
  for (const pair of [...doc.contents.items]) {
    const k = String(pair.key?.value ?? pair.key);
    if (!managed.includes(k) && !keys.includes(k)) doc.delete(k);
  }
  for (const pair of pairs) doc.set(String(pair.key?.value ?? pair.key), pair.value);
}

/** Fait pointer un lien écrit vers un nouveau nom (agent, skill ou serveur MCP renommé). */
function retargetEdge(doc, edge, to) {
  const e = { ...edge, to: edge.type === "mcp" ? `mcp:${edge.ref ?? edge.to.replace(/^mcp:/, "")}` : edge.ref ?? edge.to };
  switch (e.type) {
    case "calls": case "next": {
      const list = readList(doc, ["crewmap", e.type]).map((x) => {
        const p = parseLinkEntry(x);
        if (p?.target !== e.to) return x;
        if (x && typeof x === "object") return { [to]: p.note };
        return p.note ? `${to}: ${p.note}` : to;
      });
      writeList(doc, ["crewmap", e.type], list, { flow: true });
      return;
    }
    case "skill":
      writeList(doc, ["skills"], readList(doc, ["skills"]).map((x) => (String(x) === e.to ? to : x)));
      return;
    case "spawn":
      writeList(doc, ["tools"], readList(doc, ["tools"]).map((t) => {
        const p = parseTool(t);
        return p.tool === "Agent" && p.args.includes(e.to) ? `Agent(${p.args.map((a) => (a === e.to ? to : a)).join(", ")})` : t;
      }));
      return;
    case "mcp": {
      const old = e.to.replace(/^mcp:/, "");
      const node = doc.get("mcpServers", true);
      if (isSeq(node)) {
        node.items = node.items.map((i) => {
          const v = i.toJSON?.() ?? i;
          return typeof v === "string" && v === old ? doc.createNode(to) : i;
        });
      }
      writeList(doc, ["tools"], readList(doc, ["tools"]).map((t) => (String(t).startsWith(`mcp__${old}__`) || String(t) === `mcp__${old}` ? String(t).replace(`mcp__${old}`, `mcp__${to}`) : t)));
      return;
    }
  }
}

/** Renommage : les liens écrits des autres agents du projet suivent le nouveau nom (agents globaux : non modifiés). */
async function retargetIncoming(root, graph, targetId, to) {
  const edges = graph.edges.filter((e) => e.to === targetId && e.from !== targetId && e.source !== "deduced");
  const bySource = new Map();
  for (const e of edges) bySource.set(e.from, [...(bySource.get(e.from) ?? []), e]);
  const updated = [], kept = [];
  const writable = [];
  for (const [from, list] of bySource) {
    const src = graph.nodes.find((n) => n.kind === "agent" && n.id === from);
    if (!src || src.scope !== "project" || (src.harness !== "claude" && (!src.linkable || list.some((e) => !LINK_ONLY.has(e.type))))) { kept.push(from); continue; }
    const { abs } = locate(root, graph, from, { links: true });
    if (parseDocument(split(await readFile(abs, "utf8")).fm).errors.length) {
      throw new EditError(`Renommage annulé : le frontmatter de « ${from} » est illisible, corrige-le d'abord.`, 422);
    }
    writable.push([from, list]);
  }
  for (const [from, list] of writable) {
    await modify(root, graph, from, (doc) => { for (const e of list) retargetEdge(doc, e, to); return ""; }, { links: true });
    updated.push(from);
  }
  return { updated, kept };
}
const renameText = ({ updated, kept }) =>
  (updated.length ? ` Liens mis à jour dans : ${updated.join(", ")}.` : "") + (kept.length ? ` Non modifiés (agents globaux) : ${kept.join(", ")}.` : "");

const freshGraph = (root, graph) => buildGraph(root, { global: graph.nodes.some((n) => n.scope === "global"), nested: graph.nested !== false });

export async function renameAgent(root, graph, id, newName) {
  const name = String(newName ?? "").trim();
  if (!NAME_RE.test(name)) throw new EditError("Nom invalide : minuscules, chiffres et tirets, par exemple « api-tester ».");
  const { node, abs } = locate(root, graph, id);
  if (taken(graph, node.project ?? "", name)) throw new EditError(`Un agent ou une skill s'appelle déjà « ${name} ».`, 409);
  const dest = basename(abs) === `${node.ref ?? id}.md` ? join(dirname(abs), `${name}.md`) : abs;
  if (dest !== abs && await exists(dest)) throw new EditError(`Le fichier .claude/agents/${name}.md existe déjà.`, 409);
  const links = await retargetIncoming(root, graph, id, name);
  await modifyAt(root, abs, (doc) => { doc.set("name", name); return ""; });
  if (dest !== abs) { await rename(abs, dest); noteMove(abs, dest); }
  return { id: name, file: rel(root, dest), ...links, summary: `Agent « ${id} » renommé en « ${name} ».${renameText(links)}` };
}

export async function renameSkill(root, graph, id, newName) {
  const name = String(newName ?? "").trim();
  if (!NAME_RE.test(name)) throw new EditError("Nom invalide : minuscules, chiffres et tirets, par exemple « revue-code ».");
  const { node, abs } = locateSkill(root, graph, id);
  if (taken(graph, node.project ?? "", name)) throw new EditError(`Un agent ou une skill s'appelle déjà « ${name} ».`, 409);
  const dir = dirname(abs);
  const destDir = join(dirname(dir), name);
  if (await exists(destDir)) throw new EditError(`Le dossier .claude/skills/${name} existe déjà.`, 409);
  const links = await retargetIncoming(root, graph, id, name);
  await modifyAt(root, abs, (doc) => { doc.set("name", name); return ""; });
  await rename(dir, destDir);
  noteMove(dir, destDir);
  return { id: name, file: rel(root, join(destDir, "SKILL.md")), ...links, summary: `Skill « ${id} » renommée en « ${name} ».${renameText(links)}` };
}

/**
 * Enregistrement complet d'un agent depuis l'éditeur : renommage éventuel d'abord, puis les champs
 * (y compris les autres clés du frontmatter). Le tout forme une seule opération annulable.
 */
export async function saveAgent(root, graph, id, patch) {
  const { name, extra, ...rest } = patch;
  const node = graph.nodes.find((x) => x.kind === "agent" && x.id === id);
  let cur = id, g = graph;
  if (name != null && String(name).trim() !== (node?.ref ?? id) && node?.name) {
    const { abs } = locate(root, graph, id);
    if (rest.baseHash && rest.baseHash !== hashText(await readFile(abs, "utf8"))) {
      throw new EditError("Le fichier a été modifié ailleurs depuis son ouverture. Recharge-le avant d'enregistrer.", 409);
    }
    const r = await renameAgent(root, graph, id, name);
    cur = r.id; g = await freshGraph(root, graph); delete rest.baseHash;
    if (!Object.keys(rest).length && extra === undefined) return { ...r, renamed: cur };
    const u = await updateAgent(root, g, cur, { ...rest, ...(extra !== undefined ? { extra } : {}) });
    return { ...u, id: cur, renamed: cur, summary: `${r.summary} ${u.summary}` };
  }
  const u = await updateAgent(root, g, cur, { ...rest, ...(name != null ? { name } : {}), ...(extra !== undefined ? { extra } : {}) });
  return { ...u, id: cur };
}

export async function saveSkill(root, graph, id, patch) {
  const { name, ...rest } = patch;
  const skillNode = graph.nodes.find((x) => x.kind === "skill" && x.id === id);
  if (name != null && String(name).trim() !== (skillNode?.ref ?? id)) {
    const { abs } = locateSkill(root, graph, id);
    if (rest.baseHash && rest.baseHash !== hashText(await readFile(abs, "utf8"))) {
      throw new EditError("Le fichier a été modifié ailleurs depuis son ouverture. Recharge-le avant d'enregistrer.", 409);
    }
    const r = await renameSkill(root, graph, id, name);
    delete rest.baseHash;
    const keys = Object.keys(rest);
    if (!keys.length) return { ...r, renamed: r.id };
    const u = await updateSkill(root, await freshGraph(root, graph), r.id, rest);
    return { ...u, id: r.id, renamed: r.id, summary: `${r.summary} ${u.summary}` };
  }
  return { ...(await updateSkill(root, graph, id, rest)), id };
}

// =====================================================================
// Copier / coller (⌘C / ⌘V) : duplique un agent ou une skill du projet sous un nouveau nom.
// La copie garde tout (frontmatter, prompt, liens sortants, fichiers de la skill) ; seul le name change.

function copyName(graph, node, used) {
  const base = (node.ref ?? node.id).replace(/-copie(-\d+)?$/, "");
  for (let i = 1; i < 1000; i++) {
    const name = `${base}-copie${i > 1 ? `-${i}` : ""}`;
    if (NAME_RE.test(name) && !taken(graph, node.project ?? "", name) && !used(name)) return name;
  }
  throw new EditError("Impossible de trouver un nom libre pour la copie.", 409);
}

function renamedText(text, name) {
  const parts = split(text);
  const doc = parseDocument(parts.fm);
  if (doc.errors.length || (!isMap(doc.contents) && doc.contents != null)) throw new EditError("Copie impossible : frontmatter illisible.", 422);
  if (doc.contents == null) doc.contents = doc.createNode({});
  doc.set("name", name);
  const out = join3(yamlText(doc), parts.body);
  if (parseFrontmatter(out).error) throw new EditError("Copie annulée : le résultat ne serait pas lisible.", 500);
  return out;
}

/** Prépare dans .crewmap/staging puis met en place d'un seul déplacement (annulable avec ⌘Z). */
async function stage(root, build, dest) {
  const staging = join(crewDir(root, "staging"), `${stamp()}-${basename(dest)}`);
  await mkdir(dirname(staging), { recursive: true });
  await build(staging);
  if (await exists(dest)) throw new EditError(`« ${rel(root, dest)} » existe déjà.`, 409);
  await mkdir(dirname(dest), { recursive: true });
  await rename(staging, dest);
  noteMove(staging, dest);
}

export async function duplicateAgent(root, graph, id) {
  const { node, abs } = locate(root, graph, id);
  const used = new Set();
  const name = copyName(graph, node, (n) => used.has(n));
  const dest = join(dirname(abs), `${name}.md`);
  const text = renamedText(await readFile(abs, "utf8"), name);
  await stage(root, (tmp) => writeFile(tmp, text), dest);
  return { id: name, file: rel(root, dest), summary: `Agent « ${id} » copié en « ${name} ».` };
}

export async function duplicateSkill(root, graph, id) {
  const { node, abs } = locateSkill(root, graph, id);
  const name = copyName(graph, node, () => false);
  const dest = join(dirname(dirname(abs)), name);
  const text = renamedText(await readFile(abs, "utf8"), name);
  await stage(root, async (tmp) => { await cp(dirname(abs), tmp, { recursive: true }); await writeFile(join(tmp, "SKILL.md"), text); }, dest);
  return { id: name, file: rel(root, join(dest, "SKILL.md")), summary: `Skill « ${id} » copiée en « ${name} ».` };
}

// =====================================================================
// Serveurs MCP du projet : .mcp.json
// Claude Code demande à l'utilisateur d'approuver un serveur de projet avant de le lancer.
// =====================================================================

const MCP_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]|_(?!_)){0,63}$/; // pas de « __ » : il sépare serveur et outil
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

async function readMcpJson(root) {
  const path = join(root, ".mcp.json");
  let text = null;
  try { text = await readFile(path, "utf8"); } catch { return { path, text: null, cfg: { mcpServers: {} } }; }
  let cfg;
  try { cfg = JSON.parse(text); } catch { throw new EditError(".mcp.json est illisible : corrige-le à la main d'abord.", 422); }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new EditError(".mcp.json n'est pas un objet JSON.", 422);
  cfg.mcpServers ??= {};
  return { path, text, cfg };
}

async function writeMcpJson(root, { path, text, cfg }) {
  const saved = text != null ? await backup(root, path, text) : null;
  await atomicWrite(path, JSON.stringify(cfg, null, 2) + "\n");
  return saved;
}

function cleanEnv(v) {
  const out = {};
  for (const [k, val] of Object.entries(v ?? {})) {
    if (!ENV_RE.test(k)) throw new EditError(`Nom de variable refusé : « ${k} ».`);
    if (/[\r\n]/.test(String(val))) throw new EditError(`Valeur de ${k} sur plusieurs lignes refusée.`);
    out[k] = String(val);
  }
  return out;
}

function cleanMcp(input, previous) {
  const type = ["http", "sse"].includes(input.type) ? input.type : "stdio";
  if (type === "stdio") {
    const command = String(input.command ?? "").trim();
    if (!command || /[\r\n]/.test(command) || command.length > 300) throw new EditError("Commande requise, sur une ligne (ex. npx).");
    const args = (Array.isArray(input.args) ? input.args : []).map(String);
    if (args.length > 50 || args.some((a) => /[\r\n]/.test(a))) throw new EditError("Arguments refusés.");
    const def = { command };
    if (args.length) def.args = args;
    // env absent = on garde les variables existantes (le navigateur ne connaît pas leurs valeurs).
    const env = input.env === undefined ? previous?.env : cleanEnv(input.env);
    if (env && Object.keys(env).length) def.env = env;
    return def;
  }
  const url = String(input.url ?? "").trim();
  if (!/^https?:\/\/[^\s]+$/.test(url)) throw new EditError("Adresse http(s) requise pour un serveur distant.");
  const def = { type, url };
  if (previous?.headers) def.headers = previous.headers; // en-têtes (jetons) conservés tels quels
  return def;
}

export async function saveMcp(root, graph, input, { create }) {
  const name = String(input.name ?? "").trim();
  if (!MCP_NAME_RE.test(name)) throw new EditError("Nom invalide : lettres, chiffres, « - » ou « _ » (pas « __ »), par exemple « github ».");
  const file = await readMcpJson(root);
  const exists = Object.hasOwn(file.cfg.mcpServers, name);
  if (create && exists) throw new EditError(`Le serveur « ${name} » existe déjà dans .mcp.json.`, 409);
  if (!create && !exists) throw new EditError(`Serveur « ${name} » introuvable dans .mcp.json.`, 404);
  const def = cleanMcp(input, file.cfg.mcpServers[name]);
  // Renommer : la clé change de place dans .mcp.json, et les agents qui y ont accès suivent.
  const to = !create && input.rename != null && String(input.rename).trim() !== name ? String(input.rename).trim() : null;
  if (to) {
    if (!MCP_NAME_RE.test(to)) throw new EditError("Nouveau nom invalide : lettres, chiffres, « - » ou « _ » (pas « __ »).");
    if (Object.hasOwn(file.cfg.mcpServers, to)) throw new EditError(`Le serveur « ${to} » existe déjà dans .mcp.json.`, 409);
    file.cfg.mcpServers = Object.fromEntries(Object.entries(file.cfg.mcpServers).map(([k, v]) => (k === name ? [to, def] : [k, v])));
  } else file.cfg.mcpServers[name] = def;
  const saved = await writeMcpJson(root, file);
  if (to) {
    const links = await retargetIncoming(root, graph, `mcp:${name}`, to);
    return { file: ".mcp.json", backup: saved, id: `mcp:${to}`, renamed: `mcp:${to}`, ...links,
      summary: `Serveur MCP « ${name} » renommé en « ${to} ».${renameText(links)} Claude Code demandera de l'approuver au prochain lancement.` };
  }

  const linked = [];
  if (create) {
    const g = { ...graph, nodes: [...graph.nodes, { id: `mcp:${name}`, kind: "mcp" }] };
    for (const agent of cleanNames(input.agents ?? [], "agent")) { await addMcpToAgent(root, g, agent, name); linked.push(agent); }
  }
  return { file: ".mcp.json", backup: saved,
    summary: `Serveur MCP « ${name} » ${create ? "ajouté" : "modifié"}${linked.length ? `, accessible à ${linked.join(", ")}` : ""}. Claude Code demandera de l'approuver au prochain lancement.` };
}

export async function deleteMcp(root, graph, name) {
  const file = await readMcpJson(root);
  if (!Object.hasOwn(file.cfg.mcpServers, name)) throw new EditError(`Serveur « ${name} » introuvable dans .mcp.json.`, 404);
  const cut = await cutIncoming(root, graph, `mcp:${name}`);
  delete file.cfg.mcpServers[name];
  const saved = await writeMcpJson(root, file);
  return { file: ".mcp.json", backup: saved, ...cut, summary: `Serveur MCP « ${name} » retiré de .mcp.json.${cascadeText(cut)}` };
}
