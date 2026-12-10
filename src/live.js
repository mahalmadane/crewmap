// Ce qui tourne en ce moment : sessions Claude Code actives du projet (lancées depuis le terminal,
// l'éditeur…). Le dernier échange de chacune est converti au même format qu'une exécution lancée
// depuis l'interface (voir runner.js), pour allumer la carte de la même façon.
import { listSessions, getSession } from "./history.js";

const ACTIVE_MS = 120_000;  // une session écrite il y a moins de 2 min est considérée active
const QUIET_MS = 20_000;    // sans écriture depuis 20 s et sans agent en cours : l'échange est fini
const MAX_EVENTS = 300;

const ms = (t) => (t ? new Date(t).getTime() : null);
const nodeStatus = (s) => (s === "running" ? "running" : s === "error" ? "error" : "done");

/** Convertit le dernier échange d'une session en « exécution » (nœuds, délégations, événements). */
export function turnToRun(session, full, turn, now = Date.now()) {
  const rootAgent = full.agent ?? "session";
  const nodes = [{ key: "root", agent: rootAgent, parent: null, status: "running", task: turn.prompt?.slice(0, 160) ?? "",
    tools: 0, lastTool: null, start: ms(turn.start), end: null }];
  const events = [{ at: ms(turn.start), kind: "prompt", agent: rootAgent, text: (turn.prompt ?? "").slice(0, 240) }];
  const walk = (steps, parent) => {
    for (const s of steps ?? []) {
      if (s.kind === "agent") {
        const status = nodeStatus(s.status);
        nodes.push({ key: s.id, agent: s.agentType, parent: parent.key, status, task: s.summary ?? "", tools: 0, lastTool: null,
          start: ms(s.start), end: ms(s.end) });
        events.push({ at: ms(s.start), kind: "delegate", from: parent.agent, agent: s.agentType, text: s.summary ?? "" });
        if (status !== "running") events.push({ at: ms(s.end) ?? ms(s.start), kind: status === "error" ? "fail" : "done", agent: s.agentType, from: parent.agent });
        walk(s.steps, nodes.at(-1));
      } else {
        parent.tools++;
        parent.lastTool = `${s.name} ${s.summary ?? ""}`.trim().slice(0, 80);
        events.push({ at: ms(s.start), kind: "tool", agent: parent.agent, text: parent.lastTool });
      }
    }
  };
  walk(turn.steps, nodes[0]);
  const delegated = nodes.length > 1;
  const busy = nodes.some((n) => n.parent && n.status === "running");
  const running = busy || now - ms(session.end) < QUIET_MS;
  nodes[0].status = running ? "running" : "done";
  if (!running) { nodes[0].end = ms(turn.end); events.push({ at: ms(turn.end), kind: "end", agent: rootAgent, text: "terminé" }); }
  events.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  return {
    id: `term:${session.id}:${turn.start}`, source: "terminal", sessionId: session.id, title: session.title,
    prompt: turn.prompt ?? "", agent: rootAgent, mode: null, delegated,
    status: running ? "running" : "done", startedAt: turn.start, endedAt: running ? null : turn.end,
    result: running ? null : turn.answer, error: null, nodes, events: events.slice(-MAX_EVENTS),
  };
}

export async function liveState(root, { exclude = [] } = {}) {
  const { sessions } = await listSessions(root);
  const now = Date.now();
  const active = sessions.filter((s) => s.end && now - ms(s.end) < ACTIVE_MS && !exclude.includes(s.id)).slice(0, 3);
  const out = [], runs = [];
  for (const s of active) {
    const full = await getSession(root, s.id);
    const turn = full?.turns.filter((t) => t.prompt).at(-1);
    if (!turn) continue;
    const run = turnToRun(s, full, turn, now);
    // Une session sans délégation (une simple conversation) n'allume pas la carte.
    if (run.delegated || full.agent) runs.push(run);
    out.push({
      id: s.id, title: s.title, prompt: turn.prompt?.slice(0, 200) ?? null, start: turn.start, end: turn.end,
      agents: run.nodes.filter((n) => n.parent).map((n) => ({ agent: n.agent, status: n.status })),
    });
  }
  return { at: new Date().toISOString(), sessions: out, runs };
}
