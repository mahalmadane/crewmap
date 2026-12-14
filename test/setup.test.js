// /crewmap-relier : la skill installée, la liste courte qu'elle lit, et `crewmap link` qui écrit les liens validés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installSkill, brief, linkFromCli, commandFor, skillStatus, skillPath, detectCommand } from "../src/setup.js";
import { recorded, undo, resetJournal } from "../src/journal.js";
import { buildGraph } from "../src/graph.js";

const agent = (name, extra = "", body = `Tu es ${name}.`) => `---\nname: ${name}\ndescription: Agent ${name}.\n${extra}---\n${body}\n`;
async function put(root, rel, text) { await mkdir(join(root, rel, ".."), { recursive: true }); await writeFile(join(root, rel), text); }
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "crewmap-relier-"));
  await put(root, ".claude/agents/chef.md", agent("chef", "tools: Agent, Read\n", "Tu délègues le code à dev-api. Ne parle jamais à reviewer."));
  await put(root, "api/.claude/agents/dev-api.md", agent("dev-api"));
  await put(root, "api/.claude/agents/reviewer.md", agent("reviewer"));
  await put(root, "web/.claude/agents/reviewer.md", agent("reviewer"));
  await put(root, "api/.claude/skills/rapport/SKILL.md", "---\nname: rapport\ndescription: Rapport de test.\n---\nFais un rapport.\n");
  return root;
}

test("relier : la commande écrite dans la skill relance ce crewmap-ci", () => {
  assert.equal(commandFor("/x/bin/crewmap.js", { onPath: true }), "crewmap");
  assert.equal(commandFor("/Users/a/.npm/_npx/123/node_modules/crewmap/bin/crewmap.js"), "npx -y crewmap@latest");
  assert.equal(commandFor("/x/bin/crewmap.js", { node: "/opt/node" }), "/opt/node /x/bin/crewmap.js");
  assert.equal(commandFor("/mon dossier/crewmap.js", { node: "/opt/node" }), '/opt/node "/mon dossier/crewmap.js"');
});

test("relier : la skill s'installe une fois, se met à jour, et la carte la voit comme une skill", async () => {
  const root = await workspace();
  const a = await installSkill(root, { command: "crewmap" });
  assert.equal(a.status, "created");
  const text = await readFile(a.path, "utf8");
  assert.match(text, /^---\nname: crewmap-relier\n/);
  assert.match(text, /crewmap --brief \./);
  assert.match(text, /crewmap link <de> <vers>/);
  assert.doesNotMatch(text, /\{\{CREWMAP\}\}/);
  assert.equal((await installSkill(root, { command: "crewmap" })).status, "same");
  assert.equal((await installSkill(root, { command: "npx -y crewmap@latest" })).status, "updated");
  const g = await buildGraph(root);
  const n = g.nodes.find((x) => x.id === "crewmap-relier");
  assert.ok(n && n.valid, "frontmatter de la skill valide");
});

test("relier : la liste courte donne agents, skills, liens et suggestions, négations repérées", async () => {
  const b = await brief(await workspace());
  assert.deepEqual(b.projects, ["", "api", "web"]);
  assert.deepEqual(b.agents.map((a) => [a.id, a.project]), [["chef", ""], ["dev-api", "api"], ["reviewer", "api"], ["reviewer@web", "web"]]);
  assert.deepEqual(b.skills.map((s) => s.id), ["rapport"]);
  const s = Object.fromEntries(b.suggestions.map((x) => [x.to, x.negative]));
  assert.equal(s["dev-api"], false);
  assert.equal(s["reviewer"], true, "« ne parle jamais à reviewer » n'est pas un lien");
});

test("relier : crewmap link écrit calls, next et skills dans le bon projet, refuse l'inconnu et le doublon", async () => {
  const root = await workspace();
  await linkFromCli(root, { from: "chef", to: "dev-api", type: "calls", note: "code de l'API" });
  await linkFromCli(root, { from: "dev-api", to: "reviewer", type: "next" });
  await linkFromCli(root, { from: "dev-api", to: "rapport" }); // type déduit : skill
  assert.match(await readFile(join(root, ".claude/agents/chef.md"), "utf8"), /calls: \["dev-api: code de l'API"\]/);
  const dev = await readFile(join(root, "api/.claude/agents/dev-api.md"), "utf8");
  assert.match(dev, /next: \[reviewer\]/);
  assert.match(dev, /skills:\n\s+- rapport|skills: \[?rapport/);
  const g = await buildGraph(root);
  assert.equal(g.edges.find((e) => e.from === "dev-api" && e.type === "next").to, "reviewer", "le reviewer de son propre projet");
  await assert.rejects(linkFromCli(root, { from: "chef", to: "inconnu", type: "calls" }), /introuvable/);
  await assert.rejects(linkFromCli(root, { from: "chef", to: "dev-api", type: "calls" }), /existe déjà/);
});

test("relier : installée dans un dossier sans .claude/, ou une fois pour tous les projets dans ~/.claude ; ⌘Z la retire", async () => {
  const home = await mkdtemp(join(tmpdir(), "crewmap-home-"));
  const vide = await mkdtemp(join(tmpdir(), "crewmap-vide-"));
  const realHome = process.env.HOME;
  process.env.HOME = home; // jamais le vrai ~/.claude
  try {
    resetJournal();
    assert.deepEqual(await skillStatus(vide), { name: "crewmap-relier", project: false, global: false,
      paths: { project: join(vide, ".claude/skills/crewmap-relier/SKILL.md"), global: join(home, ".claude/skills/crewmap-relier/SKILL.md") } });
    // Pas de .claude/ : il est créé.
    const r = await recorded("setup", () => installSkill(vide, { command: "crewmap", scope: "project" }));
    assert.equal(r.status, "created");
    assert.match(r.summary, /dans ce projet/);
    assert.equal((await skillStatus(vide)).project, true);
    // Pour tous les projets : dans ~/.claude/skills, et un autre dossier la voit aussi.
    const g = await recorded("setup", () => installSkill(vide, { command: "crewmap", scope: "global" }));
    assert.equal(g.path, skillPath("global"));
    assert.match(await readFile(g.path, "utf8"), /crewmap --brief/);
    const autre = await mkdtemp(join(tmpdir(), "crewmap-autre-"));
    assert.deepEqual([(await skillStatus(autre)).project, (await skillStatus(autre)).global], [false, true]);
    await undo(vide);
    await undo(vide);
    const after = await skillStatus(vide);
    assert.deepEqual([after.project, after.global], [false, false]);
  } finally { process.env.HOME = realHome; }
  // La commande détectée relance bien ce crewmap (chemin du bin, ou « crewmap » s'il est dans le PATH).
  assert.match(await detectCommand(), /crewmap(\.js)?$/);
});
