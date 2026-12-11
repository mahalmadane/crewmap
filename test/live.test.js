import { test } from "node:test";
import assert from "node:assert/strict";
import { turnToRun, originOf } from "../src/live.js";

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
