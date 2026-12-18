// Construit le graphe : nœuds (agents, skills, serveurs MCP) et liens, avec leur source.
//   certain  : champs officiels (skills, tools: Agent(...), mcp__..., mcpServers)
//   declared : champ crewmap (calls ->, next >>)
//   deduced  : nom cité dans le texte, avec la phrase-preuve
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, basename } from "node:path";
import { homedir } from "node:os";
import { parseFrontmatter, toList, parseTool, parseLinkEntry } from "./parse.js";
import { detectMentions } from "./detect.js";
import { validateAgentFile, validateGraph } from "./validate.js";
import { HARNESSES, PROJECT_MARKERS, readMcpServers, parseCodexAgent, harnessById, detectHarness, chosenHarness } from "./harness.js";

// Skills de crewmap lui-même (nom actuel, puis ancien) : jamais lues comme du texte de l'équipe.
const CREWMAP_SKILLS = ["crewmap-link", "crewmap-relier"];

// Palette fixe, attribuée dans l'ordre alphabétique des équipes. Surcharge possible dans .claude/crewmap.json.
// Tons chauds et sourds, accordés à la charte de l'interface (fond crème / ardoise, accent terre cuite).
const PALETTE = ["#6a9bcc", "#788c5d", "#d4a27f", "#c46686", "#9b87c4", "#5a9e94", "#d97757", "#b0aea5"];

// Couleurs des cadres de projets, distinctes de celles des équipes. Le vert, le rouge et l'ambre restent
// réservés au direct, aux erreurs et aux avertissements. Choix de l'utilisateur dans .claude/crewmap.json.
export const PROJECT_PALETTE = ["#6a9bcc", "#9b87c4", "#5a9e94", "#c46686", "#d4a27f", "#7f8fa6", "#a68a64", "#b0aea5"];

function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.codePointAt(0)) >>> 0; return h; }

async function exists(p) { try { await stat(p); return true; } catch { return false; } }
async function readJson(p) {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
}
async function listMd(dir, ext = ".md") {
  try { return (await readdir(dir)).filter((f) => f.endsWith(ext)).sort().map((f) => join(dir, f)); }
  catch { return []; }
}
async function listSkills(dir) {
  try {
    const out = [];
    for (const d of (await readdir(dir)).sort()) {
      const p = join(dir, d, "SKILL.md");
      if (await exists(p)) out.push({ dir: d, path: p });
    }
    return out;
  } catch { return []; }
}

// Dossiers jamais parcourus à la recherche de sous-projets : dépendances, builds, caches.
const SKIP_DIRS = new Set(["node_modules", "build", "dist", "out", "target", "vendor", "coverage", "Pods", "DerivedData",
  "venv", "__pycache__", "tmp", "temp", "fixtures", "__fixtures__", "__tests__"]);
const MAX_PROJECT_DEPTH = 3;

/**
 * Projets du dossier : la racine, plus chaque sous-dossier (jusqu'à 3 niveaux) qui a ses propres agents,
 * skills ou serveurs MCP. Un dossier comme ~/Projets/flutter qui regroupe une API et une app mobile,
 * chacune avec son équipe, devient une seule carte.
 * @returns {Promise<Array<{key: string, label: string, dir: string}>>}  key : chemin relatif ("" pour la racine)
 */
export async function findProjects(root, { nested = true } = {}) {
  const out = [{ key: "", label: basename(root) || root, dir: root }];
  if (!nested) return out;
  const walk = async (dir, depth) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const d = join(dir, e.name);
      // Un sous-dossier est un projet dès qu'un outil d'agents y range quelque chose (Claude Code, Cursor, Codex…).
      let found = false;
      for (const m of PROJECT_MARKERS) if (await exists(join(d, m))) { found = true; break; }
      if (found) {
        out.push({ key: relative(root, d), label: relative(root, d), dir: d });
      }
      if (depth < MAX_PROJECT_DEPTH) await walk(d, depth + 1);
    }
  };
  await walk(root, 1);
  return out;
}

/**
 * @param {string} root  dossier du projet
 * @param {{global?: boolean, home?: string}} opts
 */
export async function buildGraph(root, opts = {}) {
  const home = opts.home ?? homedir();
  const projects = await findProjects(root, { nested: opts.nested !== false });
  const scopes = projects.map((p) => ({ scope: "project", project: p.key, base: join(p.dir, ".claude") }));
  if (opts.global) scopes.push({ scope: "global", project: null, base: join(home, ".claude") });
  const rel = (p) => (p.startsWith(root) ? relative(root, p) : p.replace(home, "~"));

  const nodes = [];
  const issues = [];

  for (const { scope, project, base } of scopes) {
    for (const path of await listMd(join(base, "agents"))) {
      const text = await readFile(path, "utf8");
      const parsed = parseFrontmatter(text);
      const file = rel(path);
      const fileIssues = validateAgentFile(parsed, file);
      const d = parsed.data;
      const id = d.name ? String(d.name) : path.split("/").pop().replace(/\.md$/, "");
      const am = d.crewmap && typeof d.crewmap === "object" && !Array.isArray(d.crewmap) ? d.crewmap : {};
      nodes.push({
        id, ref: id, project, kind: "agent", harness: "claude", scope, file, editable: scope === "project",
        name: d.name ? String(d.name) : null,
        description: d.description ? String(d.description) : "",
        model: d.model ? String(d.model) : null,
        color: d.color ?? null,
        tools: toList(d.tools).map(parseTool),
        skills: toList(d.skills),
        mcpServers: Array.isArray(d.mcpServers)
          ? d.mcpServers.map((m) => (typeof m === "string" ? m : Object.keys(m ?? {})[0])).filter(Boolean)
          : d.mcpServers && typeof d.mcpServers === "object" ? Object.keys(d.mcpServers) : [],
        teams: toList(am.team),
        calls: toList(am.calls).map(parseLinkEntry).filter(Boolean),
        next: toList(am.next).map(parseLinkEntry).filter(Boolean),
        body: parsed.body, bodyStartLine: parsed.bodyStartLine,
        valid: !fileIssues.some((i) => i.severity === "error"),
        issues: fileIssues,
      });
      issues.push(...fileIssues.map((i) => ({ ...i, node: id })));
    }
    for (const { dir, path } of await listSkills(join(base, "skills"))) {
      const parsed = parseFrontmatter(await readFile(path, "utf8"));
      const id = parsed.data.name ? String(parsed.data.name) : dir;
      const file = rel(path);
      const sIssues = [];
      if (parsed.error) sIssues.push({ severity: "error", code: "yaml", message: `Frontmatter illisible : ${parsed.error.message}`, file });
      else if (!parsed.data.description) sIssues.push({ severity: "warning", code: "missing-description", message: "Skill sans description : Claude ne saura pas quand l'utiliser.", file });
      nodes.push({ id, ref: id, project, kind: "skill", harness: "claude", scope, file, editable: scope === "project", description: String(parsed.data.description ?? ""),
        body: parsed.body, bodyStartLine: parsed.bodyStartLine, teams: [], valid: !parsed.error, issues: sIssues });
      issues.push(...sIssues.map((i) => ({ ...i, node: id })));
    }
  }

  // Serveurs MCP de chaque projet (.mcp.json). ~/.claude.json n'est pas lu.
  // Les valeurs des variables d'environnement ne sortent jamais : elles contiennent souvent des secrets.
  // Seul le .mcp.json de la racine est modifiable depuis crewmap ; ceux des sous-projets sont affichés.
  for (const p of projects) {
  const mcpJson = await readJson(join(p.dir, ".mcp.json"));
  for (const [name, def] of Object.entries(mcpJson?.mcpServers ?? {})) {
    const d = def && typeof def === "object" ? def : {};
    const type = d.type ?? (d.url ? "http" : "stdio");
    nodes.push({ id: `mcp:${name}`, ref: name, project: p.key, label: name, kind: "mcp", harness: "claude", scope: "project",
      file: p.key ? `${p.key}/.mcp.json` : ".mcp.json", editable: p.key === "",
      description: type === "stdio" ? [d.command, ...(d.args ?? [])].filter(Boolean).join(" ") : String(d.url ?? ""),
      config: { type, command: d.command ?? null, args: Array.isArray(d.args) ? d.args.map(String) : [], url: d.url ?? null,
        envKeys: Object.keys(d.env ?? {}), headerKeys: Object.keys(d.headers ?? {}) },
      teams: [], valid: true, issues: [] });
  }
  }


  // Les autres outils (Cursor, Codex, Gemini CLI, Antigravity) : lus et affichés, jamais modifiés depuis l'interface.
  for (const p of projects) {
    for (const h of HARNESSES.filter((x) => x.id !== "claude")) {
      if (h.agents) for (const path of await listMd(join(p.dir, h.agents), h.agentFormat === "toml" ? ".toml" : ".md")) {
        const text = await readFile(path, "utf8");
        const parsed = h.agentFormat === "toml" ? parseCodexAgent(text) : parseFrontmatter(text);
        const file = rel(path);
        const d = parsed.data ?? {};
        const id = d.name ? String(d.name) : basename(path).replace(/\.(md|toml)$/, "");
        const am = d.crewmap && typeof d.crewmap === "object" && !Array.isArray(d.crewmap) ? d.crewmap : {};
        const aIssues = [];
        if (parsed.error) aIssues.push({ severity: "error", code: "yaml", message: `${h.label} : fichier illisible${parsed.error.line ? `, ligne ${parsed.error.line}` : ""} : ${parsed.error.message}.`, file, line: parsed.error.line });
        else if (!d.description) aIssues.push({ severity: "warning", code: "missing-description", message: `Agent ${h.label} sans description : l'outil ne saura pas quand lui confier une tâche.`, file });
        nodes.push({
          id, ref: id, project: p.key, kind: "agent", harness: h.id, scope: "project", file, editable: false,
          // Les liens crewmap (calls, next) s'écrivent dans l'en-tête des agents en Markdown ; pas dans un TOML.
          linkable: h.agentFormat !== "toml" && !parsed.error,
          name: d.name ? String(d.name) : null, description: d.description ? String(d.description) : "",
          model: d.model ? String(d.model) : null, color: null,
          tools: [], toolNames: toList(d.tools).map(String), skills: [],
          mcpServers: d.mcpServers && typeof d.mcpServers === "object" ? (Array.isArray(d.mcpServers) ? d.mcpServers.map(String) : Object.keys(d.mcpServers)) : [],
          teams: toList(am.team), calls: toList(am.calls).map(parseLinkEntry).filter(Boolean), next: toList(am.next).map(parseLinkEntry).filter(Boolean),
          body: parsed.body, bodyStartLine: parsed.bodyStartLine, valid: !parsed.error, issues: aIssues,
        });
        issues.push(...aIssues.map((i) => ({ ...i, node: id })));
      }
      const skillFiles = [
        ...(h.skills ? (await listSkills(join(p.dir, h.skills))).map((x) => ({ ...x, workflow: false })) : []),
        ...(h.workflows ? (await listMd(join(p.dir, h.workflows))).map((path) => ({ dir: basename(path, ".md"), path, workflow: true })) : []),
      ];
      for (const { dir, path, workflow } of skillFiles) {
        const parsed = parseFrontmatter(await readFile(path, "utf8"));
        const id = parsed.data?.name ? String(parsed.data.name) : dir;
        // La skill de crewmap, installée aussi dans .agents/ pour Codex, Cursor et Antigravity : une seule fois sur la carte.
        if (CREWMAP_SKILLS.includes(id) && nodes.some((n) => n.kind === "skill" && n.ref === id && n.project === p.key)) continue;
        const file = rel(path);
        const sIssues = parsed.error ? [{ severity: "error", code: "yaml", message: `Frontmatter illisible : ${parsed.error.message}`, file }] : [];
        nodes.push({ id, ref: id, project: p.key, kind: "skill", harness: h.id, ...(workflow ? { workflow: true } : {}), scope: "project", file, editable: false,
          description: String(parsed.data?.description ?? ""), body: parsed.body, bodyStartLine: parsed.bodyStartLine, teams: [], valid: !parsed.error, issues: sIssues });
        issues.push(...sIssues.map((i) => ({ ...i, node: id })));
      }
      if (h.mcp) {
        const r = await readMcpServers(join(p.dir, h.mcp.file), h.mcp.format);
        const file = p.key ? `${p.key}/${h.mcp.file}` : h.mcp.file;
        if (r?.error) issues.push({ severity: "error", code: "mcp-config", message: `${file} illisible : ${r.error}`, file });
        for (const [name, c] of Object.entries(r?.servers ?? {})) {
          // Le même serveur déclaré pour deux outils du même projet : un seul nœud, qui garde ses fichiers.
          const twin = nodes.find((n) => n.kind === "mcp" && n.ref === name && n.project === p.key);
          if (twin) { (twin.alsoIn ??= []).push(file); continue; }
          nodes.push({ id: `mcp:${name}`, ref: name, project: p.key, label: name, kind: "mcp", harness: h.id, scope: "project", file, editable: false,
            description: c.type === "stdio" ? [c.command, ...c.args].filter(Boolean).join(" ") : String(c.url ?? ""), config: c,
            teams: [], valid: true, issues: [] });
        }
      }
    }
  }

  // Même nom dans deux projets (un « reviewer » dans chacun) : le premier garde son nom comme identifiant,
  // les autres prennent « nom@projet ». Les fichiers gardent le nom simple, écrit dans `ref`.
  // Même nom pour deux outils du même projet (un « reviewer » Claude Code et un Cursor) : « nom@cursor ».
  const seen = new Set();
  for (const n of nodes) {
    if (seen.has(n.id)) {
      const where = [`${n.id}@${n.project ?? "global"}`, `${n.id}@${n.harness}`, `${n.id}@${n.project}:${n.harness}`];
      n.id = where.find((x) => !seen.has(x) && !x.endsWith("@")) ?? where.at(-1);
    }
    seen.add(n.id);
  }

  // Configuration crewmap : couleurs d'équipes et liens rejetés.
  const cfg = (await readJson(join(root, ".claude", "crewmap.json"))) ?? {};
  const rejected = new Set((cfg.rejected ?? []).map((r) => `${r.from}|${r.to}`));

  // ---- Liens ----
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Un nom écrit dans un agent désigne d'abord un nœud de son propre projet, puis de la racine, puis d'ailleurs.
  const resolveRef = (ref, kinds, project) => {
    const c = nodes.filter((n) => n.ref === ref && kinds.includes(n.kind));
    return (c.find((n) => n.project === project) ?? c.find((n) => n.project === "") ?? c.find((n) => n.scope === "global") ?? c[0])?.id ?? null;
  };
  const ensureMcp = (name, viaFile, project) => {
    const found = resolveRef(name, ["mcp"], project);
    if (found) return found;
    const id = `mcp:${name}`;
    if (!byId.has(id)) {
      const n = { id, ref: name, project, label: name, kind: "mcp", scope: "unknown", file: viaFile, description: "", teams: [], valid: true, issues: [] };
      nodes.push(n); byId.set(id, n);
    }
    return id;
  };

  const edges = [];
  // `ref` : le nom tel qu'il est écrit dans le fichier ; `to` : l'identifiant du nœud visé (ou ce nom s'il n'existe pas).
  const add = (e) => {
    const src = byId.get(e.from);
    const kinds = e.type === "skill" ? ["skill"] : e.type === "mcp" ? ["mcp"] : e.type === "mention" ? ["agent", "skill"] : ["agent"];
    const ref = e.ref ?? e.to;
    const to = e.type === "mcp" ? e.to : resolveRef(ref, kinds, src?.project) ?? ref;
    const dst = byId.get(to);
    const cross = !!(src && dst && src.project != null && dst.project != null && src.project !== dst.project);
    edges.push({ ...e, id: `${e.from}->${to}:${e.type}`, to, ref, ...(cross ? { crossProject: true } : {}) });
  };
  const declared = [];

  for (const n of nodes.filter((x) => x.kind === "agent")) {
    for (const s of n.skills) add({ from: n.id, to: s, type: "skill", source: "certain",
      evidence: `skills: ${s}`, file: n.file });
    for (const t of n.tools) {
      if (t.tool === "Agent") for (const a of t.args) add({ from: n.id, to: a, type: "spawn", source: "certain",
        evidence: `tools: Agent(${t.args.join(", ")})`, file: n.file,
        note: "Ne s'applique qu'à un agent lancé avec claude --agent." });
      const m = t.tool.match(/^mcp__([^_]+(?:_[^_]+)*?)__/);
      if (m) add({ from: n.id, to: ensureMcp(m[1], n.file, n.project), ref: m[1], type: "mcp", source: "certain", evidence: `tools: ${t.tool}`, file: n.file });
    }
    for (const m of n.mcpServers) add({ from: n.id, to: ensureMcp(m, n.file, n.project), ref: m, type: "mcp", source: "certain", evidence: `mcpServers: ${m}`, file: n.file });
    for (const c of n.calls) { add({ from: n.id, to: c.target, type: "calls", source: "declared", note: c.note, evidence: `crewmap.calls: ${c.target}`, file: n.file }); declared.push(edges.at(-1)); }
    for (const c of n.next) { add({ from: n.id, to: c.target, type: "next", source: "declared", note: c.note, evidence: `crewmap.next: ${c.target}`, file: n.file }); declared.push(edges.at(-1)); }
  }

  // Liens déduits du texte, sauf si un lien certain ou déclaré existe déjà entre les deux nœuds.
  const names = [...new Set(nodes.filter((x) => x.kind !== "mcp").map((x) => x.ref))];
  const strong = new Set(edges.map((e) => `${e.from}|${e.to}`));
  const deducedByPair = new Map();
  // La skill /crewmap-link (ex /crewmap-relier) parle d'agents en général (« a team lead… ») : son texte ne dit rien de l'équipe.
  for (const n of nodes.filter((x) => x.kind !== "mcp" && !(x.kind === "skill" && CREWMAP_SKILLS.includes(x.ref)))) {
    for (const raw of detectMentions({ ...n, id: n.ref }, names)) {
      const m = { ...raw, from: n.id, to: resolveRef(raw.to, ["agent", "skill"], n.project) ?? raw.to };
      if (m.to === n.id) continue;
      const pair = `${m.from}|${m.to}`;
      const ev = { evidence: m.evidence, line: m.line, where: m.where, verb: m.verb, negated: m.negated, confidence: m.confidence };
      if (strong.has(pair)) {
        // Le texte confirme un lien plus sûr : on l'ajoute comme preuve supplémentaire.
        for (const e of edges.filter((x) => x.from === m.from && x.to === m.to)) (e.support ??= []).push(ev);
        continue;
      }
      if (rejected.has(pair)) continue;
      const cur = deducedByPair.get(pair);
      if (!cur) deducedByPair.set(pair, { from: m.from, to: m.to, type: "mention", source: "deduced", file: n.file, mentions: [ev], confidence: m.confidence });
      else { cur.mentions.push(ev); cur.confidence = Math.max(cur.confidence, m.confidence); }
    }
  }
  for (const e of deducedByPair.values()) add(e);

  issues.push(...validateGraph(nodes, declared));
  for (const i of issues) if (i.node && byId.get(i.node) && !byId.get(i.node).issues.includes(i)) {
    const n = byId.get(i.node); if (!n.issues.some((x) => x.message === i.message)) n.issues.push(i);
  }

  // Couleur de chaque cadre de projet : choisie (crewmap.json, "." pour la racine), sinon dans l'ordre de la palette.
  // "none" : cadre neutre, en gris.
  const outProjects = projects.map(({ key, label }, i) => {
    const chosen = cfg.projects?.[key || "."];
    return { key, label, color: chosen === "none" ? null : chosen ?? PROJECT_PALETTE[i % PROJECT_PALETTE.length], chosen: chosen != null };
  });

  // Équipes et couleurs.
  const teamNames = [...new Set(nodes.flatMap((n) => n.teams))].sort();
  const used = new Set();
  const teams = teamNames.map((t) => {
    let color = cfg.teams?.[t];
    if (!color) color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[hash(t) % PALETTE.length];
    used.add(color);
    return { name: t, color };
  });

  // Qui lit chaque nœud (l'emplacement de son fichier), et l'outil utilisé : détecté, ou choisi dans l'interface.
  for (const n of nodes) {
    const h = harnessById.get(n.harness);
    n.readBy = h ? h.readBy[n.workflow ? "workflows" : n.kind === "agent" ? "agents" : n.kind === "skill" ? "skills" : "mcp"] ?? [h.id] : [];
  }
  const { detected, scores } = detectHarness(nodes);
  const chosen = opts.harness !== undefined ? opts.harness : await chosenHarness(root);
  const harness = { current: chosen ?? detected, detected, chosen, scores };

  // Le corps n'est pas envoyé à l'interface en entier : seulement un aperçu.
  const outNodes = nodes.map(({ body, bodyStartLine, ...n }) => ({ ...n, preview: (body ?? "").trim().slice(0, 600) }));
  return {
    root, generatedAt: new Date().toISOString(),
    projects: outProjects, nested: opts.nested !== false, harness,
    nodes: outNodes, edges, teams, issues,
    stats: {
      agents: nodes.filter((n) => n.kind === "agent").length,
      skills: nodes.filter((n) => n.kind === "skill").length,
      mcp: nodes.filter((n) => n.kind === "mcp").length,
      edges: edges.length,
    },
  };
}
