// Visualiser ce qui tourne : les prompts sont écrits dans l'éditeur ou le terminal (Claude Code),
// crewmap montre qui travaille et qui délègue à qui. Rien n'est lancé depuis l'interface.
import { useEffect, useMemo, useRef, useState } from "react";
import { Handle, Position } from "@xyflow/react";
import { usePersist } from "./persist.js";
import { tr } from "./i18n.js";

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
  // Délégations dans l'ordre où elles ont commencé, à tous les niveaux (un sous-agent peut en lancer d'autres).
  const hops = run.nodes.filter((n) => n.parent)
    .map((n, i) => ({ n, i })).sort((a, b) => (a.n.start ?? 0) - (b.n.start ?? 0) || a.i - b.i)
    .map(({ n }, i) => ({ key: n.key, fromKey: n.parent, from: byKey.get(n.parent)?.agent, to: n.agent, status: n.status, task: n.task,
      resumed: !!n.resumed, depth: n.depth, order: i + 1 }));
  const working = [...agents].filter(([, s]) => s === "work").map(([a]) => a);
  return { agents, hops, working, root: run.agent };
}

/** Nœud « prompt » posé à gauche de l'agent qui le reçoit. */
export function PromptNode({ data }) {
  return (
    <div className={`cm-promptnode ${data.status}`}>
      <span className="k">prompt · {data.origin}</span>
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

const who = (a) => (a === "session" ? tr("session principale") : a);

/** Fil d'étapes du workflow affiché, ou rappel de l'endroit où l'on écrit les prompts. */
export function LiveFeed({ runs = [], onDismiss, onFocus, onHistory }) {
  // Plusieurs conversations en même temps : un onglet par conversation, la plus récente en cours d'abord.
  const [pick, setPick] = useState(null);
  const run = runs.find((r) => r.id === pick) ?? runs[0] ?? null;
  const [open, setOpen] = usePersist("crewmap-ui:feed-open", true);
  const running = run?.status === "running";
  useTick(running);
  const feedRef = useRef(null);
  useEffect(() => { feedRef.current?.scrollTo({ top: 1e9, behavior: "smooth" }); }, [run?.events.length]);
  useEffect(() => { if (running) setOpen(true); }, [run?.id, running]);

  const events = useMemo(() => (run?.events ?? []).filter((e) => e.kind !== "tool").slice(-40), [run]);
  const tools = run?.events.filter((e) => e.kind === "tool").length ?? 0;
  const last = run?.events.at(-1);

  if (!run) {
    return (
      <div className="cm-float cm-watchhint">
        <span className="dot" />
        <span><b>{tr("$ en attente")}</b>{tr(" · écris ton prompt dans l'éditeur ou le terminal (Claude Code) : le flux s'affiche ici en direct.")}</span>
      </div>
    );
  }
  return (
    <div className="cm-run">
      {open ? (
        <div className={`cm-float cm-runfeed ${run.status}`}>
          <header>
            <span className={`dot ${run.status}`} />
            <b>{running ? tr("workflow en cours") : tr("workflow terminé")}<small className="cm-src" title={run.title ?? ""}>{tr(run.origin)}</small></b>
            <span className="t">{elapsed(run.startedAt, run.endedAt)} · {run.nodes.length} agent{run.nodes.length > 1 ? "s" : ""} · {tools}{tr(" outil")}{tools > 1 ? "s" : ""}</span>
            <span className="grow" />
            <button className="cm-btn ghost sm" onClick={onHistory} title={tr("Voir la session dans l'historique")}>{tr("Historique")}</button>
            {!running && <button className="cm-btn ghost sm" onClick={() => onDismiss(run.id)} title={tr("Retire le flux de la carte (un clic n’importe où sur la carte fait pareil). Il reste dans Historique.")}>{tr("Effacer")}</button>}
            <button className="cm-x" onClick={() => setOpen(false)} title={tr("Réduire")}>–</button>
          </header>
          {runs.length > 1 && (
            <nav className="cm-runtabs">
              {runs.map((r, i) => (
                <button key={r.id} className={`${r.id === run.id ? "on" : ""} ${r.status}`} onClick={() => setPick(r.id)} title={r.prompt}>
                  <span className={`dot ${r.status}`} />{i + 1} · {r.project || "racine"}
                </button>
              ))}
            </nav>
          )}
          <ol ref={feedRef}>
            {events.map((e, i) => (
              <li key={i} className={e.kind} onClick={() => e.agent && onFocus(e.agent, run.project ?? "")}>
                {e.kind === "prompt" && <><span className="ic">❯</span><span><b>{who(e.agent)}</b>{tr(" reçoit le prompt ")}<q>{e.text}</q></span></>}
                {e.kind === "delegate" && <><span className="ic">↳</span><span><b>{who(e.from)}</b>{tr(" délègue à ")}<b className="g">{e.agent}</b>{e.text && <q>{e.text}</q>}</span></>}
                {e.kind === "resume" && <><span className="ic">↺</span><span><b>{who(e.from)}</b>{tr(" reprend ")}<b className="g">{e.agent}</b>{tr(" là où il s'était arrêté")}{e.text && <q>{e.text}</q>}</span></>}
                {e.kind === "done" && <><span className="ic">✓</span><span><b>{e.agent}</b>{tr(" a fini")}{e.from ? <>{tr(", retour à ")}<b>{who(e.from)}</b></> : ""}</span></>}
                {e.kind === "fail" && <><span className="ic">✕</span><span><b>{e.agent}</b>{tr(" en échec")}</span></>}
                {e.kind === "end" && <><span className="ic">■</span><span>{tr("terminé")}</span></>}
              </li>
            ))}
            {running && last?.kind === "tool" && <li className="tool"><span className="ic">⋯</span><span><b>{who(last.agent)}</b> · {last.text}</span></li>}
          </ol>
          {run.result && !running && <div className="cm-runresult"><span className="k">{tr("réponse")}</span>{run.result}</div>}
        </div>
      ) : (
        <button className={`cm-float cm-runmini ${run.status}`} onClick={() => setOpen(true)}><span className={`dot ${run.status}`} />{runs.length > 1 ? tr`${runs.filter((r) => r.status === "running").length} en cours` : running ? tr("en cours") : tr("terminé")}{tr(" · voir le flux")}</button>
      )}
    </div>
  );
}
