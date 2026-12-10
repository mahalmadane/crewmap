// Lance un prompt depuis l'interface : `claude -p … --agent <agent> --output-format stream-json`
// dans le dossier du projet, et suit en direct qui travaille et qui délègue à qui.
// Une seule exécution à la fois. Aucun shell : les arguments sont passés tels quels.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EditError } from "./edit.js";

const MAX_PROMPT = 8000;
const MAX_EVENTS = 300;
const MODES = {
  // Lecture seule : l'agent explore et délègue, rien n'est modifié.
  read: { tools: ["Read", "Grep", "Glob", "Agent", "Task", "Skill", "TodoWrite"], permission: "default" },
  // Édition : peut aussi modifier les fichiers du projet (jamais de commande shell).
  edit: { tools: ["Read", "Grep", "Glob", "Agent", "Task", "Skill", "TodoWrite", "Edit", "Write", "MultiEdit"], permission: "acceptEdits" },
};

const short = (v, n = 160) => { const s = String(v ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };
const textOf = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? "").join("") : "";

/** État d'une exécution, mis à jour à chaque ligne du flux. Exporté pour les tests. */
export function createRunState({ id = randomUUID(), prompt, agent, mode }) {
  return {
    id, prompt, agent, mode, status: "running", startedAt: new Date().toISOString(), endedAt: null,
    sessionId: null, result: null, error: null,
    // Un nœud par agent lancé : la racine est l'agent qui reçoit le prompt.
    nodes: [{ key: "root", agent, parent: null, status: "running", task: short(prompt), tools: 0, lastTool: null, start: Date.now(), end: null }],
    events: [{ at: Date.now(), kind: "prompt", agent, text: short(prompt, 240) }],
  };
}

function nodeOf(run, parentToolUseId) {
  return run.nodes.find((n) => n.key === (parentToolUseId || "root")) ?? run.nodes[0];
}
function log(run, ev) {
  run.events.push({ at: Date.now(), ...ev });
  if (run.events.length > MAX_EVENTS) run.events.splice(1, run.events.length - MAX_EVENTS);
}
function finishNode(run, key, status) {
  const n = run.nodes.find((x) => x.key === key);
  if (!n || n.status !== "running") return;
  n.status = status; n.end = Date.now();
  log(run, { kind: status === "error" ? "fail" : "done", agent: n.agent, from: run.nodes.find((x) => x.key === n.parent)?.agent ?? null });
}

/** Applique une ligne du flux stream-json à l'état. Renvoie true si l'état a changé. */
export function applyEvent(run, e) {
  if (!e || typeof e !== "object") return false;
  if (e.type === "system" && e.subtype === "init") { run.sessionId = e.session_id ?? null; return true; }

  const content = e.message?.content;
  if (e.type === "assistant" && Array.isArray(content)) {
    const who = nodeOf(run, e.parent_tool_use_id);
    for (const b of content) {
      if (b?.type !== "tool_use") continue;
      if (b.name === "Agent" || b.name === "Task") {
        const to = b.input?.subagent_type || "general-purpose";
        if (!run.nodes.some((n) => n.key === b.id)) {
          run.nodes.push({ key: b.id, agent: to, parent: who.key, status: "running", task: short(b.input?.description || b.input?.prompt),
            tools: 0, lastTool: null, start: Date.now(), end: null });
          log(run, { kind: "delegate", from: who.agent, agent: to, text: short(b.input?.description || b.input?.prompt) });
        }
      } else {
        who.tools++; who.lastTool = short(`${b.name} ${b.input?.file_path ?? b.input?.pattern ?? b.input?.description ?? ""}`, 80);
        log(run, { kind: "tool", agent: who.agent, text: who.lastTool });
      }
    }
    return true;
  }
  if (e.type === "user" && Array.isArray(content)) {
    let changed = false;
    for (const b of content) {
      if (b?.type !== "tool_result") continue;
      const n = run.nodes.find((x) => x.key === b.tool_use_id);
      if (!n) continue;
      if (!b.is_error && /^Async agent launched/i.test(textOf(b.content).trim())) continue; // tourne encore en arrière-plan
      finishNode(run, n.key, b.is_error ? "error" : "done"); changed = true;
    }
    return changed;
  }
  if (e.type === "system" && e.subtype === "task_notification" && e.tool_use_id) {
    finishNode(run, e.tool_use_id, /fail|error|kill|cancel/i.test(e.status ?? "") ? "error" : "done");
    return true;
  }
  if (e.type === "result") {
    run.result = short(e.result ?? "", 1200);
    run.error = e.is_error ? short(e.result || e.subtype || "Échec", 400) : null;
    return true;
  }
  return false;
}

export function endRun(run, status, error = null) {
  if (run.status !== "running") return;
  run.status = status; run.endedAt = new Date().toISOString();
  if (error) run.error = error;
  for (const n of run.nodes) if (n.status === "running") { n.status = status === "done" ? "done" : "error"; n.end = Date.now(); }
  log(run, { kind: "end", agent: run.agent, text: status === "done" ? "terminé" : status === "stopped" ? "arrêté" : run.error ?? "échec" });
}

/** Gestionnaire d'exécutions pour un projet. onChange(run) est appelé (au plus ~6 fois par seconde). */
export function createRunner({ root, onChange, command = "claude" }) {
  let current = null, child = null, timer = null;
  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; onChange(current); }, 150);
  };

  function start(graph, { prompt, agent, mode = "read" }) {
    if (current?.status === "running") throw new EditError("Un workflow tourne déjà : arrête-le ou attends sa fin.", 409);
    prompt = String(prompt ?? "").trim();
    if (!prompt) throw new EditError("Le prompt est vide.");
    if (prompt.length > MAX_PROMPT) throw new EditError(`Prompt trop long (${MAX_PROMPT} caractères maximum).`);
    const cfg = MODES[mode];
    if (!cfg) throw new EditError("Mode inconnu.");
    const node = graph.nodes.find((n) => n.kind === "agent" && n.id === agent && n.valid !== false);
    if (!node) throw new EditError(`Agent « ${agent} » introuvable ou invalide.`, 404);

    const run = createRunState({ prompt, agent, mode });
    current = run;
    const args = ["-p", prompt, "--agent", agent, "--output-format", "stream-json", "--verbose",
      "--permission-mode", cfg.permission, "--allowedTools", ...cfg.tools];
    try {
      child = spawn(command, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: process.env });
    } catch (e) { endRun(run, "error", e.message); changed(); return run; }

    let buf = "", errText = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        try { if (applyEvent(run, JSON.parse(line))) changed(); } catch { /* ligne non JSON */ }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { errText = (errText + d).slice(-2000); });
    child.on("error", (e) => {
      endRun(run, "error", e.code === "ENOENT" ? "Commande « claude » introuvable : installe Claude Code et vérifie le PATH." : e.message);
      changed();
    });
    child.on("close", (code, signal) => {
      child = null;
      if (run.status !== "running") { changed(); return; }
      if (signal) endRun(run, "stopped");
      else if (code === 0 && !run.error) endRun(run, "done");
      else {
        const line = errText.split("\n").filter((l) => /error|erreur/i.test(l)).at(-1) || errText;
        endRun(run, "error", run.error || short(line, 400) || `code de sortie ${code}`);
      }
      changed();
    });
    changed();
    return run;
  }

  function stop() {
    if (!current || current.status !== "running" || !child) throw new EditError("Aucun workflow en cours.", 409);
    child.kill("SIGTERM");
    const c = child;
    setTimeout(() => { if (c.exitCode === null) c.kill("SIGKILL"); }, 3000).unref();
    return current;
  }

  return { start, stop, current: () => current, close: () => { child?.kill("SIGTERM"); } };
}
