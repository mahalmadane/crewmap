// Briques d'interface partagées : fenêtre, confirmation, toasts, raccourcis, champs.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { tr } from "./i18n.js";

// ---------- Toasts ----------
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((t) => {
    const id = Math.random().toString(36).slice(2);
    setItems((xs) => [...xs.slice(-3), { id, ...t }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), t.kind === "error" ? 7000 : 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="cm-toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`cm-toast ${t.kind ?? ""}`}>
            <span className="ic">{t.kind === "error" ? "✕" : "✓"}</span>
            <div>{t.text}{t.detail && <small>{t.detail}</small>}</div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- Fenêtre ----------
export function Modal({ title, kicker, onClose, children, footer, wide }) {
  useEffect(() => {
    const on = (e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [onClose]);
  return (
    <div className="cm-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`cm-modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <header>{kicker && <div className="cm-kind">{kicker}</div>}<h2>{title}</h2></header>
        <div className="body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

/** Demande de confirmation : `const confirm = useConfirm(); if (await confirm({...})) ...` */
const ConfirmCtx = createContext(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }) {
  const [req, setReq] = useState(null);
  const confirm = useCallback((opts) => new Promise((resolve) => setReq({ ...opts, resolve })), []);
  const close = (v) => { req?.resolve(v); setReq(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {req && (
        <Modal title={req.title} kicker={req.kicker} onClose={() => close(false)}
          footer={<>
            <span className="grow">{req.note}</span>
            <button className="cm-btn ghost" onClick={() => close(false)}>{tr("Annuler")}</button>
            <button className={`cm-btn ${req.danger ? "danger solid" : "primary"}`} autoFocus onClick={() => close(true)}>{req.ok ?? tr("Confirmer")}</button>
          </>}>
          {typeof req.body === "string" ? <p>{req.body}</p> : req.body}
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}

// ---------- Raccourcis clavier (ignorés pendant la saisie) ----------
const NATIVE_TEXT = new Set(["mod+z", "mod+shift+z", "mod+y", "mod+c", "mod+v", "mod+x", "mod+a"]);
export function useHotkeys(map, deps = []) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const on = (e) => {
      if (document.querySelector(".cm-overlay")) return;
      const t = e.target;
      const typing = t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
      const mod = e.metaKey || e.ctrlKey;
      const combo = `${mod ? "mod+" : ""}${mod && e.shiftKey ? "shift+" : ""}${e.key.toLowerCase()}`;
      const fn = ref.current[combo];
      // Dans un champ, ⌘Z / ⌘C / ⌘V / ⌘A / ⌘X gardent leur effet habituel sur le texte.
      if (!fn || (typing && (!mod || NATIVE_TEXT.has(combo)))) return;
      e.preventDefault();
      fn(e);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, deps);
}

// ---------- Champs ----------
export function Field({ label, hint, help, bad, children }) {
  return (
    <div className="cm-field">
      <div className="lbl"><span>{label}</span>{hint && <small>{hint}</small>}</div>
      {children}
      {help && <div className={`cm-help ${bad ? "bad" : ""}`}>{help}</div>}
    </div>
  );
}

export const COMMON_TOOLS = ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "WebFetch", "WebSearch", "Agent"];
export const MODELS = ["inherit", "sonnet", "opus", "haiku"];

/** Bascule d'outils : outils courants + ceux déjà présents + saisie libre (mcp__x__y, Agent(a, b)…). */
export function ToolPicker({ value, onChange }) {
  const [draft, setDraft] = useState("");
  const all = [...new Set([...COMMON_TOOLS, ...value])];
  const toggle = (t) => onChange(value.includes(t) ? value.filter((x) => x !== t) : [...value, t]);
  const add = () => { const t = draft.trim(); if (t && !value.includes(t)) onChange([...value, t]); setDraft(""); };
  return (
    <div className="cm-toggles">
      {all.map((t) => <button type="button" key={t} className={`cm-tog ${value.includes(t) ? "on" : ""}`} onClick={() => toggle(t)}>{t}</button>)}
      <input className="cm-tog-add" placeholder={tr("+ outil, mcp__…")} value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} onBlur={add} />
    </div>
  );
}

/** Équipes : celles qui existent déjà (avec leur couleur) + saisie d'une nouvelle. */
export function TeamPicker({ value, onChange, teams }) {
  const [draft, setDraft] = useState("");
  const color = new Map(teams.map((t) => [t.name, t.color]));
  const all = [...new Set([...teams.map((t) => t.name), ...value])];
  const toggle = (t) => onChange(value.includes(t) ? value.filter((x) => x !== t) : [...value, t]);
  const add = () => { const t = draft.trim(); if (t && !value.includes(t)) onChange([...value, t]); setDraft(""); };
  return (
    <div className="cm-toggles">
      {all.map((t) => (
        <button type="button" key={t} className={`cm-tog ${value.includes(t) ? "on" : ""}`} onClick={() => toggle(t)}>
          <i style={{ background: color.get(t) ?? "var(--faint)" }} />{t}
        </button>
      ))}
      <input className="cm-tog-add" placeholder={tr("+ nouvelle équipe")} value={draft} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} onBlur={add} />
    </div>
  );
}

/** Choix multiple parmi des noms connus (skills, serveurs MCP, agents). */
export function NamePicker({ value, onChange, options, empty = tr("Rien à choisir."), color }) {
  const all = [...new Set([...options, ...value])];
  if (!all.length) return <span className="cm-muted small">{empty}</span>;
  const toggle = (t) => onChange(value.includes(t) ? value.filter((x) => x !== t) : [...value, t]);
  return (
    <div className="cm-toggles">
      {all.map((t) => (
        <button type="button" key={t} className={`cm-tog ${value.includes(t) ? "on" : ""} ${options.includes(t) ? "" : "dead"}`}
          title={options.includes(t) ? undefined : tr("introuvable dans le projet")} onClick={() => toggle(t)}>
          {color && <i style={{ background: color }} />}{t}
        </button>
      ))}
    </div>
  );
}
