// Composants et utilitaires partagés entre les pages.
import { tr, lang, locale } from "./i18n.js";

export function Issues({ list, onPick }) {
  if (!list.length) return <p className="cm-muted">{tr("Aucun problème détecté.")}</p>;
  return (
    <ul className="cm-issues">
      {list.map((i, k) => (
        <li key={k} className={i.severity} onClick={() => onPick?.(i.node)}>
          <b>{i.severity === "error" ? tr("Erreur") : tr("Attention")}</b>{i.node ? ` · ${i.node}` : ""}
          <div>{i.message}</div>
          {i.file && <code>{i.file}{i.line ? `:${i.line}` : ""}</code>}
        </li>
      ))}
    </ul>
  );
}

export function duration(start, end) {
  if (!start || !end) return null;
  const ms = new Date(end) - new Date(start);
  if (!(ms >= 0)) return null;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0).replace(".", lang === "fr" ? "," : ".")} s`;
  const m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000);
  return `${m} min${s ? ` ${s} s` : ""}`;
}

export function when(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleString(locale, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

const LINK_LABEL = { calls: "calls →", next: "next »", spawn: "Agent()", skill: "skills", mcp: "mcp" };

/**
 * Ce que la suppression d'un élément emporte avec elle : les liens écrits vers lui dans les autres agents
 * (retirés de leurs fichiers, avec sauvegarde) et, pour un agent, ses propres liens (partis avec son fichier).
 * Doit rester identique à cutIncoming() côté serveur.
 */
export function CascadeNote({ graph, id }) {
  const incoming = graph.edges.filter((e) => e.to === id && e.from !== id && e.source !== "deduced");
  const node = (x) => graph.nodes.find((n) => n.id === x);
  const cut = incoming.filter((e) => node(e.from)?.scope === "project");
  const kept = incoming.filter((e) => node(e.from)?.scope !== "project");
  const own = graph.edges.filter((e) => e.from === id && e.source !== "deduced");
  if (!cut.length && !kept.length && !own.length) return <p className="cm-muted">{tr("Aucun lien à retirer.")}</p>;
  return (
    <div className="cm-cascade">
      {cut.length > 0 && (<>
        <p>{tr("Les liens vers lui seront aussi retirés de ")}{new Set(cut.map((e) => e.from)).size > 1 ? tr("ces agents") : tr("cet agent")}{tr(" :")}</p>
        <ul>{cut.map((e) => <li key={e.id}><b>{e.from}</b> <span>{LINK_LABEL[e.type] ?? e.type}</span> <s>{e.to.replace(/^mcp:/, "")}</s></li>)}</ul>
      </>)}
      {own.length > 0 && <p className="cm-muted">{tr("Ses propres liens (")}{own.length}{tr(") partent avec son fichier.")}</p>}
      {kept.length > 0 && <p className="cm-muted">{tr("Non modifiés (agents globaux, lecture seule) : ")}{kept.map((e) => e.from).join(", ")}.</p>}
    </div>
  );
}
