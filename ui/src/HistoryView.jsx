import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { usePersist } from "./persist.js";
import { Robot } from "./icons.jsx";
import { duration, when } from "./common.jsx";
import { TurnFlow, TurnMessages, delegations } from "./TurnFlow.jsx";
import { tr, trPasted, trServer } from "./i18n.js";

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
          if (!r.ok) throw new Error(trServer((await r.json()).error) ?? r.statusText);
          const j = JSON.parse(trPasted(await r.text()));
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

// Le serveur nomme ainsi une session sans prompt ; les autres titres viennent de l'utilisateur.
const titleOf = (s) => (s.title === "Session sans titre" ? tr("Session sans titre") : s.title);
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
        <p className="cm-muted">{tr("Historique des sessions")}</p>
        {error && <p className="cm-err">{error}</p>}
        {list && !sessions.length && <p className="cm-muted">{tr("Aucune session trouvée dans ")}<code>{list.dir}</code>.</p>}
        <ul>
          {sessions.map((s) => (
            <li key={s.id} className={s.id === id ? "on" : ""} onClick={() => setCurrent(s.id)}>
              <div className="cm-s-title">{isRecent(s.end) && <span className="cm-live-dot" title={tr("activité récente")} />}{titleOf(s)}</div>
              <div className="cm-s-meta">{when(s.start)} · {s.prompts} prompt{s.prompts > 1 ? "s" : ""} · {s.agents}{tr(" sous-agent")}{s.agents > 1 ? "s" : ""}</div>
            </li>
          ))}
        </ul>
      </aside>
      <section className="cm-turns cm-paper">
        {!session ? <div className="cm-loading">{tr("Choisis une session.")}</div> : (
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
  const [filter, setFilter] = usePersist(ui && ui + "history-filter", { q: "", agent: "", agents: false, errors: false });
  const f = { q: "", agent: "", agents: false, errors: false, ...filter };
  const set = (patch) => setFilter({ ...f, ...patch });
  const keyOf = (t) => `${session.id}:${t.start}`;
  const title = (x) => (x.kind === "command" ? x.prompt : x.prompt ?? tr("suite de l'exécution"));

  // Ce qu'on sait de chaque échange pour le filtrer : agents appelés, erreurs (à tous les niveaux), texte.
  const info = useMemo(() => turns.map((x, i) => {
    const hops = delegations(x);
    const all = [];
    const walk = (steps) => steps?.forEach((s) => { all.push(s); walk(s.steps); });
    walk(x.steps);
    const text = [x.prompt, x.reply ?? x.answer, ...all.flatMap((s) => [s.agentType, s.name, s.summary, s.task, s.reply])]
      .filter(Boolean).join("\n").toLowerCase();
    return { x, i, hops, agents: [...new Set(hops.map((h) => h.s.agentType))], err: all.some((s) => s.status === "error"), text };
  }), [turns]);
  const agentList = useMemo(() => [...new Set(info.flatMap((e) => e.agents))].sort(), [info]);
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = info.filter((e) => (!f.agents || e.hops.length > 0) && (!f.errors || e.err)
    && (!f.agent || e.agents.includes(f.agent)) && words.every((w) => e.text.includes(w)));
  const active = words.length > 0 || f.agent || f.agents || f.errors;

  // Échange ouvert : celui choisi s'il passe le filtre, sinon le dernier qui passe.
  const cur = shown.find((e) => keyOf(e.x) === picked) ?? shown.at(-1) ?? null;
  return (
    <>
      <header className="cm-turns-head">
        <h2>{titleOf(session) ?? "Session"}</h2>
        <div className="cm-muted">{turns.length}{tr(" échange")}{turns.length > 1 ? "s" : ""} · <code>{session.id}</code></div>
      </header>
      {turns.length > 0 && (
        <div className="cm-xfilter">
          <input type="search" placeholder={tr("Chercher dans les prompts, consignes, réponses…")} value={f.q}
            onChange={(e) => set({ q: e.target.value })} aria-label={tr("Filtrer les échanges")} />
          {agentList.length > 0 && (
            <select value={f.agent} onChange={(e) => set({ agent: e.target.value })} aria-label={tr("Agent utilisé")}>
              <option value="">{tr("Tous les agents")}</option>
              {agentList.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          )}
          <button className={`cm-btn ghost sm ${f.agents ? "on" : ""}`} onClick={() => set({ agents: !f.agents })}
            title={tr("Seulement les échanges qui ont délégué à des sous-agents")}>{tr("Avec sous-agents")}</button>
          <button className={`cm-btn ghost sm ${f.errors ? "on" : ""}`} onClick={() => set({ errors: !f.errors })}
            title={tr("Seulement les échanges où quelque chose a échoué")}>{tr("Erreurs")}</button>
          <span className="cm-muted small">{active ? `${shown.length} / ${turns.length}` : ""}</span>
          {active && <button className="cm-link" onClick={() => setFilter({ q: "", agent: "", agents: false, errors: false })}>{tr("Effacer les filtres")}</button>}
        </div>
      )}
      {turns.length > 1 && shown.length > 0 && (
        <nav className="cm-xchg">
          {shown.map(({ x, i, hops, err }) => (
            <button key={keyOf(x)} className={`cm-xchg-item ${x === cur?.x ? "on" : ""} ${err ? "err" : ""}`} onClick={() => setPicked(keyOf(x))}
              title={title(x)}>
              <span className="n">{i + 1}</span>
              <span className="t">{title(x)}</span>
              <span className="m">{when(x.start)}{hops.length ? ` · ${hops.length} agent${hops.length > 1 ? "s" : ""}` : ""}</span>
            </button>
          ))}
        </nav>
      )}
      {!cur && <div className="cm-loading">{tr("Aucun échange ne correspond aux filtres.")}</div>}
      {cur && <Turn key={keyOf(cur.x)} t={cur.x} k={keyOf(cur.x)} n={cur.i + 1} />}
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
        <span>{tr("Échange ")}{n}</span>
        <span>· {when(t.start)}</span>
        {duration(t.start, t.end) && <span>· {duration(t.start, t.end)}</span>}
        <span>· {hops.length ? tr`${hops.length} délégation${hops.length > 1 ? "s" : ""}` : tr("sans sous-agent")}</span>
        {errors > 0 && <span className="cm-err">· {errors}{tr(" erreur")}{errors > 1 ? "s" : ""}</span>}
      </div>
      {t.prompt && <div className="cm-turn-q" title={t.prompt}>{t.kind === "command" ? t.prompt : tr`« ${t.prompt.length > 160 ? t.prompt.slice(0, 160) + "…" : t.prompt} »`}</div>}

      <TurnFlow turn={t} focus={focus} onFocus={pick} />
      <div className="cm-turn-bar">
        <span className="cm-muted small">{tr("Clique sur un agent ou un lien pour lire ses messages.")}</span>
        <span className="cm-turn-actions">
          <button className={`cm-btn ghost sm ${msgs ? "on" : ""}`} onClick={() => { setMsgs(!msgs); if (msgs) setFocus(null); }}
            title={tr("Consignes et réponses échangées sur le schéma")}>Messages</button>
          <button className={`cm-btn ghost sm ${details ? "on" : ""}`} onClick={() => setDetails(!details)}
            title={tr("Prompt complet, outils utilisés et réponse")}>{tr("Détails")}</button>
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
            {long && <button className="cm-link" onClick={() => setFull(!full)}>{full ? tr("Réduire") : tr("Voir tout")}</button>}
          </div>
        ) : <div className="cm-muted">{tr("Suite de l'exécution précédente")}</div>}

      {t.steps.length > 0 && (
        <div className="cm-exec">
          <div className="cm-who">{tr("Exécution")}</div>
          {collapsed ? (
            <>
              {agents.map((s) => <Step key={s.id} s={s} />)}
              <div className="cm-tool-sum">
                {counts.map(([n, c]) => <span key={n} className="cm-pill">{short(n)} ×{c}</span>)}
                <button className="cm-link" onClick={() => setOpen(true)}>{tr("Voir les ")}{tools.length}{tr(" appels d'outils")}</button>
              </div>
            </>
          ) : (
            <>
              {t.steps.map((s) => <Step key={s.id} s={s} />)}
              {tools.length > 6 && <button className="cm-link" onClick={() => setOpen(false)}>{tr("Regrouper les outils")}</button>}
            </>
          )}
        </div>
      )}

      {t.answer && (
        <div className="cm-answer">
          <div className="cm-who">{tr("Réponse (extrait)")}</div>
          <div>{t.answer}</div>
        </div>
      )}
    </div>
  );
}

const short = (name) => (name?.startsWith("mcp__") ? name.split("__").slice(1).join(" · ") : name);

function Status({ s }) {
  if (s.status === "error") return <span className="cm-st err" title={tr("erreur")}>✕</span>;
  if (s.status === "stopped") return <span className="cm-st stop" title={tr("interrompu : aucune fin enregistrée")}>◌</span>;
  if (s.status === "running") return <span className="cm-st run" title={tr("en cours ou sans résultat")}>●</span>;
  return <span className="cm-st ok" title={tr("terminé")}>✓</span>;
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
              {[s.resumed ? `↺ ${tr("reprise")}` : null, s.status === "stopped" ? tr("interrompu") : null, s.model, s.depth ? tr`niveau ${s.depth}` : null, s.background ? tr("arrière-plan") : null, duration(s.start, s.end)].filter(Boolean).join(" · ")}
            </div>
          </div>
          <Status s={s} />
        </div>
        {s.steps?.length > 0 && (
          <div className="cm-sub-steps">
            <button className="cm-link" onClick={() => setOpen(!open)}>{open ? tr("Masquer") : tr("Voir")}{tr(" ses ")}{s.steps.length}{tr(" étape")}{s.steps.length > 1 ? "s" : ""}</button>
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
