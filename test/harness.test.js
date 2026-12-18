// Plusieurs outils d'agents dans un même dossier : Claude Code, Cursor, Codex, Gemini CLI, Antigravity (.agents/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildGraph, findProjects } from "../src/graph.js";
import { addLink, removeLink, updateAgent } from "../src/edit.js";

const md = (name, extra = "") => `---\nname: ${name}\ndescription: Agent ${name}.\n${extra}---\nTu es ${name}.\n`;
async function put(root, rel, text) {
  await mkdir(join(root, rel, ".."), { recursive: true });
  await writeFile(join(root, rel), text);
}

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "crewmap-harness-"));
  await put(root, ".claude/agents/chef.md", md("chef", "tools: Agent, Read\n"));
  await put(root, ".mcp.json", JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } } }));
  await put(root, ".cursor/agents/verifier.md", md("verifier", "model: fast\n"));
  await put(root, ".cursor/agents/chef.md", md("chef"));
  await put(root, ".cursor/mcp.json", JSON.stringify({ mcpServers: { github: { command: "gh-mcp" }, linear: { url: "https://mcp.linear.app/sse", headers: { Authorization: "secret" } } } }));
  await put(root, ".codex/agents/explorer.toml", 'name = "explorer"\ndescription = "Lit le code."\nmodel = "gpt-5.5"\ndeveloper_instructions = """\nTu lis le code, tu ne modifies rien.\n"""\n');
  await put(root, ".codex/config.toml", '[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp"]\n[mcp_servers.docs.env]\nTOKEN = "secret"\n');
  await put(root, ".gemini/agents/auditeur.md", md("auditeur", "mcpServers:\n  firestore:\n    command: fs-mcp\n"));
  await put(root, ".gemini/settings.json", JSON.stringify({ mcpServers: { firestore: { command: "fs-mcp" } } }));
  await put(root, ".agents/skills/deploy/SKILL.md", "---\nname: deploy\ndescription: Déploie.\n---\nÉtapes.\n");
  await put(root, ".agents/workflows/release.md", "---\ndescription: Publier une version.\n---\n1. tests\n");
  await put(root, ".agents/mcp_config.json", JSON.stringify({ mcpServers: { sentry: { serverUrl: "https://mcp.sentry.dev" } } }));
  // Un sous-projet qui n'a que Cursor.
  await put(root, "web/.cursor/agents/designer.md", md("designer"));
  return root;
}

test("harnais : agents, skills et serveurs MCP de chaque outil sur la même carte, avec leur outil", async () => {
  const root = await workspace();
  assert.deepEqual((await findProjects(root)).map((p) => p.key), ["", "web"]);
  const g = await buildGraph(root);
  const by = (id) => g.nodes.find((n) => n.id === id);
  assert.equal(by("chef").harness, "claude");
  assert.equal(by("chef@cursor").harness, "cursor", "même nom dans un autre outil : nom@outil");
  assert.equal(by("verifier").model, "fast");
  const ex = by("explorer");
  assert.deepEqual([ex.harness, ex.model, ex.description, ex.linkable], ["codex", "gpt-5.5", "Lit le code.", false]);
  assert.match(ex.preview, /tu ne modifies rien/);
  assert.equal(by("designer").project, "web");
  assert.deepEqual([by("deploy").harness, by("release").workflow], ["antigravity", true]);
  // Serveurs MCP : un nœud par nom et par projet, les secrets ne sortent pas.
  assert.equal(by("mcp:github").harness, "claude");
  assert.deepEqual(by("mcp:github").alsoIn, [".cursor/mcp.json"]);
  assert.deepEqual(by("mcp:linear").config.headerKeys, ["Authorization"]);
  assert.deepEqual(by("mcp:docs").config.envKeys, ["TOKEN"]);
  assert.equal(by("mcp:sentry").config.url, "https://mcp.sentry.dev");
  assert.ok(!JSON.stringify(g).includes("secret"));
  // L'agent Gemini déclare son serveur : lien certain.
  assert.ok(g.edges.some((e) => e.from === "auditeur" && e.to === "mcp:firestore" && e.type === "mcp"));
  assert.ok(g.nodes.filter((n) => n.harness !== "claude").every((n) => n.editable === false));
});

test("harnais : les liens calls et next s'écrivent dans un agent Cursor en Markdown, jamais dans un TOML ni ses champs", async () => {
  const root = await workspace();
  let g = await buildGraph(root);
  await addLink(root, g, { from: "verifier", to: "chef", type: "next", note: "rend son rapport" });
  assert.match(await readFile(join(root, ".cursor/agents/verifier.md"), "utf8"), /crewmap:\n {2}next: \[ chef: rend son rapport \]|crewmap:\n {2}next:/);
  g = await buildGraph(root);
  const e = g.edges.find((x) => x.from === "verifier" && x.type === "next");
  assert.equal(e?.to, "chef");
  await removeLink(root, g, e.id);
  assert.doesNotMatch(await readFile(join(root, ".cursor/agents/verifier.md"), "utf8"), /next/);
  g = await buildGraph(root);
  await assert.rejects(addLink(root, g, { from: "explorer", to: "chef", type: "calls" }), /TOML/);
  await assert.rejects(addLink(root, g, { from: "verifier", to: "deploy", type: "skill" }), /Cursor/);
  await assert.rejects(updateAgent(root, g, "verifier", { description: "x" }), /Cursor/);
});

test("harnais : la skill crewmap-link est copiée pour Codex, Cursor, Antigravity et Gemini CLI, une fois sur la carte", async () => {
  const { installSkill, uninstallPlan, uninstall, brief } = await import("../src/setup.js");
  const root = await workspace();
  const r = await installSkill(root, { command: "crewmap" });
  assert.deepEqual(r.copies.map((c) => c.slice(root.length + 1)), [".agents/skills/crewmap-link/SKILL.md", ".gemini/skills/crewmap-link/SKILL.md"]);
  const g = await buildGraph(root);
  assert.equal(g.nodes.filter((n) => n.ref === "crewmap-link").length, 1);
  const b = await brief(root);
  assert.equal(b.agents.find((a) => a.id === "explorer").harness, "codex");
  assert.equal(b.agents.find((a) => a.id === "explorer").linkable, false);
  await uninstall(await uninstallPlan(root));
  for (const d of [".claude", ".agents", ".gemini"]) {
    await assert.rejects(readFile(join(root, d, "skills/crewmap-link/SKILL.md")));
  }
  // Un dossier qui n'a que Claude Code : pas de copie.
  const only = await mkdtemp(join(tmpdir(), "crewmap-claude-"));
  await put(only, ".claude/agents/a.md", md("a"));
  assert.deepEqual((await installSkill(only, { command: "crewmap" })).copies, []);
});

test("harnais : l'outil est détecté au lancement, le choix fait sur la carte le remplace, et décide où va la skill", async () => {
  const { installSkill, skillStatus, uninstallPlan } = await import("../src/setup.js");
  const { chooseHarness } = await import("../src/harness.js");
  const old = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = await mkdtemp(join(tmpdir(), "crewmap-cfg-"));
  try {
    // Surtout du Codex : détecté.
    const root = await mkdtemp(join(tmpdir(), "crewmap-codex-"));
    for (const n of ["a", "b"]) await put(root, `.codex/agents/${n}.toml`, `name = "${n}"\ndescription = "x"\n`);
    await put(root, ".claude/agents/c.md", md("c"));
    let g = await buildGraph(root);
    assert.deepEqual([g.harness.detected, g.harness.current, g.harness.chosen], ["codex", "codex", null]);
    // Codex lit .agents/skills ; on la lance avec $crewmap-link ; Claude Code (utilisé aussi) reçoit une copie.
    const st = await skillStatus(root, "codex");
    assert.equal(st.command, "$crewmap-link");
    const r = await installSkill(root, { command: "crewmap", harness: "codex" });
    assert.equal(r.path, join(root, ".agents/skills/crewmap-link/SKILL.md"));
    assert.deepEqual(r.copies, [join(root, ".claude/skills/crewmap-link/SKILL.md")]);
    assert.match(r.summary, /Dans Codex, tape \$crewmap-link/);
    assert.equal((await skillStatus(root, "codex")).project, true);
    // Le choix fait dans l'interface l'emporte, et la carte marque alors les nœuds que cet outil ne lit pas.
    await chooseHarness(root, "claude");
    g = await buildGraph(root);
    assert.deepEqual([g.harness.detected, g.harness.current, g.harness.chosen], ["codex", "claude", "claude"]);
    assert.deepEqual(g.nodes.find((n) => n.id === "a").readBy, ["codex", "cursor"]);
    assert.deepEqual(g.nodes.find((n) => n.id === "c").readBy, ["claude", "cursor"]);
    await chooseHarness(root, null);
    assert.equal((await buildGraph(root)).harness.current, "codex");
    await assert.rejects(chooseHarness(root, "vim"), /inconnu/);
    // uninstall --global enlève aussi le choix d'outil.
    assert.ok((await uninstallPlan(root, { scope: "global" })).some((x) => x.kind === "state"));
    // Dossier vide : Claude Code par défaut.
    assert.equal((await buildGraph(await mkdtemp(join(tmpdir(), "crewmap-rien-")))).harness.current, "claude");
  } finally { if (old == null) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = old; }
});
