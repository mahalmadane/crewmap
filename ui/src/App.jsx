import { useEffect, useRef, useState } from "react";
import MapView from "./MapView.jsx";
import HistoryView from "./HistoryView.jsx";
import { Logo, Sun, Moon } from "./icons.jsx";
import { ToastProvider, ConfirmProvider, useHotkeys, useToast } from "./ui.jsx";
import { api, API_LEVEL, STALE } from "./api.js";
import { HarnessPicker } from "./Harness.jsx";
import { tr, trGraph, trPasted, trServer, lang, locale, setLang } from "./i18n.js";

function useGraph() {
  const [graph, setGraph] = useState(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    let ws, timer, alive = true;
    fetch("./api/graph").then((r) => r.json()).then((g) => alive && setGraph(trGraph(g))).catch(() => {});
    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => setLive(true);
      ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.type === "graph") setGraph(trGraph(msg.graph)); };
      ws.onclose = () => { setLive(false); if (alive) timer = setTimeout(connect, 1500); };
    };
    connect();
    return () => { alive = false; clearTimeout(timer); ws?.close(); };
  }, []);
  return { graph, live };
}

// Interroge une adresse à intervalle régulier, seulement quand l'onglet est visible.
const trHealth = (h) => ({ ...h, servers: h.servers.map((s) => ({ ...s, hint: trServer(s.hint) })) });
const same = (x) => x;
function usePolled(url, ms, map = same) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true, timer;
    const load = async () => {
      if (document.visibilityState === "visible") {
        try { const r = await fetch(url); if (r.ok && alive) setData(map(JSON.parse(trPasted(await r.text())))); } catch { /* serveur arrêté */ }
      }
      if (alive) timer = setTimeout(load, ms);
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [url, ms, map]);
  return data;
}

/** Prévient une fois quand un serveur MCP passe en erreur. */
function McpAlerts({ health }) {
  const toast = useToast();
  const seen = useRef(null);
  useEffect(() => {
    if (!health) return;
    const errs = health.servers.filter((s) => s.status === "error");
    const keys = new Set(errs.map((s) => `${s.log}|${s.at}`));
    if (seen.current) for (const s of errs) if (!seen.current.has(`${s.log}|${s.at}`))
      toast({ kind: "error", text: tr`MCP « ${s.log} » : problème de connexion — ${s.message ?? tr("erreur")}`, detail: s.hint });
    seen.current = keys;
  }, [health, toast]);
  return null;
}

// Thème sombre par défaut, mémorisé dans le navigateur.
function useTheme() {
  const [theme, setTheme] = useState(() => localStorage.getItem("crewmap-theme") ?? "dark");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("crewmap-theme", theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))];
}

// Page courante dans l'adresse (#carte / #historique), pour pouvoir recharger ou partager le lien.
function usePage() {
  // Sans #… dans l'adresse (crewmap rouvert), on reprend la dernière page vue.
  const read = () => {
    const p = location.hash === "#historique" ? "history" : location.hash === "#carte" ? "map"
      : localStorage.getItem("crewmap-ui:page") === "history" ? "history" : "map";
    localStorage.setItem("crewmap-ui:page", p);
    return p;
  };
  const [page, setPage] = useState(read);
  useEffect(() => {
    if (!location.hash) history.replaceState(null, "", page === "history" ? "#historique" : "#carte");
    const on = () => setPage(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [page, (p) => { location.hash = p === "history" ? "historique" : "carte"; }];
}

export default function App() {
  const { graph, live } = useGraph();
  const [theme, toggleTheme] = useTheme();
  const [page, setPage] = usePage();
  const [meta, setMeta] = useState({ readOnly: true, version: "" });
  useEffect(() => { api.meta().then(setMeta).catch(() => {}); }, []);
  const stale = meta.version && (meta.api ?? 1) < API_LEVEL;
  useHotkeys({ "1": () => setPage("map"), "2": () => setPage("history") });
  // Ctrl+R actualise aussi sur Mac (où le navigateur n'utilise que ⌘R). L'état de l'interface et les
  // brouillons sont gardés : on retrouve la page telle qu'on l'a laissée.
  useEffect(() => {
    const on = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "r") { e.preventDefault(); location.reload(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  const health = usePolled("./api/mcp-health", 5000, trHealth);
  const activity = usePolled("./api/live", 1500);
  const mcpDown = health?.servers.filter((s) => s.status === "error").length ?? 0;
  const running = activity?.sessions.some((s) => s.agents.some((a) => a.status === "running"));

  const root = graph?.root ?? "";
  const cut = root.lastIndexOf("/");
  const errors = graph?.issues.filter((i) => i.severity === "error").length ?? 0;
  const warnings = (graph?.issues.length ?? 0) - errors;

  return (
    <ToastProvider>
      <ConfirmProvider>
        <div className="cm-app">
          <header className="cm-top">
            <div className="cm-brand"><Logo /><b>crewmap</b>{meta.version && <span className="cm-ver">v{meta.version}</span>}</div>
            <span className="cm-sep" />
            <nav className="cm-tabs">
              <button className={page === "map" ? "on" : ""} onClick={() => setPage("map")}>{tr("Carte ")}<kbd>1</kbd></button>
              <button className={page === "history" ? "on" : ""} onClick={() => setPage("history")}>{tr("Historique ")}<kbd>2</kbd></button>
            </nav>
            <div className="cm-path" title={root}>{root.slice(0, cut + 1)}<b>{root.slice(cut + 1)}</b></div>
            {meta.readOnly && <span className="cm-badge-ro" title={tr("Lancé avec --read-only")}>{tr("lecture seule")}</span>}
            {graph?.harness && <HarnessPicker h={graph.harness} readOnly={meta.readOnly} />}
            <button className="cm-icon-btn" onClick={toggleTheme} title={theme === "dark" ? tr("Mode clair") : tr("Mode sombre")}>
              {theme === "dark" ? <Sun /> : <Moon />}
            </button>
            <button className="cm-lang" onClick={() => setLang(lang === "fr" ? "en" : "fr")}
              title={lang === "fr" ? "Switch to English" : "Passer en français"} aria-label={lang === "fr" ? "Switch to English" : "Passer en français"}>
              <span className={lang === "fr" ? "on" : ""}>FR</span><span className={lang === "en" ? "on" : ""}>EN</span>
            </button>
            <span className={`cm-live ${live ? "ok" : ""}`}><i />{live ? tr("en direct") : tr("reconnexion…")}</span>
          </header>

          <McpAlerts health={health} />
          {stale && <div className="cm-stale" role="alert">{STALE}</div>}
          {page === "map" ? <MapView graph={graph} theme={theme} readOnly={meta.readOnly} health={health} live={activity} onHistory={() => setPage("history")} /> : <HistoryView root={graph?.root ?? ""} />}

          <footer className="cm-statusbar">
            <span>{location.host}</span>
            {graph && <span>{graph.stats.agents} agents · {graph.stats.skills} skills · {graph.stats.mcp} mcp · {graph.stats.edges}{tr(" liens")}</span>}
            {graph && <span className={errors ? "err" : warnings ? "warn" : "ok"}>{errors ? tr`✕ ${errors} erreur${errors > 1 ? "s" : ""}` : tr("✓ 0 erreur")} · {warnings}{tr(" avert.")}</span>}
            {health && <span className={mcpDown ? "err" : "ok"} title={tr("d'après les journaux MCP de Claude Code")}>{mcpDown ? tr`✕ ${mcpDown} mcp en erreur` : `✓ mcp ${health.servers.length}/${health.servers.length}`}</span>}
            {running && <span className="warn">{tr("● workflow en cours")}</span>}
            <span>{meta.readOnly ? tr("écriture désactivée") : tr("écriture : frontmatter + sauvegarde")}</span>
            <span className="grow" />
            {page === "map" && <span><kbd>N</kbd>agent<kbd>K</kbd>skill<kbd>M</kbd>mcp<kbd>⌫</kbd>{tr("supprimer le lien")}<kbd>F</kbd>{tr("ajuster")}<kbd>Esc</kbd>{tr("désélectionner")}</span>}
            {graph && <span>{tr("màj ")}{new Date(graph.generatedAt).toLocaleTimeString(locale)}</span>}
          </footer>
        </div>
      </ConfirmProvider>
    </ToastProvider>
  );
}
