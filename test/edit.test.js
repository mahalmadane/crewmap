import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "../src/graph.js";
import { createAgent, updateAgent, deleteAgent, addLink, removeLink, readAgent } from "../src/edit.js";

const DEMO = fileURLToPath(new URL("./fixtures/demo/", import.meta.url));
let root;
const g = () => buildGraph(root);
const read = (name) => readFile(join(root, ".claude/agents", `${name}.md`), "utf8");
const backups = async () => { try { return await readdir(join(root, ".claude/.crewmap/backups")); } catch { return []; } };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "crewmap-"));
  await cp(DEMO, root, { recursive: true });
});

test("créer un agent écrit un fichier valide que la carte affiche", async () => {
  const r = await createAgent(root, await g(), { name: "api-tester", description: "Teste l'API.", tools: ["Read", "Bash"], model: "haiku", teams: ["quality"] });
  assert.equal(r.file, ".claude/agents/api-tester.md");
  const graph = await g();
  const n = graph.nodes.find((x) => x.id === "api-tester");
  assert.ok(n.valid);
  assert.deepEqual(n.teams, ["quality"]);
  assert.equal(n.model, "haiku");
});

test("créer : nom invalide ou déjà pris est refusé", async () => {
  await assert.rejects(createAgent(root, await g(), { name: "Bad Name", description: "x" }), /Nom invalide/);
  await assert.rejects(createAgent(root, await g(), { name: "reviewer", description: "x" }), /déjà/);
  await assert.rejects(createAgent(root, await g(), { name: "ok-name", description: "  " }), /description/);
});

test("modifier la description ne touche ni au prompt ni aux autres champs, et sauvegarde l'original", async () => {
  const before = await read("test-runner");
  await updateAgent(root, await g(), "test-runner", { description: "Nouvelle description." });
  const after = await read("test-runner");
  assert.match(after, /description: Nouvelle description\./);
  assert.equal(after.split("---\n").slice(2).join("---\n"), before.split("---\n").slice(2).join("---\n"));
  assert.match(after, /skills:\n  - rapport-test/);
  const b = await backups();
  assert.equal(b.length, 1);
  assert.equal(await readFile(join(root, ".claude/.crewmap/backups", b[0]), "utf8"), before);
});

test("ajouter le name manquant le place en tête et corrige l'erreur ; renommer est refusé", async () => {
  const before = await read("frontend-coder");
  assert.ok((await g()).issues.some((i) => i.code === "missing-name" || /name manquant/.test(i.message)));
  await assert.rejects(updateAgent(root, await g(), "frontend-coder", { name: "Bad Name" }), /Nom invalide/);
  await assert.rejects(updateAgent(root, await g(), "frontend-coder", { name: "reviewer" }), /déjà/);
  await updateAgent(root, await g(), "frontend-coder", { name: "frontend-coder" });
  const after = await read("frontend-coder");
  assert.match(after, /^---\nname: frontend-coder\nmodel: sonnet\n/);
  assert.equal(after.split("---\n").slice(2).join("---\n"), before.split("---\n").slice(2).join("---\n"));
  const graph = await g();
  assert.ok(!graph.issues.some((i) => /name manquant/.test(i.message)));
  assert.ok(graph.edges.some((e) => e.to === "frontend-coder" && e.type === "calls"));
  await assert.rejects(updateAgent(root, graph, "test-runner", { name: "autre-nom" }), /déjà un name/);
});

test("un fichier modifié ailleurs n'est pas écrasé", async () => {
  const { hash } = await readAgent(root, await g(), "reviewer");
  await writeFile(join(root, ".claude/agents/reviewer.md"), (await read("reviewer")) + "\nAjout externe.\n");
  await assert.rejects(updateAgent(root, await g(), "reviewer", { prompt: "x", baseHash: hash }), /modifié ailleurs/);
});

test("ajouter puis supprimer un lien déclaré", async () => {
  await addLink(root, await g(), { from: "reviewer", to: "test-runner", type: "calls", note: "relancer les tests" });
  let graph = await g();
  const e = graph.edges.find((x) => x.from === "reviewer" && x.to === "test-runner" && x.type === "calls");
  assert.equal(e.note, "relancer les tests");
  await removeLink(root, graph, e.id);
  graph = await g();
  assert.ok(!graph.edges.some((x) => x.from === "reviewer" && x.to === "test-runner" && x.type === "calls"));
  assert.match(await read("reviewer"), /crewmap:\n  team: quality\n---/);
});

test("supprimer le dernier lien calls retire la clé, et le bloc crewmap s'il est vide", async () => {
  await updateAgent(root, await g(), "reviewer", { teams: [] });
  assert.doesNotMatch(await read("reviewer"), /crewmap/);
});

test("supprimer un lien skill et un lien déduit", async () => {
  let graph = await g();
  await removeLink(root, graph, graph.edges.find((e) => e.type === "skill").id);
  assert.doesNotMatch(await read("test-runner"), /skills/);

  graph = await g();
  const d = graph.edges.find((e) => e.source === "deduced" && e.from === "orchestrateur" && e.to === "reviewer");
  await removeLink(root, graph, d.id);
  const cfg = JSON.parse(await readFile(join(root, ".claude/crewmap.json"), "utf8"));
  assert.deepEqual(cfg.rejected, [{ from: "orchestrateur", to: "reviewer" }]);
  assert.ok(!(await g()).edges.some((e) => e.id === d.id));
});

test("retirer le dernier nom de Agent(...) retire l'outil au lieu d'autoriser tous les agents", async () => {
  await updateAgent(root, await g(), "orchestrateur", { tools: ["Agent(test-runner)", "Read"] });
  const graph = await g();
  await removeLink(root, graph, graph.edges.find((e) => e.type === "spawn").id);
  assert.match(await read("orchestrateur"), /tools: Read\n/);
});

test("supprimer un agent le déplace dans la corbeille", async () => {
  const r = await deleteAgent(root, await g(), "reviewer");
  assert.match(r.trash, /^\.claude\/\.crewmap\/trash\/.*reviewer\.md$/);
  assert.ok(!(await g()).nodes.some((n) => n.id === "reviewer"));
});

// ---------- Skills et serveurs MCP ----------
import { createSkill, updateSkill, deleteSkill, saveMcp, deleteMcp } from "../src/edit.js";

test("créer une skill et la charger dans un agent", async () => {
  await createSkill(root, await g(), { name: "rapport-api", description: "Résume les erreurs d'API.", agents: ["reviewer"] });
  const graph = await g();
  assert.ok(graph.nodes.find((n) => n.id === "rapport-api" && n.kind === "skill" && n.valid));
  assert.equal(graph.edges.find((e) => e.from === "reviewer" && e.to === "rapport-api").type, "skill");
  assert.match(await read("reviewer"), /skills:\n  - rapport-api/);
});

test("modifier puis supprimer une skill (dossier à la corbeille)", async () => {
  await updateSkill(root, await g(), "rapport-test", { description: "Rapport court." });
  assert.match(await readFile(join(root, ".claude/skills/rapport-test/SKILL.md"), "utf8"), /description: Rapport court\./);
  assert.ok((await backups()).some((b) => b.endsWith("rapport-test-SKILL.md")));
  await deleteSkill(root, await g(), "rapport-test");
  assert.ok(!(await g()).nodes.some((n) => n.id === "rapport-test" && n.kind === "skill"));
});

test("lier un agent à une skill existante, refuser un doublon", async () => {
  await addLink(root, await g(), { from: "reviewer", to: "rapport-test", type: "skill" });
  await assert.rejects(addLink(root, await g(), { from: "reviewer", to: "rapport-test", type: "skill" }), /déjà/);
});

test("ajouter un serveur MCP, le donner à un agent, garder les secrets hors du graphe", async () => {
  await saveMcp(root, await g(), { name: "github", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"],
    env: { GITHUB_TOKEN: "secret-value" }, agents: ["reviewer"] }, { create: true });
  const cfg = JSON.parse(await readFile(join(root, ".mcp.json"), "utf8"));
  assert.equal(cfg.mcpServers.github.command, "npx");
  const graph = await g();
  const n = graph.nodes.find((x) => x.id === "mcp:github");
  assert.deepEqual(n.config.envKeys, ["GITHUB_TOKEN"]);
  assert.ok(!JSON.stringify(graph).includes("secret-value"));
  assert.ok(graph.edges.some((e) => e.from === "reviewer" && e.to === "mcp:github" && e.type === "mcp"));

  // modifier sans renvoyer env garde la variable
  await saveMcp(root, graph, { name: "github", command: "npx", args: ["-y", "other"] }, { create: false });
  assert.equal(JSON.parse(await readFile(join(root, ".mcp.json"), "utf8")).mcpServers.github.env.GITHUB_TOKEN, "secret-value");

  await deleteMcp(root, await g(), "github");
  assert.deepEqual(JSON.parse(await readFile(join(root, ".mcp.json"), "utf8")).mcpServers, {});
});

test("MCP : nom avec « __ » et adresse invalide refusés", async () => {
  await assert.rejects(saveMcp(root, await g(), { name: "a__b", command: "x" }, { create: true }), /Nom invalide/);
  await assert.rejects(saveMcp(root, await g(), { name: "remote", type: "http", url: "ftp://x" }, { create: true }), /http/);
});

test("modifier skills et mcpServers d'un agent depuis le panneau", async () => {
  await saveMcp(root, await g(), { name: "docs", type: "http", url: "https://example.test/mcp" }, { create: true });
  await updateAgent(root, await g(), "test-runner", { skills: [], mcpServers: ["docs"] });
  const t = await read("test-runner");
  assert.doesNotMatch(t, /skills/);
  assert.match(t, /mcpServers:\n  - docs/);
});

// ---------- Suppression en cascade : pas de lien orphelin ----------
test("supprimer un agent retire aussi les liens écrits vers lui dans les autres agents", async () => {
  await addLink(root, await g(), { from: "orchestrateur", to: "reviewer", type: "calls" });
  await updateAgent(root, await g(), "orchestrateur", { tools: ["Agent(reviewer, test-runner)", "Read", "Glob"] });
  const before = await backups();

  const r = await deleteAgent(root, await g(), "reviewer");
  const orch = await read("orchestrateur"), runner = await read("test-runner");
  assert.ok(!/calls:.*reviewer/.test(orch), "calls nettoyé");
  assert.match(orch, /Agent\(test-runner\)/, "Agent(...) garde les autres noms");
  assert.ok(!/next:.*reviewer/.test(runner), "next nettoyé");
  assert.match(orch, /Quand les tests passent, demande une revue de code à reviewer\./, "le prompt n'est pas touché");
  assert.deepEqual(r.removed.map((x) => `${x.from}:${x.type}`).sort(), ["orchestrateur:Agent()", "orchestrateur:calls", "test-runner:next"]);
  assert.match(r.summary, /3 liens retirés/);
  assert.equal((await backups()).length, before.length + 2, "une sauvegarde par fichier modifié");

  const graph = await g();
  assert.ok(!graph.edges.some((e) => e.to === "reviewer" || e.from === "reviewer"), "plus aucun lien, même déduit");
  assert.ok(!graph.nodes.some((n) => n.id === "reviewer"));
});

test("supprimer une skill la retire des agents qui la chargent", async () => {
  const r = await deleteSkill(root, await g(), "rapport-test");
  assert.ok(!/- rapport-test/.test(await read("test-runner")));
  assert.deepEqual(r.removed, [{ from: "test-runner", type: "skills" }]);
  assert.ok(!(await g()).edges.some((e) => e.to === "rapport-test"));
});

test("supprimer un serveur MCP le retire des agents qui y ont accès", async () => {
  await saveMcp(root, await g(), { name: "github", command: "npx", args: ["-y", "x"], agents: ["reviewer"] }, { create: true });
  const r = await deleteMcp(root, await g(), "github");
  assert.ok(!/github/.test(await read("reviewer")));
  assert.deepEqual(r.removed, [{ from: "reviewer", type: "mcp" }]);
  assert.ok(!(await g()).edges.some((e) => e.to === "mcp:github"));
});

test("cascade : un frontmatter illisible chez un autre agent annule tout, sans rien supprimer", async () => {
  await addLink(root, await g(), { from: "orchestrateur", to: "reviewer", type: "calls" });
  const graph = await g();
  const p = join(root, ".claude/agents/orchestrateur.md");
  await writeFile(p, (await readFile(p, "utf8")).replace("tools:", "tools: [oops"));
  await assert.rejects(deleteAgent(root, graph, "reviewer"), /illisible/);
  assert.ok((await read("reviewer")).includes("name: reviewer"), "reviewer n'a pas été supprimé");
  assert.match(await read("test-runner"), /next:.*reviewer/, "aucun autre fichier n'a été modifié");
});

import { saveAgent, saveSkill, readSkill as readSkillFile } from "../src/edit.js";

test("tous les champs : renommer un agent met à jour les liens des autres, et les autres clés s'éditent en YAML", async () => {
  // reviewer est la cible d'un next (test-runner) : le lien doit suivre.
  const r = await saveAgent(root, await g(), "reviewer", { name: "relecteur", description: "Relit.", extra: "color: purple\npermissionMode: plan\n" });
  assert.equal(r.renamed, "relecteur");
  assert.match(await read("relecteur"), /^---\nname: relecteur\n/);
  assert.match(await read("relecteur"), /color: purple/);
  assert.match(await read("relecteur"), /description: Relit\./);
  assert.match(await read("test-runner"), /next: \[ ?relecteur ?\]/);
  const graph = await g();
  assert.ok(graph.edges.some((e) => e.from === "test-runner" && e.to === "relecteur" && e.type === "next"));
  assert.ok(!graph.nodes.some((n) => n.id === "reviewer"));
  const f = await readAgent(root, graph, "relecteur");
  assert.match(f.extra, /permissionMode: plan/);
  // Retirer une clé des autres champs l'enlève du fichier ; une clé gérée par le formulaire est refusée.
  await saveAgent(root, graph, "relecteur", { extra: "color: purple\n" });
  assert.doesNotMatch(await read("relecteur"), /permissionMode/);
  await assert.rejects(saveAgent(root, await g(), "relecteur", { extra: "model: opus\n" }), /formulaire/);
  await assert.rejects(saveAgent(root, await g(), "relecteur", { name: "orchestrateur" }), /déjà/);
});

test("tous les champs : renommer une skill déplace son dossier et met à jour skills: des agents", async () => {
  const r = await saveSkill(root, await g(), "rapport-test", { name: "rapport-tests", extra: "allowed-tools: Read\n" });
  assert.equal(r.renamed, "rapport-tests");
  assert.match(await read("test-runner"), /- rapport-tests/);
  const graph = await g();
  assert.ok(graph.edges.some((e) => e.from === "test-runner" && e.to === "rapport-tests" && e.type === "skill"));
  assert.match((await readSkillFile(root, graph, "rapport-tests")).extra, /allowed-tools: Read/);
});

test("tous les champs : renommer un serveur MCP met à jour mcpServers des agents", async () => {
  await saveMcp(root, await g(), { name: "docs", type: "stdio", command: "npx", args: ["docs-mcp"], agents: ["reviewer"] }, { create: true });
  const r = await saveMcp(root, await g(), { name: "docs", rename: "documentation", type: "stdio", command: "npx", args: ["docs-mcp"] }, { create: false });
  assert.equal(r.renamed, "mcp:documentation");
  const cfg = JSON.parse(await readFile(join(root, ".mcp.json"), "utf8"));
  assert.ok(cfg.mcpServers.documentation && !cfg.mcpServers.docs);
  assert.match(await read("reviewer"), /documentation/);
  assert.ok((await g()).edges.some((e) => e.from === "reviewer" && e.to === "mcp:documentation"));
});
