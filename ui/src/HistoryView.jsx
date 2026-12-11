import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { usePersist } from "./persist.js";
import { Robot } from "./icons.jsx";
import { duration, when } from "./common.jsx";
import { TurnFlow, TurnMessages, delegations } from "./TurnFlow.jsx";

// Rafraîchit une ressource à intervalle régulier, seulement quand l'onglet est visible.
function usePoll(url, ms) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!url) { setData(null); return; }
    let alive = true, timer;
    const load = async () => {
      if (document.visibilityState === "visible") {
        try {
          const r = await fetch(url);
          if (!r.ok) throw new Error((await r.json()).error ?? r.statusText);
          const j = await r.json();
          if (alive) { setData(j); setError(null); }
        } catch (e) { if (alive) setError(e.message); }
      }
      if (alive) timer = setTimeout(load, ms);
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [url, ms]);
  return { data, error };
}

const isRecent = (ts) => ts && Date.now() - new Date(ts) < 90_000;

// Ce qui est déplié (échanges, prompts longs, étapes d'agents), gardé dans le navigateur.
const Expand = createContext({ is: () => false, set: () => {} });
function useExpanded(key) {
  const { is, set } = useContext(Expand);
  return [is(key), (v) => set(key, v)];
}

export default function HistoryView({ root = "" }) {
  const { data: list, error } = usePoll("./api/sessions", 5000);
  const ui = root ? `crewmap-ui:${root}:` : "";
  const [current, setCurrent] = usePersist(ui && ui + "history-session", null);
  const [expanded, setExpanded] = usePersist(ui && ui + "history-open", []);
  const expand = useMemo(() => ({
    is: (k) => expanded.includes(k),
    set: (k, v) => setExpanded((l) => (v ? [...l.filter((x) => x !== k), k].slice(-300) : l.filter((x) => x !== k))),
  }), [expanded, setExpanded]);
  const sessions = list?.sessions ?? [];
  // Session gardée si elle existe encore, sinon la plus récente.
  const id = (current && (!list || sessions.some((x) => x.id === current)) ? current : null) ?? sessions[0]?.id ?? null;
  const { data: session } = usePoll(id ? `./api/sessions/${id}` : null, 4000);

  return (
    <Expand.Provider value={expand}>
    <div className="cm-history">
      <aside className="cm-sessions">
        <h2>Sessions</h2>
        <p className="cm-muted">Historique local de Claude Code pour ce projet. Rien ne quitte ta machine.</p>
        {error && <p className="cm-err">{error}</p>}
        {list && !sessions.length && <p className="cm-muted">Aucune session trouvée dans <code>{list.dir}</code>.</p>}
        <ul>
          {sessions.map((s) => (
            <li key={s.id} className={s.id === id ? "on" : ""} onClick={() => setCurrent(s.id)}>
              <div className="cm-s-title">{isRecent(s.end) && <span className="cm-live-dot" title="activité récente" />}{s.title}</div>
              <div className="cm-s-meta">{when(s.start)} · {s.prompts} prompt{s.prompts > 1 ? "s" : ""} · {s.agents} sous-agent{s.agents > 1 ? "s" : ""}</div>
            </li>
          ))}
        </ul>
      </aside>
      <section className="cm-turns cm-paper">
        {!session ? <div className="cm-loading">Choisis une session.</div> : (
          <SessionView session={session} ui={ui} />
        )}
      </section>
    </div>
    </Expand.Provider>
  );
}

/** Une session : la liste de ses échanges, puis le schéma de l'échange choisi ; les textes viennent à la demande. */
function SessionView({ session, ui }) {
  const turns = session.turns;
  const [picked, setPicked] = usePersist(ui && ui + "history-turn", null);
  const keyOf = (t) => `${session.id}:${t.start}`;
  const idx = Math.max(0, turns.findIndex((t) => keyOf(t) === picked));
  const sel = turns.findIndex((t) => keyOf(t) === picked) >= 0 ? idx : turns.length - 1; // par défaut : le dernier échange
  const t = turns[sel];
  const title = (x) => (x.kind === "command" ? x.prompt : x.prompt ?? "suite de l'exécution");
  return (
    <>
      <header className="cm-turns-head">
        <h2>{session.title ?? "Session"}</h2>
        <div className="cm-muted">{turns.length} échange{turns.length > 1 ? "s" : ""} · <code>{session.id}</code></div>
      </header>
      {turns.length > 1 && (
        <nav className="cm-xchg">
          {turns.map((x, i) => {
            const n = delegations(x).length;
            const err = x.steps.some((s) => s.status === "error");
            return (
              <button key={keyOf(x)} className={`cm-xchg-item ${i === sel ? "on" : ""} ${err ? "err" : ""}`} onClick={() => setPicked(keyOf(x))}
                title={title(x)}>
                <span className="n">{i + 1}</span>
                <span className="t">{title(x)}</span>
                <span className="m">{when(x.start)}{n ? ` · ${n} agent${n > 1 ? "s" : ""}` : ""}</span>
              </button>
            );
          })}
        </nav>
      )}
      {t && <Turn key={keyOf(t)} t={t} k={keyOf(t)} n={sel + 1} />}
    </>
  );
}

function Turn({ t, k, n }) {
  const hops = useMemo(() => delegations(t), [t]);
  const [msgs, setMsgs] = useExpanded(`msgs:${k}`);
  const [details, setDetails] = useExpanded(`details:${k}`);
  const [focus, setFocus] = useState(null);
  const pick = (id) => { setFocus(id); if (id) setMsgs(true); };
  const errors = t.steps.filter((s) => s.status === "error").length;
  return (
    <article className="cm-turn">
      <div className="cm-turn-meta">
        <span>Échange {n}</span>
        <span>· {when(t.start)}</span>
        {duration(t.start, t.end) && <span>· {duration(t.start, t.end)}</span>}
        <span>· {hops.length ? `${hops.length} délégation${hops.length > 1 ? "s" : ""}` : "sans sous-agent"}</span>
        {errors > 0 && <span className="cm-err">· {errors} erreur{errors > 1 ? "s" : ""}</span>}
      </div>
      {t.prompt && <div className="cm-turn-q" title={t.prompt}>{t.kind === "command" ? t.prompt : `« ${t.prompt.length > 160 ? t.prompt.slice(0, 160) + "…" : t.prompt} »`}</div>}

      <TurnFlow turn={t} focus={focus} onFocus={pick} />
      <div className="cm-turn-bar">
        <span className="cm-muted small">Clique sur un agent ou un lien pour lire ses messages.</span>
        <span className="cm-turn-actions">
          <button className={`cm-btn ghost sm ${msgs ? "on" : ""}`} onClick={() => { setMsgs(!msgs); if (msgs) setFocus(null); }}
            title="Consignes et réponses échangées sur le schéma">Messages</button>
          <button className={`cm-btn ghost sm ${details ? "on" : ""}`} onClick={() => setDetails(!details)}
            title="Prompt complet, outils utilisés et réponse">Détails</button>
        </span>
      </div>
      {msgs && <TurnMessages turn={t} hops={hops} focus={focus} onFocus={setFocus} />}
      {details && <TurnDetails t={t} k={k} />}
    </article>
  );
}

/** Le texte de l'échange : prompt, exécution pas à pas, extrait de la réponse. */
function TurnDetails({ t, k }) {
  const [open, setOpen] = useExpanded(`tools:${k}`);
  const [full, setFull] = useExpanded(`prompt:${k}`);
  const tools = t.steps.filter((s) => s.kind !== "agent");
  const agents = t.steps.filter((s) => s.kind === "agent");
  const collapsed = !open && tools.length > 6;
  const counts = Object.entries(tools.reduce((a, s) => ((a[s.name] = (a[s.name] ?? 0) + 1), a), {}))
    .sort((a, b) => b[1] - a[1]);
  const long = (t.prompt?.length ?? 0) > 500;

  return (
    <div className="cm-turn-details">
      {t.kind === "command" ? <div className="cm-cmd">{t.prompt}</div>
        : t.prompt ? (
          <div className="cm-prompt">
            <div className="cm-who">Prompt</div>
            <div className={`cm-prompt-text ${long && !full ? "clip" : ""}`}>{t.prompt}</div>
            {long && <button className="cm-link" onClick={() => setFull(!full)}>{full ? "Réduire" : "Voir tout"}</button>}
          </div>
        ) : <div className="cm-muted">Suite de l'exécution précédente</div>}

      {t.steps.length > 0 && (
        <div className="cm-exec">
          <div className="cm-who">Exécution</div>
          {collapsed ? (
            <>
              {agents.map((s) => <Step key={s.id} s={s} />)}
              <div className="cm-tool-sum">
                {counts.map(([n, c]) => <span key={n} className="cm-pill">{short(n)} ×{c}</span>)}
                <button className="cm-link" onClick={() => setOpen(true)}>Voir les {tools.length} appels d'outils</button>
              </div>
            </>
          ) : (
            <>
              {t.steps.map((s) => <Step key={s.id} s={s} />)}
              {tools.length > 6 && <button className="cm-link" onClick={() => setOpen(false)}>Regrouper les outils</button>}
            </>
          )}
        </div>
      )}

      {t.answer && (
        <div className="cm-answer">
          <div className="cm-who">Réponse (extrait)</div>
          <div>{t.answer}</div>
        </div>
      )}
    </div>
  );
}

const short = (name) => (name?.startsWith("mcp__") ? name.split("__").slice(1).join(" · ") : name);

function Status({ s }) {
  if (s.status === "error") return <span className="cm-st err" title="erreur">✕</span>;
  if (s.status === "stopped") return <span className="cm-st stop" title="interrompu : aucune fin enregistrée">◌</span>;
  if (s.status === "running") return <span className="cm-st run" title="en cours ou sans résultat">●</span>;
  return <span className="cm-st ok" title="terminé">✓</span>;
}

function Step({ s }) {
  const [open, setOpen] = useExpanded(`step:${s.id}`);
  if (s.kind === "agent") {
    const state = s.status === "error" ? "invalid" : s.status === "running" ? "run" : "done";
    return (
      <div className={`cm-agent-step ${s.status}`}>
        <div className="cm-agent-row">
          <Robot size={30} state={state} />
          <div className="cm-agent-main">
            <div><b>{s.agentType}</b> <span className="cm-muted">{s.summary}</span></div>
            <div className="cm-muted small">
              {[s.resumed ? "↺ reprise" : null, s.status === "stopped" ? "interrompu" : null, s.model, s.depth ? `niveau ${s.depth}` : null, s.background ? "arrière-plan" : null, duration(s.start, s.end)].filter(Boolean).join(" · ")}
            </div>
          </div>
          <Status s={s} />
        </div>
        {s.steps?.length > 0 && (
          <div className="cm-sub-steps">
            <button className="cm-link" onClick={() => setOpen(!open)}>{open ? "Masquer" : "Voir"} ses {s.steps.length} étape{s.steps.length > 1 ? "s" : ""}</button>
            {open && s.steps.map((x) => <Step key={x.id} s={x} />)}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={`cm-tool-step ${s.kind}`}>
      <Status s={s} />
      <span className="cm-tool-name">{short(s.name)}</span>
      <span className="cm-tool-sum-text">{s.summary}</span>
      <span className="cm-muted small">{duration(s.start, s.end)}</span>
    </div>
  );
}
