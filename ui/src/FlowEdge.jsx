// Lien de la carte : courbe qui évite les collisions et qu'on peut tirer à la main.
//  - lane : rang parmi les liens entre les deux mêmes nœuds -> courbes écartées côte à côte
//  - sOff / tOff : décalage du point de départ / d'arrivée le long du bord du nœud -> pas de faisceau
//  - bend : point par lequel l'utilisateur a tiré la courbe (relatif au milieu des deux extrémités)
// On tire le lien par son étiquette (ou par la poignée carrée quand il est sélectionné) ;
// double-clic pour le remettre droit.
import { useRef } from "react";
import { BaseEdge, EdgeLabelRenderer, useReactFlow } from "@xyflow/react";

const LANE_GAP = 26;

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
  return (
    <>
      <BaseEdge id={id} path={geo.path} style={style} markerEnd={markerEnd} interactionWidth={interactionWidth ?? 20} />
      {(data.label || showHandle) && (
        <EdgeLabelRenderer>
          <div className={`cm-edge-label nodrag nopan ${selected ? "sel" : ""} ${data.onBend ? "grab" : ""}`}
            style={{ transform: `translate(-50%, -50%) translate(${geo.label.x}px, ${geo.label.y}px)`, opacity: data.labelOpacity ?? 1,
              color: data.labelColor, background: data.labelBg, fontWeight: data.labelWeight, borderColor: selected ? data.labelColor : "transparent", zIndex: data.z ?? 0 }}
            onPointerDown={onPointerDown} onDoubleClick={reset}
            title={data.onBend ? "Glisser pour tirer le lien · double-clic pour le remettre droit" : undefined}>
            {data.label ?? <i className="cm-edge-knob" />}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
