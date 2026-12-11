import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGraph } from "../src/graph.js";
import { createAgent, updateAgent, deleteAgent, duplicateAgent, duplicateSkill, saveAgent, saveSkill } from "../src/edit.js";
import { recorded, undo, redo, resetJournal } from "../src/journal.js";

const DEMO = fileURLToPath(new URL("./fixtures/demo/", import.meta.url));
let root;
const g = () => buildGraph(root);
const agent = (name) => join(root, ".claude/agents", `${name}.md`);
const read = (p) => readFile(p, "utf8");
const exists = async (p) => { try { await stat(p); return true; } catch { return false; } };
const act = async (fn) => recorded("test", async () => fn(await g()));

beforeEach(async () => {
  resetJournal();
  root = await mkdtemp(join(tmpdir(), "crewmap-j-"));
  await cp(DEMO, root, { recursive: true });
});

test("⌘Z défait une modification, ⇧⌘Z la refait", async () => {
  const before = await read(agent("reviewer"));
  await act((graph) => updateAgent(root, graph, "reviewer", { description: "Autre." }));
  const after = await read(agent("reviewer"));
  assert.notEqual(after, before);
  const r = await undo(root);
  assert.match(r.summary, /^Annulé/);
  assert.equal(await read(agent("reviewer")), before);
  await redo(root);
  assert.equal(await read(agent("reviewer")), after);
});

test("annuler une création met le fichier de côté, rétablir le remet", async () => {
  await act((graph) => createAgent(root, graph, { name: "api-tester", description: "Teste l'API." }));
  assert.ok(await exists(agent("api-tester")));
  await undo(root);
  assert.ok(!(await exists(agent("api-tester"))));
  await redo(root);
  assert.ok(await exists(agent("api-tester")));
});

test("annuler une suppression en cascade remet l'agent et les liens retirés", async () => {
  const tr = await read(agent("test-runner"));
  await act((graph) => deleteAgent(root, graph, "reviewer"));
  assert.ok(!(await exists(agent("reviewer"))));
  assert.notEqual(await read(agent("test-runner")), tr);
  await undo(root);
  assert.ok(await exists(agent("reviewer")));
  assert.equal(await read(agent("test-runner")), tr);
  assert.ok((await g()).edges.some((e) => e.from === "test-runner" && e.to === "reviewer" && e.type === "next"));
});

test("rien n'est annulé si le fichier a été modifié ailleurs entre-temps", async () => {
  await act((graph) => updateAgent(root, graph, "reviewer", { description: "Autre." }));
  await writeFile(agent("reviewer"), (await read(agent("reviewer"))) + "\nModifié dans l'éditeur.\n");
  const edited = await read(agent("reviewer"));
  await assert.rejects(undo(root), /modifié depuis/);
  assert.equal(await read(agent("reviewer")), edited);
});

test("copier-coller un agent et une skill, puis annuler", async () => {
  const r = await act((graph) => duplicateAgent(root, graph, "reviewer"));
  assert.equal(r.id, "reviewer-copie");
  const copy = await read(agent("reviewer-copie"));
  assert.match(copy, /^---\nname: reviewer-copie\n/);
  const r2 = await act((graph) => duplicateAgent(root, graph, "reviewer"));
  assert.equal(r2.id, "reviewer-copie-2");
  const graph = await g();
  assert.ok(graph.nodes.find((n) => n.id === "reviewer-copie")?.valid);
  const s = await act((gr) => duplicateSkill(root, gr, "rapport-test"));
  assert.match(await read(join(root, ".claude/skills", s.id, "SKILL.md")), /name: rapport-test-copie/);
  await undo(root); await undo(root); await undo(root);
  assert.ok(!(await exists(agent("reviewer-copie"))));
  assert.ok(!(await exists(join(root, ".claude/skills/rapport-test-copie"))));
  await assert.rejects(undo(root), /Rien à annuler/);
});

test("annuler puis rétablir un renommage (agent, et skill avec son dossier)", async () => {
  const rev = await read(agent("reviewer")), tr = await read(agent("test-runner"));
  await act((graph) => saveAgent(root, graph, "reviewer", { name: "relecteur" }));
  assert.ok(await exists(agent("relecteur")) && !(await exists(agent("reviewer"))));
  await undo(root);
  assert.equal(await read(agent("reviewer")), rev);
  assert.equal(await read(agent("test-runner")), tr);
  assert.ok(!(await exists(agent("relecteur"))));
  await redo(root);
  assert.match(await read(agent("relecteur")), /name: relecteur/);
  assert.match(await read(agent("test-runner")), /relecteur/);

  const skill = join(root, ".claude/skills/rapport-test/SKILL.md");
  const sk = await read(skill);
  await act((graph) => saveSkill(root, graph, "rapport-test", { name: "rapport-tests", description: "Autre." }));
  assert.ok(!(await exists(skill)));
  await undo(root);
  assert.equal(await read(skill), sk);
  await redo(root);
  assert.match(await read(join(root, ".claude/skills/rapport-tests/SKILL.md")), /description: Autre\./);
});
