import { api } from "./api.js";
import { tr } from "./i18n.js";
import { useToast } from "./ui.jsx";
import { HARNESS_LABEL } from "./shared.js";

/**
 * Outil d'agents utilisé dans ce dossier : détecté au lancement (celui qui a le plus d'agents), corrigé ici
 * s'il se trompe. « Auto » revient à la détection. Le choix est gardé hors du projet (~/.config/crewmap).
 */
export function HarnessPicker({ h, readOnly, compact }) {
  const toast = useToast();
  const pick = async (v) => {
    try {
      const r = await api.setHarness(v || null);
      toast({ text: v ? tr`Outil : ${HARNESS_LABEL[r.current]}.` : tr`Outil détecté : ${HARNESS_LABEL[r.current]}.` });
    } catch (e) { toast({ kind: "error", text: e.message }); }
  };
  return (
    <label className={`cm-harness ${compact ? "compact" : ""}`} title={tr("Outil d'agents utilisé dans ce dossier : il décide où va la skill, quels nœuds sont marqués d'un autre outil, et si la session principale s'affiche. Détecté au lancement ; change-le s'il se trompe.")}>
      <span>{tr("outil")}</span>
      <select value={h.chosen ?? ""} disabled={readOnly} onChange={(e) => pick(e.target.value)} aria-label={tr("Outil d'agents utilisé dans ce dossier")}>
        <option value="">{tr`${HARNESS_LABEL[h.detected]} · détecté`}</option>
        {Object.entries(HARNESS_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  );
}

