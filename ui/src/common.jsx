// Composants et utilitaires partagés entre les pages.

export function Issues({ list, onPick }) {
  if (!list.length) return <p className="cm-muted">Aucun problème détecté.</p>;
  return (
    <ul className="cm-issues">
      {list.map((i, k) => (
        <li key={k} className={i.severity} onClick={() => onPick?.(i.node)}>
          <b>{i.severity === "error" ? "Erreur" : "Attention"}</b>{i.node ? ` · ${i.node}` : ""}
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
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0).replace(".", ",")} s`;
  const m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000);
  return `${m} min${s ? ` ${s} s` : ""}`;
}

export function when(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.toLocaleString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}
