// Ce qui tourne en ce moment : sessions Claude Code actives du projet, lancées depuis l'éditeur ou le
// terminal (crewmap ne lance rien lui-même). Le dernier échange de chacune devient une « exécution » :
// agent racine, délégations imbriquées et événements, que la carte allume en direct.
import { listSessions, getSession } from "./history.js";

const ACTIVE_MS = 120_000;  // une session écrite il y a moins de 2 min est considérée active
const QUIET_MS = 20_000;    // sans écriture depuis 20 s et sans agent en cours : l'échange est fini
const MAX_EVENTS = 300;
const MAX_ACTIVE = 6;       // conversations actives suivies en même temps

const ms = (t) => (t ? new Date(t).getTime() : null);
/** D'où vient la session, d'après le champ `entrypoint` écrit par Claude Code. */
export function originOf(entrypoint) {
  if (!entrypoint) return "externe";
  if (/vscode|jetbrains|ide|desktop/i.test(entrypoint)) return "éditeur";
  return "terminal";
}
const nodeStatus = (s) => (s === "running" ? "running" : s === "error" ? "error" : "done");

/** Agents lancés en arrière-plan lors d'un échange précédent et qui travaillent encore : ils restent
 *  sur la carte (en vert) tant qu'ils n'ont pas fini, même si la conversation est passée à autre chose. */
export function stillRunning(full, turn) {
  const out = [];
  for (const t of full?.turns ?? []) {
    if (t === turn) break;
    for (const s of t.steps ?? []) if (s.kind === "agent" && s.status === "running") out.push(s);
  }
  return out;
}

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
        const task = s.resumed ? `reprise · ${s.summary ?? ""}`.trim() : s.summary ?? "";
        nodes.push({ key: s.id, agent: s.agentType, parent: parent.key, status, task, tools: 0, lastTool: null,
          start: ms(s.start), end: ms(s.end), resumed: !!s.resumed, depth: s.depth ?? null });
        events.push({ at: ms(s.start), kind: s.resumed ? "resume" : "delegate", from: parent.agent, agent: s.agentType, text: s.summary ?? "" });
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
    id: `${session.id}:${turn.start}`, origin: originOf(full.entrypoint), sessionId: session.id, title: session.title,
    project: session.project ?? full.project ?? "",
    prompt: turn.prompt ?? "", agent: rootAgent, delegated,
    status: running ? "running" : "done", startedAt: turn.start, endedAt: running ? null : turn.end,
    result: running ? null : turn.answer, error: null, nodes, events: events.slice(-MAX_EVENTS),
  };
}

export async function liveState(roots) {
  const { sessions } = await listSessions(roots);
  const now = Date.now();
  // Plusieurs conversations peuvent tourner en même temps (deux terminaux, deux projets) : toutes sont suivies.
  const active = sessions.filter((s) => s.end && now - ms(s.end) < ACTIVE_MS).slice(0, MAX_ACTIVE);
  const out = [], runs = [];
  for (const s of active) {
    const full = await getSession(roots, s.id);
    const turn = full?.turns.filter((t) => t.prompt).at(-1);
    if (!turn) continue;
    const carried = stillRunning(full, turn);
    const run = turnToRun(s, full, carried.length ? { ...turn, steps: [...carried, ...turn.steps] } : turn, now);
    // Toute session active s'affiche, même sans délégation : l'agent principal qui travaille seul
    // (lit, modifie, lance des commandes) est montré « en cours » sur son nœud.
    runs.push(run);
    out.push({
      id: s.id, project: s.project ?? "", title: s.title, prompt: turn.prompt?.slice(0, 200) ?? null, start: turn.start, end: turn.end,
      agents: run.nodes.filter((n) => n.parent).map((n) => ({ agent: n.agent, status: n.status })),
    });
  }
  return { at: new Date().toISOString(), sessions: out, runs };
}
