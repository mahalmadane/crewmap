// Construit le graphe : nœuds (agents, skills, serveurs MCP) et liens, avec leur source.
//   certain  : champs officiels (skills, tools: Agent(...), mcp__..., mcpServers)
//   declared : champ crewmap (calls ->, next >>)
//   deduced  : nom cité dans le texte, avec la phrase-preuve
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { homedir } from "node:os";
import { parseFrontmatter, toList, parseTool, parseLinkEntry } from "./parse.js";
import { detectMentions } from "./detect.js";
import { validateAgentFile, validateGraph } from "./validate.js";

// Palette fixe, attribuée dans l'ordre alphabétique des équipes. Surcharge possible dans .claude/crewmap.json.
// Tons chauds et sourds, accordés à la charte de l'interface (fond crème / ardoise, accent terre cuite).
const PALETTE = ["#6a9bcc", "#788c5d", "#d4a27f", "#c46686", "#9b87c4", "#5a9e94", "#d97757", "#b0aea5"];

function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.codePointAt(0)) >>> 0; return h; }

async function exists(p) { try { await stat(p); return true; } catch { return false; } }
async function readJson(p) {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
}
async function listMd(dir) {
  try { return (await readdir(dir)).filter((f) => f.endsWith(".md")).sort().map((f) => join(dir, f)); }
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

/**
 * @param {string} root  dossier du projet
 * @param {{global?: boolean, home?: string}} opts
 */
export async function buildGraph(root, opts = {}) {
  const home = opts.home ?? homedir();
  const scopes = [{ scope: "project", base: join(root, ".claude") }];
  if (opts.global) scopes.push({ scope: "global", base: join(home, ".claude") });
  const rel = (p) => (p.startsWith(root) ? relative(root, p) : p.replace(home, "~"));

  const nodes = [];
  const issues = [];

  for (const { scope, base } of scopes) {
    for (const path of await listMd(join(base, "agents"))) {
      const text = await readFile(path, "utf8");
      const parsed = parseFrontmatter(text);
      const file = rel(path);
      const fileIssues = validateAgentFile(parsed, file);
      const d = parsed.data;
      const id = d.name ? String(d.name) : path.split("/").pop().replace(/\.md$/, "");
      const am = d.crewmap && typeof d.crewmap === "object" && !Array.isArray(d.crewmap) ? d.crewmap : {};
      nodes.push({
        id, kind: "agent", scope, file, editable: scope === "project",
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
      nodes.push({ id, kind: "skill", scope, file, editable: scope === "project", description: String(parsed.data.description ?? ""),
        body: parsed.body, bodyStartLine: parsed.bodyStartLine, teams: [], valid: !parsed.error, issues: sIssues });
      issues.push(...sIssues.map((i) => ({ ...i, node: id })));
    }
  }

  // Serveurs MCP du projet (.mcp.json). ~/.claude.json n'est pas lu.
  // Les valeurs des variables d'environnement ne sortent jamais : elles contiennent souvent des secrets.
  const mcpJson = await readJson(join(root, ".mcp.json"));
  for (const [name, def] of Object.entries(mcpJson?.mcpServers ?? {})) {
    const d = def && typeof def === "object" ? def : {};
    const type = d.type ?? (d.url ? "http" : "stdio");
    nodes.push({ id: `mcp:${name}`, label: name, kind: "mcp", scope: "project", file: ".mcp.json", editable: true,
      description: type === "stdio" ? [d.command, ...(d.args ?? [])].filter(Boolean).join(" ") : String(d.url ?? ""),
      config: { type, command: d.command ?? null, args: Array.isArray(d.args) ? d.args.map(String) : [], url: d.url ?? null,
        envKeys: Object.keys(d.env ?? {}), headerKeys: Object.keys(d.headers ?? {}) },
      teams: [], valid: true, issues: [] });
  }

  // Configuration crewmap : couleurs d'équipes et liens rejetés.
  const cfg = (await readJson(join(root, ".claude", "crewmap.json"))) ?? {};
  const rejected = new Set((cfg.rejected ?? []).map((r) => `${r.from}|${r.to}`));

  // ---- Liens ----
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const ensureMcp = (name, viaFile) => {
    const id = `mcp:${name}`;
    if (!byId.has(id)) {
      const n = { id, label: name, kind: "mcp", scope: "unknown", file: viaFile, description: "", teams: [], valid: true, issues: [] };
      nodes.push(n); byId.set(id, n);
    }
    return id;
  };

  const edges = [];
  const add = (e) => edges.push({ id: `${e.from}->${e.to}:${e.type}`, ...e });
  const declared = [];

  for (const n of nodes.filter((x) => x.kind === "agent")) {
    for (const s of n.skills) add({ from: n.id, to: s, type: "skill", source: "certain",
      evidence: `skills: ${s}`, file: n.file });
    for (const t of n.tools) {
      if (t.tool === "Agent") for (const a of t.args) add({ from: n.id, to: a, type: "spawn", source: "certain",
        evidence: `tools: Agent(${t.args.join(", ")})`, file: n.file,
        note: "Ne s'applique qu'à un agent lancé avec claude --agent." });
      const m = t.tool.match(/^mcp__([^_]+(?:_[^_]+)*?)__/);
      if (m) add({ from: n.id, to: ensureMcp(m[1], n.file), type: "mcp", source: "certain", evidence: `tools: ${t.tool}`, file: n.file });
    }
    for (const m of n.mcpServers) add({ from: n.id, to: ensureMcp(m, n.file), type: "mcp", source: "certain", evidence: `mcpServers: ${m}`, file: n.file });
    for (const c of n.calls) { const e = { from: n.id, to: c.target, type: "calls", source: "declared", note: c.note, evidence: `crewmap.calls: ${c.target}`, file: n.file }; add(e); declared.push(e); }
    for (const c of n.next) { const e = { from: n.id, to: c.target, type: "next", source: "declared", note: c.note, evidence: `crewmap.next: ${c.target}`, file: n.file }; add(e); declared.push(e); }
  }

  // Liens déduits du texte, sauf si un lien certain ou déclaré existe déjà entre les deux nœuds.
  const names = nodes.filter((x) => x.kind !== "mcp").map((x) => x.id);
  const strong = new Set(edges.map((e) => `${e.from}|${e.to}`));
  const deducedByPair = new Map();
  for (const n of nodes.filter((x) => x.kind !== "mcp")) {
    for (const m of detectMentions(n, names)) {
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

  // Équipes et couleurs.
  const teamNames = [...new Set(nodes.flatMap((n) => n.teams))].sort();
  const used = new Set();
  const teams = teamNames.map((t) => {
    let color = cfg.teams?.[t];
    if (!color) color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[hash(t) % PALETTE.length];
    used.add(color);
    return { name: t, color };
  });

  // Le corps n'est pas envoyé à l'interface en entier : seulement un aperçu.
  const outNodes = nodes.map(({ body, bodyStartLine, ...n }) => ({ ...n, preview: (body ?? "").trim().slice(0, 600) }));
  return {
    root, generatedAt: new Date().toISOString(),
    nodes: outNodes, edges, teams, issues,
    stats: {
      agents: nodes.filter((n) => n.kind === "agent").length,
      skills: nodes.filter((n) => n.kind === "skill").length,
      mcp: nodes.filter((n) => n.kind === "mcp").length,
      edges: edges.length,
    },
  };
}
