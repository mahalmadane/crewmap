// Historique : le schéma qu'a suivi un échange (qui a délégué à qui, dans quel ordre)
// et les messages qui ont circulé sur ce schéma.
import { useMemo } from "react";
import { ReactFlow, Handle, Position, MarkerType } from "@xyflow/react";
import { Robot } from "./icons.jsx";
import { when } from "./common.jsx";
import { tr } from "./i18n.js";

const COL = 190, ROW = 112;

/** Délégations de l'échange, à tous les niveaux, avec l'appelant de chacune. */
function delegations(turn) {
  const out = [];
  const walk = (steps, parent) => steps?.forEach((s) => {
    if (s.kind !== "agent") return;
    out.push({ s, parent });
    walk(s.steps, s.id);
  });
  walk(turn.steps, "session");
  return out
    .map((d, i) => ({ ...d, i }))
    .sort((a, b) => (Date.parse(a.s.start ?? "") || 0) - (Date.parse(b.s.start ?? "") || 0) || a.i - b.i)
    .map((d, i) => ({ ...d, order: i + 1 }));
}

const Box = ({ data }) => (
  <div className={`cm-node agent ${data.main ? "main" : ""} ${data.sel ? "sel" : ""} ${data.dim ? "dim" : ""}`}>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <div className="cm-card">{data.you ? <span className="cm-tf-you">{tr("Toi")}</span> : <Robot size={42} state={data.state} />}</div>
    <div className="cm-label" title={data.label}>{data.label}</div>
    {data.sub && <div className="cm-sub">{data.sub}</div>}
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </div>
);
const nodeTypes = { box: Box };

export function TurnMessages({ turn, hops, focus, onFocus }) {
  const name = (id) => (id === "session" ? tr("session principale") : id === "you" ? tr("toi") : hops.find((h) => h.s.id === id)?.s.agentType ?? id);
  const msgs = [];
  if (turn.prompt) msgs.push({ key: "p", hop: "main", from: "you", to: "session", at: turn.start, text: turn.prompt, kind: "prompt" });
  for (const h of hops) {
    msgs.push({ key: `t${h.s.id}`, hop: h.s.id, from: h.parent, to: h.s.id, at: h.s.start, order: h.order,
      text: h.s.task || h.s.summary || tr("(consigne non enregistrée)"), kind: h.s.resumed ? "resume" : "task" });
    if (h.s.reply || h.s.status === "error" || h.s.status === "stopped")
      msgs.push({ key: `r${h.s.id}`, hop: h.s.id, from: h.s.id, to: h.parent, at: h.s.end ?? h.s.start, order: h.order,
        text: h.s.reply ?? (h.s.status === "error" ? tr("Échec : aucune réponse.") : tr("Interrompu : aucune réponse enregistrée.")), kind: h.s.status === "error" ? "error" : "reply" });
  }
  msgs.sort((a, b) => (Date.parse(a.at ?? "") || 0) - (Date.parse(b.at ?? "") || 0));
  if (turn.reply || turn.answer) msgs.push({ key: "a", hop: "main", from: "session", to: "you", at: turn.end, text: turn.reply ?? turn.answer, kind: "answer" });
  const shown = focus ? msgs.filter((m) => m.hop === focus) : msgs;
  const label = { prompt: "prompt", task: tr("consigne"), resume: tr("reprise"), reply: tr("réponse"), error: tr("échec"), answer: tr("réponse finale") };

  return (
    <div className="cm-msgs">
      {focus && (
        <div className="cm-msgs-filter">
          {tr("Messages entre ")}<b>{focus === "main" ? tr("toi") : name(hops.find((h) => h.s.id === focus)?.parent)}</b>{tr(" et ")}<b>{focus === "main" ? tr("la session principale") : name(focus)}</b>
          <button className="cm-link" onClick={() => onFocus(null)}>{tr("Tout voir")}</button>
        </div>
      )}
      {shown.map((m) => (
        <div key={m.key} className={`cm-msg ${m.kind} ${m.from === "you" || m.to === "you" ? "edge" : ""}`}>
          <div className="cm-msg-head">
            {m.order && <span className="cm-msg-n">{m.order}</span>}
            <b>{name(m.from)}</b> → <b>{name(m.to)}</b>
            <span className="cm-muted"> · {label[m.kind]}{m.at ? ` · ${when(m.at)}` : ""}</span>
          </div>
          <div className="cm-msg-text">{m.text}</div>
        </div>
      ))}
      {!shown.length && <div className="cm-muted">{tr("Aucun message enregistré.")}</div>}
    </div>
  );
}

/** Schéma d'un échange : toi → session principale → sous-agents, numérotés dans l'ordre des délégations. */
export function TurnFlow({ turn, focus, onFocus }) {
  const hops = useMemo(() => delegations(turn), [turn]);
  const { nodes, edges, height } = useMemo(() => {
    const nodes = [], edges = [];
    const st = (s) => (s.status === "error" ? "invalid" : s.status === "running" ? "run" : "done");
    const own = turn.steps.filter((x) => x.kind !== "agent").length;
    const mainOn = !focus || focus === "main";
    nodes.push({ id: "you", type: "box", position: { x: 0, y: 0 }, data: { you: true, label: tr("toi"), sel: focus === "main", dim: !mainOn } });
    nodes.push({ id: "session", type: "box", position: { x: COL, y: 0 },
      data: { main: true, label: tr("session principale"), sub: own ? tr`${own} outil${own > 1 ? "s" : ""}` : "", state: "done", sel: focus === "main", dim: !mainOn && !hops.some((h) => h.parent === "session" && h.s.id === focus) } });
    edges.push({ id: "e-you", source: "you", target: "session", type: "default", label: "prompt", data: { hop: "main" },
      style: { stroke: "var(--ink-2)", strokeWidth: focus === "main" ? 2.5 : 1.5, opacity: mainOn ? 1 : 0.25, cursor: "pointer" },
      labelStyle: { font: "600 10px var(--mono)", fill: "var(--ink-2)" }, labelBgStyle: { fill: "var(--bg)" },
      markerEnd: { type: MarkerType.ArrowClosed, color: "var(--ink-2)" } });
    // Rangées dans l'ordre de l'arbre : chaque agent sous son appelant, un appel = une case.
    let row = 0;
    const depthOf = new Map([["session", 1]]);
    const place = (parent) => {
      for (const h of hops.filter((x) => x.parent === parent)) {
        const d = (depthOf.get(parent) ?? 1) + 1;
        depthOf.set(h.s.id, d);
        const on = !focus || focus === h.s.id;
        nodes.push({ id: h.s.id, type: "box", position: { x: d * COL, y: row++ * ROW },
          data: { label: h.s.agentType, sub: [h.s.resumed ? tr("reprise") : null, h.s.status === "stopped" ? tr("interrompu") : null].filter(Boolean).join(" · "),
            state: st(h.s), sel: focus === h.s.id, dim: !on } });
        const color = h.s.status === "error" ? "var(--red)" : "var(--ink-2)";
        edges.push({ id: `e-${h.s.id}`, source: parent, target: h.s.id, type: "default", label: String(h.order),
          data: { hop: h.s.id },
          style: { stroke: color, strokeWidth: focus === h.s.id ? 2.5 : 1.5, strokeDasharray: h.s.status === "stopped" || h.s.resumed ? "5 4" : undefined, opacity: on ? 1 : 0.25, cursor: "pointer" },
          labelStyle: { font: "700 11px var(--mono)", fill: "var(--on-accent)" },
          labelBgStyle: { fill: color }, labelBgPadding: [5, 2], labelBgBorderRadius: 0,
          markerEnd: { type: MarkerType.ArrowClosed, color } });
        place(h.s.id);
      }
    };
    place("session");
    return { nodes, edges, height: Math.max(1, row) * ROW + 40 };
  }, [hops, focus]);

  return (
    <div className="cm-tf" style={{ height: Math.max(240, Math.min(height + 60, 560)) }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} zoomOnScroll={false} preventScrolling={false}
        zoomOnDoubleClick={false} proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => { const id = n.id === "you" || n.id === "session" ? "main" : n.id; onFocus(id === focus ? null : id); }}
        onEdgeClick={(_, e) => onFocus(e.data?.hop && e.data.hop !== focus ? e.data.hop : null)}
        onPaneClick={() => focus && onFocus(null)} />
    </div>
  );
}

export { delegations };
