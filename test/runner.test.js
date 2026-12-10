import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunState, applyEvent, endRun } from "../src/runner.js";

test("runner : suit les délégations imbriquées et leur fin", () => {
  const run = createRunState({ prompt: "vérifie le site", agent: "orchestrateur", mode: "read" });
  applyEvent(run, { type: "system", subtype: "init", session_id: "s1" });
  applyEvent(run, { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Agent", input: { subagent_type: "teter-front", description: "liste les routes" } }] } });
  applyEvent(run, { type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "tool_use", id: "x", name: "Read", input: { file_path: "a.js" } }] } });
  applyEvent(run, { type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "tool_use", id: "t2", name: "Agent", input: { subagent_type: "reviewer" } }] } });
  assert.equal(run.sessionId, "s1");
  assert.deepEqual(run.nodes.map((n) => [n.agent, n.parent, n.status]),
    [["orchestrateur", null, "running"], ["teter-front", "root", "running"], ["reviewer", "t1", "running"]]);
  assert.equal(run.nodes[1].tools, 1);
  applyEvent(run, { type: "user", parent_tool_use_id: "t1", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] } });
  applyEvent(run, { type: "system", subtype: "task_notification", tool_use_id: "t1", status: "completed" });
  assert.equal(run.nodes[2].status, "done");
  assert.equal(run.nodes[1].status, "done");
  applyEvent(run, { type: "result", result: "fini", is_error: false });
  endRun(run, "done");
  assert.equal(run.status, "done");
  assert.equal(run.nodes[0].status, "done");
  assert.deepEqual(run.events.filter((e) => e.kind === "delegate").map((e) => `${e.from}>${e.agent}`), ["orchestrateur>teter-front", "teter-front>reviewer"]);
});

test("runner : un agent lancé en arrière-plan reste en cours", () => {
  const run = createRunState({ prompt: "p", agent: "o", mode: "read" });
  applyEvent(run, { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Agent", input: { subagent_type: "a" } }] } });
  applyEvent(run, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "Async agent launched successfully" }] }] } });
  assert.equal(run.nodes[1].status, "running");
});

test("live : un échange du terminal devient une exécution (racine --agent, délégations imbriquées)", async () => {
  const { turnToRun } = await import("../src/live.js");
  const now = Date.parse("2026-12-10T10:00:30Z");
  const turn = { prompt: "contrôle", start: "2026-12-10T10:00:00Z", end: "2026-12-10T10:00:29Z", answer: "ok", steps: [
    { kind: "tool", name: "Read", summary: "a.js", start: "2026-12-10T10:00:01Z" },
    { kind: "agent", id: "t1", agentType: "teter-front", summary: "liste", status: "done", start: "2026-12-10T10:00:02Z", end: "2026-12-10T10:00:10Z",
      steps: [{ kind: "agent", id: "t2", agentType: "reviewer", summary: "relit", status: "running", start: "2026-12-10T10:00:05Z", steps: [] }] },
  ] };
  const run = turnToRun({ id: "s1", end: "2026-12-10T10:00:29Z" }, { agent: "orchestrateur" }, turn, now);
  assert.equal(run.source, "terminal");
  assert.equal(run.agent, "orchestrateur");
  assert.equal(run.status, "running");
  assert.deepEqual(run.nodes.map((n) => [n.agent, n.parent, n.status]),
    [["orchestrateur", null, "running"], ["teter-front", "root", "done"], ["reviewer", "t1", "running"]]);
  assert.equal(run.nodes[0].tools, 1);
  const quiet = turnToRun({ id: "s1", end: "2026-12-10T10:00:00Z" }, { agent: null },
    { ...turn, steps: [turn.steps[0]] }, now);
  assert.equal(quiet.status, "done");
  assert.equal(quiet.agent, "session");
  assert.equal(quiet.delegated, false);
});
