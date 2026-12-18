import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { ReactFlow, Background, BackgroundVariant, Controls, Handle, Position, MarkerType, applyNodeChanges, useUpdateNodeInternals } from "@xyflow/react";
import dagre from "@dagrejs/dagre";
import { Robot, Book, Plug } from "./icons.jsx";
import { Issues, CascadeNote } from "./common.jsx";
import { api, removalEffect } from "./api.js";
import { useToast, useConfirm, useHotkeys, Modal, Field, ToolPicker, TeamPicker, NamePicker, MODELS } from "./ui.jsx";
import { SkillEditor, NewSkillModal, McpPanel, McpModal } from "./Resources.jsx";
import { NAME_RE, toolsOf, HARNESS_LABEL, otherHarness, foreign } from "./shared.js";
import { LiveFeed, PromptNode, runOverlay, RUN_GREEN } from "./RunView.jsx";
import FlowEdge from "./FlowEdge.jsx";
import { usePersist, draft } from "./persist.js";
import { tr, trServer } from "./i18n.js";
import { HarnessPicker } from "./Harness.jsx";

// ---------- Couleurs des liens et du quadrillage, par thème ----------
const PALETTES = {
  // Monochrome : déclaré = blanc plein, certain = gris clair, mcp = gris, déduit = pointillé sombre.
  light: { certain: "#6b6b6b", declared: "#0a0a0a", deduced: "#8a8a8a", mcp: "#8f8f8f", labelBg: "#f4f4f4", minor: "rgba(10,10,10,.07)", major: "rgba(10,10,10,.14)", sel: "#0a0a0a" },
  dark:  { certain: "#b0b0b0", declared: "#f0f0f0", deduced: "#9a9a9a", mcp: "#7a7a7a", labelBg: "#0a0a0a", minor: "rgba(240,240,240,.05)", major: "rgba(240,240,240,.1)", sel: "#ffffff" },
};
function edgeStyle(type, p) {
  return {
    // Le type se lit à la forme, pas seulement au gris : plein gris (certain), plein blanc épais (déclaré), longs tirets (déduit).
    skill:   { color: p.certain, width: 2.5, dash: null, label: "skill" },
    spawn:   { color: p.certain, width: 2.5, dash: null, label: "Agent()" },
    mcp:     { color: p.mcp, width: 2.5, dash: null, label: "mcp" },
    calls:   { color: p.declared, width: 3, dash: null, label: "calls →" },
    next:    { color: p.declared, width: 3, dash: null, label: "next »" },
    main:    { color: p.deduced, width: 1.4, dash: "1 6", label: "" },
  }[type] ?? { color: p.deduced, width: 2, dash: "10 6", label: "" };
}
const SOURCE_LABEL = { certain: "certain", declared: tr("déclaré"), deduced: tr("déduit") };
// Agent principal : la session Claude Code elle-même. Même identifiant que la racine des flux en direct
// lancés sans --agent, pour que ses délégations partent de ce nœud.
const MAIN = "session";
const NODE_W = 92, NODE_H = 150;

// ---------- Nœuds ----------
// Un clic sur un bouton du nœud ne doit ni le sélectionner, ni ouvrir son éditeur, ni le déplacer.
const stop = (e) => e.stopPropagation();
/** Bouton « + » : c'est aussi une poignée. Tiré, il crée un lien vers l'agent où on le lâche ; cliqué, il ouvre la liste. */
function PlusHandle({ data }) {
  const down = useRef(null);
  return (
    <Handle id="plus" type="source" position={Position.Right} isConnectable
      className={`cm-plus-btn right ${data.hasOut ? "quiet" : ""}`} role="button" tabIndex={0}
      title={tr("Tirer jusqu'à un agent pour le relier, ou cliquer pour choisir dans la liste")} aria-label={tr`Relier ${data.label} à un autre agent`}
      onPointerDownCapture={(e) => { down.current = { x: e.clientX, y: e.clientY }; }}
      onClick={(e) => {
        stop(e);
        const d = down.current;
        if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return; // c'était un glisser
        data.onPlus(e.currentTarget);
      }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); data.onPlus(e.currentTarget); } }}>
      <span aria-hidden="true">+</span>
    </Handle>
  );
}
/** Lien écrit que crewmap peut retirer : agent Claude Code du projet, ou calls / next d'un agent Markdown d'un autre outil. */
const edgeWritable = (src, e) => !!src?.editable || (!!src?.linkable && (e.type === "calls" || e.type === "next"));

function Card({ data, children, kindClass }) {
  return (
    <div className={`cm-node ${kindClass} ${data.main ? "main" : ""} ${data.invalid ? "invalid" : ""} ${data.dim ? "dim" : ""} ${data.selected ? "sel" : ""} ${data.fresh ? "fresh" : ""} ${data.run ?? ""} ${data.down ? "down" : ""} ${data.hint ? "hint" : ""}`}>
      <Handle type="target" position={Position.Left} isConnectable={!!data.acceptsLinks} />
      <div className="cm-card">
        {children}
        {data.teams?.length > 0 && (
          <div className="cm-bands">{data.teams.map((t) => <span key={t.name} style={{ background: t.color }} title={tr`équipe ${t.name}`} />)}</div>
        )}
        {data.global && <span className="cm-scope" title={tr("agent global (~/.claude), lecture seule")}>G</span>}
        {data.down ? <span className="cm-badge err" title={data.down}>!</span>
          : data.issueCount > 0 && <span className={`cm-badge ${data.invalid ? "err" : "warn"}`}>{data.issueCount}</span>}
        {(data.run === "running" || data.run === "work") && <span className="cm-runtag">{tr("en cours")}</span>}
        {data.run === "wait" && <span className="cm-runtag wait">{tr("délègue")}</span>}
        {data.run === "done" && <span className="cm-check" title={tr("terminé")}>✓</span>}
      </div>
      <div className="cm-label" title={data.label}>{data.label}</div>
      {data.sub && <div className="cm-sub">{data.sub}{data.harness && <span className="cm-htag" title={tr`fichier ${HARNESS_LABEL[data.harness]} : ${HARNESS_LABEL[data.cur]} ne le lit pas`}>{HARNESS_LABEL[data.harness]}</span>}</div>}
      {data.main && data.reach > 0 && (
        <div className="cm-reach" title={tr("Survole la session principale pour voir ses liens")}>{tr("peut appeler ")}{data.reach} agent{data.reach > 1 ? "s" : ""}</div>
      )}
      {data.res?.length > 0 && (
        <div className="cm-resbadges">
          {data.res.map((r) => (
            <button key={r.id} type="button" className={`nodrag ${r.kind} ${r.missing ? "missing" : ""}`}
              title={r.missing ? tr`${r.kind === "skill" ? "Skill" : tr("Serveur MCP")} « ${r.label} » introuvable : clic pour le créer` : tr`Ouvrir ${r.kind === "skill" ? tr("la skill") : tr("le serveur MCP")} « ${r.label} »`}
              onPointerDown={stop} onMouseDown={stop} onClick={(e) => { stop(e); data.onRes?.(r, data.label); }}>
              <i aria-hidden="true">{r.kind === "skill" ? "◆" : "⏚"}</i>{r.label}
            </button>
          ))}
        </div>
      )}
      {data.tools?.length > 0 && (
        <div className="cm-tools" title={tr`outils : ${data.tools.join(", ")}`}>
          {data.tools.slice(0, 3).map((t) => <span key={t}>{t}</span>)}
          {data.tools.length > 3 && <span className="more">+{data.tools.length - 3}</span>}
        </div>
      )}
      {/* Sortie façon n8n : un point sur le bord droit, qu'on peut tirer vers un autre nœud. */}
      <Handle type="source" position={Position.Right} isConnectable={!!data.canLink}
        className={data.canLink ? "cm-out" : ""} title={data.canLink ? tr("Glisser vers un agent pour créer un lien") : undefined} />
      {/* Un seul bouton « + », à droite : on le tire jusqu'à l'agent voulu, ou on clique pour choisir dans une liste.
          Skills, serveurs MCP et outils se règlent dans la fenêtre de l'agent. */}
      {kindClass === "agent" && data.canLink && data.onPlus && <PlusHandle data={data} />}
    </div>
  );
}
const AgentNode = ({ data }) => (
  <Card data={data} kindClass="agent">
    <Robot size={46} state={data.invalid ? "invalid" : data.run === "running" || data.run === "work" || data.run === "wait" ? "run" : data.run === "done" ? "done" : data.run === "failed" ? "invalid" : "idle"} />
  </Card>
);
const SkillNode = ({ data }) => <Card data={data} kindClass="skill"><Book size={40} /></Card>;
const McpNode = ({ data }) => <Card data={data} kindClass="mcp"><Plug size={36} /></Card>;
const MissingNode = ({ data }) => <Card data={data} kindClass="missing"><span className="cm-q">?</span></Card>;
const nodeTypes = { agent: AgentNode, skill: SkillNode, mcp: McpNode, missing: MissingNode, prompt: PromptNode, project: ProjectFrame };
const edgeTypes = { flow: FlowEdge };

// Après un remplacement des nœuds, React Flow peut perdre la position des poignées : sans elles, les liens
// ne sont pas dessinés. On lui demande de les remesurer.
function Remeasure({ ids, sig }) {
  const update = useUpdateNodeInternals();
  useEffect(() => {
    const t1 = requestAnimationFrame(() => update(ids));
    const t2 = setTimeout(() => update(ids), 250);
    return () => { cancelAnimationFrame(t1); clearTimeout(t2); };
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

// ---------- Mise en page automatique (gauche → droite, comme un workflow) ----------
// Seuls les agents sont sur la carte : skills et serveurs MCP sont des fichiers uniques, affichés en pastilles
// dans la carte de chaque agent qui les utilise et branchés depuis son bouton « + ».
const RES_KINDS = new Set(["skill", "mcp"]);
function layoutOne(nodes, edges) {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 60, ranksep: 160, marginx: 40, marginy: 90 });
  g.setDefaultEdgeLabel(() => ({}));
  nodes.forEach((n) => g.setNode(n.id, { width: NODE_W, height: NODE_H }));
  edges.forEach((e) => g.setEdge(e.source, e.target));
  dagre.layout(g);
  return nodes.map((n) => {
    const p = g.node(n.id);
    return { ...n, position: { x: Math.round(p.x - NODE_W / 2), y: Math.round(p.y - NODE_H / 2) } };
  });
}

// Plusieurs projets : chacun est rangé à part, puis la racine à gauche et les sous-projets en colonne à
// droite (un coordinateur à la racine délègue souvent aux équipes des sous-dossiers).
const PROJECT_GAP = 140;
function layout(nodes, edges, projectOf) {
  const keys = [...new Set(nodes.map((n) => projectOf(n.id)))];
  if (keys.length < 2) return layoutOne(nodes, edges);
  const blocks = keys.map((k) => {
    const ns = nodes.filter((n) => projectOf(n.id) === k);
    const ids = new Set(ns.map((n) => n.id));
    const laid = layoutOne(ns, edges.filter((e) => ids.has(e.source) && ids.has(e.target)));
    const xs = laid.map((n) => n.position.x), ys = laid.map((n) => n.position.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs) + NODE_W, h: Math.max(...ys) - Math.min(...ys) + NODE_H };
    return { key: k, laid, box };
  });
  const root = blocks.find((b) => b.key === "");
  const subs = blocks.filter((b) => b.key !== "");
  const colH = subs.reduce((h, b) => h + b.box.h, 0) + PROJECT_GAP * (subs.length - 1);
  const out = [];
  const place = (b, x, y) => out.push(...b.laid.map((n) => ({ ...n, position: { x: n.position.x - b.box.x + x, y: n.position.y - b.box.y + y } })));
  let x = 0;
  if (root) { place(root, 0, Math.max(0, (colH - root.box.h) / 2)); x = root.box.w + PROJECT_GAP * 1.6; }
  let y = 0;
  for (const b of subs) { place(b, x, y); y += b.box.h + PROJECT_GAP; }
  return out;
}

const FRAME_PAD = 34, FRAME_HEAD = 40, FRAME_GAP = 24;
const inFrame = (n) => !n.id.startsWith("run:") && !n.data?.main;
/** Boîte de chaque projet (marges et bandeau compris), d'après la position actuelle de ses nœuds. */
function frameBoxes(nodes, projectOf) {
  const by = new Map();
  for (const n of nodes) {
    if (!inFrame(n)) continue;
    const k = projectOf(n.id);
    const w = n.measured?.width ?? NODE_W, h = n.measured?.height ?? NODE_H;
    const b = by.get(k);
    if (!b) by.set(k, { x0: n.position.x, y0: n.position.y, x1: n.position.x + w, y1: n.position.y + h, count: 1, agents: n.type === "agent" ? 1 : 0 });
    else Object.assign(b, { x0: Math.min(b.x0, n.position.x), y0: Math.min(b.y0, n.position.y), x1: Math.max(b.x1, n.position.x + w),
      y1: Math.max(b.y1, n.position.y + h), count: b.count + 1, agents: b.agents + (n.type === "agent" ? 1 : 0) });
  }
  for (const b of by.values()) Object.assign(b, { x: b.x0 - FRAME_PAD, y: b.y0 - FRAME_PAD - FRAME_HEAD, w: b.x1 - b.x0 + FRAME_PAD * 2, h: b.y1 - b.y0 + FRAME_PAD * 2 + FRAME_HEAD });
  return by;
}
/** Surface où des cadres se chevauchent (avec un petit écart minimal), pour les projets donnés. */
function overlapOf(boxes, keys) {
  let area = 0;
  const list = [...boxes];
  for (const [k, a] of list) {
    if (!keys.has(k)) continue;
    for (const [k2, b] of list) {
      if (k2 === k || (keys.has(k2) && k2 < k)) continue;
      const w = Math.min(a.x + a.w, b.x + b.w) + FRAME_GAP - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.h, b.y + b.h) + FRAME_GAP - Math.max(a.y, b.y);
      if (w > 0 && h > 0) area += w * h;
    }
  }
  return area;
}

/** Écarte les cadres qui se chevauchent (positions mémorisées d'avant la règle, nœud ajouté…) : chaque projet,
 *  dans l'ordre, descend sous ceux déjà placés tant qu'il en touche un. */
function separateFrames(nodes, projectOf) {
  const boxes = frameBoxes(nodes, projectOf);
  if (boxes.size < 2) return nodes;
  const shift = new Map();
  const placed = [];
  for (const [k, b0] of boxes) {
    const b = { ...b0 };
    for (let guard = 0; guard < 50; guard++) {
      const hit = placed.find((o) => b.x < o.x + o.w + FRAME_GAP && o.x < b.x + b.w + FRAME_GAP && b.y < o.y + o.h + FRAME_GAP && o.y < b.y + b.h + FRAME_GAP);
      if (!hit) break;
      b.y = hit.y + hit.h + FRAME_GAP;
    }
    if (b.y !== b0.y) shift.set(k, b.y - b0.y);
    placed.push(b);
  }
  if (!shift.size) return nodes;
  return nodes.map((n) => (inFrame(n) && shift.has(projectOf(n.id)) ? { ...n, position: { x: n.position.x, y: n.position.y + shift.get(projectOf(n.id)) } } : n));
}

/** Un agent qu'on glisse dans le cadre d'un autre projet : clé de ce projet (son cadre sans lui), sinon null. */
function dropTargetOf(nodes, projectOf, id) {
  const n = nodes.find((x) => x.id === id);
  if (!n || n.type !== "agent" || !inFrame(n)) return null;
  const cx = n.position.x + (n.measured?.width ?? NODE_W) / 2, cy = n.position.y + (n.measured?.height ?? NODE_H) / 2;
  const own = projectOf(id);
  for (const [k, b] of frameBoxes(nodes.filter((x) => x.id !== id), projectOf)) {
    if (k !== own && cx > b.x && cx < b.x + b.w && cy > b.y && cy < b.y + b.h) return k;
  }
  return null;
}

/** Cadres des projets, calculés à chaque rendu d'après la position actuelle des nœuds (ils suivent un déplacement). */
function projectFrames(nodes, projectOf, projects, onColor, selectedKey, dropKey = null) {
  if ((projects?.length ?? 0) < 2) return [];
  const boxes = frameBoxes(nodes, projectOf);
  const out = [];
  for (const p of projects) {
    const b = boxes.get(p.key);
    if (!b) continue;
    const agents = b.agents;
    out.push({ id: `proj:${p.key || "."}`, type: "project", position: { x: b.x, y: b.y },
      // Tout le cadre est une prise, comme dans n8n.
      draggable: true, selectable: false, focusable: false, connectable: false, zIndex: -2,
      // Taille connue d'avance : sans `measured`, React Flow cache le nœud jusqu'à l'avoir mesuré.
      width: b.w, height: b.h, measured: { width: b.w, height: b.h },
      data: { key: p.key, label: p.key ? p.label : tr`${p.label} (racine)`, agents, color: p.color ?? null, chosen: !!p.chosen, onColor,
        selected: selectedKey === p.key, drop: dropKey === p.key } });
  }
  return out;
}

/**
 * Couleur libre : le sélecteur du navigateur envoie une valeur à chaque mouvement. On n'écrit qu'une fois,
 * quand on s'arrête (½ s) ou qu'on ferme le sélecteur, pas une écriture et une sauvegarde par mouvement.
 */
function ColorInput({ value, onPick, ...rest }) {
  const [v, setV] = useState(value ?? "#888888");
  const timer = useRef(null), pending = useRef(null);
  useEffect(() => { if (!pending.current) setV(value ?? "#888888"); }, [value]);
  const flush = () => {
    clearTimeout(timer.current);
    if (pending.current) { const x = pending.current; pending.current = null; onPick(x); }
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return <input type="color" value={v} {...rest} onBlur={flush}
    onChange={(e) => { setV(e.target.value); pending.current = e.target.value; clearTimeout(timer.current); timer.current = setTimeout(flush, 500); }} />;
}

const FRAME_COLORS = ["#6a9bcc", "#9b87c4", "#5a9e94", "#c46686", "#d4a27f", "#7f8fa6", "#a68a64", "#b0aea5"];

/** Cadre d'un projet : nom du dossier, nombre d'agents, et sa couleur (choisie au clic sur la pastille). */
function ProjectFrame({ data }) {
  const [open, setOpen] = useState(false);
  const c = data.color;
  const pick = (color) => { setOpen(false); data.onColor?.(data.key, color); };
  const stop = (e) => e.stopPropagation();
  return (
    <div className={`cm-projframe ${data.selected ? "selected" : ""} ${data.drop ? "drop" : ""}`} style={c ? { "--pc": c, borderColor: c, background: `color-mix(in srgb, ${c} 7%, transparent)` } : undefined}>
      {/* Tout le cadre est une prise : un clic dans sa zone vide sélectionne le projet, on le glisse pour le déplacer. */}
      <div className="cm-projhead" />
      <span className="cm-projlabel cm-projgrip">
        {data.onColor ? (
          <button className="cm-projswatch nodrag" onPointerDown={stop} style={{ background: c ?? "transparent" }} onClick={(e) => { stop(e); setOpen((o) => !o); }}
            title={tr("Couleur du cadre")} aria-label={tr`Couleur du cadre ${data.label}`} aria-expanded={open} />
        ) : <i className="cm-projswatch" style={{ background: c ?? "transparent" }} />}
        <b style={c ? { color: c } : undefined}>{data.label}</b><small>{data.agents} agent{data.agents > 1 ? "s" : ""}</small>
        {data.drop && <small className="cm-projdrop">{tr("lâcher ici pour déplacer l'agent dans ce projet")}</small>}
        {open && (
          <span className="cm-projcolors nodrag nopan" onPointerDown={stop} role="dialog" aria-label={tr("Choisir la couleur du cadre")}>
            {FRAME_COLORS.map((x) => (
              <button key={x} className={x === c ? "on" : ""} style={{ background: x }} onClick={() => pick(x)} title={x} aria-label={x} />
            ))}
            <label className="custom" title={tr("Autre couleur")}>
              <ColorInput value={c} onPick={pick} />+
            </label>
            <button className="none" onClick={() => pick("none")} title={tr("Sans couleur (gris)")}>{tr("gris")}</button>
            {data.chosen && <button className="none" onClick={() => pick(null)} title={tr("Couleur proposée par crewmap")}>{tr("défaut")}</button>}
          </span>
        )}
      </span>
    </div>
  );
}

// Positions choisies à la main, gardées par projet dans le navigateur.
const loadPos = (root) => { try { return JSON.parse(localStorage.getItem(`crewmap-pos:${root}`)) ?? {}; } catch { return {}; } };
const savePos = (root, nodes) => localStorage.setItem(`crewmap-pos:${root}`, JSON.stringify(Object.fromEntries(nodes.map((n) => [n.id, n.position]))));
// Liens tirés à la main : décalage du point de passage par rapport au milieu du lien.
const loadBends = (root) => { try { return JSON.parse(localStorage.getItem(`crewmap-bends:${root}`)) ?? {}; } catch { return {}; } };
const saveBends = (root, b) => localStorage.setItem(`crewmap-bends:${root}`, JSON.stringify(b));

/** Anti-collision : voie de chaque lien entre deux mêmes nœuds, et points d'attache étalés le long du bord. */
function spreadEdges(edges, nodes) {
  const y = new Map(nodes.map((n) => [n.id, n.position?.y ?? 0]));
  const lane = new Map(), sOff = new Map(), tOff = new Map();
  const pairs = new Map();
  for (const e of edges) {
    const k = [e.source, e.target].sort().join("\u0000");
    pairs.set(k, [...(pairs.get(k) ?? []), e]);
  }
  for (const list of pairs.values()) {
    list.sort((a, b) => a.id.localeCompare(b.id));
    list.forEach((e, i) => {
      const l = i - (list.length - 1) / 2;
      lane.set(e.id, e.source < e.target ? l : -l); // même sens visuel quelle que soit la direction
    });
  }
  const spread = (key, other, into) => {
    const by = new Map();
    for (const e of edges) by.set(e[key], [...(by.get(e[key]) ?? []), e]);
    for (const list of by.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => (y.get(a[other]) ?? 0) - (y.get(b[other]) ?? 0) || (lane.get(a.id) ?? 0) - (lane.get(b.id) ?? 0));
      const gap = Math.min(14, 44 / (list.length - 1));
      list.forEach((e, i) => into.set(e.id, (i - (list.length - 1) / 2) * gap));
    }
  };
  spread("source", "target", sOff);
  spread("target", "source", tOff);
  return { lane, sOff, tOff };
}

export default function MapView({ graph, theme, readOnly, health, live, onHistory }) {
  const toast = useToast();
  const confirm = useConfirm();
  // Gardés dans le navigateur, par projet : on retrouve la carte telle qu'on l'a laissée.
  const ui = graph?.root ? `crewmap-ui:${graph.root}:` : "";
  const [selected, setSelected] = usePersist(ui && ui + "selected", null); // { kind: "node"|"edge", id, edit? }
  const [team, setTeam] = usePersist(ui && ui + "team", null);
  const [viewport, setViewport] = usePersist(ui && ui + "viewport", null);
  // Liens déduits cachés par défaut ; le choix de l'utilisateur est retenu dans le navigateur.
  const [showDeduced, setShowDeducedState] = useState(() => localStorage.getItem("crewmap-show-deduced") === "1");
  const setShowDeduced = (on) => { localStorage.setItem("crewmap-show-deduced", on ? "1" : "0"); setShowDeducedState(on); };
  const [mainWanted, setShowMain] = usePersist("crewmap-ui:show-main", true);
  // Outil utilisé dans ce dossier (sélecteur de l'en-tête). La session principale est celle de Claude Code.
  const cur = graph?.harness?.current ?? "claude";
  const showMain = mainWanted && cur === "claude";
  const [hoverId, setHoverId] = useState(null);   // nœud survolé : ses liens ressortent
  const [plus, setPlusState] = useState(null);    // menu du bouton « + » d'un agent : { id, x, y }
  const [pointed, setPointed] = useState(null);   // agent survolé dans ce menu : montré sur la carte
  const [dragFrom, setDragFrom] = useState(null); // agent dont on tire le « + »
  const plusEl = useRef(null);
  const setPlus = (v) => { setPlusState(v); if (!v) setPointed(null); };
  const anchorOf = (el) => {
    const box = el?.closest(".cm-canvas")?.getBoundingClientRect(), r = el?.getBoundingClientRect();
    return box && r ? { x: r.left - box.left + r.width / 2, y: r.bottom - box.top + 6 } : null;
  };
  const openPlus = (id, el) => {
    const a = anchorOf(el);
    if (!a) return;
    plusEl.current = el;
    setPointed(null);
    setPlusState((p) => (p?.id === id ? null : { id, ...a }));
  };
  // Montrer l'agent pointé dans le menu : mis en évidence, avec l'aperçu du lien ; s'il est hors de l'écran,
  // la vue se déplace pour montrer les deux agents.
  const pointAt = (id) => {
    setPointed(id);
    if (!id || !rf || !plus) return;
    const box = document.querySelector(".cm-canvas")?.getBoundingClientRect();
    const n = rf.getNode(id);
    if (!box || !n) return;
    const tl = rf.flowToScreenPosition(n.position);
    const br = rf.flowToScreenPosition({ x: n.position.x + NODE_W, y: n.position.y + NODE_H });
    const visible = tl.x >= box.left && tl.y >= box.top && br.x <= box.right && br.y <= box.bottom;
    if (!visible) rf.fitView({ nodes: [{ id: plus.id }, { id }], padding: 0.35, maxZoom: Math.max(rf.getZoom(), 0.6), duration: 350 });
  };
  // La vue a bougé (pour montrer l'agent pointé) : le menu suit son bouton.
  const followPlus = () => setPlusState((p) => {
    if (!p) return p;
    const a = anchorOf(plusEl.current);
    return a ? { ...p, ...a } : p;
  });
  // Pastille d'une skill ou d'un serveur MCP : ouvre son fichier, ou propose de le créer s'il manque.
  const openRes = (r, agentId) => {
    setPlus(null);
    if (!r.missing) return setSelected({ kind: "node", id: r.id, edit: true });
    if (readOnly) return;
    setModal(r.kind === "skill" ? { type: "skill", name: r.id, agents: [agentId] } : { type: "mcp", name: r.label });
  };
  const [modal, setModal] = useState(null);       // { type: "agent", name? } | { type: "link", from, to }
  const [rf, setRf] = useState(null);
  const pal = PALETTES[theme] ?? PALETTES.dark;

  const teamColor = useMemo(() => new Map((graph?.teams ?? []).map((t) => [t.name, t.color])), [graph]);
  const nodeById = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const canEdit = useCallback((n) => !readOnly && n?.kind === "agent" && !!n.editable, [readOnly]);

  // Nœuds apparus depuis l'ouverture : petite animation d'entrée.
  const known = useRef(null);
  const fresh = useMemo(() => {
    if (!graph) return new Set();
    const ids = graph.nodes.map((n) => n.id);
    const out = known.current ? new Set(ids.filter((id) => !known.current.has(id))) : new Set();
    known.current = new Set(ids);
    return out;
  }, [graph]);

  // 1) Mise en page : recalculée seulement quand le graphe change (pas à chaque clic).
  const base = useMemo(() => {
    if (!graph) return { nodes: [], edges: [] };
    const resIds = new Set(graph.nodes.filter((n) => RES_KINDS.has(n.kind)).map((n) => n.id));
    const isResLink = (e) => resIds.has(e.to) || resIds.has(e.from) || e.type === "skill" || e.type === "mcp";
    const visibleEdges = graph.edges.filter((e) => (showDeduced || e.source !== "deduced") && !isResLink(e));
    const ids = new Set(graph.nodes.map((n) => n.id));
    const missing = [...new Set(visibleEdges.map((e) => e.to).filter((t) => !ids.has(t)))];
    const nodes = [
      ...graph.nodes.filter((n) => !RES_KINDS.has(n.kind)).map((n) => ({
        id: n.id, type: n.kind, position: { x: 0, y: 0 },
        data: {
          label: n.label ?? n.ref ?? n.id,
          sub: n.kind === "agent" ? (n.model ?? "agent") : n.kind === "skill" ? "skill" : "mcp",
          teamNames: n.teams ?? [],
          teams: (n.teams ?? []).map((t) => ({ name: t, color: teamColor.get(t) })),
          invalid: !n.valid, issueCount: n.issues?.length ?? 0, global: n.scope === "global", harness: foreign(n, cur), cur,
          canLink: canEdit(n), acceptsLinks: !readOnly && ["agent", "skill", "mcp"].includes(n.kind), fresh: fresh.has(n.id),
          // Outils en pastilles : les serveurs MCP ont déjà leur carré, on ne les répète pas ici.
          tools: n.kind === "agent" ? [...new Set((n.tools ?? []).map((t) => t.tool).filter((t) => !t.startsWith("mcp__")))] : undefined,
          // Skills et serveurs MCP de l'agent, lus dans sa config ; « missing » si le fichier n'existe pas.
          res: n.kind === "agent" ? graph.edges.filter((e) => e.from === n.id && (e.type === "skill" || e.type === "mcp") && e.source !== "deduced")
            .map((e) => ({ id: e.to, kind: e.type, label: (e.ref ?? e.to).replace(/^mcp:/, ""), missing: !ids.has(e.to) })) : undefined,
        },
      })),
      ...missing.map((m) => ({ id: m, type: "missing", position: { x: 0, y: 0 },
        data: { label: m, sub: tr("introuvable"), invalid: true, teamNames: [] } })),
    ];
    const edges = visibleEdges.map((e) => ({ id: e.id, source: e.from, target: e.to, data: e }));
    // Projet de chaque nœud ; un agent introuvable est rangé dans le projet de l'agent qui le cite.
    const missingFrom = new Map(visibleEdges.filter((e) => !ids.has(e.to)).map((e) => [e.to, e.from]));
    const projOf = (id) => nodeById.get(id)?.project ?? nodeById.get(missingFrom.get(id))?.project ?? "";
    const laid = layout(nodes, edges, projOf);
    if (showMain && !ids.has(MAIN)) {
      // Placé à gauche de la carte ; relié à chaque agent qu'il peut appeler avec l'outil Agent.
      const xs = laid.map((n) => n.position.x), ys = laid.map((n) => n.position.y);
      laid.push({ id: MAIN, type: "agent", position: { x: (xs.length ? Math.min(...xs) : 0) - 230, y: ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0 },
        data: { label: tr("session principale"), sub: tr("agent principal"), main: true, teamNames: [], teams: [],
          reach: graph.nodes.filter((x) => x.kind === "agent" && !otherHarness(x)).length } });
      // La session principale est celle de Claude Code : elle ne lance que les agents de .claude/agents.
      for (const n of graph.nodes.filter((x) => x.kind === "agent" && !otherHarness(x))) {
        edges.push({ id: `main:${n.id}`, source: MAIN, target: n.id, data: { id: `main:${n.id}`, type: "main", source: "main", from: MAIN, to: n.id } });
      }
    }
    return { nodes: laid, edges };
  }, [graph, showDeduced, showMain, cur, teamColor, readOnly, fresh, canEdit, nodeById]);

  // 2) Positions dans un état : déplacées à la main > mémorisées > calculées.
  const [nodes, setNodes] = useState([]);
  useEffect(() => {
    if (!graph) return;
    const saved = loadPos(graph.root);
    setNodes((prev) => {
      // On garde position et taille mesurée : sans `measured`, React Flow laisse le nœud invisible.
      const old = new Map(prev.map((n) => [n.id, n]));
      const out = base.nodes.map((n) => {
        const o = old.get(n.id);
        return { ...n, position: o?.position ?? saved[n.id] ?? n.position, ...(o?.measured ? { measured: o.measured } : {}) };
      });
      // Agent principal jamais placé : à gauche des nœuds tels qu'ils sont (positions déplacées à la main comprises).
      const main = out.find((n) => n.id === MAIN && n.data.main);
      if (main && !old.get(MAIN)?.position && !saved[MAIN]) {
        const rest = out.filter((n) => n !== main);
        if (rest.length) {
          const xs = rest.map((n) => n.position.x), ys = rest.map((n) => n.position.y);
          main.position = { x: Math.min(...xs) - 230, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
        }
      }
      return (graph.projects?.length ?? 0) > 1 ? separateFrames(out, (id) => nodeById.get(id)?.project ?? "") : out;
    });
  }, [base]);
  // Flux d'une exécution lancée depuis l'interface : nœud « prompt » et agents intégrés absents de la carte.
  // Workflows lancés dans l'éditeur ou le terminal : celui en cours d'abord, sinon le plus récent terminé.
  const [dismissedList, setDismissedList] = usePersist(ui && ui + "dismissed", []);
  const dismissed = useMemo(() => new Set(dismissedList), [dismissedList]);
  const setDismissed = (f) => setDismissedList((l) => [...f(new Set(l))].slice(-50));
  // Un workflow terminé reste affiché jusqu'à un clic sur le fond de la carte (ou « Effacer ») ;
  // il reste consultable dans Historique.
  // Plusieurs conversations peuvent tourner en même temps (deux terminaux, deux projets) : toutes sont dessinées.
  const flowRuns = useMemo(() => {
    const all = (live?.runs ?? []).filter((r) => !dismissed.has(r.id));
    const recent = (a, b) => String(b.startedAt).localeCompare(String(a.startedAt));
    return [...all.filter((r) => r.status === "running").sort(recent), ...all.filter((r) => r.status !== "running").sort(recent)].slice(0, 4);
  }, [live, dismissed]);
  const flowRun = flowRuns[0] ?? null;
  // Nom d'agent cité par une conversation → nœud de la carte : d'abord dans le projet où elle tourne.
  const resolveAgent = useCallback((name, project = "") => {
    const c = (graph?.nodes ?? []).filter((n) => n.kind === "agent" && (n.ref ?? n.id) === name);
    return (c.find((n) => (n.project ?? "") === project) ?? c.find((n) => (n.project ?? "") === "") ?? c[0])?.id ?? null;
  }, [graph]);
  // Agent qui vient d'être créé : sélectionné dès que la carte rechargée le contient (son id peut être « nom@projet »).
  const pendingSel = useRef(null);
  useEffect(() => {
    const p = pendingSel.current;
    if (!p) return;
    const hit = (graph?.nodes ?? []).find((n) => n.kind === "agent" && (n.ref ?? n.id) === p.name && (n.project ?? "") === p.project);
    if (hit) { pendingSel.current = null; setTimeout(() => selectNode(hit.id), 50); }
  }, [graph]); // eslint-disable-line react-hooks/exhaustive-deps
  const flow = useMemo(() => {
    if (!flowRuns.length) return null;
    const agents = new Map(), hops = [], roots = [];
    const rank = { work: 4, wait: 3, failed: 2, done: 1 };
    // La session principale de la carte sert à la première conversation de la racine ; les autres ont leur propre
    // nœud, à côté du projet où elles tournent.
    let mainUsed = false;
    flowRuns.forEach((run) => {
      const ov = runOverlay(run);
      const p = run.project ?? "";
      const i = run.sessionId ?? run.id; // identifiant stable : l'ordre des conversations change en cours de route
      let rootReal = null;
      if (run.agent !== MAIN) rootReal = resolveAgent(run.agent, p);
      else if (!mainUsed && p === "" && showMain && !nodeById.has(MAIN)) { rootReal = MAIN; mainUsed = true; }
      const rootId = rootReal ?? `run:${i}:root`;
      const idOf = (key, name) => (key === "root" ? rootId : resolveAgent(name, p) ?? `run:${i}:agent:${name}`);
      for (const n of run.nodes) {
        const st = n.status === "running"
          ? (run.nodes.some((c) => c.parent === n.key && c.status === "running") ? "wait" : "work")
          : n.status === "error" ? "failed" : "done";
        const id = idOf(n.key, n.agent);
        if (rank[st] > (rank[agents.get(id)] ?? 0)) agents.set(id, st);
      }
      for (const h of ov.hops) hops.push({ ...h, key: `${i}:${h.key}`, from: idOf(h.fromKey, h.from), to: idOf(h.key, h.to), name: h.to, run: i });
      roots.push({ i, n: roots.length, run, rootId, ghost: !rootReal, label: run.agent === MAIN ? tr("session principale") : run.agent, project: p });
    });
    return { agents, hops, roots };
  }, [flowRuns, resolveAgent, nodeById, showMain]);
  const ghostKey = flow ? [...flow.roots.map((r) => `${r.run.id}:${r.run.status}`), ...flow.hops.map((h) => h.to)].join("|") : "";
  useEffect(() => {
    setNodes((prev) => {
      const real = prev.filter((n) => !n.id.startsWith("run:"));
      if (!flow) return real.length === prev.length ? prev : real;
      const old = new Map(prev.map((n) => [n.id, n]));
      const posOf = (id) => real.find((n) => n.id === id)?.position;
      const keep = (n) => { const o = old.get(n.id); return { ...n, ...(o?.position ? { position: o.position } : {}), ...(o?.measured ? { measured: o.measured } : {}) }; };
      const out = [];
      for (const r of flow.roots) {
        let rootPos = posOf(r.rootId);
        if (!rootPos) {
          // Racine absente de la carte (session sans --agent, plusieurs conversations…) : nœud fantôme à gauche
          // du projet où tourne la conversation, un étage par conversation.
          const mine = real.filter((n) => (nodeById.get(n.id)?.project ?? "") === r.project && !n.data?.main);
          const ref = mine.length ? mine : real;
          const xs = ref.map((n) => n.position.x), ys = ref.map((n) => n.position.y);
          const before = flow.roots.filter((o) => o.n < r.n && o.ghost && o.project === r.project).length; // un étage par conversation
          rootPos = { x: (xs.length ? Math.min(...xs) : 0) - 230, y: (ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0) + before * 170 };
          out.push(keep({ id: r.rootId, type: "agent", position: rootPos,
            data: { label: r.label, sub: [tr(r.run.origin), r.project].filter(Boolean).join(" · "), main: r.run.agent === MAIN, teamNames: [], teams: [] } }));
        }
        out.push(keep({ id: `run:${r.i}:prompt`, type: "prompt", position: { x: rootPos.x - 250, y: rootPos.y + 10 }, draggable: true, selectable: false,
          data: { text: r.run.prompt.length > 140 ? r.run.prompt.slice(0, 140) + "…" : r.run.prompt, status: r.run.status,
            origin: [tr(r.run.origin), r.project].filter(Boolean).join(" · ") } }));
      }
      const ids = new Set(real.map((n) => n.id));
      let i = 0;
      for (const h of flow.hops) {
        if (ids.has(h.to) || out.some((n) => n.id === h.to)) continue;
        const from = posOf(h.from) ?? out.find((n) => n.id === h.from)?.position ?? out[0].position;
        out.push(keep({ id: h.to, type: "agent", position: { x: from.x + 200, y: from.y + 150 * i++ - 60 },
          data: { label: h.name, sub: tr("agent intégré"), teamNames: [], teams: [] } }));
      }
      return [...real, ...out];
    });
  }, [base, ghostKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nouveau workflow : on recadre une fois le nœud « prompt » mesuré, pour voir tout le flux.
  // Place réservée : le fil d'étapes à droite (≈380 px).
  const [fittedFor, setFittedFor] = usePersist(ui && ui + "fitted", null); // flux déjà cadré : pas de recadrage au rechargement
  const firstPrompt = flow ? `run:${flow.roots[0].i}:prompt` : null;
  const promptMeasured = !!nodes.find((n) => n.id === firstPrompt)?.measured;
  useEffect(() => {
    if (!flowRun?.id || !rf || !promptMeasured || fittedFor === flowRun.id) return;
    setFittedFor(flowRun.id);
    const t = setTimeout(() => rf.fitView({ padding: { top: "90px", left: "50px", right: "400px", bottom: "70px" }, duration: 450, maxZoom: 1.1 }), 60);
    return () => clearTimeout(t);
  }, [flowRun?.id, rf, promptMeasured, fittedFor]); // eslint-disable-line react-hooks/exhaustive-deps

  const [bends, setBendsState] = useState({});
  const bendsRef = useRef({});
  const setBends = (next) => { bendsRef.current = next; setBendsState(next); };
  useEffect(() => { if (graph?.root) setBends(loadBends(graph.root)); }, [graph?.root]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Historique local (⌘Z / ⇧⌘Z) ----------
  // Une seule pile pour tout ce qu'on fait sur la carte : déplacer des nœuds, tirer un lien, ranger
  // (gardés dans le navigateur) et les écritures de fichiers (défaites par le serveur, qui vérifie
  // qu'elles n'ont pas été modifiées ailleurs depuis).
  const undoStack = useRef([]), redoStack = useRef([]);
  const pushHistory = useCallback((entry) => {
    undoStack.current = [...undoStack.current, entry].slice(-100);
    redoStack.current = [];
  }, []);
  useEffect(() => {
    const on = () => pushHistory({ kind: "server" });
    window.addEventListener("crewmap:write", on);
    return () => window.removeEventListener("crewmap:write", on);
  }, [pushHistory]);

  // value : {dx,dy} pendant le geste ; null + commit = fin du geste ; undefined = lien remis droit.
  const bendGesture = useRef(null);
  const onBend = useCallback((id, value, commit) => {
    const b = bendsRef.current;
    if (bendGesture.current?.id !== id) bendGesture.current = { id, before: b[id] };
    let next = b;
    if (value === undefined) { next = { ...b }; delete next[id]; }
    else if (value) next = { ...b, [id]: value };
    setBends(next);
    if (commit) {
      if (graph?.root) saveBends(graph.root, next);
      const g = bendGesture.current;
      bendGesture.current = null;
      if (JSON.stringify(g.before) !== JSON.stringify(next[id])) pushHistory({ kind: "bend", id, before: g.before, after: next[id] });
    }
  }, [graph?.root, pushHistory]); // eslint-disable-line react-hooks/exhaustive-deps
  const onEdgeSelect = useCallback((id) => { if (!id.startsWith("run:") && !id.startsWith("main:")) setSelected({ kind: "edge", id }); }, []);

  // Déplacer un cadre de projet (attrapé par son étiquette) déplace tous les agents du projet : le cadre,
  // recalculé d'après eux, suit. Les cadres ne sont pas dans l'état : on traduit leur déplacement ici.
  const framesRef = useRef([]);
  const projOfRef = useRef(() => "");
  const nodesRef = useRef([]);
  const membersOf = (frameId) => {
    const f = framesRef.current.find((x) => x.id === frameId);
    return f ? nodesRef.current.filter((n) => !n.id.startsWith("run:") && !n.data?.main && projOfRef.current(n.id) === f.data.key).map((n) => n.id) : [];
  };
  // Les cadres ne se chevauchent jamais : un déplacement qui ferait entrer un cadre dans un autre glisse le long
  // de l'obstacle (on garde l'axe qui passe), sinon il s'arrête contre lui.
  const onNodesChange = useCallback((changes) => setNodes((ns) => {
    const projOf = projOfRef.current;
    const multi = framesRef.current.length > 1;
    // Déplacement d'un cadre : traduit en déplacement de tous ses agents.
    const moves = new Map(); // id du nœud -> nouvelle position voulue
    for (const c of changes) {
      if (c.type !== "position" || !c.position) continue;
      if (c.id?.startsWith("proj:")) {
        const f = framesRef.current.find((x) => x.id === c.id);
        if (!f) continue;
        const dx = c.position.x - f.position.x, dy = c.position.y - f.position.y;
        // La session principale, posée à gauche de la racine, suit le cadre de la racine.
        for (const n of ns) if ((inFrame(n) && projOf(n.id) === f.data.key) || (f.data.key === "" && n.id === MAIN && n.data?.main)) moves.set(n.id, { x: n.position.x + dx, y: n.position.y + dy });
      } else moves.set(c.id, c.position);
    }
    let out = applyNodeChanges(changes.filter((c) => !c.id?.startsWith("proj:") && !(c.type === "position" && c.position)), ns);
    if (!moves.size) return out;
    const moved = (keepX, keepY) => out.map((n) => {
      const m = moves.get(n.id);
      return m ? { ...n, position: { x: keepX ? m.x : n.position.x, y: keepY ? m.y : n.position.y } } : n;
    });
    let next = moved(true, true);
    if (multi) {
      const keys = new Set([...moves.keys()].map((id) => (inFrame({ id, data: ns.find((n) => n.id === id)?.data }) ? projOf(id) : null)).filter((k) => k != null));
      const worse = (cand) => overlapOf(frameBoxes(cand, projOf), keys) > overlapOf(frameBoxes(out, projOf), keys) + 1;
      const single = moves.size === 1 ? [...moves.keys()][0] : null;
      const entering = single && dropTargetOf(next, projOf, single) != null;
      if (keys.size && !entering && worse(next)) {
        const xOnly = moved(true, false), yOnly = moved(false, true);
        next = !worse(xOnly) ? xOnly : !worse(yOnly) ? yOnly : out;
      }
    }
    // Le cadre est recalculé d'après ses agents au rendu suivant ; entre deux, on part de sa nouvelle place.
    for (const f of framesRef.current) {
      const b = frameBoxes(next.filter((n) => inFrame(n) && projOf(n.id) === f.data.key), projOf).get(f.data.key);
      if (b) f.position = { x: b.x, y: b.y };
    }
    return next.map((n) => {
      const c = changes.find((x) => x.id === n.id && x.type === "position");
      return c ? { ...n, dragging: c.dragging } : n;
    });
  }), []);
  const dragStart = useRef(null);
  const onNodeDragStart = useCallback((_, __, dragged) => {
    const ids = dragged.flatMap((n) => (n.id.startsWith("proj:") ? membersOf(n.id) : [n.id]));
    const pos = new Map(nodesRef.current.map((n) => [n.id, n.position]));
    dragStart.current = Object.fromEntries(ids.filter((id) => pos.has(id)).map((id) => [id, { ...pos.get(id) }]));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onNodeDragStop = useCallback((_, node, dragged) => {
    const before = dragStart.current ?? {};
    dragStart.current = null;
    // Un agent lâché dans le cadre d'un autre projet : on propose de l'y déplacer (son fichier change de dossier).
    const target = !readOnly && dragged?.length === 1 && !node.id.startsWith("proj:") && nodeById.get(node.id)?.scope === "project"
      ? dropTargetOf(nodesRef.current, projOfRef.current, node.id) : null;
    if (target != null) { moveRef.current(node.id, target, before); return; }
    setNodes((ns) => {
      savePos(graph.root, ns);
      const after = Object.fromEntries(ns.filter((n) => before[n.id]).map((n) => [n.id, { ...n.position }]));
      if (Object.keys(after).some((id) => before[id].x !== after[id].x || before[id].y !== after[id].y)) {
        setTimeout(() => pushHistory({ kind: "pos", before, after }), 0);
      }
      return ns;
    });
  }, [graph?.root, pushHistory, readOnly, nodeById]); // eslint-disable-line react-hooks/exhaustive-deps
  // Déplacer un agent vers un autre projet (glissé dans son cadre, ou choisi dans l'éditeur) : on demande d'abord,
  // car son fichier change de dossier. Refusé ou en erreur : il revient où il était.
  const moveRef = useRef(null);
  moveRef.current = async (id, key, before = null) => {
    const n = nodeById.get(id);
    if (!n) return;
    const label = key ? graph.projects?.find((p) => p.key === key)?.label ?? key : tr("la racine");
    const dest = `${key ? key + "/" : ""}.claude/agents/${String(n.file).split("/").pop()}`;
    const ok = await confirm({ kicker: n.file, title: tr`Déplacer « ${n.ref ?? id} » dans ${label} ?`, ok: tr("Déplacer"),
      body: <><p>{tr("Le fichier passe dans ")}<code>{dest}</code>{tr(", sans être réécrit.")}</p>
        <p>{tr("Ses liens gardent les mêmes noms : si ")}{label}{tr(" a déjà un agent ou une skill de ce nom, c'est lui qu'ils viseront. crewmap te dira lesquels changent.")}</p></>,
      note: tr("annulable avec ⌘Z") });
    if (!ok) { if (before) applyPos(before); return; }
    const pos = nodesRef.current.find((x) => x.id === id)?.position;
    try {
      const r = await api.moveAgent(id, key);
      done(r);
      const saved = { ...loadPos(graph.root), ...Object.fromEntries(nodesRef.current.map((x) => [x.id, x.position])) };
      // Choisi dans l'éditeur : l'agent n'a pas bougé sur la carte, on le pose sous les agents de son nouveau projet.
      const box = before ? null : frameBoxes(nodesRef.current.filter((x) => x.id !== id), projOfRef.current).get(key);
      if (box) saved[r.id] = { x: box.x0, y: box.y1 + 60 };
      else if (pos) saved[r.id] = pos;
      if (box) setNodes((ns) => ns.map((x) => (x.id === id ? { ...x, position: saved[r.id] } : x)));
      localStorage.setItem(`crewmap-pos:${graph.root}`, JSON.stringify(saved));
      setSelected({ kind: "node", id: r.id, ...(before ? {} : { edit: true }) });
    } catch (e) { fail(e); if (before) applyPos(before); }
  };
  const snapshotPos = () => Object.fromEntries(nodes.filter((n) => !n.id.startsWith("run:")).map((n) => [n.id, { ...n.position }]));
  const applyPos = (pos) => setNodes((ns) => {
    const out = ns.map((n) => (pos[n.id] ? { ...n, position: { ...pos[n.id] } } : n));
    savePos(graph.root, out);
    return out;
  });
  const applyBends = (b) => { setBends(b); saveBends(graph.root, b); };
  const relayout = () => {
    const before = { pos: snapshotPos(), bends: bendsRef.current };
    localStorage.removeItem(`crewmap-pos:${graph.root}`);
    localStorage.removeItem(`crewmap-bends:${graph.root}`);
    setBends({});
    setNodes(base.nodes);
    const after = { pos: Object.fromEntries(base.nodes.map((n) => [n.id, { ...n.position }])), bends: {} };
    pushHistory({ kind: "layout", before, after });
    setTimeout(() => rf?.fitView({ padding: 0.25, duration: 300 }), 30);
  };

  // État en direct : agents du dernier échange des sessions actives, santé des serveurs MCP.
  const healthByLog = useMemo(() => new Map((health?.servers ?? []).map((s) => [s.log, s])), [health]);
  const runState = useMemo(() => {
    const m = new Map();
    const rank = { running: 3, error: 2, done: 1 };
    for (const sess of live?.sessions ?? []) for (const a of sess.agents) {
      const st = a.status === "running" ? "running" : a.status === "error" ? "error" : "done";
      const id = resolveAgent(a.agent, sess.project ?? "") ?? a.agent;
      if ((rank[st] ?? 0) > (rank[m.get(id)] ?? 0)) m.set(id, st);
    }
    return m;
  }, [live, resolveAgent]);
  const healthOf = (label) => healthByLog.get(String(label).replace(/[^A-Za-z0-9]/g, "-"));
  const activeSession = flow ? null : live?.sessions.find((s) => s.agents.some((a) => a.status === "running")) ?? null;

  // 3) Affichage : filtre d'équipe et sélection, sans toucher aux positions.
  const inTeam = useCallback((teams) => !team || teams.includes(team), [team]);
  const isSelNode = (id) => (selected?.kind === "node" && selected.id === id) || (selected?.kind === "nodes" && selected.ids.includes(id));
  const hasOut = new Set(base.edges.filter((e) => e.data.type !== "main").map((e) => e.source));
  // Agent visé : celui qu'on survole dans le menu « + », ou celui sous le pointeur pendant qu'on tire un « + ».
  const hintId = plus ? pointed : dragFrom && hoverId && hoverId !== dragFrom ? hoverId : null;
  // Couleur d'un cadre de projet, notée dans .claude/crewmap.json (annulable avec ⌘Z).
  async function setFrameColor(project, color) {
    try { done(await api.setProjectColor(project, color)); } catch (e) { fail(e); }
  }
  const draggingIds = nodes.filter((n) => n.dragging).map((n) => n.id);
  const dropKey = !readOnly && draggingIds.length === 1 && nodeById.get(draggingIds[0])?.scope === "project"
    ? dropTargetOf(nodes, (id) => nodeById.get(id)?.project ?? "", draggingIds[0]) : null;
  // Pendant qu'il survole un autre cadre, l'agent n'étire plus le sien : on voit où il va, pas d'où il vient.
  const frames = projectFrames(dropKey != null ? nodes.filter((n) => n.id !== draggingIds[0]) : nodes, (id) => nodeById.get(id)?.project ?? "", graph?.projects, readOnly ? undefined : setFrameColor,
    selected?.kind === "project" ? selected.key : null, dropKey);
  framesRef.current = frames;
  projOfRef.current = (id) => nodeById.get(id)?.project ?? "";
  nodesRef.current = nodes;
  const rfNodes = [...frames, ...nodes.map((n) => ({
    ...n, selected: isSelNode(n.id),
    data: { ...n.data, dim: !n.data.main && !inTeam(n.data.teamNames ?? []), selected: isSelNode(n.id), hasOut: hasOut.has(n.id), hint: hintId === n.id, onRes: openRes, onPlus: readOnly ? undefined : (el) => openPlus(n.id, el),
      run: n.type !== "agent" ? undefined
        : flow ? flow.agents.get(n.id) ?? "idle"
        : ({ running: "running", done: "done", error: "failed" })[runState.get(n.id)],
      down: n.type === "mcp" && healthOf(n.data.label)?.status === "error" ? tr`Problème de connexion : ${healthOf(n.data.label).message ?? tr("erreur")}` : null },
  }))];
  // Chaque délégation du flux allume un lien en vert : celui de la carte s'il existe, sinon un lien du flux.
  const hopEdge = new Map(), runEdges = [];
  if (flow) {
    const agentTypes = ["calls", "next", "spawn", "main"];
    for (const h of flow.hops) {
      const e = base.edges.find((x) => x.data.from === h.from && x.data.to === h.to && (agentTypes.includes(x.data.type) || x.data.source === "deduced") && !hopEdge.has(x.id));
      if (e) hopEdge.set(e.id, h);
      else runEdges.push({ id: `run:${h.key}`, source: h.from, target: h.to, h });
    }
  }
  const runStyle = (h, label) => {
    const color = h.status === "error" ? "#ff5a4f" : RUN_GREEN;
    const on = h.status === "running";
    return {
      animated: on, className: `cm-edge-run ${on ? "on" : ""}`, zIndex: 5,
      label, style: { stroke: color, strokeWidth: on ? 3.4 : 2.6 },
      labelStyle: { fill: color, fontSize: 10.5, fontWeight: 700 }, labelBgStyle: { fill: pal.labelBg, opacity: 0.95 },
      labelBgPadding: [5, 2], labelBgBorderRadius: 4,
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
    };
  };
  const hopLabel = (h) => `${h.order}. ${h.task ? (h.task.length > 26 ? h.task.slice(0, 26) + "…" : h.task) : h.to}`;
  const rfEdges = base.edges.map(({ id, source, target, data: e }) => {
    const h = hopEdge.get(id);
    if (h) return { id, source, target, data: e, interactionWidth: 20, ...runStyle(h, hopLabel(h)) };
    const s = edgeStyle(e.type, pal);
    const src = nodeById.get(e.from), dst = nodeById.get(e.to);
    if (e.type === "main") {
      // « L'agent principal peut appeler cet agent » : caché par défaut pour ne pas barrer la carte. Visible au survol
      // ou à la sélection de la session principale (tous ses liens), ou d'un agent (son lien à lui). En direct, la vraie
      // délégation s'allume en vert de toute façon.
      const selId = selected?.kind === "node" ? selected.id : null;
      const show = !flow && (hoverId === MAIN || selId === MAIN || hoverId === e.to || selId === e.to);
      const off = team && !(dst && inTeam(dst.teams ?? []));
      const color = pal.certain;
      return { id, source, target, data: e, selectable: false, interactionWidth: 0, zIndex: -1, hidden: !show,
        style: { stroke: color, strokeWidth: 1.8, strokeDasharray: "3 4", strokeLinecap: "round", opacity: off ? 0.15 : 1 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 11, height: 11 } };
    }
    const dim = team && !(src && inTeam(src.teams ?? []) && dst && inTeam(dst.teams ?? []));
    const isSel = selected?.kind === "edge" && selected.id === id;
    // Survol d'un nœud (ou nœud sélectionné) : ses liens ressortent, les autres s'estompent.
    const focusId = hoverId ?? (selected?.kind === "node" ? selected.id : null);
    const touches = !!focusId && (e.from === focusId || e.to === focusId);
    const faded = !!hoverId && !touches;
    const opacity = dim || flow ? (flow ? 0.18 : 0.1) : faded ? 0.2 : e.source === "deduced" ? 0.7 + 0.25 * (e.confidence ?? 0.5) : 1;
    const color = isSel ? pal.sel : s.color;
    return {
      id, source, target, data: e, interactionWidth: 20, selected: isSel,
      animated: touches && e.source !== "deduced",
      label: e.source === "deduced" ? (e.mentions?.[0]?.verb ?? "mention") : s.label,
      style: { stroke: color, strokeWidth: isSel || touches ? s.width + 1.2 : s.width, strokeDasharray: touches && e.source !== "deduced" ? undefined : s.dash ?? undefined, opacity },
      labelStyle: { fill: color, fontSize: 10, fontWeight: 600, opacity },
      labelBgStyle: { fill: pal.labelBg, opacity: dim ? 0.1 : 0.95 },
      labelBgPadding: [5, 2], labelBgBorderRadius: 4,
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 12, height: 12 },
    };
  });
  if (flow) {
    for (const r of runEdges) rfEdges.push({ id: r.id, source: r.source, target: r.target, selectable: false, ...runStyle(r.h, hopLabel(r.h)) });
    for (const r of flow.roots) {
      const st = r.run.status === "running" ? "running" : r.run.status === "error" ? "error" : "done";
      rfEdges.push({ id: `run:${r.i}:prompt-edge`, source: `run:${r.i}:prompt`, target: r.rootId, selectable: false, ...runStyle({ status: st }, null) });
    }
  }
  // Tous les liens passent par FlowEdge : voies séparées, attaches étalées, courbe tirée à la main.
  const geo = spreadEdges(rfEdges.filter((e) => !e.hidden), nodes); // un lien caché ne décale pas les autres
  const flowEdges = rfEdges.map((e) => ({
    ...e, type: "flow", label: undefined,
    data: { edge: e.data, label: e.label ?? null, labelColor: e.labelStyle?.fill ?? e.style?.stroke, labelBg: pal.labelBg,
      labelOpacity: e.labelStyle?.opacity ?? 1, labelWeight: e.labelStyle?.fontWeight, z: e.zIndex,
      lane: geo.lane.get(e.id) ?? 0, sOff: geo.sOff.get(e.id) ?? 0, tOff: geo.tOff.get(e.id) ?? 0,
      bend: bends[e.id] ?? null, onBend, onSelect: onEdgeSelect,
      // Survol façon n8n : un bouton « supprimer » au milieu des liens qu'on peut retirer.
      onDelete: !readOnly && !flow && e.data && e.data.type !== "main" && !String(e.id).startsWith("run:")
        ? () => removeEdgeRef.current?.(e.data) : undefined },
  }));
  // Aperçu du lien que le menu « + » va créer : pointillés animés jusqu'à l'agent survolé.
  if (plus && pointed && nodes.some((n) => n.id === pointed)) {
    flowEdges.push({ id: "cm-preview", source: plus.id, target: pointed, type: "flow", selectable: false, animated: true, zIndex: 20,
      className: "cm-edge-preview", style: { stroke: pal.declared, strokeWidth: 3, strokeDasharray: "8 6" },
      markerEnd: { type: MarkerType.ArrowClosed, color: pal.declared, width: 12, height: 12 },
      data: { label: tr("relier ici"), labelColor: pal.declared, labelBg: pal.labelBg, labelWeight: 700, z: 20, lane: 0, sOff: 0, tOff: 0 } });
  }

  // ---------- Actions ----------
  const done = useCallback((r, fallback) => toast({ text: trServer(r.summary) ?? fallback, detail: r.backup ? tr`sauvegarde → ${r.backup}` : r.trash ? tr`corbeille → ${r.trash}` : r.file }), [toast]);
  const fail = useCallback((e) => toast({ kind: "error", text: e.message }), [toast]);

  const removeEdgeRef = useRef(null);
  const removeEdge = useCallback(async (e) => {
    if (!e || readOnly) return;
    const src = nodeById.get(e.from);
    if (e.source !== "deduced" && !edgeWritable(src, e)) return toast({ kind: "error", text: otherHarness(src)
      ? tr`Ce lien est écrit dans la config ${HARNESS_LABEL[src.harness]} de l'agent : crewmap ne la modifie pas.`
      : tr("Ce lien vient d'un agent global : lecture seule.") });
    const ok = await confirm({
      kicker: tr`lien ${SOURCE_LABEL[e.source]} · ${e.type}`,
      title: e.source === "deduced" ? tr("Masquer ce lien déduit ?") : tr("Supprimer ce lien ?"),
      body: <><p><b>{e.from}</b> → <b>{e.to.replace(/^mcp:/, "")}</b></p><p className="cm-muted">{removalEffect(e)}</p></>,
      note: e.source === "deduced" ? null : tr("une sauvegarde est faite avant"),
      ok: e.source === "deduced" ? tr("Masquer") : tr("Supprimer"), danger: true,
    });
    if (!ok) return;
    try { done(await api.removeLink(e.id)); setSelected(null); } catch (err) { fail(err); }
  }, [readOnly, nodeById, confirm, toast, done, fail]);
  removeEdgeRef.current = removeEdge;

  // Agent → agent : on choisit calls / next. Agent → skill ou serveur MCP : le lien est écrit tout de suite.
  const connectTo = useCallback(async (from, to) => {
    const t = nodeById.get(to);
    if (!t) return toast({ kind: "error", text: tr("Lâche le lien sur un agent, une skill ou un serveur MCP.") });
    if (t.kind === "agent") return setModal({ type: "link", from, to });
    try { done(await api.addLink({ from, to, type: t.kind })); } catch (e) { fail(e); }
  }, [nodeById, toast, done, fail]);
  const onConnect = useCallback((c) => connectTo(c.source, c.target), [connectTo]);
  // Lâcher n'importe où sur la carte d'un nœud suffit : pas besoin de viser sa petite poignée gauche.
  const onConnectEnd = useCallback((event, state) => {
    if (state?.isValid || !state?.fromNode) return;
    const from = state.fromNode.id;
    const p = event.changedTouches?.[0] ?? event;
    const to = document.elementFromPoint(p.clientX, p.clientY)?.closest(".react-flow__node")?.dataset.id;
    if (!to) return toast({ kind: "error", text: tr("Lâche le lien sur un agent, une skill ou un serveur MCP.") });
    if (to !== from) connectTo(from, to);
  }, [connectTo, toast]);
  const startLink = useCallback((from, to) => connectTo(from, to), [connectTo]);
  const isValidConnection = useCallback((c) => c.source !== c.target && canEdit(nodeById.get(c.source))
    && ["agent", "skill", "mcp"].includes(nodeById.get(c.target)?.kind), [nodeById, canEdit]);

  // ⌘Z : défait la dernière action. Une écriture de fichier est défaite par le serveur, qui refuse si le
  // fichier a changé ailleurs depuis : l'action reste alors dans l'historique.
  const replay = async (from, to, dir) => {
    const e = from.current.at(-1);
    if (!e) return toast({ text: dir === "undo" ? tr("Rien à annuler.") : tr("Rien à rétablir.") });
    try {
      if (e.kind === "server") {
        const r = await (dir === "undo" ? api.undo() : api.redo());
        toast({ text: trServer(r.summary) });
      } else {
        const side = dir === "undo" ? e.before : e.after;
        if (e.kind === "pos") applyPos(side);
        if (e.kind === "layout") { applyPos(side.pos); applyBends(side.bends); }
        if (e.kind === "bend") {
          const next = { ...bendsRef.current };
          if (side) next[e.id] = side; else delete next[e.id];
          applyBends(next);
        }
        const what = { pos: tr("déplacement"), layout: tr("rangement"), bend: tr("lien tiré") }[e.kind];
        toast({ text: tr`${dir === "undo" ? tr("Annulé") : tr("Rétabli")} : ${what}.` });
      }
      from.current = from.current.slice(0, -1);
      to.current = [...to.current, e];
    } catch (err) { fail(err); }
  };
  const undoLast = () => replay(undoStack, redoStack, "undo");
  const redoLast = () => replay(redoStack, undoStack, "redo");

  // ⌘A : tous les agents, skills et serveurs MCP. Glisser l'un d'eux déplace toute la sélection.
  const selectAll = () => {
    const ids = nodes.filter((n) => ["agent", "skill", "mcp"].includes(n.type) && !n.data.main && !n.id.startsWith("run:")).map((n) => n.id);
    if (ids.length) setSelected({ kind: "nodes", ids });
  };
  const selectedIds = selected?.kind === "nodes" ? selected.ids : selected?.kind === "node" ? [selected.id] : [];

  // ⌘C / ⌘V : un agent collé devient une copie (« -copie »). Une skill ou un serveur MCP reste un seul fichier :
  // collé sur des agents sélectionnés, il est branché sur chacun d'eux, comme un sous-nœud n8n partagé.
  // Le presse-papier du système reçoit aussi le texte des fichiers, pour le coller dans un éditeur.
  const copySelection = async () => {
    const items = selectedIds.map((id) => nodeById.get(id)).filter(Boolean)
      .filter((n) => (n.kind === "agent" && n.editable) || n.kind === "skill" || n.kind === "mcp")
      .map((n) => ({ kind: n.kind, id: n.id }));
    if (!items.length) return toast({ text: tr("Sélectionne un agent, une skill ou un serveur MCP à copier (⌘A pour tout).") });
    localStorage.setItem("crewmap-clipboard", JSON.stringify({ root: graph.root, items }));
    try {
      const texts = await Promise.all(items.filter((it) => it.kind !== "mcp").map(async (it) => {
        const f = await (it.kind === "agent" ? api.readAgent(it.id) : api.readSkill(it.id));
        return `---\n${String(f.frontmatter ?? "").trimEnd()}\n---\n${f.prompt ?? ""}`;
      }));
      await navigator.clipboard?.writeText(texts.join("\n\n"));
    } catch { /* presse-papier du système indisponible : la copie interne suffit */ }
    toast({ text: tr`${items.length === 1 ? tr`« ${items[0].id} » copié` : tr`${items.length} éléments copiés`} · ⌘V pour coller.` });
  };
  const paste = async () => {
    if (readOnly) return toast({ kind: "error", text: tr("crewmap est en lecture seule (--read-only).") });
    let clip = null;
    try { clip = JSON.parse(localStorage.getItem("crewmap-clipboard")); } catch { /* vide */ }
    if (!clip?.items?.length || clip.root !== graph.root) return toast({ text: tr("Rien à coller : copie d'abord un agent, une skill ou un serveur MCP avec ⌘C.") });
    const shared = clip.items.filter((it) => it.kind === "skill" || it.kind === "mcp");
    const agentsToCopy = clip.items.filter((it) => it.kind === "agent");
    if (shared.length) {
      const targets = selectedIds.map((id) => nodeById.get(id)).filter((n) => n?.kind === "agent" && canEdit(n));
      if (!targets.length) {
        if (!agentsToCopy.length) return toast({ text: tr("Une skill ou un serveur MCP reste un seul fichier : sélectionne un ou plusieurs agents, puis ⌘V pour le brancher.") });
      } else {
        let added = 0;
        try {
          for (const a of targets) for (const it of shared) {
            if (graph.edges.some((e) => e.from === a.id && e.to === it.id && e.type === it.kind)) continue;
            await api.addLink({ from: a.id, to: it.id, type: it.kind });
            added++;
          }
          toast({ text: added ? tr`${added} branchement${added > 1 ? "s" : ""} ajouté${added > 1 ? "s" : ""} : le fichier reste unique.` : tr("Déjà branché sur ces agents.") });
        } catch (e) { fail(e); }
        if (!agentsToCopy.length) return;
      }
    }
    try {
      const r = await api.duplicate(agentsToCopy);
      done(r);
      // Chaque copie apparaît décalée sous son original, et la sélection passe sur les copies.
      const pos = Object.fromEntries(nodes.map((n) => [n.id, n.position]));
      const placed = {};
      for (const c of r.created ?? []) if (pos[c.from]) placed[c.id] = { x: pos[c.from].x + 40, y: pos[c.from].y + 140 };
      const saved = loadPos(graph.root);
      localStorage.setItem(`crewmap-pos:${graph.root}`, JSON.stringify({ ...saved, ...placed }));
      setNodes((ns) => ns.map((n) => (placed[n.id] ? { ...n, position: placed[n.id] } : n)));
      const ids = (r.created ?? []).map((c) => c.id);
      if (ids.length) setSelected(ids.length === 1 ? { kind: "node", id: ids[0] } : { kind: "nodes", ids });
    } catch (e) { fail(e); }
  };

  const selectedEdge = selected?.kind === "edge" ? graph?.edges.find((x) => x.id === selected.id) : null;
  useHotkeys({
    n: () => !readOnly && setModal({ type: "agent" }),
    k: () => !readOnly && setModal({ type: "skill" }),
    m: () => !readOnly && setModal({ type: "mcp" }),
    f: () => rf?.fitView({ padding: 0.25, duration: 300 }),
    escape: () => { setPlus(null); setSelected(null); },
    backspace: () => selectedEdge && removeEdge(selectedEdge),
    delete: () => selectedEdge && removeEdge(selectedEdge),
    "mod+z": () => undoLast(),
    "mod+shift+z": () => redoLast(),
    "mod+y": () => redoLast(),
    "mod+a": () => selectAll(),
    "mod+c": () => copySelection(),
    "mod+v": () => paste(),
  }, [rf, readOnly, selectedEdge, removeEdge, selected, nodes, graph]);

  // Renommage : le nœud garde sa place sur la carte et reste sélectionné sous son nouveau nom.
  const onRenamed = useCallback((from, to) => {
    const saved = loadPos(graph.root);
    const p = nodes.find((n) => n.id === from)?.position ?? saved[from];
    if (p) {
      localStorage.setItem(`crewmap-pos:${graph.root}`, JSON.stringify({ ...saved, [to]: p }));
      setNodes((ns) => ns.map((n) => (n.id === to ? { ...n, position: p } : n)));
    }
    setSelected({ kind: "node", id: to, edit: true });
  }, [graph?.root, nodes]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectNode = useCallback((id, edit = false) => {
    setSelected({ kind: "node", id, ...(edit ? { edit: true } : {}) });
    const n = rf?.getNode(id);
    if (n) rf.setCenter(n.position.x + NODE_W / 2, n.position.y + NODE_H / 2, { zoom: Math.max(rf.getZoom(), 1), duration: 300 });
  }, [rf]);

  if (!graph) return <div className="cm-loading">{tr("lecture de .claude/ …")}</div>;
  const errors = graph.issues.filter((i) => i.severity === "error").length;
  const selNode = selected?.kind === "node"
    ? nodeById.get(selected.id) ?? (base.nodes.some((n) => n.id === selected.id && n.type === "missing") ? { id: selected.id, kind: "missing" } : null)
    : null;
  // Clic = sélectionner (aperçu et liens) ; double-clic = ouvrir l'éditeur.
  const editingSel = !!selNode && selected.edit === true;
  const openEditor = (id) => setSelected({ kind: "node", id, edit: true });

  return (
    <div className="cm-view">
      <div className="cm-canvas">
        <ReactFlow nodes={rfNodes} edges={flowEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onInit={setRf}
          onNodesChange={onNodesChange} onNodeDragStop={onNodeDragStop}
          onNodeClick={(ev, n) => n.type === "project" ? setSelected({ kind: "project", key: n.data.key }) : !ev.target.closest?.(".cm-plus-btn, .cm-resbadges") && setSelected((s) => {
            if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
              // ⇧ ou ⌘ + clic : ajoute ou retire le nœud de la sélection.
              const ids = s?.kind === "nodes" ? s.ids : s?.kind === "node" ? [s.id] : [];
              const next = ids.includes(n.id) ? ids.filter((x) => x !== n.id) : [...ids, n.id];
              return next.length === 1 ? { kind: "node", id: next[0] } : next.length ? { kind: "nodes", ids: next } : null;
            }
            // Un clic ouvre directement l'éditeur (agent, skill) ou le formulaire (serveur MCP).
            return s?.kind === "node" && s.id === n.id ? s : { kind: "node", id: n.id, edit: true };
          })}
          onNodeMouseEnter={(_, n) => n.type !== "project" && setHoverId(n.id)} onNodeMouseLeave={() => setHoverId(null)}
          onNodeDragStart={onNodeDragStart} multiSelectionKeyCode={null} selectionKeyCode={null}
          onNodeDoubleClick={(_, n) => n.type !== "project" && openEditor(n.id)} zoomOnDoubleClick={false} onEdgeClick={(_, e) => setSelected({ kind: "edge", id: e.id })}
          onPaneClick={() => { setSelected(null); setPlus(null); }} onMoveStart={(ev) => ev && setPlus(null)} onMove={() => plus && followPlus()}
          onClickCapture={() => { // un clic n'importe où sur la carte retire un workflow terminé
            const ended = flowRuns.filter((r) => r.status !== "running").map((r) => r.id);
            if (ended.length) setDismissed((d) => new Set([...d, ...ended]));
          }}
          onConnect={onConnect} onConnectEnd={(ev, st) => { setDragFrom(null); onConnectEnd(ev, st); }} isValidConnection={isValidConnection} nodesConnectable={!readOnly}
          onConnectStart={(_, p) => { setPlus(null); setDragFrom(p?.nodeId ?? null); }} connectOnClick={false}
          connectionRadius={40} deleteKeyCode={null} colorMode={theme}
          {...(viewport ? { defaultViewport: viewport } : { fitView: true, fitViewOptions: { padding: 0.25, maxZoom: 1.2 } })}
          onMoveEnd={(_, vp) => setViewport({ x: Math.round(vp.x), y: Math.round(vp.y), zoom: +vp.zoom.toFixed(3) })}
          minZoom={0.2} maxZoom={2.5}
          proOptions={{ hideAttribution: true }}>
          {/* Fond quadrillé : petits carreaux, et un trait plus marqué tous les 5 carreaux. */}
          <Background id="minor" variant={BackgroundVariant.Lines} gap={24} lineWidth={1} color={pal.minor} />
          <Background id="major" variant={BackgroundVariant.Lines} gap={120} lineWidth={1} color={pal.major} />
          <Controls showInteractive={false} position="bottom-left" />
          <Remeasure ids={nodes.map((n) => n.id)} sig={`${graph.generatedAt}|${showDeduced}|${ghostKey}|${nodes.length}`} />
        </ReactFlow>

        {plus && nodeById.get(plus.id) && (
          <PlusMenu plus={plus} graph={graph} agent={nodeById.get(plus.id)} onClose={() => setPlus(null)} onPoint={pointAt}
            onLinkAgent={(to) => { setPlus(null); connectTo(plus.id, to); }}
            onNew={() => { setPlus(null); setModal({ type: "agent", project: nodeById.get(plus.id)?.project ?? "" }); }} />
        )}

        <div className="cm-float cm-toolbar">
          {!readOnly && (
            <div className="cm-addgroup">
              <button className="cm-btn primary" onClick={() => setModal({ type: "agent" })} title={tr("Nouvel agent (N)")}>+ Agent <kbd>N</kbd></button>
              <button className="cm-btn" onClick={() => setModal({ type: "skill" })} title={tr("Nouvelle skill (K)")}><span className="ic-skill">◆</span> Skill <kbd>K</kbd></button>
              <button className="cm-btn" onClick={() => setModal({ type: "mcp" })} title={tr("Nouveau serveur MCP (M)")}><span className="ic-mcp">⏚</span> MCP <kbd>M</kbd></button>
            </div>
          )}
          {graph.teams.length > 0 && (
            <div className="cm-teams">
              {graph.teams.map((t) => (
                <button key={t.name} className={`cm-chip ${team === t.name ? "on" : ""}`} onClick={() => setTeam(team === t.name ? null : t.name)} title={tr("Filtrer sur cette équipe")}>
                  <i style={{ background: t.color }} />{t.name}
                </button>
              ))}
            </div>
          )}
          <span className="cm-sep" />
          {cur === "claude" && <label className="cm-switch" title={tr("La session Claude Code elle-même, qui délègue aux sous-agents")}><input type="checkbox" checked={showMain} onChange={(e) => setShowMain(e.target.checked)} />{tr("agent principal")}</label>}
          <label className="cm-switch"><input type="checkbox" checked={showDeduced} onChange={(e) => setShowDeduced(e.target.checked)} />{tr("liens déduits")}</label>
          <button className="cm-btn ghost sm" onClick={undoLast} title={tr("Annuler (⌘Z)")}>↶</button>
          <button className="cm-btn ghost sm" onClick={redoLast} title={tr("Rétablir (⇧⌘Z)")}>↷</button>
          <button className="cm-btn ghost sm" onClick={relayout} title={tr("Ranger automatiquement les nœuds et remettre tous les liens droits")}>{tr("⤳ Ranger")}</button>
          {!readOnly && <SetupBanner graph={graph} done={done} fail={fail} />}
        </div>
        <Legend pal={pal} flow={!!flow} main={showMain && !nodeById.has(MAIN)} />
        <LiveFeed runs={flowRuns} onDismiss={(id) => setDismissed((d) => new Set([...d, id]))} onHistory={onHistory}
          onFocus={(a, project) => { const id = resolveAgent(a, project); if (id) selectNode(id); }} />
        {activeSession && (
          <button className="cm-float cm-livebar" onClick={onHistory} title={tr("Voir le détail dans l'historique")}>
            <i />{tr("workflow en cours")}
            <span>{activeSession.agents.filter((a) => a.status === "running").map((a) => a.agent).join(", ")}</span>
            {activeSession.prompt && <em>{tr`« ${activeSession.prompt.slice(0, 70)}${activeSession.prompt.length > 70 ? "…" : ""} »`}</em>}
            <b>{tr("Historique →")}</b>
          </button>
        )}
        {graph.stats.agents === 0 && (
          <div className="cm-float cm-hint">{tr("Aucun agent dans .claude/agents — ")}{readOnly ? tr("lance crewmap sans --read-only pour en créer.") : <>{tr("appuie sur ")}<kbd>N</kbd>{tr(" pour créer le premier.")}</>}</div>
        )}
      </div>

      <aside className="cm-panel">
        {selected?.kind === "nodes" ? (
          <div className="cm-panel-body">
            <div className="cm-kind"><span className="dot" />{tr("sélection")}</div>
            <h2>{selected.ids.length}{tr(" éléments")}</h2>
            <div className="cm-linklist">
              {selected.ids.map((id) => (
                <button key={id} className="cm-linkrow" onClick={() => selectNode(id)}>
                  <span>{id.replace(/^mcp:/, "")}</span><span className="cm-muted small">{nodeById.get(id)?.kind ?? ""}</span>
                </button>
              ))}
            </div>
            <div className="cm-row-actions">
              <button className="cm-btn sm" onClick={copySelection}>{tr("Copier ")}<kbd>⌘C</kbd></button>
              {!readOnly && <button className="cm-btn sm" onClick={paste}>{tr("Coller ")}<kbd>⌘V</kbd></button>}
            </div>
            <p className="cm-muted small">{tr("Glisse un des nœuds pour déplacer toute la sélection. ⇧ + clic ajoute ou retire un nœud ; Échap désélectionne. Seuls les agents et les skills du projet se copient.")}</p>
          </div>
        ) : selected?.kind === "project" && graph.projects?.some((p) => p.key === selected.key) ? (
          <ProjectPanel project={graph.projects.find((p) => p.key === selected.key)} graph={graph} readOnly={readOnly}
            onColor={(c) => setFrameColor(selected.key, c)} onSelect={selectNode}
            onNewAgent={() => setModal({ type: "agent", project: selected.key })} />
        ) : selected?.kind === "node" && selected.id === MAIN && showMain && !nodeById.has(MAIN) ? (
          <MainPanel graph={graph} live={live} onSelect={selectNode} />
        ) : selNode?.kind === "agent" && canEdit(selNode) && editingSel ? (
          <AgentEditor key={selNode.id} n={selNode} graph={graph} onLink={startLink} onMove={readOnly ? undefined : (id, key) => moveRef.current(id, key)} onSelectEdge={(id) => setSelected({ kind: "edge", id })}
            onNewRes={(type) => setModal(type === "skill" ? { type: "skill", agents: [selNode.id] } : { type: "mcp" })}
            removeEdge={removeEdge} done={done} fail={fail} onDeleted={() => setSelected(null)} onRenamed={onRenamed} />
        ) : selNode?.kind === "skill" && selNode.editable && editingSel ? (
          <SkillEditor key={selNode.id} n={selNode} graph={graph} readOnly={readOnly} onSelectEdge={(id) => setSelected({ kind: "edge", id })}
            removeEdge={removeEdge} done={done} fail={fail} onDeleted={() => setSelected(null)} onRenamed={onRenamed} />
        ) : selNode?.kind === "mcp" ? (
          <McpPanel key={selNode.id} n={selNode} graph={graph} health={healthOf(selNode.label ?? selNode.id)} readOnly={readOnly} onSelectEdge={(id) => setSelected({ kind: "edge", id })}
            removeEdge={removeEdge} done={done} fail={fail} onDeleted={() => setSelected(null)}
            onEdit={() => setModal({ type: "mcp", edit: selNode })} onDeclare={() => setModal({ type: "mcp", name: selNode.label })}
            onRenamed={onRenamed} />
        ) : selNode?.kind === "missing" ? (
          <MissingPanel id={selNode.id} graph={graph} readOnly={readOnly}
            onCreate={(kind) => setModal({ type: kind, name: selNode.id,
              agents: graph.edges.filter((e) => e.to === selNode.id && e.type === "skill").map((e) => e.from) })} />
        ) : selNode ? (
          <NodePanel n={selNode} graph={graph} teamColor={teamColor} readOnly={readOnly} onSelectEdge={(id) => setSelected({ kind: "edge", id })}
            onEdit={(selNode.kind === "agent" ? canEdit(selNode) : selNode.kind === "skill" && selNode.editable) ? () => openEditor(selNode.id) : null} />
        ) : selectedEdge ? (
          <EdgePanel e={selectedEdge} readOnly={readOnly} editable={edgeWritable(nodeById.get(selectedEdge.from), selectedEdge)}
            targetKind={nodeById.get(selectedEdge.to)?.kind}
            onRemove={() => removeEdge(selectedEdge)} onSelect={selectNode}
            onDeclare={async (type) => { try { done(await api.addLink({ from: selectedEdge.from, to: selectedEdge.to, type })); setSelected(null); } catch (err) { fail(err); } }} />
        ) : (
          <Overview graph={graph} health={health} errors={errors} readOnly={readOnly} onPick={(id) => selectNode(id, true)} onNew={(type = "agent") => setModal({ type })} />
        )}
      </aside>

      {modal?.type === "agent" && (
        <NewAgentModal graph={graph} initialName={modal.name} initialProject={modal.project} onClose={() => setModal(null)}
          onCreated={(r, name, project) => { done(r); setModal(null); pendingSel.current = { name, project: project ?? "" }; }} fail={fail} />
      )}
      {modal?.type === "skill" && (
        <NewSkillModal graph={graph} initialName={modal.name} initialAgents={modal.agents ?? []} onClose={() => setModal(null)}
          onCreated={(r, name) => { done(r); setModal(null); setTimeout(() => selectNode(name), 150); }} fail={fail} />
      )}
      {modal?.type === "mcp" && (
        <McpModal graph={graph} edit={modal.edit} initialName={modal.name} onClose={() => setModal(null)}
          onSaved={(r, name) => { done(r); setModal(null); setTimeout(() => selectNode(`mcp:${name}`), 150); }} fail={fail} />
      )}
      {modal?.type === "link" && (
        <NewLinkModal from={modal.from} to={modal.to} graph={graph} onClose={() => setModal(null)}
          onCreated={(r) => { done(r); setModal(null); }} fail={fail} />
      )}
    </div>
  );
}

/** Menu du bouton « + » d'un agent : le relier à un autre agent (calls / next), ou en créer un. */
function PlusMenu({ plus, graph, agent, onClose, onLinkAgent, onNew, onPoint }) {
  const ref = useRef(null);
  useEffect(() => {
    const away = (e) => { if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.(".cm-plus-btn")) onClose(); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [onClose]);
  useEffect(() => { ref.current?.querySelector("button:not(:disabled)")?.focus({ preventScroll: true }); }, [plus.id]);
  const linked = (id) => graph.edges.some((e) => e.from === agent.id && e.to === id && ["calls", "next", "spawn"].includes(e.type) && e.source !== "deduced");
  const agents = graph.nodes.filter((n) => n.kind === "agent" && n.id !== agent.id);
  return (
    <div ref={ref} className="cm-float cm-plusmenu" style={{ left: plus.x, top: plus.y }} role="menu" aria-label={tr`Relier ${agent.id} à un agent`}
      onMouseLeave={() => onPoint(null)}>
      <h4>{tr`Relier ${agent.id} à…`}</h4>
      {agents.length ? agents.map((a) => (
        <button key={a.id} type="button" role="menuitem" disabled={linked(a.id)} onClick={() => onLinkAgent(a.id)}
          onMouseEnter={() => onPoint(a.id)} onFocus={() => onPoint(a.id)}>
          <i aria-hidden="true">→</i>{a.id}{linked(a.id) && <small>{tr("déjà relié")}</small>}
        </button>
      )) : <p className="cm-muted">{tr("Aucun autre agent.")}</p>}
      <button type="button" role="menuitem" className="new" onClick={onNew}><i aria-hidden="true">+</i>{tr("Nouvel agent")}</button>
    </div>
  );
}

function Legend({ pal, flow, main }) {
  const rows = [...(flow ? [[RUN_GREEN, null, 3, tr("flux du prompt en cours")]] : []), [pal.certain, null, 2.5, tr("certain : outil Agent()")], [pal.declared, null, 3, tr("déclaré : calls → / next »")], [pal.deduced, "10 6", 2, tr("déduit du texte")],
    ...(main ? [[pal.certain, "3 4", 1.8, tr("session principale (au survol)")]] : [])];
  return (
    <div className="cm-float cm-legend">
      <span className="t">{tr("Liens")}</span>
      {rows.map(([c, d, w, t]) => (
        <div key={t}><svg width="36" height="10"><line x1="0" y1="5" x2="36" y2="5" stroke={c} strokeWidth={w} strokeDasharray={d ?? undefined} /></svg>{t}</div>
      ))}
    </div>
  );
}

// ---------- Panneaux ----------

/** L'agent principal : la session Claude Code elle-même, qui décide de déléguer. */
function MainPanel({ graph, live, onSelect }) {
  const agents = graph.nodes.filter((n) => n.kind === "agent");
  const active = live?.sessions?.length ?? 0;
  return (
    <div className="cm-panel-body">
      <div className="cm-kind"><span className="dot" />{tr("agent principal")}</div>
      <h2>{tr("Session principale")}</h2>
      <p className="cm-lead">{tr("L'IA à qui tu écris dans Claude Code, depuis l'éditeur ou le terminal. C'est elle qui reçoit le prompt et décide de déléguer à un sous-agent avec l'outil ")}<code>Agent</code>.</p>
      <dl>
        <dt>{tr("En ce moment")}</dt><dd>{active ? tr`${active} session${active > 1 ? "s" : ""} active${active > 1 ? "s" : ""}` : tr("aucune session active")}</dd>
        <dt>{tr("Rôle")}</dt><dd>{tr("celui de Claude Code par défaut, ou celui d'un agent lancé avec ")}<code>{tr("claude --agent nom")}</code></dd>
      </dl>
      <h3>{tr("Quand délègue-t-elle ?")}</h3>
      <ul className="cm-bullets">
        <li>{tr("quand tu le demandes : « utilise le reviewer pour… » ;")}</li>
        <li>{tr("d'elle-même, quand la tâche correspond à la ")}<b>description</b>{tr(" d'un sous-agent : écris-la comme « quand m'appeler » ;")}</li>
        <li>{tr("vers un agent intégré de Claude Code (")}<code>Explore</code>, <code>Plan</code>, <code>general-purpose</code>{tr("), même sans agent à toi.")}</li>
      </ul>
      <h3>{tr("Sous-agents qu'elle peut appeler · ")}{agents.length}</h3>
      {agents.length ? (
        <div className="cm-linklist">
          {agents.map((a) => (
            <button key={a.id} className="cm-linkrow" onClick={() => onSelect(a.id)} title={a.description || undefined}>
              <span>→ {a.id}</span><span className="cm-muted small">{a.description ? (a.description.length > 48 ? a.description.slice(0, 48) + "…" : a.description) : tr("sans description")}</span>
            </button>
          ))}
        </div>
      ) : <p className="cm-muted small">{tr("Aucun agent dans .claude/agents : elle n'utilisera que les agents intégrés.")}</p>}
      <p className="cm-muted small">{tr("Un sous-agent peut à son tour en appeler d'autres, jusqu'à trois niveaux par défaut. En direct, les délégations partent de ce nœud quand la session n'a pas été lancée avec ")}<code>--agent</code>.</p>
    </div>
  );
}

/** Skills ou serveurs MCP du projet : un fichier chacun, partagé par les agents qui l'ont dans leur config. */
/** Panneau d'un projet sélectionné (clic sur le bandeau de son cadre) : couleur, agents, nouvel agent. */
/**
 * Relier ses agents avec Claude. Au premier lancement dans un dossier qui a au moins deux agents et pas encore la
 * skill /crewmap-link, une fenêtre d'accueil explique les étapes et propose de l'installer ; ensuite un bandeau
 * garde l'offre dans la barre d'outils. Rien n'est écrit sans un clic ; « Plus tard » cache les deux pour ce dossier.
 * Une fois installée, la fenêtre (ou le bandeau) dit quoi faire ensuite : taper la commande dans Claude Code.
 */
function SetupBanner({ graph, done, fail }) {
  const key = `crewmap-setup-later:${graph.root}`;
  const [status, setStatus] = useState(null);
  const [later, setLater] = useState(() => localStorage.getItem(key) === "1");
  const nextKey = `crewmap-setup-next:${graph.root}`;
  const [next, setNext] = useState(() => localStorage.getItem(nextKey) === "1");
  const welcomeKey = `crewmap-welcome:${graph.root}`;
  const [welcome, setWelcome] = useState(() => localStorage.getItem(welcomeKey) !== "1");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const agents = graph.stats?.agents ?? graph.nodes.filter((n) => n.kind === "agent").length;
  useEffect(() => { api.setupStatus().then(setStatus).catch(() => setStatus(null)); }, [graph]);
  if (!status) return null;
  // Commande et dossier de l'outil choisi dans l'en-tête : /crewmap-link, ou $crewmap-link dans Codex.
  const cmd = status.command ?? `/${status.name}`;
  const tool = status.tool ?? "Claude Code";
  const dir = status.paths.project.match(/(\.[a-z]+\/(?:config\/)?skills)\//)?.[1] ?? ".claude/skills";
  const offer = !status.project && !status.global && !later && agents >= 2;
  const copy = async () => { try { await navigator.clipboard.writeText(cmd); setCopied(true); } catch { /* sans presse-papiers */ } };
  const closeWelcome = () => { localStorage.setItem(welcomeKey, "1"); setWelcome(false); };
  const gotIt = () => { localStorage.removeItem(nextKey); setNext(false); closeWelcome(); };
  const notNow = () => { localStorage.setItem(key, "1"); setLater(true); closeWelcome(); };
  const install = async (scope) => {
    setBusy(true);
    try {
      done(await api.installSetup(scope));
      localStorage.setItem(nextKey, "1"); setNext(true);
      setStatus(await api.setupStatus());
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  // La barre d'outils crée son propre repère (flou) : la fenêtre est posée sur la page elle-même.
  if (welcome && (offer || next)) {
    return createPortal(next ? (
      <Modal kicker={tr("Étape suivante")} title={tr("Skill installée")} onClose={gotIt}
        footer={<><button className="cm-btn sm" onClick={copy}>{copied ? tr("Copié") : tr("Copier la commande")}</button><button className="cm-btn primary sm" onClick={gotIt} autoFocus>{tr("Compris")}</button></>}>
        <p>{tr`Ouvre ${tool} dans ce dossier et tape :`}</p>
        <pre className="cm-cmd">{cmd}</pre>
        <p>{tr("Il lit tous tes agents, skills et serveurs MCP, dit qui fait quoi, reconnaît les workflows et propose les liens. Il n'écrit que ce que tu valides, et ⌘Z sur la carte annule.")}</p>
      </Modal>
    ) : (
      <Modal kicker={tr("Premier lancement")} title={tr("Relie tes agents entre eux")} onClose={closeWelcome}
        footer={<>
          <button className="cm-btn ghost sm" onClick={notNow}>{tr("Plus tard")}</button>
          <span className="grow" />
          <button className="cm-btn sm" disabled={busy} onClick={() => install("global")} title={status.paths.global}>{tr("Pour tous mes projets")}</button>
          <button className="cm-btn primary sm" disabled={busy} onClick={() => install("project")} title={status.paths.project} autoFocus>{tr("Installer dans ce projet")}</button>
        </>}>
        <div className="cm-welcome-tool"><span>{tr("Outil utilisé dans ce dossier :")}</span><HarnessPicker h={graph.harness} compact /></div>
        <p>{tr`${agents} agents dans ce dossier. Pour que ton agent IA les relie :`}</p>
        <ol className="cm-steps">
          <li>{tr("Installe la skill ")}<code>{cmd}</code>{tr` : un seul fichier, dans ${dir}/.`}</li>
          <li>{tr`Dans ${tool} ouvert dans ce dossier, tape `}<code>{cmd}</code>.</li>
          <li>{tr("Il dit qui fait quoi, reconnaît les workflows et propose les liens entre agents, skills et serveurs MCP. Il n'écrit que ce que tu valides.")}</li>
        </ol>
        <p className="cm-muted small">{tr("crewmap ne lance jamais d'IA : c'est toi qui tapes la commande. Pas le bon outil ? Change-le ci-dessus, ou plus tard en haut de la page.")}</p>
      </Modal>
    ), document.body);
  }
  if (next) {
    return (
      <div className="cm-setupbar" role="region" aria-label={tr("Relier les agents avec Claude")}>
        <span className="txt"><b>{tr("Skill installée.")}</b>{tr` Maintenant, dans ${tool} ouvert dans ce dossier, tape `}<code>{cmd}</code>{tr(" : il dit qui fait quoi, propose les liens et les workflows, et n'écrit que ce que tu valides.")}</span>
        <button className="cm-btn primary sm" onClick={copy}>{copied ? tr("Copié") : tr("Copier la commande")}</button>
        <button className="cm-btn ghost sm" onClick={gotIt}>{tr("Compris")}</button>
      </div>
    );
  }
  if (!offer) return null;
  return (
    <div className="cm-setupbar" role="region" aria-label={tr("Relier les agents avec Claude")}>
      <span className="txt"><b>{agents}{tr(" agents à relier ?")}</b>{tr(" La skill ")}<code>{cmd}</code>{tr(" fait lire tous tes agents, skills et serveurs MCP à ton agent IA : il dit qui fait quoi, propose les liens et les workflows, et n'écrit que ce que tu valides.")}</span>
      <button className="cm-btn primary sm" disabled={busy} onClick={() => install("project")} title={status.paths.project}>{tr("Installer dans ce projet")}</button>
      <button className="cm-btn sm" disabled={busy} onClick={() => install("global")} title={status.paths.global}>{tr("Pour tous mes projets")}</button>
      <button className="cm-btn ghost sm" onClick={notNow}>{tr("Plus tard")}</button>
    </div>
  );
}

function ProjectPanel({ project, graph, readOnly, onColor, onSelect, onNewAgent }) {
  const agents = graph.nodes.filter((n) => n.kind === "agent" && (n.project ?? "") === project.key);
  const c = project.color;
  return (
    <div className="cm-panel-body">
      <div className="cm-kind"><span className="dot" style={c ? { background: c } : undefined} />{tr("projet")}</div>
      <h2>{project.key ? project.label : tr`${project.label} (racine)`}</h2>
      <p className="cm-muted small mono">{project.key ? `${project.key}/.claude/` : ".claude/"}</p>
      {!readOnly && (
        <>
          <h3 className="cm-h3">{tr("Couleur du cadre")}</h3>
          <div className="cm-colorgrid" role="group" aria-label={tr("Couleur du cadre")}>
            {FRAME_COLORS.map((x) => (
              <button key={x} className={x === c ? "on" : ""} style={{ background: x }} onClick={() => onColor(x)} title={x} aria-label={x} aria-pressed={x === c} />
            ))}
            <label className="custom" title={tr("Autre couleur")}><ColorInput value={c} onPick={onColor} aria-label={tr("Autre couleur")} />+</label>
          </div>
          <div className="cm-row-actions">
            <button className={`cm-btn sm ${c == null ? "on" : ""}`} onClick={() => onColor("none")}>{tr("Gris")}</button>
            {project.chosen && <button className="cm-btn ghost sm" onClick={() => onColor(null)}>{tr("Couleur par défaut")}</button>}
          </div>
        </>
      )}
      <h3 className="cm-h3">Agents · {agents.length}</h3>
      <div className="cm-linklist">
        {agents.map((n) => (
          <button key={n.id} className="cm-linkrow" onClick={() => onSelect(n.id)}><span>{n.ref ?? n.id}</span><span className="cm-muted small">{n.model ?? ""}</span></button>
        ))}
      </div>
      {!readOnly && <button className="cm-btn sm" onClick={onNewAgent}>{tr("+ Nouvel agent dans ce projet")}</button>}
      <p className="cm-muted small">{tr("Attrape le cadre n'importe où dans sa zone vide pour déplacer le projet et ses agents. Les cadres ne se chevauchent pas.")}</p>
    </div>
  );
}

function ResList({ graph, kind, title, empty, readOnly, onPick, onNew, add }) {
  const list = graph.nodes.filter((n) => n.kind === kind);
  const users = (id) => graph.edges.filter((e) => e.to === id && e.type === kind && e.source !== "deduced").map((e) => e.from);
  return (
    <>
      <h3>{title} · {list.length}</h3>
      {list.length ? (
        <div className="cm-reslist">
          {list.map((n) => {
            const u = users(n.id);
            return (
              <button key={n.id} type="button" onClick={() => onPick(n.id)} title={u.length ? tr`utilisé par ${u.join(", ")}` : tr("utilisé par aucun agent")}>
                <i aria-hidden="true">{kind === "skill" ? "◆" : "⏚"}</i><b>{n.label ?? n.id}{foreign(n, graph.harness?.current) && <span className="cm-htag">{HARNESS_LABEL[n.harness]}</span>}</b>
                <span>{u.length ? `${u.length} agent${u.length > 1 ? "s" : ""}` : tr("aucun agent")}</span>
              </button>
            );
          })}
        </div>
      ) : <p className="cm-muted small">{empty}</p>}
      {!readOnly && <button type="button" className="cm-btn sm ghost cm-resadd" onClick={onNew}>+ {add}</button>}
    </>
  );
}

function Overview({ graph, health, errors, readOnly, onPick, onNew }) {
  const s = graph.stats;
  return (
    <div className="cm-panel-body">
      <div className="cm-kind"><span className="dot" />{tr("vue d'ensemble")}</div>
      <h2>{tr("Ton équipe d'agents")}</h2>
      <div className="cm-stat-grid">
        <div className="cm-stat"><b>{s.agents}</b><span>agents</span></div>
        <div className="cm-stat"><b>{s.skills}</b><span>skills</span></div>
        <div className="cm-stat"><b>{s.mcp}</b><span>mcp</span></div>
        <div className="cm-stat"><b>{s.edges}</b><span>{tr("liens")}</span></div>
      </div>
      {!readOnly && <button className="cm-btn primary" style={{ width: "100%", justifyContent: "center", marginTop: 10 }} onClick={onNew}>{tr("+ Nouvel agent")}</button>}

      <ResList graph={graph} kind="skill" title="Skills" empty={tr("Aucune skill dans le projet.")} readOnly={readOnly} onPick={onPick} onNew={() => onNew("skill")} add={tr("Nouvelle skill")} />
      <ResList graph={graph} kind="mcp" title={tr("Serveurs MCP")} empty={tr("Aucun serveur dans .mcp.json.")} readOnly={readOnly} onPick={onPick} onNew={() => onNew("mcp")} add={tr("Nouveau serveur MCP")} />

      <h3>{tr("Problèmes · ")}{errors}{tr(" erreur")}{errors > 1 ? "s" : ""}, {graph.issues.length - errors}{tr(" avert.")}</h3>
      <Issues list={graph.issues} onPick={onPick} />

      <h3>{tr("Connexions MCP")}{health ? tr` · ${health.servers.filter((x) => x.status === "error").length} en erreur` : ""}</h3>
      <McpHealthList health={health} />

      <h3>{tr("Prise en main")}</h3>
      <div className="cm-keys">
        <kbd>{tr("clic")}</kbd><span>{tr("sur un agent, une skill ou un serveur MCP pour modifier tous ses champs ; sur un lien pour voir d'où il vient")}</span>
        <kbd>+</kbd><span>{tr("« + » à droite d'un agent : le relier à un autre agent. Skills, serveurs MCP et outils : dans la fenêtre de l'agent")}</span>
        <kbd>N</kbd><span>{tr("nouvel agent")}</span>
        <kbd>K</kbd><span>{tr("nouvelle skill")}</span>
        <kbd>M</kbd><span>{tr("nouveau serveur MCP")}</span>
        <kbd>⌫</kbd><span>{tr("supprimer le lien sélectionné")}</span>
        <kbd>F</kbd><span>{tr("tout afficher")}</span>
        <kbd>⌘ Z</kbd><span>{tr("annuler (⇧⌘Z pour rétablir) : déplacements, liens tirés, et modifications de fichiers")}</span>
        <kbd>⌘ A</kbd><span>{tr("tout sélectionner · ⇧ + clic pour choisir plusieurs nœuds")}</span>
        <kbd>⌘ C</kbd><span>{tr("copier les agents, skills ou serveurs MCP sélectionnés")}</span>
        <kbd>⌘ V</kbd><span>{tr("un agent collé devient une copie ; une skill ou un serveur MCP collé sur des agents sélectionnés y est branché, le fichier reste unique")}</span>
        <kbd>⌘ S</kbd><span>{tr("enregistrer l'agent ouvert")}</span>
        <kbd>Ctrl R</kbd><span>{tr("actualiser la page (⌘R aussi) : l'état et les brouillons sont gardés")}</span>
      </div>
    </div>
  );
}

/** Liens entrants et sortants d'un nœud, cliquables, supprimables. */
function LinkList({ id, graph, onSelectEdge, removeEdge, canRemove, agentsOnly = false }) {
  // Dans la fenêtre d'un agent, skills et serveurs MCP sont dans « Capacités » : ici, seulement les agents.
  const keep = (e) => !agentsOnly || (e.type !== "skill" && e.type !== "mcp");
  const out = graph.edges.filter((e) => e.from === id && keep(e));
  const inc = graph.edges.filter((e) => e.to === id && keep(e));
  const row = (e, other, dir) => (
    <div key={e.id} className="cm-linkrow" onClick={() => onSelectEdge(e.id)}>
      <span>{dir === "out" ? "→ " : "← "}<b>{other}</b></span>
      <span className={`t ${e.source}`}>{e.source === "deduced" ? tr("déduit") : e.type}</span>
      {canRemove?.(e) ? <button className="cm-x" title={e.source === "deduced" ? tr("Masquer") : tr("Supprimer le lien")} onClick={(ev) => { ev.stopPropagation(); removeEdge(e); }}>×</button> : <span />}
    </div>
  );
  if (!out.length && !inc.length) return <p className="cm-muted small">{tr("Aucun lien pour l’instant. Clique sur le « + » à droite de l’agent sur la carte, ou choisis un agent ci-dessous.")}</p>;
  return <div className="cm-links">{out.map((e) => row(e, e.to.replace(/^mcp:/, ""), "out"))}{inc.map((e) => row(e, e.from, "in"))}</div>;
}

function AgentEditor({ n, graph, onLink, onNewRes, onSelectEdge, removeEdge, done, fail, onDeleted, onRenamed, onMove }) {
  const confirm = useConfirm();
  const initial = useMemo(() => ({
    name: n.name ?? n.id, description: n.description ?? "", model: n.model ?? "", tools: toolsOf(n), teams: n.teams ?? [],
    skills: n.skills ?? [], mcpServers: n.mcpServers ?? [],
  }), [n]);
  const [form, setForm] = useState(initial);
  const [file, setFile] = useState(null);     // { prompt, hash }
  const [prompt, setPrompt] = useState("");
  const [extra, setExtra] = useState("");     // autres clés du frontmatter, en YAML
  const [saving, setSaving] = useState(false);

  // Brouillon : les modifications non enregistrées survivent à « Actualiser » et à la fermeture de l'onglet.
  // Il n'est repris que si le fichier n'a pas changé depuis, pour ne rien écraser.
  const dkey = `crewmap-draft:${graph.root}:agent:${n.id}`;
  const restored = useRef(false);
  const loadFile = useCallback(() => api.readAgent(n.id).then((f) => {
    setFile(f);
    const d = restored.current ? null : draft.read(dkey);
    restored.current = true;
    if (d && d.hash === f.hash) { setForm((x) => ({ ...x, ...d.form })); setPrompt(d.prompt ?? f.prompt); setExtra(d.extra ?? f.extra ?? ""); return; }
    if (d) { draft.clear(dkey); fail(new Error(tr`Brouillon de « ${n.id} » abandonné : le fichier a été modifié ailleurs entre-temps.`)); }
    setPrompt(f.prompt);
    setExtra(f.extra ?? "");
  }).catch(fail), [n.id, fail, dkey]);
  useEffect(() => { loadFile(); }, [loadFile]);

  // Champs modifiés par rapport au fichier.
  const changed = [];
  if (!n.name ? !!form.name.trim() : form.name.trim() !== n.id) changed.push("name");
  if (form.description.trim() !== initial.description) changed.push("description");
  if (form.model.trim() !== initial.model) changed.push("model");
  if (form.tools.join("\n") !== initial.tools.join("\n")) changed.push("tools");
  if (form.teams.join("\n") !== initial.teams.join("\n")) changed.push("teams");
  if (form.skills.join("\n") !== initial.skills.join("\n")) changed.push("skills");
  if (form.mcpServers.join("\n") !== initial.mcpServers.join("\n")) changed.push("mcpServers");
  if (file && prompt !== file.prompt) changed.push("prompt");
  if (file && extra !== (file.extra ?? "")) changed.push("extra");
  const nameOk = NAME_RE.test(form.name.trim());

  useEffect(() => {
    if (!file) return;
    if (changed.length) draft.write(dkey, { hash: file.hash, form, prompt, extra });
    else draft.clear(dkey);
  }, [form, prompt, extra, file]); // eslint-disable-line react-hooks/exhaustive-deps

  // Si le fichier change ailleurs et que le formulaire n'a pas été touché, on suit.
  // On compare au fichier d'avant le changement : un formulaire resté tel quel suit le nouveau fichier
  // (par exemple après un branchement fait avec le bouton « + »), et le contenu est relu pour le nouveau hash.
  const prevInitial = useRef(initial);
  const formRef = useRef(form);
  formRef.current = form;
  const untouched = useRef(true);
  untouched.current = !file || (prompt === file.prompt && extra === (file.extra ?? ""));
  useEffect(() => {
    const same = JSON.stringify(formRef.current) === JSON.stringify(prevInitial.current);
    prevInitial.current = initial;
    if (same && untouched.current) { setForm(initial); loadFile(); }
  }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!changed.length || saving || !form.description.trim() || !nameOk) return;
    const patch = { baseHash: file?.hash };
    for (const k of changed) patch[k] = k === "prompt" ? prompt : k === "extra" ? extra : typeof form[k] === "string" ? form[k].trim() : form[k];
    setSaving(true);
    try {
      const r = await api.updateAgent(n.id, patch);
      done(r);
      draft.clear(dkey);
      if (r.renamed && r.renamed !== n.id) { onRenamed?.(n.id, r.renamed); return; }
      await loadFile();
    } catch (e) { fail(e); } finally { setSaving(false); }
  };
  useHotkeys({ "mod+s": save }, [changed.join(), prompt, form, extra, file, saving]);

  const del = async () => {
    const ok = await confirm({ kicker: n.file, title: tr`Supprimer l'agent « ${n.id} » ?`, danger: true, ok: tr("Déplacer à la corbeille"),
      body: <><p>{tr("Le fichier sera déplacé dans ")}<code>.claude/.crewmap/trash/</code>{tr(", pas effacé.")}</p><CascadeNote graph={graph} id={n.id} /></>,
      note: tr("une sauvegarde de chaque fichier modifié est faite avant") });
    if (!ok) return;
    try { done(await api.deleteAgent(n.id)); draft.clear(dkey); onDeleted(); } catch (e) { fail(e); }
  };
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v?.target ? v.target.value : v }));

  return (
    <>
      <div className="cm-panel-body">
        <div className="cm-kind"><span className="dot" />agent</div>
        <h2>{n.id}</h2>
        <div className="cm-file">{n.file}</div>
        {(graph.projects?.length ?? 0) > 1 && onMove && (
          <Field label={tr("Projet")} hint={tr("déplacer l'agent dans un autre projet")}>
            <select className="cm-input mono" value={n.project ?? ""} disabled={changed.length > 0}
              title={changed.length ? tr("Enregistre ou annule tes modifications avant de déplacer l'agent.") : undefined}
              onChange={(e) => onMove(n.id, e.target.value)}>
              {graph.projects.map((p) => <option key={p.key} value={p.key}>{p.key ? p.label : tr`${p.label} (racine)`}</option>)}
            </select>
          </Field>
        )}

        {n.issues?.length > 0 && (<><h3>{tr("Problèmes")}</h3><Issues list={n.issues} /></>)}

        <h3>{tr("Définition")}</h3>
        <Field label={tr("Nom")} hint={tr("champ name")} bad={!nameOk}
          help={!nameOk ? tr("Minuscules, chiffres et tirets, par exemple « api-tester ».")
            : !n.name ? tr("Absent du fichier : enregistre pour l'ajouter. Garde le nom du fichier pour que les liens vers cet agent restent valides.")
            : form.name.trim() !== n.id ? tr("Renommer : le fichier est renommé aussi, et les liens des autres agents du projet (calls, next, Agent()) suivent le nouveau nom.") : null}>
          <input className="cm-input mono" value={form.name} onChange={set("name")} placeholder={n.id} />
        </Field>
        <Field label="Description" hint={tr("quand Claude doit l'appeler")} bad={!form.description.trim()} help={!form.description.trim() ? tr("Obligatoire : sans description, Claude Code ignore l'agent.") : null}>
          <textarea className="cm-textarea" rows={3} value={form.description} onChange={set("description")} />
        </Field>
        <Field label={tr("Modèle")} hint={tr("vide = celui de la session")}>
          <input className="cm-input mono" list="cm-models" value={form.model} onChange={set("model")} placeholder="inherit" />
          <datalist id="cm-models">{MODELS.map((m) => <option key={m} value={m} />)}</datalist>
        </Field>
        <Field label={tr("Équipes")} hint="crewmap.team">
          <TeamPicker value={form.teams} onChange={set("teams")} teams={graph.teams} />
        </Field>

        {/* Ce que l'agent peut utiliser : un clic coche ou décoche, « Enregistrer » l'écrit dans sa config.
            Une skill ou un serveur MCP reste un seul fichier, partagé par tous les agents qui le cochent. */}
        <h3>{tr("Capacités")}</h3>
        <Field label={tr("Outils")} hint={form.tools.length ? tr`${form.tools.length} sélectionné(s)` : tr("aucun = tous les outils")}>
          <ToolPicker value={form.tools} onChange={set("tools")} />
        </Field>
        <Field label="Skills" hint={tr("chargées dans son contexte")}>
          <NamePicker value={form.skills} onChange={set("skills")} options={graph.nodes.filter((x) => x.kind === "skill").map((x) => x.id)}
            color="var(--kraft)" empty={tr("Aucune skill dans le projet.")} />
          <button type="button" className="cm-link cm-res-new" onClick={() => onNewRes("skill")}>{tr("+ Nouvelle skill")}</button>
        </Field>
        <Field label={tr("Serveurs MCP")} hint="mcpServers">
          <NamePicker value={form.mcpServers} onChange={set("mcpServers")} options={graph.nodes.filter((x) => x.kind === "mcp" && x.file === ".mcp.json").map((x) => x.label)}
            color="var(--blue)" empty={tr("Aucun serveur dans .mcp.json.")} />
          <button type="button" className="cm-link cm-res-new" onClick={() => onNewRes("mcp")}>{tr("+ Nouveau serveur MCP")}</button>
        </Field>

        <h3>{tr("Liens avec les agents")}</h3>
        <LinkList id={n.id} graph={graph} onSelectEdge={onSelectEdge} removeEdge={removeEdge} agentsOnly
          canRemove={(e) => e.source === "deduced" || edgeWritable(graph.nodes.find((x) => x.id === e.from), e)} />
        <select className="cm-input cm-link-to" value="" onChange={(e) => e.target.value && onLink(n.id, e.target.value)}>
          <option value="">{tr("+ Lier ")}{n.id}{tr(" à un agent…")}</option>
          {graph.nodes.filter((x) => x.kind === "agent" && x.id !== n.id).map((x) => <option key={x.id} value={x.id}>{x.id}</option>)}
        </select>

        <h3>Prompt</h3>
        {file ? <textarea className="cm-textarea code" rows={12} value={prompt} onChange={(e) => setPrompt(e.target.value)} spellCheck={false} />
          : <div className="cm-muted small">{tr("chargement…")}</div>}

        <h3>{tr("Avancé · autres champs du frontmatter")}</h3>
        <Field label="YAML" hint="color, permissionMode, hooks, memory…"
          help={tr("Toutes les autres clés du fichier, une par ligne (« clé: valeur »). Effacer une ligne retire la clé à l'enregistrement.")}>
          <textarea className="cm-textarea code" rows={Math.max(3, extra.split("\n").length + 1)} value={extra} onChange={(e) => setExtra(e.target.value)}
            spellCheck={false} placeholder={"color: blue\npermissionMode: default"} disabled={!file} />
        </Field>

        <div className="cm-danger-zone">
          <p>{tr("Déplacer ce fichier dans la corbeille de crewmap.")}</p>
          <button className="cm-btn danger sm" onClick={del}>{tr("Supprimer l'agent")}</button>
        </div>
      </div>
      <div className="cm-actions">
        <span className={`grow ${changed.length ? "dirty" : ""}`}>{changed.length ? tr`● modifié : ${changed.join(", ")}` : tr("✓ à jour")}</span>
        {changed.length > 0 && <button className="cm-btn ghost sm" onClick={() => { setForm(initial); setPrompt(file?.prompt ?? ""); setExtra(file?.extra ?? ""); }}>{tr("Annuler")}</button>}
        <button className="cm-btn primary sm" disabled={!changed.length || saving || !form.description.trim() || !nameOk} onClick={save}>{saving ? "…" : tr("Enregistrer")} <kbd>⌘S</kbd></button>
      </div>
    </>
  );
}

function NodePanel({ n, graph, teamColor, readOnly, onSelectEdge, onEdit }) {
  const kind = n.kind === "agent" ? "agent" : n.kind === "skill" ? "skill" : tr("serveur mcp");
  return (
    <div className="cm-panel-body">
      <div className="cm-kind"><span className="dot" />{n.workflow ? "workflow" : kind}{n.scope === "global" ? " · global" : ""} · {HARNESS_LABEL[n.harness ?? "claude"]}</div>
      <h2>{n.label ?? n.id}</h2>
      {n.file && <div className="cm-file">{n.file}{n.alsoIn?.map((f) => <div key={f}>{f}</div>)}</div>}
      {n.description && <p className="cm-lead">{n.description}</p>}
      {onEdit ? (
        <button className="cm-btn primary sm" onClick={onEdit} title={tr("Ou double-clic sur le nœud")}>{tr("Modifier ")}<kbd>{tr("dbl-clic")}</kbd></button>
      ) : otherHarness(n) ? (
        <p className="cm-muted small">{tr`Fichier ${HARNESS_LABEL[n.harness]} : crewmap l'affiche et le vérifie sans le modifier. Ouvre-le dans ${HARNESS_LABEL[n.harness]} pour le changer.`}{n.kind === "agent" && n.linkable ? tr(" Les liens calls et next de la carte s'y écrivent quand même, dans le champ crewmap.") : ""}</p>
      ) : n.kind === "agent" && (
        <p className="cm-muted small">{readOnly ? tr("Lancé avec --read-only : modification désactivée.") : tr("Agent global (~/.claude) : lecture seule depuis ce projet.")}</p>
      )}
      <dl>
        {n.model && (<><dt>{tr("Modèle")}</dt><dd><code>{n.model}</code></dd></>)}
        {n.teams?.length > 0 && (<><dt>{tr("Équipes")}</dt><dd>{n.teams.map((t) => <span key={t} className="cm-team"><i style={{ background: teamColor.get(t) }} />{t}</span>)}</dd></>)}
        {n.tools?.length > 0 && (<><dt>{tr("Outils")}</dt><dd className="mono">{toolsOf(n).join(", ")}</dd></>)}
      </dl>
      <h3>{tr("Liens")}</h3>
      <LinkList id={n.id} graph={graph} onSelectEdge={onSelectEdge} />
      {n.issues?.length > 0 && (<><h3>{tr("Problèmes")}</h3><Issues list={n.issues} /></>)}
      {n.preview && (<><h3>{tr("Début du contenu")}</h3><pre className="cm-pre">{n.preview}</pre></>)}
    </div>
  );
}

function MissingPanel({ id, graph, readOnly, onCreate }) {
  const refs = graph.edges.filter((e) => e.to === id);
  return (
    <div className="cm-panel-body">
      <div className="cm-kind"><span className="dot" style={{ background: "var(--red)" }} />{tr("introuvable")}</div>
      <h2>{id}</h2>
      <p className="cm-lead">{tr("Des agents citent « ")}{id}{tr(" », mais aucun fichier ne le définit : Claude Code ne pourra pas l'utiliser.")}</p>
      <h3>{tr("Cité par")}</h3>
      <div className="cm-links">{refs.map((e) => <div key={e.id} className="cm-linkrow"><span>← <b>{e.from}</b></span><span className={`t ${e.source}`}>{e.type}</span><span /></div>)}</div>
      {!readOnly && (refs.some((e) => e.type === "skill")
        ? <button className="cm-btn primary" style={{ marginTop: 16 }} onClick={() => onCreate("skill")}>{tr("Créer la skill « ")}{id}{tr(" »")}</button>
        : <button className="cm-btn primary" style={{ marginTop: 16 }} onClick={() => onCreate("agent")}>{tr("Créer l'agent « ")}{id}{tr(" »")}</button>)}
    </div>
  );
}

function EdgePanel({ e, readOnly, editable, targetKind, onRemove, onDeclare, onSelect }) {
  const ev = e.mentions ?? [];
  const canRemove = !readOnly && (e.source === "deduced" || editable);
  const nameBtn = (id) => <button className="cm-link" style={{ font: "inherit", padding: 0 }} onClick={() => onSelect(id)}>{id.replace(/^mcp:/, "")}</button>;
  return (
    <>
      <div className="cm-panel-body">
        <div className="cm-kind"><span className="dot" />{tr("lien ")}{SOURCE_LABEL[e.source]}</div>
        <h2>{nameBtn(e.from)} → {nameBtn(e.to)}</h2>
        <dl>
          <dt>Type</dt><dd><code>{e.type}</code>{e.note && e.type !== "spawn" ? ` — ${e.note}` : ""}</dd>
          <dt>{tr("Fichier")}</dt><dd className="mono">{e.file}</dd>
          {e.evidence && (<><dt>{tr("Déclaration")}</dt><dd><code>{e.evidence}</code></dd></>)}
          {e.confidence != null && (<><dt>{tr("Confiance")}</dt><dd>{Math.round(e.confidence * 100)} %</dd></>)}
        </dl>
        {e.type === "spawn" && <p className="cm-muted small">{e.note}</p>}
        {ev.length > 0 && (<><h3>{tr("Preuve dans le texte")}</h3>{ev.map((m, k) => <Quote key={k} m={m} file={e.file} />)}</>)}
        {e.support?.length > 0 && (<><h3>{tr("Confirmé par le texte")}</h3>{e.support.map((m, k) => <Quote key={k} m={m} file={e.file} />)}</>)}
        {e.source === "deduced" && <p className="cm-muted small">{tr("Lien deviné à partir du texte : il peut être faux. Confirme-le s'il est juste (")}{targetKind === "skill" ? tr("la skill sera chargée par l'agent") : tr("calls : il lui délègue ; next : il lui passe la main après")}{tr("), masque-le sinon.")}</p>}
      </div>
      {canRemove && (
        <div className="cm-actions">
          <span className="grow">{e.source === "deduced" ? tr("masquer ne modifie aucun agent") : tr("sauvegarde avant écriture")}</span>
          {e.source === "deduced" && editable && (targetKind === "skill"
            ? <button className="cm-btn primary sm" onClick={() => onDeclare("skill")}>{tr("Confirmer : skills")}</button>
            : targetKind === "agent" && <>
                <button className="cm-btn primary sm" onClick={() => onDeclare("calls")}>{tr("Confirmer : calls →")}</button>
                <button className="cm-btn sm" onClick={() => onDeclare("next")}>next »</button>
              </>)}
          <button className="cm-btn danger sm" onClick={onRemove}>{e.source === "deduced" ? tr("Masquer") : tr("Supprimer")} <kbd>⌫</kbd></button>
        </div>
      )}
    </>
  );
}

function Quote({ m, file }) {
  return (
    <blockquote className={m.negated ? "neg" : ""}>
      {tr`« ${m.evidence} »`}
      <footer>{file}{m.line ? `:${m.line}` : " · description"}{m.verb ? tr` · verbe « ${m.verb} »` : ""}{m.negated ? tr(" · négation") : ""}</footer>
    </blockquote>
  );
}

// ---------- Fenêtres de création ----------

// Instructions écrites quand le champ est laissé vide.
const defaultPrompt = (name, description) => tr`Tu es ${name}. ${description.trim()}`;

function yamlPreview({ name, description, tools, model, teams, prompt }) {
  const q = (s) => (/^[^:#'"{}[\],&*!|>%@`]*$/.test(s) && s === s.trim() ? s : JSON.stringify(s));
  const lines = [["name", name || "…"], ["description", description.trim() ? q(description.trim()) : "…"]];
  if (tools.length) lines.push(["tools", tools.join(", ")]);
  if (model.trim()) lines.push(["model", model.trim()]);
  return (
    <>
      <span className="d">---</span>{"\n"}
      {lines.map(([k, v]) => <span key={k}><span className="k">{k}:</span> <span className="s">{v}</span>{"\n"}</span>)}
      {teams.length > 0 && <><span className="k">crewmap:</span>{"\n"}{"  "}<span className="k">team:</span> <span className="s">{teams.length === 1 ? teams[0] : `[${teams.join(", ")}]`}</span>{"\n"}</>}
      <span className="d">---</span>{"\n"}
      <span className="b">{prompt.trim() || defaultPrompt(name || "…", description)}</span>
    </>
  );
}

function NewAgentModal({ graph, initialName = "", initialProject, onClose, onCreated, fail }) {
  const projects = graph.projects ?? [];
  const multi = projects.length > 1;
  // Plusieurs projets : on choisit toujours où écrire l'agent. Ouvert depuis un cadre ou un agent, le projet est déjà proposé.
  const [f, setF] = useState({ name: initialName, description: "", model: "", tools: ["Read", "Grep", "Glob"], teams: [], prompt: "",
    project: initialProject ?? (multi ? null : "") });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  // Deux projets peuvent avoir chacun un agent du même nom : seul le projet choisi compte.
  const taken = f.project != null && graph.nodes.some((n) => (n.kind === "agent" || n.kind === "skill") && (n.ref ?? n.id) === f.name && (n.project ?? "") === f.project);
  const dir = f.project == null ? tr("choisis d'abord un projet") : `${f.project ? f.project + "/" : ""}.claude/agents/${f.name || "…"}.md`;
  const nameOk = NAME_RE.test(f.name) && !taken;
  const ok = nameOk && f.description.trim() && f.project != null;
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    const { project, ...rest } = f;
    try { onCreated(await api.createAgent({ ...rest, prompt: f.prompt.trim() ? f.prompt : defaultPrompt(f.name, f.description), model: f.model.trim(), ...(project ? { project } : {}) }), f.name, project); } catch (e) { fail(e); setBusy(false); }
  };
  return (
    <Modal wide kicker={tr("nouvel agent")} title={tr("Ajouter un agent à l'équipe")} onClose={onClose}
      footer={<>
        <span className="grow">{tr("écrit dans ")}{dir}</span>
        <button className="cm-btn ghost" onClick={onClose}>{tr("Annuler")}</button>
        <button className="cm-btn primary" disabled={!ok || busy} onClick={submit}>{busy ? tr("Création…") : tr("Créer l'agent")}</button>
      </>}>
      <div className="cm-split">
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {multi && (
            <Field label={tr("Projet")} hint={tr("dossier où l'agent est écrit")} bad={f.project == null}
              help={f.project == null ? tr`${projects.length} projets sur la carte : choisis celui de cet agent.` : null}>
              <select className={`cm-input mono ${f.project == null ? "bad" : ""}`} autoFocus={f.project == null} value={f.project ?? "\u0000"} onChange={set("project")}>
                {f.project == null && <option value={"\u0000"} disabled>{tr("— choisir un projet —")}</option>}
                {projects.map((p) => <option key={p.key} value={p.key}>{p.key ? p.label : tr`${p.label} (racine)`}</option>)}
              </select>
            </Field>
          )}
          <Field label={tr("Nom")} hint={tr("minuscules et tirets")} bad={!!f.name && !nameOk}
            help={f.name && !NAME_RE.test(f.name) ? tr("Uniquement a-z, 0-9 et « - », sans espace.") : taken ? tr("Ce nom est déjà pris.") : null}>
            <input className={`cm-input mono ${f.name && !nameOk ? "bad" : ""}`} autoFocus={f.project != null} value={f.name} placeholder="api-tester"
              onChange={(e) => set("name")(e.target.value.toLowerCase().replace(/\s+/g, "-"))} />
          </Field>
          <Field label="Description" hint={tr("Claude s'en sert pour choisir l'agent")}>
            <textarea className="cm-textarea" rows={3} value={f.description} onChange={set("description")} placeholder={tr("Teste les routes de l'API après chaque modification du serveur.")} />
          </Field>
          <Field label={tr("Modèle")} hint={tr("vide = celui de la session")}>
            <input className="cm-input mono" list="cm-models-new" value={f.model} onChange={set("model")} placeholder="inherit" />
            <datalist id="cm-models-new">{MODELS.map((m) => <option key={m} value={m} />)}</datalist>
          </Field>
          <Field label={tr("Outils")}><ToolPicker value={f.tools} onChange={set("tools")} /></Field>
          <Field label={tr("Équipes")}><TeamPicker value={f.teams} onChange={set("teams")} teams={graph.teams} /></Field>
          <Field label="Prompt" hint={tr("optionnel")}>
            <textarea className="cm-textarea code" style={{ minHeight: 90 }} rows={4} value={f.prompt} onChange={set("prompt")} placeholder={tr("Instructions de l'agent (le corps du fichier).")} />
          </Field>
        </form>
        <div className="cm-preview">
          <div className="bar"><i /><i /><i /><span>{dir}{tr(" · aperçu")}</span></div>
          <pre>{yamlPreview(f)}</pre>
        </div>
      </div>
    </Modal>
  );
}

function NewLinkModal({ from, to, graph, onClose, onCreated, fail }) {
  const [type, setType] = useState("calls");
  const [note, setNote] = useState("");
  const exists = graph.edges.some((e) => e.from === from && e.to === to && e.type === type);
  const file = graph.nodes.find((n) => n.id === from)?.file;
  const entry = note.trim() ? `"${to}: ${note.trim()}"` : to;
  const submit = async () => {
    if (exists) return;
    try { onCreated(await api.addLink({ from, to, type, note })); } catch (e) { fail(e); }
  };
  return (
    <Modal kicker={tr("nouveau lien")} title={`${from} → ${to}`} onClose={onClose}
      footer={<>
        <span className="grow">{file}</span>
        <button className="cm-btn ghost" onClick={onClose}>{tr("Annuler")}</button>
        <button className="cm-btn primary" disabled={exists} onClick={submit}>{tr("Relier")}</button>
      </>}>
      <div className="cm-radios" style={{ marginBottom: 14 }}>
        {[["calls", "calls →", tr`${from} délègue du travail à ${to} et attend le résultat.`],
          ["next", "next »", tr`Quand ${from} a fini, c'est au tour de ${to}.`]].map(([v, l, d]) => (
          <label key={v} className={`cm-radio ${type === v ? "on" : ""}`}>
            <input type="radio" name="t" checked={type === v} onChange={() => setType(v)} /><b>{l}</b><span>{d}</span>
          </label>
        ))}
      </div>
      <Field label="Note" hint={tr("optionnelle")} help={exists ? tr("Ce lien existe déjà.") : null} bad={exists}>
        <input className="cm-input" autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder={tr("ex. corriger les tests qui échouent")}
          onKeyDown={(e) => e.key === "Enter" && submit()} />
      </Field>
      <div className="cm-preview" style={{ marginTop: 4 }}>
        <pre><span className="k">crewmap:</span>{"\n"}{"  "}<span className="k">{type}:</span> <span className="s">[…, {entry}]</span></pre>
      </div>
    </Modal>
  );
}

/** Tous les serveurs vus par Claude Code dans ce projet (y compris connecteurs et serveurs personnels). */
export function McpHealthList({ health }) {
  if (!health) return <p className="cm-muted small">{tr("lecture des journaux…")}</p>;
  if (!health.servers.length) return <p className="cm-muted small">{tr("Aucun journal MCP pour ce projet : Claude Code n'y a encore connecté aucun serveur.")}</p>;
  return (
    <div className="cm-health">
      {health.servers.map((s) => (
        <div key={s.log} className={`cm-health-row ${s.status}`} title={s.message ?? undefined}>
          <i /><span className="n">{s.log}</span>
          <span className="st">{s.status === "ok" ? tr("connecté") : s.status === "error" ? (s.kind === "auth" ? tr("authentification") : tr("connexion échouée")) : s.status === "connecting" ? tr("connexion…") : tr("inconnu")}</span>
          {s.status === "error" && <div className="msg">{s.message}<small>{s.hint}</small></div>}
        </div>
      ))}
      <p className="cm-muted small" style={{ marginTop: 6 }}>{tr("D'après les journaux de Claude Code (dernière connexion de chaque serveur). crewmap ne lance aucun serveur.")}</p>
    </div>
  );
}
