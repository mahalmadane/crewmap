// Plusieurs projets dans un même dossier (une API et une app mobile, chacune avec son équipe) : une seule carte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildGraph, findProjects } from "../src/graph.js";
import { createAgent, addLink, removeLink, deleteAgent, duplicateAgent, readAgent, setProjectColor, moveAgent } from "../src/edit.js";
import { recorded, undo, resetJournal } from "../src/journal.js";
import { stat } from "node:fs/promises";
import { listSessions, getSession, historyDir } from "../src/history.js";
import { liveState } from "../src/live.js";

const agent = (name, extra = "", body = `Tu es ${name}.`) => `---\nname: ${name}\ndescription: Agent ${name}.\n${extra}---\n${body}\n`;
async function put(root, rel, text) {
  await mkdir(join(root, rel, ".."), { recursive: true });
  await writeFile(join(root, rel), text);
}

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "crewmap-multi-"));
  await put(root, ".claude/agents/coordinateur.md", agent("coordinateur", "tools: Agent, Read\ncrewmap:\n  calls: [lead-api, lead-mobile]\n"));
  await put(root, "api/.claude/agents/lead-api.md", agent("lead-api", "tools: Agent, Read\ncrewmap:\n  calls: [reviewer]\n"));
  await put(root, "api/.claude/agents/reviewer.md", agent("reviewer"));
  await put(root, "apps/mobile/.claude/agents/lead-mobile.md", agent("lead-mobile", "tools: Agent, Read\ncrewmap:\n  calls: [reviewer]\n"));
  await put(root, "apps/mobile/.claude/agents/reviewer.md", agent("reviewer"));
  // Jamais lus : dépendances et dossiers de tests.
  await put(root, "api/node_modules/pkg/.claude/agents/intrus.md", agent("intrus"));
  await put(root, "test/fixtures/demo/.claude/agents/fixture.md", agent("fixture"));
  return root;
}

test("projets : la racine et chaque sous-dossier qui a ses propres agents, sans node_modules ni fixtures", async () => {
  const root = await workspace();
  assert.deepEqual((await findProjects(root)).map((p) => p.key), ["", "api", "apps/mobile"]);
  assert.deepEqual((await findProjects(root, { nested: false })).map((p) => p.key), [""]);
  const g = await buildGraph(root);
  assert.deepEqual(g.projects.map((p) => p.key), ["", "api", "apps/mobile"]);
  assert.equal(g.stats.agents, 5);
  assert.ok(!g.nodes.some((n) => n.ref === "intrus" || n.ref === "fixture"));
});

test("projets : même nom dans deux projets, chaque lien vise l'agent de son propre projet", async () => {
  const g = await buildGraph(await workspace());
  const reviewers = g.nodes.filter((n) => n.ref === "reviewer").map((n) => [n.id, n.project]);
  assert.deepEqual(reviewers, [["reviewer", "api"], ["reviewer@apps/mobile", "apps/mobile"]]);
  const to = (from) => g.edges.find((e) => e.from === from && e.type === "calls").to;
  assert.equal(to("lead-api"), "reviewer");
  assert.equal(to("lead-mobile"), "reviewer@apps/mobile");
  // Le coordinateur de la racine délègue aux équipes des sous-projets : liens entre projets, pas « introuvables ».
  const cross = g.edges.filter((e) => e.from === "coordinateur").map((e) => [e.to, !!e.crossProject]);
  assert.deepEqual(cross, [["lead-api", true], ["lead-mobile", true]]);
  assert.ok(!g.issues.some((i) => i.code === "dead-link"));
});

test("projets : créer, relier, copier et supprimer écrivent dans le .claude/ du bon projet", async () => {
  const root = await workspace();
  const r = await createAgent(root, await buildGraph(root), { name: "dev-mobile", description: "Code l'app.", project: "apps/mobile" });
  assert.equal(r.file, "apps/mobile/.claude/agents/dev-mobile.md");
  // Un nom pris dans un autre projet reste libre ici ; pris dans le même projet, il est refusé.
  await createAgent(root, await buildGraph(root), { name: "dev-mobile", description: "Autre.", project: "api" });
  await assert.rejects(createAgent(root, await buildGraph(root), { name: "reviewer", description: "x", project: "api" }), /déjà/);
  await assert.rejects(createAgent(root, await buildGraph(root), { name: "x-y", description: "x", project: "../hors" }), /inconnu/);

  // Lien vers le reviewer du mobile : le fichier garde le nom simple.
  await addLink(root, await buildGraph(root), { from: "dev-mobile@apps/mobile", to: "reviewer@apps/mobile", type: "next" });
  const text = await readFile(join(root, "apps/mobile/.claude/agents/dev-mobile.md"), "utf8");
  assert.match(text, /next: \[reviewer\]/);
  let g = await buildGraph(root);
  const e = g.edges.find((x) => x.from === "dev-mobile@apps/mobile" && x.type === "next");
  assert.equal(e.to, "reviewer@apps/mobile");
  await removeLink(root, g, e.id);
  assert.doesNotMatch(await readFile(join(root, "apps/mobile/.claude/agents/dev-mobile.md"), "utf8"), /reviewer/);

  const copy = await duplicateAgent(root, await buildGraph(root), "reviewer@apps/mobile");
  assert.equal(copy.file, "apps/mobile/.claude/agents/reviewer-copie.md");
  assert.equal((await readAgent(root, await buildGraph(root), "reviewer@apps/mobile")).file, "apps/mobile/.claude/agents/reviewer.md");

  // Supprimer le reviewer du mobile retire le lien de lead-mobile, pas celui de lead-api.
  await deleteAgent(root, await buildGraph(root), "reviewer@apps/mobile");
  assert.doesNotMatch(await readFile(join(root, "apps/mobile/.claude/agents/lead-mobile.md"), "utf8"), /reviewer/);
  assert.match(await readFile(join(root, "api/.claude/agents/lead-api.md"), "utf8"), /calls: \[reviewer\]/);
});

test("projets : l'historique et le direct couvrent les conversations lancées dans chaque sous-projet, en parallèle", async () => {
  const root = await workspace();
  const home = await mkdtemp(join(tmpdir(), "crewmap-home-"));
  const now = new Date();
  const ts = (s) => new Date(now.getTime() - s * 1000).toISOString();
  const L = (...xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
  const session = (lead, task) => L(
    { type: "user", timestamp: ts(30), message: { role: "user", content: task } },
    { type: "assistant", timestamp: ts(29), message: { role: "assistant", content: [{ type: "tool_use", id: `tu-${lead}`, name: "Agent", input: { subagent_type: lead, description: task, prompt: task } }] } },
  );
  const projects = [{ key: "api", dir: join(root, "api") }, { key: "apps/mobile", dir: join(root, "apps/mobile") }];
  for (const [p, sid, lead] of [[projects[0], "aaaaaaaa-0000-0000-0000-000000000001", "lead-api"], [projects[1], "bbbbbbbb-0000-0000-0000-000000000002", "lead-mobile"]]) {
    const dir = historyDir(p.dir, home);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${sid}.jsonl`), session(lead, `travail ${lead}`));
  }
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    const all = [{ key: "", dir: root }, ...projects];
    const { sessions } = await listSessions(all);
    assert.deepEqual(sessions.map((s) => s.project).sort(), ["api", "apps/mobile"]);
    const s = await getSession(all, "bbbbbbbb-0000-0000-0000-000000000002");
    assert.equal(s.project, "apps/mobile");
    const live = await liveState(all);
    assert.equal(live.runs.length, 2, "deux conversations en même temps, deux flux");
    assert.deepEqual(live.runs.map((r) => [r.project, r.status, r.nodes[1].agent]).sort(),
      [["api", "running", "lead-api"], ["apps/mobile", "running", "lead-mobile"]]);
  } finally { process.env.HOME = prev; }
});

test("projets : chaque cadre a sa couleur, que l'utilisateur peut changer, mettre en gris ou remettre par défaut", async () => {
  const root = await workspace();
  let g = await buildGraph(root);
  const colors = g.projects.map((p) => p.color);
  assert.equal(new Set(colors).size, 3, "trois couleurs différentes par défaut");
  await setProjectColor(root, g, { project: "api", color: "#FF8800" });
  await setProjectColor(root, await buildGraph(root), { project: "", color: "none" });
  const cfg = JSON.parse(await readFile(join(root, ".claude/crewmap.json"), "utf8"));
  assert.deepEqual(cfg.projects, { api: "#ff8800", ".": "none" });
  g = await buildGraph(root);
  assert.deepEqual(g.projects.map((p) => [p.key, p.color, p.chosen]), [["", null, true], ["api", "#ff8800", true], ["apps/mobile", colors[2], false]]);
  await setProjectColor(root, g, { project: "api", color: null });
  assert.equal((await buildGraph(root)).projects[1].color, colors[1]);
  await assert.rejects(setProjectColor(root, g, { project: "api", color: "red; x" }), /Couleur invalide/);
  await assert.rejects(setProjectColor(root, g, { project: "../ailleurs", color: "#000000" }), /inconnu/);
});

test("projets : déplacer un agent vers un autre projet déplace son fichier, signale les liens qui changent, ⌘Z le remet", async () => {
  const root = await workspace();
  resetJournal();
  const here = async (rel) => { try { await stat(join(root, rel)); return true; } catch { return false; } };
  // lead-mobile appelle « reviewer » : dans api, ce nom désigne le reviewer d'api, pas celui du mobile.
  const r = await recorded("move", async () => moveAgent(root, await buildGraph(root), "lead-mobile", { project: "api" }));
  assert.equal(r.file, "api/.claude/agents/lead-mobile.md");
  assert.ok(await here("api/.claude/agents/lead-mobile.md"));
  assert.ok(!await here("apps/mobile/.claude/agents/lead-mobile.md"));
  assert.match(r.summary, /vers api/);
  assert.deepEqual(r.changed, ["lead-mobile → reviewer : visait reviewer (apps/mobile), vise maintenant reviewer (api)"]);
  const g = await buildGraph(root);
  assert.equal(g.nodes.find((n) => n.ref === "lead-mobile").project, "api");
  // Le coordinateur le trouve toujours.
  assert.ok(g.edges.some((e) => e.from === "coordinateur" && e.to === "lead-mobile"));
  // Un nom déjà pris dans le projet cible est refusé, comme un projet inconnu ou le même projet.
  await assert.rejects(moveAgent(root, g, "reviewer@apps/mobile", { project: "api" }), /déjà/);
  await assert.rejects(moveAgent(root, g, "lead-api", { project: "nulle-part" }), /inconnu/);
  await assert.rejects(moveAgent(root, g, "lead-api", { project: "api" }), /déjà dans ce projet/);
  // Vers la racine aussi.
  const r2 = await recorded("move", async () => moveAgent(root, await buildGraph(root), "lead-api", { project: "" }));
  assert.equal(r2.file, ".claude/agents/lead-api.md");
  await undo(root);
  await undo(root);
  assert.ok(await here("apps/mobile/.claude/agents/lead-mobile.md"));
  assert.ok(await here("api/.claude/agents/lead-api.md"));
  assert.ok(!await here(".claude/agents/lead-api.md"));
});
