import { test } from "node:test";
import assert from "node:assert/strict";
import { turnToRun, originOf, stillRunning } from "../src/live.js";

test("live : un échange de l'éditeur ou du terminal devient une exécution (racine --agent, délégations imbriquées)", async () => {
    const now = Date.parse("2026-12-10T10:00:30Z");
  const turn = { prompt: "contrôle", start: "2026-12-10T10:00:00Z", end: "2026-12-10T10:00:29Z", answer: "ok", steps: [
    { kind: "tool", name: "Read", summary: "a.js", start: "2026-12-10T10:00:01Z" },
    { kind: "agent", id: "t1", agentType: "teter-front", summary: "liste", status: "done", start: "2026-12-10T10:00:02Z", end: "2026-12-10T10:00:10Z",
      steps: [{ kind: "agent", id: "t2", agentType: "reviewer", summary: "relit", status: "running", start: "2026-12-10T10:00:05Z", steps: [] }] },
  ] };
  const run = turnToRun({ id: "s1", end: "2026-12-10T10:00:29Z" }, { agent: "orchestrateur", entrypoint: "claude-vscode" }, turn, now);
  assert.equal(run.origin, "éditeur");
  assert.equal(run.agent, "orchestrateur");
  assert.equal(run.status, "running");
  assert.deepEqual(run.nodes.map((n) => [n.agent, n.parent, n.status]),
    [["orchestrateur", null, "running"], ["teter-front", "root", "done"], ["reviewer", "t1", "running"]]);
  assert.equal(run.nodes[0].tools, 1);
  const quiet = turnToRun({ id: "s1", end: "2026-12-10T10:00:00Z" }, { agent: null, entrypoint: "cli" },
    { ...turn, steps: [turn.steps[0]] }, now);
  assert.equal(quiet.status, "done");
  assert.equal(quiet.agent, "session");
  assert.equal(quiet.delegated, false);
  assert.equal(quiet.origin, "terminal");
});

test("live : origine de la session d'après entrypoint", () => {
  assert.equal(originOf("claude-vscode"), "éditeur");
  assert.equal(originOf("cli"), "terminal");
  assert.equal(originOf("sdk-cli"), "terminal");
  assert.equal(originOf(null), "externe");
});

// Format observé avec Claude Code 2.1 : sous-agent lancé par un sous-agent (spawnDepth 2), fin notifiée dans
// le fichier principal, puis reprise du sous-agent par SendMessage.
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSession, historyDir } from "../src/history.js";

test("historique : délégation imbriquée sur deux niveaux et reprise par SendMessage", async () => {
  const home = await mkdtemp(join(tmpdir(), "crewmap-home-"));
  const root = "/demo/projet";
  const dir = historyDir(root, home);
  const sid = "11111111-2222-3333-4444-555555555555";
  await mkdir(join(dir, sid, "subagents"), { recursive: true });
  const L = (...xs) => xs.map((x) => JSON.stringify(x)).join("\n") + "\n";
  const user = (ts, content, extra = {}) => ({ type: "user", timestamp: ts, message: { role: "user", content }, ...extra });
  const asst = (ts, content, extra = {}) => ({ type: "assistant", timestamp: ts, message: { role: "assistant", content }, ...extra });
  const use = (id, name, input) => ({ type: "tool_use", id, name, input });
  const res = (id, text) => ({ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] });
  const note = (id, tool) => `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${tool}</tool-use-id>\n<status>completed</status>\n</task-notification>`;
  await writeFile(join(dir, `${sid}.jsonl`), L(
    user("2026-12-11T12:00:00Z", "fais relire"),
    asst("2026-12-11T12:00:01Z", [use("tu-orch", "Agent", { description: "déléguer la relecture", subagent_type: "orchestrateur", prompt: "Fais relire a.md" })]),
    user("2026-12-11T12:00:01Z", [res("tu-orch", "Async agent launched successfully.")]),
    user("2026-12-11T12:00:10Z", note("aorch", "tu-orch")),
    user("2026-12-11T12:00:12Z", note("arev", "tu-rev")),          // fin du sous-agent imbriqué : dans le fichier principal
    user("2026-12-11T12:01:00Z", "reprends le reviewer"),
    asst("2026-12-11T12:01:01Z", [use("tu-send", "SendMessage", { to: "arev", message: "ta remarque principale ?", summary: "remarque principale" })]),
    user("2026-12-11T12:01:01Z", [res("tu-send", '{"success":true,"message":"Resuming agent arev"}')]),
    user("2026-12-11T12:01:05Z", note("arev", "tu-send")),
  ));
  const sub = join(dir, sid, "subagents");
  await writeFile(join(sub, "agent-aorch.meta.json"), JSON.stringify({ agentType: "orchestrateur", toolUseId: "tu-orch", spawnDepth: 1 }));
  await writeFile(join(sub, "agent-aorch.jsonl"), L(
    user("2026-12-11T12:00:02Z", "délègue", { isSidechain: true }),
    asst("2026-12-11T12:00:03Z", [use("tu-rev", "Agent", { description: "relire", subagent_type: "reviewer" })], { isSidechain: true }),
    user("2026-12-11T12:00:03Z", [res("tu-rev", "Async agent launched successfully.")], { isSidechain: true }),
    asst("2026-12-11T12:00:09Z", [{ type: "text", text: "Relecture lancée." }], { isSidechain: true }),
  ));
  await writeFile(join(sub, "agent-arev.meta.json"), JSON.stringify({ agentType: "reviewer", toolUseId: "tu-rev", parentAgentId: "aorch", spawnDepth: 2 }));
  await writeFile(join(sub, "agent-arev.jsonl"), L(
    user("2026-12-11T12:00:04Z", "relis", { isSidechain: true }),
    asst("2026-12-11T12:00:05Z", [use("tu-read", "Read", { file_path: "/demo/projet/a.md" })], { isSidechain: true }),
    user("2026-12-11T12:00:05Z", [res("tu-read", "contenu")], { isSidechain: true }),
    asst("2026-12-11T12:00:06Z", [{ type: "text", text: "Deux remarques." }], { isSidechain: true }),
    user("2026-12-11T12:01:02Z", "The coordinator sent a message", { isSidechain: true }),
    asst("2026-12-11T12:01:03Z", [use("tu-grep", "Grep", { pattern: "sévérité" })], { isSidechain: true }),
    user("2026-12-11T12:01:03Z", [res("tu-grep", "rien")], { isSidechain: true }),
    asst("2026-12-11T12:01:04Z", [{ type: "text", text: "La principale : la sévérité." }], { isSidechain: true }),
  ));

  const prev = process.env.HOME;
  process.env.HOME = home;
  let full;
  try { full = await getSession(root, sid); } finally { process.env.HOME = prev; }
  const [t1, t2] = full.turns;
  const orch = t1.steps[0];
  assert.equal(orch.agentType, "orchestrateur");
  assert.equal(orch.status, "done");
  const rev = orch.steps[0];
  assert.deepEqual([rev.agentType, rev.depth, rev.status], ["reviewer", 2, "done"]);
  assert.deepEqual(rev.steps.map((s) => s.name), ["Read"], "le travail de la reprise n'est pas compté dans le premier appel");
  const again = t2.steps[0];
  assert.deepEqual([again.kind, again.agentType, again.resumed, again.status], ["agent", "reviewer", true, "done"]);
  assert.deepEqual(again.steps.map((s) => s.name), ["Grep"]);
  // Messages : consigne reçue et réponse rendue par chaque agent (la reprise a les siennes).
  assert.deepEqual([orch.task, orch.reply], ["Fais relire a.md", "Relecture lancée."]);
  assert.equal(rev.reply, "Deux remarques.");
  assert.deepEqual([again.task, again.reply], ["ta remarque principale ?", "La principale : la sévérité."]);

  const run = turnToRun({ id: sid, end: "2026-12-11T12:01:05Z" }, full, t2, Date.parse("2026-12-11T13:00:00Z"));
  assert.equal(run.status, "done");
  assert.equal(run.nodes[1].task, "reprise · remarque principale");
  assert.ok(run.events.some((e) => e.kind === "resume" && e.agent === "reviewer"));
});

test("live : un agent d'arrière-plan lancé à l'échange précédent et encore en cours reste sur la carte", () => {
  const orch = { kind: "agent", id: "o", agentType: "orchestrateur", status: "running", background: true, start: "2026-12-11T10:00:01Z",
    steps: [{ kind: "agent", id: "f", agentType: "frontend-coder", status: "running", start: "2026-12-11T10:00:05Z", steps: [] }] };
  const fini = { kind: "agent", id: "r", agentType: "reviewer", status: "done", start: "2026-12-11T10:00:02Z", steps: [] };
  const t1 = { prompt: "améliore", start: "2026-12-11T10:00:00Z", steps: [orch, fini] };
  const t2 = { prompt: "autre chose", start: "2026-12-11T10:05:00Z", end: "2026-12-11T10:05:10Z", steps: [] };
  const full = { agent: null, entrypoint: "claude-vscode", turns: [t1, t2] };
  const carried = stillRunning(full, t2);
  assert.deepEqual(carried.map((s) => s.agentType), ["orchestrateur"]);
  const run = turnToRun({ id: "s", end: "2026-12-11T10:05:10Z" }, full, { ...t2, steps: [...carried, ...t2.steps] }, Date.parse("2026-12-11T10:30:00Z"));
  assert.equal(run.status, "running", "la session reste en cours tant que l'orchestrateur travaille");
  assert.deepEqual(run.nodes.map((n) => [n.agent, n.parent, n.status]),
    [["session", null, "running"], ["orchestrateur", "root", "running"], ["frontend-coder", "o", "running"]]);
});
