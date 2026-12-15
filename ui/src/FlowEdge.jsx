// Lien de la carte : courbe qui évite les collisions et qu'on peut tirer à la main.
//  - lane : rang parmi les liens entre les deux mêmes nœuds -> courbes écartées côte à côte
//  - sOff / tOff : décalage du point de départ / d'arrivée le long du bord du nœud -> pas de faisceau
//  - bend : point par lequel l'utilisateur a tiré la courbe (relatif au milieu des deux extrémités)
// On tire le lien par son étiquette (ou par la poignée carrée quand il est sélectionné) ;
// double-clic pour le remettre droit.
import { useRef, useState } from "react";
import { BaseEdge, EdgeLabelRenderer, useReactFlow, useStore } from "@xyflow/react";
import { tr } from "./i18n.js";

const LANE_GAP = 26;
// Quand on dézoome, on épaissit le trait d'autant : il garde au moins sa largeur à l'écran
// au lieu de devenir un fil (la flèche suit, ses dimensions sont en largeurs de trait).
const zoomSelector = (s) => s.transform[2];
// Contour couleur fond sous chaque lien, comme une route sur une carte : il le détache de la grille et des autres liens.
const CASING = 3;

/** Géométrie du lien : chemin SVG et point où poser l'étiquette et la poignée. */
export function edgeGeometry({ sourceX, sourceY, targetX, targetY, lane = 0, sOff = 0, tOff = 0, bend = null }) {
  const S = { x: sourceX, y: sourceY + sOff };
  const T = { x: targetX, y: targetY + tOff };
  const M = { x: (S.x + T.x) / 2, y: (S.y + T.y) / 2 };
  if (bend) {
    // Quadratique qui passe par le point tiré à mi-parcours : C = 2P - M.
    const P = { x: M.x + bend.dx, y: M.y + bend.dy };
    const C = { x: 2 * P.x - M.x, y: 2 * P.y - M.y };
    return { path: `M${S.x},${S.y} Q${C.x},${C.y} ${T.x},${T.y}`, label: P, mid: M };
  }
  // Courbe en S horizontale (départ à droite, arrivée à gauche), écartée de sa voisine par `lane`.
  const dx = T.x - S.x, dy = T.y - S.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;           // normale à la corde
  // Lien vers l'arrière (cible à gauche) : boucle courte bombée sur le côté, au lieu d'un grand S hors écran.
  const back = dx < 0;
  const k = back ? 70 : Math.max(50, Math.abs(dx) * 0.5);
  const off = lane * LANE_GAP * 1.6 + (back ? 40 + len * 0.18 : 0);
  const c1 = { x: S.x + k + nx * off, y: S.y + ny * off };
  const c2 = { x: T.x - k + nx * off, y: T.y + ny * off };
  const label = { x: (S.x + 3 * c1.x + 3 * c2.x + T.x) / 8, y: (S.y + 3 * c1.y + 3 * c2.y + T.y) / 8 };
  return { path: `M${S.x},${S.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${T.x},${T.y}`, label, mid: M };
}

export default function FlowEdge(props) {
  const { id, style, markerEnd, data = {}, selected, interactionWidth } = props;
  const { screenToFlowPosition } = useReactFlow();
  const geo = edgeGeometry({ ...props, ...data });
  const drag = useRef(null);
  // Survol : on garde le bouton affiché un instant, le temps d'aller du trait au bouton.
  const [hover, setHover] = useState(false);
  const leave = useRef(null);
  const enter = () => { clearTimeout(leave.current); setHover(true); };
  const exit = () => { leave.current = setTimeout(() => setHover(false), 250); };
  const zoom = useStore(zoomSelector);
  const grow = zoom < 1 ? 1 / zoom : 1;
  const width = (style?.strokeWidth ?? 2) * grow;
  const stroke = { ...style, strokeWidth: width };
  if (style?.strokeDasharray) stroke.strokeDasharray = String(style.strokeDasharray).split(/[\s,]+/).map((n) => +n * grow).join(" ");

  // Tirer : on suit le pointeur ; un clic sans mouvement sélectionne simplement le lien.
  const onPointerDown = (e) => {
    if (e.button !== 0 || !data.onBend) return;
    e.stopPropagation();
    e.preventDefault();
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
    const move = (ev) => {
      const d = drag.current;
      if (!d) return;
      if (!d.moved && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < 3) return;
      d.moved = true;
      const p = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      data.onBend(id, { dx: Math.round(p.x - geo.mid.x), dy: Math.round(p.y - geo.mid.y) }, false);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      const d = drag.current;
      drag.current = null;
      if (d?.moved) data.onBend(id, null, true); // fin du geste : on enregistre
      else data.onSelect?.(id);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };
  const reset = (e) => { e.stopPropagation(); data.onBend?.(id, undefined, true); };

  const showHandle = data.onBend && (selected || data.bend);
  const showTools = hover && data.onDelete;
  return (
    <>
      <g onMouseEnter={enter} onMouseLeave={exit}>
        <path d={geo.path} className="cm-edge-casing" fill="none"
          style={{ strokeWidth: width + CASING * 2 * grow, opacity: style?.opacity ?? 1 }} />
        <BaseEdge id={id} path={geo.path} style={stroke} markerEnd={markerEnd} interactionWidth={interactionWidth ?? 20} />
      </g>
      {showTools && (
        <EdgeLabelRenderer>
          <div className="cm-edge-tools nodrag nopan" onMouseEnter={enter} onMouseLeave={exit}
            style={{ transform: `translate(-50%, -100%) translate(${geo.label.x}px, ${geo.label.y - 14}px)` }}>
            <button type="button" title={tr("Supprimer ce lien")} aria-label={tr("Supprimer ce lien")}
              onClick={(e) => { e.stopPropagation(); setHover(false); data.onDelete(); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
              </svg>
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
      {(data.label || showHandle) && (
        <EdgeLabelRenderer>
          <div className={`cm-edge-label nodrag nopan ${selected ? "sel" : ""} ${data.onBend ? "grab" : ""}`}
            style={{ transform: `translate(-50%, -50%) translate(${geo.label.x}px, ${geo.label.y}px)`, opacity: data.labelOpacity ?? 1,
              color: data.labelColor, background: data.labelBg, fontWeight: data.labelWeight, borderColor: selected ? data.labelColor : "transparent", zIndex: data.z ?? 0 }}
            onPointerDown={onPointerDown} onDoubleClick={reset} onMouseEnter={enter} onMouseLeave={exit}
            title={data.onBend ? tr("Glisser pour tirer le lien · double-clic pour le remettre droit") : undefined}>
            {data.label ?? <i className="cm-edge-knob" />}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
