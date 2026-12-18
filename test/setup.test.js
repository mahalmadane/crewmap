// /crewmap-link (ex /crewmap-relier) : la skill installée, la liste courte qu'elle lit, et `crewmap link` qui écrit les liens validés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupOffer, uninstallPlan, uninstall, installSkill, brief, linkFromCli, commandFor, skillStatus, skillPath, detectCommand } from "../src/setup.js";
import { recorded, undo, resetJournal } from "../src/journal.js";
import { buildGraph } from "../src/graph.js";

const agent = (name, extra = "", body = `Tu es ${name}.`) => `---\nname: ${name}\ndescription: Agent ${name}.\n${extra}---\n${body}\n`;
async function put(root, rel, text) { await mkdir(join(root, rel, ".."), { recursive: true }); await writeFile(join(root, rel), text); }
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "crewmap-link-"));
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
  assert.match(text, /^---\nname: crewmap-link\n/);
  assert.match(text, /crewmap --brief \./);
  assert.match(text, /crewmap link <from> <to>/);
  assert.doesNotMatch(text, /\{\{CREWMAP\}\}/);
  assert.equal((await installSkill(root, { command: "crewmap" })).status, "same");
  assert.equal((await installSkill(root, { command: "npx -y crewmap@latest" })).status, "updated");
  const g = await buildGraph(root);
  const n = g.nodes.find((x) => x.id === "crewmap-link");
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
    assert.deepEqual(await skillStatus(vide), { name: "crewmap-link", harness: "claude", tool: "Claude Code", command: "/crewmap-link", project: false, global: false,
      paths: { project: join(vide, ".claude/skills/crewmap-link/SKILL.md"), global: join(home, ".claude/skills/crewmap-link/SKILL.md") } });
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

test("uninstall : enlève la skill et le .claude/ vide, jamais les fichiers de l'utilisateur", async () => {
  const there = async (p) => { try { await readFile(p); return true; } catch { return false; } };
  // Dossier sans rien d'autre : tout ce que setup a créé disparaît.
  const vide = await mkdtemp(join(tmpdir(), "crewmap-un-"));
  await installSkill(vide, { command: "crewmap" });
  await uninstall(await uninstallPlan(vide));
  assert.deepEqual(await readdir(vide), []);
  assert.deepEqual(await uninstallPlan(vide), []);

  // Vrai projet : agents, autres skills, réglages et sauvegardes restent sans --purge.
  const root = await workspace();
  await installSkill(root, { command: "crewmap" });
  await put(root, ".claude/skills/autre/SKILL.md", "x");
  await put(root, ".claude/crewmap.json", "{}");
  await put(root, ".claude/.crewmap/trash/a.md", "x");
  await put(root, ".claude/skills/crewmap-link/notes.md", "à moi");
  const r = await uninstall(await uninstallPlan(root));
  assert.equal(r.kept.length, 1);
  assert.equal(await there(join(root, ".claude/skills/crewmap-link/SKILL.md")), false);
  for (const f of ["agents/chef.md", "skills/autre/SKILL.md", "crewmap.json", ".crewmap/trash/a.md", "skills/crewmap-link/notes.md"])
    assert.equal(await there(join(root, ".claude", f)), true, f);

  // --purge : les fichiers de travail de crewmap aussi, les agents toujours pas.
  await uninstall(await uninstallPlan(root, { purge: true }));
  assert.equal(await there(join(root, ".claude/crewmap.json")), false);
  assert.equal(await there(join(root, ".claude/.crewmap/trash/a.md")), false);
  assert.equal(await there(join(root, ".claude/agents/chef.md")), true);
});

test("uninstall : une skill en lien symbolique perd le lien, pas sa cible", async () => {
  const root = await mkdtemp(join(tmpdir(), "crewmap-un-"));
  await put(root, "ailleurs/SKILL.md", "cible");
  await mkdir(join(root, ".claude/skills"), { recursive: true });
  await symlink(join(root, "ailleurs"), join(root, ".claude/skills/crewmap-link"));
  await uninstall(await uninstallPlan(root));
  assert.equal(await readFile(join(root, "ailleurs/SKILL.md"), "utf8"), "cible");
  assert.deepEqual(await uninstallPlan(root), []);
});

test("premier lancement : la skill est annoncée quand il y a des agents à relier, plus une fois installée", async () => {
  const root = await workspace();
  assert.equal((await setupOffer(root)).agents, 4);
  const seul = await mkdtemp(join(tmpdir(), "crewmap-seul-"));
  await put(seul, ".claude/agents/a.md", agent("a"));
  assert.equal(await setupOffer(seul), null, "un seul agent : rien à relier");
  await installSkill(root, { command: "crewmap" });
  assert.equal(await setupOffer(root), null);
});

test("brief : chaque agent dit ses skills et ses serveurs MCP, pour juger qui fait quoi", async () => {
  const root = await workspace();
  await put(root, ".claude/agents/ops.md", agent("ops", "skills: [rapport]\nmcpServers: [github]\n"));
  const ops = (await brief(root)).agents.find((a) => a.name === "ops");
  assert.deepEqual([ops.skills, ops.mcpServers], [["rapport"], ["github"]]);
});

test("la skill crewmap-link n'invente pas de liens et n'est pas proposée à l'équipe", async () => {
  const root = await workspace();
  await put(root, ".claude/agents/chef.md", agent("chef"));
  await installSkill(root, { command: "crewmap" });
  const g = await buildGraph(root);
  assert.equal(g.edges.filter((e) => e.from === "crewmap-link").length, 0);
  assert.ok(!(await brief(root)).skills.some((s) => s.name === "crewmap-link"));
});

test("l'ancienne skill /crewmap-relier est remplacée par /crewmap-link, ⌘Z la remet, uninstall l'enlève", async () => {
  resetJournal();
  const there = async (p) => { try { await stat(p); return true; } catch { return false; } };
  const root = await workspace();
  const old = "---\nname: crewmap-relier\ndescription: ancienne\n---\nTu relies…\n";
  await put(root, ".claude/skills/crewmap-relier/SKILL.md", old);
  const r = await recorded("skill", () => installSkill(root, { command: "crewmap" }));
  assert.deepEqual(r.replaced, ["crewmap-relier"]);
  assert.equal(await there(join(root, ".claude/skills/crewmap-relier")), false);
  assert.equal(await there(join(root, ".claude/skills/crewmap-link/SKILL.md")), true);
  await undo(root);
  assert.equal(await readFile(join(root, ".claude/skills/crewmap-relier/SKILL.md"), "utf8"), old);
  assert.equal(await there(join(root, ".claude/skills/crewmap-link/SKILL.md")), false);

  // Une skill à soi qui porte ce nom n'est pas touchée à l'installation.
  const mine = await workspace();
  await put(mine, ".claude/skills/crewmap-relier/SKILL.md", "---\nname: autre-chose\n---\nà moi\n");
  assert.deepEqual((await installSkill(mine, { command: "crewmap" })).replaced, []);
  assert.equal(await there(join(mine, ".claude/skills/crewmap-relier/SKILL.md")), true);

  // L'ancienne restée seule (installée par 0.2) : uninstall l'enlève aussi.
  const v02 = await workspace();
  await put(v02, ".claude/skills/crewmap-relier/SKILL.md", old);
  await uninstall(await uninstallPlan(v02));
  assert.equal(await there(join(v02, ".claude/skills/crewmap-relier")), false);
});
