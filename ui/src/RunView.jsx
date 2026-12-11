// Lancer un prompt depuis la carte et suivre le flux : qui travaille, qui délègue à qui.
import { useEffect, useMemo, useRef, useState } from "react";
import { Handle, Position } from "@xyflow/react";
import { api } from "./api.js";

export const RUN_GREEN = "#4ade80"; // vert terminal : la seule couleur vive, réservée au flux en direct

/**
 * Lit l'état d'une exécution pour la carte :
 *  - agents : nom -> work (travaille en ce moment) | wait (a délégué, attend) | done | failed
 *  - hops : chaque délégation, dans l'ordre, avec son état
 */
export function runOverlay(run) {
  if (!run) return null;
  const byKey = new Map(run.nodes.map((n) => [n.key, n]));
  const agents = new Map();
  const rank = { work: 4, wait: 3, failed: 2, done: 1 };
  for (const n of run.nodes) {
    const st = n.status === "running"
      ? (run.nodes.some((c) => c.parent === n.key && c.status === "running") ? "wait" : "work")
      : n.status === "error" ? "failed" : "done";
    if (rank[st] > (rank[agents.get(n.agent)] ?? 0)) agents.set(n.agent, st);
  }
  const hops = run.nodes.filter((n) => n.parent).map((n, i) => ({
    key: n.key, from: byKey.get(n.parent)?.agent, to: n.agent, status: n.status, task: n.task, order: i + 1,
  }));
  const working = [...agents].filter(([, s]) => s === "work").map(([a]) => a);
  return { agents, hops, working, root: run.agent };
}

/** Nœud « prompt » posé à gauche de l'agent qui le reçoit. */
export function PromptNode({ data }) {
  return (
    <div className={`cm-promptnode ${data.status}`}>
      <span className="k">{data.source === "terminal" ? "prompt · terminal" : "prompt"}</span>
      <p>{data.text}</p>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

const elapsed = (from, to) => {
  const s = Math.max(0, Math.round(((to ? new Date(to) : Date.now()) - new Date(from)) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")}`;
};

function useTick(on) {
  const [, set] = useState(0);
  useEffect(() => { if (!on) return; const t = setInterval(() => set((x) => x + 1), 1000); return () => clearInterval(t); }, [on]);
}

/** Choix par défaut : l'agent qui délègue le plus sans être appelé (souvent l'orchestrateur). */
function defaultAgent(graph) {
  const agents = graph.nodes.filter((n) => n.kind === "agent");
  const score = (a) => graph.edges.filter((e) => e.from === a.id && agents.some((b) => b.id === e.to)).length
    - 2 * graph.edges.filter((e) => e.to === a.id && e.source !== "deduced").length;
  return [...agents].filter((a) => a.valid !== false).sort((a, b) => score(b) - score(a))[0]?.id ?? "";
}

export function RunConsole({ graph, run, readOnly, onDismiss, onFocus, onHistory, fail }) {
  const agents = graph.nodes.filter((n) => n.kind === "agent" && n.valid !== false);
  const [agent, setAgent] = useState(() => localStorage.getItem("crewmap-run-agent") ?? "");
  const [mode, setMode] = useState("read");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(true);
  const running = run?.status === "running";
  const fromTerminal = run?.source === "terminal";
  const uiBusy = running && !fromTerminal; // un workflow du terminal n'empêche pas d'en lancer un ici
  useTick(running);
  const chosen = agents.some((a) => a.id === agent) ? agent : defaultAgent(graph);
  const feedRef = useRef(null);
  useEffect(() => { feedRef.current?.scrollTo({ top: 1e9, behavior: "smooth" }); }, [run?.events.length]);

  const launch = async () => {
    if (!prompt.trim() || busy || uiBusy) return;
    setBusy(true);
    try {
      localStorage.setItem("crewmap-run-agent", chosen);
      await api.startRun({ prompt, agent: chosen, mode });
      setPrompt(""); setOpen(true);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const stop = async () => { try { await api.stopRun(); } catch (e) { fail(e); } };

  const events = useMemo(() => (run?.events ?? []).filter((e) => e.kind !== "tool").slice(-40), [run]);
  const tools = run?.events.filter((e) => e.kind === "tool").length ?? 0;
  const last = run?.events.at(-1);

  return (
    <div className="cm-run">
      {run && open && (
        <div className={`cm-float cm-runfeed ${run.status}`}>
          <header>
            <span className={`dot ${run.status}`} />
            <b>{{ running: "workflow en cours", done: "workflow terminé", error: "workflow en échec", stopped: "workflow arrêté" }[run.status]}
              {fromTerminal && <small className="cm-src" title={run.title ?? ""}>terminal</small>}</b>
            <span className="t">{elapsed(run.startedAt, run.endedAt)} · {run.nodes.length} agent{run.nodes.length > 1 ? "s" : ""} · {tools} outil{tools > 1 ? "s" : ""}</span>
            <span className="grow" />
            {fromTerminal && <button className="cm-btn ghost sm" onClick={onHistory} title="Voir la session dans l'historique">Historique</button>}
            {running ? (!fromTerminal && <button className="cm-btn danger sm" onClick={stop}>■ Arrêter</button>)
              : <button className="cm-btn ghost sm" onClick={onDismiss} title="Effacer le flux de la carte">Effacer</button>}
            <button className="cm-x" onClick={() => setOpen(false)} title="Réduire">–</button>
          </header>
          <ol ref={feedRef}>
            {events.map((e, i) => (
              <li key={i} className={e.kind} onClick={() => e.agent && onFocus(e.agent)}>
                {e.kind === "prompt" && <><span className="ic">❯</span><span><b>{e.agent}</b> reçoit le prompt <q>{e.text}</q></span></>}
                {e.kind === "delegate" && <><span className="ic">↳</span><span><b>{e.from}</b> délègue à <b className="g">{e.agent}</b>{e.text && <q>{e.text}</q>}</span></>}
                {e.kind === "done" && <><span className="ic">✓</span><span><b>{e.agent}</b> a fini{e.from ? <>, retour à <b>{e.from}</b></> : ""}</span></>}
                {e.kind === "fail" && <><span className="ic">✕</span><span><b>{e.agent}</b> en échec</span></>}
                {e.kind === "end" && <><span className="ic">■</span><span>{e.text}</span></>}
              </li>
            ))}
            {running && last?.kind === "tool" && <li className="tool"><span className="ic">⋯</span><span><b>{last.agent}</b> · {last.text}</span></li>}
          </ol>
          {run.result && !running && <div className="cm-runresult"><span className="k">réponse</span>{run.result}</div>}
          {run.error && <div className="cm-runerror">{run.error}</div>}
        </div>
      )}
      {run && !open && <button className={`cm-float cm-runmini ${run.status}`} onClick={() => setOpen(true)}><span className={`dot ${run.status}`} />{running ? "en cours" : "terminé"} · voir le flux</button>}

      {!readOnly && (
        <form className="cm-float cm-promptbar" onSubmit={(e) => { e.preventDefault(); launch(); }}>
          <div className="row">
            <label>agent
              <select className="cm-input mono" value={chosen} onChange={(e) => setAgent(e.target.value)} disabled={uiBusy}>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
              </select>
            </label>
            <div className="cm-seg" role="radiogroup" aria-label="Mode">
              <button type="button" className={mode === "read" ? "on" : ""} onClick={() => setMode("read")} title="Lit et délègue, ne modifie aucun fichier">lecture seule</button>
              <button type="button" className={mode === "edit" ? "on" : ""} onClick={() => setMode("edit")} title="Peut aussi modifier les fichiers du projet (jamais de commande shell)">édition</button>
            </div>
            <span className="grow" />
            <span className="cm-muted small">claude -p · dossier du projet</span>
          </div>
          <div className="row">
            <textarea className="cm-input" rows={2} value={prompt} placeholder={uiBusy ? "Un workflow tourne : attends sa fin ou arrête-le." : `Prompt pour ${chosen || "l'agent"}…  (⌘↵ pour lancer)`}
              disabled={uiBusy} onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); launch(); } }} />
            <button className="cm-btn primary" disabled={!prompt.trim() || busy || uiBusy || !chosen}>{busy ? "…" : "▶ Lancer"}</button>
          </div>
        </form>
      )}
    </div>
  );
}
