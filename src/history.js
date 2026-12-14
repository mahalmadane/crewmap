// Lecture de l'historique local des sessions Claude Code (~/.claude/projects/<projet>/).
// Format interne, non documenté : tout est lu de façon défensive, et rien ne quitte la machine.
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

const MAX_PROMPT = 4000;   // caractères gardés par prompt
const MAX_TEXT = 600;      // extrait de réponse
const MAX_DEPTH = 8;       // niveaux de sous-agents lus
const STALE_MS = 10 * 60_000; // session muette depuis 10 min : un agent sans fin enregistrée a été interrompu
const cap = (t, n = MAX_PROMPT) => { const x = String(t ?? "").trim(); return x.length > n ? x.slice(0, n) + " …" : x; };
const cache = new Map();   // fichier -> { mtimeMs, value }

/** Dossier d'historique d'un projet : le chemin avec tout caractère non alphanumérique remplacé par « - ». */
export function historyDir(root, home = homedir()) {
  return join(home, ".claude", "projects", root.replace(/[^A-Za-z0-9]/g, "-"));
}

async function readLines(path) {
  const out = [];
  let text;
  try { text = await readFile(path, "utf8"); } catch { return out; }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* ligne incomplète en cours d'écriture */ }
  }
  return out;
}

async function cached(path, compute) {
  let st;
  try { st = await stat(path); } catch { return null; }
  const hit = cache.get(path);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.value;
  const value = await compute();
  cache.set(path, { mtimeMs: st.mtimeMs, value });
  return value;
}

// ---------- Prompts ----------
const STRIP = [/<system-reminder>[\s\S]*?<\/system-reminder>/g, /<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g,
  /<local-command-stdout>[\s\S]*?<\/local-command-stdout>/g, /<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g];

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("\n");
  return "";
}

/** Un vrai prompt utilisateur (pas un résultat d'outil ni un message injecté), nettoyé ; sinon null. */
function promptFrom(entry) {
  if (entry.type !== "user" || entry.isMeta || entry.isSidechain) return null;
  const c = entry.message?.content;
  if (Array.isArray(c) && c.some((b) => b?.type === "tool_result")) return null;
  let t = textOf(c);
  // Retour d'un sous-agent lancé en arrière-plan : ce n'est pas un prompt de l'utilisateur.
  const note = t.match(/<task-notification>[\s\S]*?<tool-use-id>([^<]+)<\/tool-use-id>[\s\S]*?<status>([^<]+)<\/status>/);
  if (note) return { kind: "notification", toolUseId: note[1].trim(), status: note[2].trim() };
  const cmd = t.match(/<command-name>([^<]*)<\/command-name>[\s\S]*?(?:<command-args>([^<]*)<\/command-args>)?/);
  if (cmd) return { kind: "command", text: `${cmd[1].trim()} ${cmd[2] ?? ""}`.trim() };
  for (const re of STRIP) t = t.replace(re, "");
  t = t.replace(/<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g, (_, inner) => `[texte collé]\n${inner.trim()}`);
  t = t.trim();
  if (!t) return null;
  return { kind: "prompt", text: t.length > MAX_PROMPT ? t.slice(0, MAX_PROMPT) + " …" : t };
}

// ---------- Étapes d'exécution ----------
/** Dernier texte écrit par l'agent dans ces lignes : sa réponse à qui l'a appelé. */
function lastText(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const c = lines[i].message?.content;
    if (lines[i].type !== "assistant" || !Array.isArray(c)) continue;
    const t = c.filter((b) => b?.type === "text" && b.text?.trim()).map((b) => b.text).join("\n");
    if (t.trim()) return cap(t);
  }
  return null;
}

function summarize(name, input = {}) {
  const s = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
  const short = (v, n = 90) => { const x = s(v); return x.length > n ? x.slice(0, n) + "…" : x; };
  if (name === "Bash") return short(input.description || input.command);
  if (["Read", "Write", "Edit", "NotebookEdit"].includes(name)) return short(input.file_path || input.notebook_path);
  if (name === "Agent" || name === "Task") return short(input.description);
  if (name === "SendMessage") return short(input.summary || input.message);
  if (name === "WebSearch") return short(input.query);
  if (name === "WebFetch") return short(input.url);
  if (name === "Grep" || name === "Glob") return short(input.pattern);
  if (name === "Skill") return short(input.skill);
  const first = Object.values(input).find((v) => typeof v === "string");
  return short(first ?? "");
}

function toolFamily(name) {
  if (name === "Agent" || name === "Task") return "agent";
  if (name.startsWith("mcp__")) return "mcp";
  if (name === "Skill") return "skill";
  return "tool";
}

/**
 * Transforme une liste d'entrées en tours : chaque prompt suivi de ce qu'il a déclenché.
 * subagents : Map(toolUseId -> { meta, file }) pour rattacher les sous-agents.
 */
async function buildTurns(entries, subagents, depth = 0, byToolId = new Map()) {
  // byToolId est partagé entre tous les niveaux : la fin d'un sous-agent imbriqué (lancé par un autre
  // sous-agent) est notifiée dans le fichier de la session principale, pas dans celui de son parent.
  const turns = [];
  let cur = null;
  const ensure = (ts) => {
    if (!cur) { cur = { prompt: null, kind: "continuation", start: ts, end: ts, steps: [], answer: null, reply: null }; turns.push(cur); }
    return cur;
  };

  for (const e of entries) {
    const ts = e.timestamp ?? null;
    if (depth === 0) {
      const p = promptFrom(e);
      if (p?.kind === "notification") {
        const step = byToolId.get(p.toolUseId);
        if (step) { step.end = ts; step.finished = true; step.status = /fail|error|kill|cancel/i.test(p.status) ? "error" : "done"; }
        if (cur && ts) cur.end = ts;
        continue;
      }
      if (p) { cur = { prompt: p.text, kind: p.kind, start: ts, end: ts, steps: [], answer: null, reply: null }; turns.push(cur); continue; }
    }
    const c = e.message?.content;
    if (e.type === "assistant" && Array.isArray(c)) {
      const t = ensure(ts);
      for (const b of c) {
        if (b?.type === "tool_use") {
          const step = { kind: toolFamily(b.name ?? ""), name: b.name, summary: summarize(b.name, b.input),
            start: ts, end: null, status: "running", id: b.id };
          if (step.kind === "agent") {
            step.agentType = b.input?.subagent_type ?? "general-purpose";
            step.task = cap(b.input?.prompt);
            const sub = subagents.get(b.id);
            if (sub) {
              step.model = sub.meta.model ?? null;
              step.depth = sub.meta.spawnDepth ?? depth + 1;
              step.background = sub.meta.requestShape === "background";
              step.finished = sub.meta.finished ?? null;
              // Profondeur réglable dans Claude Code (CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH, 3 par défaut) : on lit large.
              if (depth < MAX_DEPTH) {
                const lines = await readLines(sub.file);
                step.steps = (await buildTurns(lines, subagents, depth + 1, byToolId)).flatMap((x) => x.steps);
                step.reply = lastText(lines);
              }
            }
          }
          // Reprise d'un sous-agent déjà lancé : SendMessage vers son identifiant (ou son nom).
          const resumed = b.name === "SendMessage" ? subagents.byAgent?.get(String(b.input?.to ?? "")) : null;
          if (resumed) Object.assign(step, { kind: "agent", resumed: true, agentType: resumed.meta.agentType ?? "general-purpose",
            depth: resumed.meta.spawnDepth ?? depth + 1, sub: resumed, task: cap(b.input?.message) });
          t.steps.push(step);
          byToolId.set(b.id, step);
        } else if (b?.type === "text" && b.text?.trim()) {
          t.answer = cap(b.text, MAX_TEXT);
          t.reply = cap(b.text); // message complet (vue « Messages »)
        }
      }
      if (ts) t.end = ts;
    } else if (e.type === "user" && Array.isArray(c)) {
      for (const b of c) {
        if (b?.type !== "tool_result") continue;
        const step = byToolId.get(b.tool_use_id);
        if (!step) continue;
        const text = typeof b.content === "string" ? b.content : (b.content ?? []).map((x) => x?.text ?? "").join("");
        if (step.kind === "agent" && !b.is_error && /^Async agent launched/i.test(text.trim())) {
          step.background = true; // il travaille encore : la notification dira quand il a fini
          continue;
        }
        if (step.resumed) {
          const sub = step.sub;
          delete step.sub;
          if (!b.is_error && /resum/i.test(text)) {
            // Son nouveau travail est ajouté à la suite de son fichier : on le retire de l'appel d'origine
            // pour l'afficher sous la reprise.
            const from = Date.parse(step.start ?? "") || 0;
            const later = (await readLines(sub.file)).filter((x) => (Date.parse(x.timestamp ?? "") || 0) >= from);
            if (depth < MAX_DEPTH) {
              step.steps = (await buildTurns(later, subagents, depth + 1, byToolId)).flatMap((x) => x.steps);
              step.reply = lastText(later);
            }
            const origin = byToolId.get(sub.meta.toolUseId);
            if (origin?.steps) origin.steps = origin.steps.filter((x) => (Date.parse(x.start ?? "") || 0) < from);
            if (origin) origin.reply = lastText((await readLines(sub.file)).filter((x) => (Date.parse(x.timestamp ?? "") || 0) < from));
            step.background = true;
            continue;
          }
          // Simple message à un agent encore en cours, ou échec : ce n'est pas une reprise.
          Object.assign(step, { kind: "tool", resumed: false });
          delete step.agentType; delete step.task;
        }
        step.end = ts;
        step.status = b.is_error ? "error" : "done";
      }
      if (cur && ts) cur.end = ts;
    }
  }
  if (depth === 0) {
    const settle = (steps) => steps?.forEach((s) => {
      if (s.kind === "agent" && s.background && s.finished) s.status = s.status === "error" ? "error" : "done";
      settle(s.steps);
    });
    turns.forEach((t) => settle(t.steps));
  }
  return turns;
}

async function loadSubagents(dir, sessionId) {
  const map = new Map();
  map.byAgent = new Map(); // identifiant d'agent (nom du fichier agent-<id>) ou nom donné -> sous-agent
  for (const sub of [join(dir, sessionId, "subagents"), join(dir, sessionId)]) {
    let files;
    try { files = await readdir(sub); } catch { continue; }
    for (const f of files.filter((x) => x.endsWith(".meta.json"))) {
      try {
        const meta = JSON.parse(await readFile(join(sub, f), "utf8"));
        const entry = { meta, file: join(sub, f.replace(/\.meta\.json$/, ".jsonl")) };
        if (meta.toolUseId) map.set(meta.toolUseId, entry);
        const agentId = f.match(/^agent-(.+)\.meta\.json$/)?.[1];
        if (agentId) map.byAgent.set(agentId, entry);
        if (meta.name) map.byAgent.set(String(meta.name), entry);
      } catch { /* méta illisible : on l'ignore */ }
    }
  }
  return map;
}

/** Projets lus : un dossier seul, ou la liste des projets de la carte ({ key, dir }). */
const asProjects = (roots) => (Array.isArray(roots) ? roots : [{ key: "", dir: roots }]);

/** Liste des sessions de tous les projets, la plus récente d'abord. Chaque session dit de quel projet elle vient. */
export async function listSessions(roots) {
  const projects = asProjects(roots);
  const sessions = [];
  for (const p of projects) sessions.push(...(await listProjectSessions(p.dir)).map((s) => ({ ...s, project: p.key })));
  sessions.sort((a, b) => String(b.end).localeCompare(String(a.end)));
  return { dir: historyDir(projects[0].dir), sessions };
}

async function listProjectSessions(root) {
  const dir = historyDir(root);
  let files;
  try { files = (await readdir(dir)).filter((f) => f.endsWith(".jsonl")); } catch { return []; }
  const sessions = [];
  for (const f of files) {
    const path = join(dir, f);
    const s = await cached(path, async () => {
      const entries = await readLines(path);
      let title = null, first = null, last = null, prompts = 0, agents = 0, firstPrompt = null;
      for (const e of entries) {
        if (e.type === "ai-title" && e.aiTitle) title = e.aiTitle;
        if (e.timestamp) { first ??= e.timestamp; last = e.timestamp; }
        const p = promptFrom(e);
        if (p?.kind === "prompt") { prompts++; firstPrompt ??= p.text; }
        const c = e.message?.content;
        if (e.type === "assistant" && Array.isArray(c)) agents += c.filter((b) => b?.type === "tool_use" && (b.name === "Agent" || b.name === "Task")).length;
      }
      return { id: f.replace(/\.jsonl$/, ""), title: title ?? (firstPrompt ? firstPrompt.slice(0, 80) : "Session sans titre"),
        start: first, end: last, prompts, agents };
    });
    if (s) sessions.push(s);
  }
  return sessions;
}

/** Détail d'une session : chaque prompt et son exécution. */
export async function getSession(roots, id) {
  if (!/^[A-Za-z0-9-]+$/.test(id)) return null; // pas de chemin arbitraire
  let root = null, project = "", dir = null, path = null;
  for (const p of asProjects(roots)) {
    const d = historyDir(p.dir), f = join(d, `${id}.jsonl`);
    try { await stat(f); root = p.dir; project = p.key; dir = d; path = f; break; } catch { /* pas dans ce projet */ }
  }
  if (!path) return null;
  const entries = await readLines(path);
  const subagents = await loadSubagents(dir, id);
  const turns = (await buildTurns(entries, subagents)).filter((t) => t.prompt || t.steps.length);
  // Chemins affichés relativement au projet, plus lisibles.
  const prefix = root.endsWith("/") ? root : root + "/";
  const relSteps = (steps) => steps?.forEach((s) => {
    if (s.summary?.startsWith(prefix)) s.summary = s.summary.slice(prefix.length);
    relSteps(s.steps);
  });
  turns.forEach((t) => relSteps(t.steps));
  // Agent resté « en cours » dans une session terminée depuis longtemps : sa fin n'a jamais été écrite
  // (processus arrêté, sous-agent en arrière-plan coupé). On le dit plutôt que de le laisser tourner.
  let lastWrite = 0;
  for (const f of [path, ...[...subagents.values()].map((x) => x.file)]) {
    try { lastWrite = Math.max(lastWrite, (await stat(f)).mtimeMs); } catch { /* fichier absent */ }
  }
  if (Date.now() - lastWrite > STALE_MS) {
    const stop = (steps) => steps?.forEach((s) => { if (s.kind === "agent" && s.status === "running") s.status = "stopped"; stop(s.steps); });
    turns.forEach((t) => stop(t.steps));
  }
  let title = null, agent = null, entrypoint = null;
  for (const e of entries) {
    if (e.type === "ai-title" && e.aiTitle) title = e.aiTitle;
    if (e.type === "agent-setting" && e.agentSetting) agent = String(e.agentSetting); // lancé avec --agent
    if (e.entrypoint) entrypoint = String(e.entrypoint);                            // claude-vscode, cli, sdk-cli…
  }
  return { id, project, title, agent, entrypoint, turns };
}
