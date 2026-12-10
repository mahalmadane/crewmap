import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { parseFrontmatter, toList, parseTool, parseLinkEntry } from "../src/parse.js";
import { detectMentions } from "../src/detect.js";
import { validateAgentFile } from "../src/validate.js";
import { buildGraph } from "../src/graph.js";

const DEMO = fileURLToPath(new URL("./fixtures/demo/", import.meta.url));
const edge = (g, from, to, type) => g.edges.find((e) => e.from === from && e.to === to && (!type || e.type === type));

test("parseFrontmatter sépare le YAML et donne la ligne de début du corps", () => {
  const r = parseFrontmatter("---\nname: a\ndescription: b\n---\nligne 5\n");
  assert.equal(r.data.name, "a");
  assert.equal(r.bodyStartLine, 5);
  assert.equal(r.body, "ligne 5\n");
});

test("parseFrontmatter signale un YAML illisible", () => {
  const r = parseFrontmatter("---\nname: [oops\n---\ncorps");
  assert.ok(r.error);
});

test("toList et parseTool gèrent Agent(a, b)", () => {
  const l = toList("Agent(worker, researcher), Read");
  assert.deepEqual(l, ["Agent(worker, researcher)", "Read"]);
  assert.deepEqual(parseTool(l[0]), { tool: "Agent", args: ["worker", "researcher"] });
});

test("parseLinkEntry accepte une note", () => {
  assert.deepEqual(parseLinkEntry("test-runner: run tests"), { target: "test-runner", note: "run tests" });
  assert.deepEqual(parseLinkEntry("reviewer"), { target: "reviewer", note: null });
  assert.deepEqual(parseLinkEntry({ reviewer: "after tests" }), { target: "reviewer", note: "after tests" });
});

test("detectMentions trouve le nom, la phrase, le verbe et la négation", () => {
  const node = { id: "a", description: "", bodyStartLine: 10,
    body: "Délègue la revue à reviewer.\nNe confie jamais rien à writer.\nVoir reviewer-bis." };
  const m = detectMentions(node, ["reviewer", "writer", "reviewer-bis"]);
  const r = m.find((x) => x.to === "reviewer");
  assert.equal(r.line, 10);
  assert.equal(r.verb, "délègue");
  const w = m.find((x) => x.to === "writer");
  assert.equal(w.negated, true);
  assert.ok(w.confidence < r.confidence);
  // « reviewer-bis » ne doit pas créer de faux lien vers « reviewer »
  assert.equal(m.filter((x) => x.to === "reviewer").length, 1);
});

test("validateAgentFile : name manquant et champ mal orthographié", () => {
  const issues = validateAgentFile(parseFrontmatter("---\ndescription: x\ntool: Read\n---\n"), "a.md");
  assert.ok(issues.some((i) => i.code === "missing-name" && i.severity === "error"));
  const u = issues.find((i) => i.code === "unknown-field");
  assert.match(u.message, /tools/);
});

test("validateAgentFile : le champ crewmap est accepté", () => {
  const issues = validateAgentFile(parseFrontmatter("---\nname: a\ndescription: b\ncrewmap:\n  team: x\n---\n"), "a.md");
  assert.deepEqual(issues, []);
});

test("buildGraph sur le dossier de démonstration", async () => {
  const g = await buildGraph(DEMO);
  assert.deepEqual(g.stats, { agents: 4, skills: 1, mcp: 0, edges: 8 });

  // certain, déclaré, déduit
  assert.equal(edge(g, "test-runner", "rapport-test", "skill").source, "certain");
  assert.equal(edge(g, "orchestrateur", "test-runner", "calls").source, "declared");
  assert.equal(edge(g, "test-runner", "reviewer", "next").source, "declared");
  const d = edge(g, "orchestrateur", "reviewer");
  assert.equal(d.source, "deduced");
  assert.match(d.mentions[0].evidence, /revue de code à reviewer/);

  // un lien déclaré confirmé par le texte n'est pas dupliqué en lien déduit
  assert.equal(g.edges.filter((e) => e.from === "orchestrateur" && e.to === "test-runner").length, 1);
  assert.ok(edge(g, "orchestrateur", "test-runner").support?.length >= 1);

  // équipes multiples et couleurs stables
  assert.deepEqual(g.nodes.find((n) => n.id === "test-runner").teams, ["frontend", "quality"]);
  assert.deepEqual(g.teams.map((t) => t.name), ["frontend", "quality"]);

  // validation
  const fc = g.nodes.find((n) => n.id === "frontend-coder");
  assert.equal(fc.valid, false);
  assert.ok(g.issues.some((i) => i.code === "calls-without-agent-tool" && i.node === "test-runner"));
});

// ---------- Santé MCP et historique ----------
import { mkdtemp as _mk, mkdir as _md, writeFile as _wf } from "node:fs/promises";
import { tmpdir as _tmp } from "node:os";
import { join as _j } from "node:path";
import { cacheDir, mcpHealth } from "../src/mcpHealth.js";

test("mcpHealth : erreur d'authentification, fermeture propre ignorée, jetons masqués", async () => {
  const root = await _mk(_j(_tmp(), "crewmap-h-"));
  const dir = cacheDir(root);
  const log = (o) => JSON.stringify({ timestamp: "2026-12-10T10:00:00Z", ...o });
  await _md(_j(dir, "mcp-logs-api"), { recursive: true });
  await _wf(_j(dir, "mcp-logs-api", "2026-12-10T10-00-00.jsonl"), [
    log({ debug: "Starting connection with timeout of 30000ms" }),
    log({ debug: "HTTP Connection failed after 80ms: 401 Unauthorized (Bearer abcdef123456)" }),
  ].join("\n"));
  await _md(_j(dir, "mcp-logs-ok"), { recursive: true });
  await _wf(_j(dir, "mcp-logs-ok", "2026-12-10T10-00-00.jsonl"), [
    log({ debug: "Successfully connected (transport: stdio) in 6ms" }),
    log({ debug: "STDIO connection closed after 24s (cleanly)" }),
  ].join("\n"));
  const h = await mcpHealth(root);
  const api = h.servers.find((s) => s.log === "api");
  assert.equal(api.status, "error");
  assert.equal(api.kind, "auth");
  assert.ok(!api.message.includes("abcdef123456"));
  assert.equal(h.servers.find((s) => s.log === "ok").status, "ok");
});
