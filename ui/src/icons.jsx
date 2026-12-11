// Icônes : logo, tête de robot (agent), livre (skill), prise (MCP).

const EYES = { idle: "var(--robot-screen-eye, var(--ink))", run: "var(--amber)", done: "var(--green)", invalid: "var(--red)" };

/** Logo : trois nœuds reliés, en négatif dans un carré plein (blanc sur fond noir, et inversement). */
export function Logo({ size = 24 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" style={{ fill: "var(--ink)" }} />
      <g style={{ stroke: "var(--bg)" }} strokeWidth="2" strokeLinecap="square">
        <line x1="10" y1="11" x2="22" y2="11" /><line x1="10" y1="11" x2="16" y2="22" /><line x1="22" y1="11" x2="16" y2="22" />
      </g>
      <rect x="6.5" y="7.5" width="7" height="7" style={{ fill: "var(--bg)" }} />
      <rect x="18.5" y="7.5" width="7" height="7" style={{ fill: "var(--bg)" }} />
      <rect x="12.5" y="18.5" width="7" height="7" style={{ fill: "var(--bg)" }} />
    </svg>
  );
}

export function Robot({ size = 40, state = "idle" }) {
  const eye = EYES[state] ?? EYES.idle;
  const head = "var(--robot-head)";
  const mouth = { stroke: "var(--robot-mouth)" };
  return (
    <svg className={`cm-robot ${state}`} width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <line x1="50" y1="14" x2="50" y2="26" style={{ stroke: head }} strokeWidth="5" strokeLinecap="round" />
      <circle cx="50" cy="10" r="7" style={{ fill: eye, stroke: head }} strokeWidth="3" />
      <rect x="4" y="46" width="10" height="24" rx="3" style={{ fill: head }} />
      <rect x="86" y="46" width="10" height="24" rx="3" style={{ fill: head }} />
      <rect x="12" y="26" width="76" height="62" rx="18" style={{ fill: head }} />
      <rect x="22" y="36" width="56" height="40" rx="11" style={{ fill: "var(--robot-screen)" }} />
      {state === "invalid" ? (
        // En erreur : yeux en croix, bouche droite.
        <>
          <g style={{ stroke: eye }} strokeWidth="5" strokeLinecap="round">
            <line x1="31" y1="47" x2="41" y2="57" /><line x1="31" y1="57" x2="41" y2="47" />
            <line x1="59" y1="47" x2="69" y2="57" /><line x1="59" y1="57" x2="69" y2="47" />
          </g>
          <rect x="40" y="66" width="20" height="4.5" rx="2" style={{ fill: "var(--robot-mouth)" }} />
        </>
      ) : state === "done" ? (
        // Terminé : yeux plissés de joie (^^) et grand sourire.
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          <g style={{ stroke: eye }} strokeWidth="5"><path d="M29 55 L36 47 L43 55" /><path d="M57 55 L64 47 L71 55" /></g>
          <path d="M37 63 Q50 75 63 63" style={mouth} strokeWidth="4.5" />
        </g>
      ) : state === "run" ? (
        // Au travail : yeux ronds qui clignent (CSS), sourire joyeux.
        <>
          <g className="eyes" style={{ fill: eye }}><circle cx="36" cy="51" r="7" /><circle cx="64" cy="51" r="7" /></g>
          <path d="M38 63 Q50 73 62 63" fill="none" style={mouth} strokeWidth="4.5" strokeLinecap="round" />
        </>
      ) : (
        // Au repos : yeux ronds, bouche droite.
        <>
          <g className="eyes" style={{ fill: eye }}><circle cx="36" cy="52" r="7" /><circle cx="64" cy="52" r="7" /></g>
          <rect x="40" y="66" width="20" height="4.5" rx="2" style={{ fill: "var(--robot-mouth)" }} />
        </>
      )}
    </svg>
  );
}

export function Book({ size = 40 }) {
  const c = { stroke: "var(--kraft)" };
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <path d="M50 28 L10 22 L10 78 L50 84 Z" style={{ fill: "var(--book-page)", ...c }} strokeWidth="5" strokeLinejoin="round" />
      <path d="M50 28 L90 22 L90 78 L50 84 Z" style={{ fill: "var(--book-page)", ...c }} strokeWidth="5" strokeLinejoin="round" />
      <g style={c} strokeWidth="3.5" strokeLinecap="round">
        <line x1="20" y1="38" x2="42" y2="41" /><line x1="20" y1="50" x2="42" y2="53" /><line x1="20" y1="62" x2="42" y2="65" />
        <line x1="58" y1="41" x2="80" y2="38" /><line x1="58" y1="53" x2="80" y2="50" /><line x1="58" y1="65" x2="80" y2="62" />
      </g>
    </svg>
  );
}

export function Plug({ size = 40 }) {
  const f = { fill: "var(--blue)" };
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect x="30" y="12" width="9" height="24" rx="3" style={f} />
      <rect x="61" y="12" width="9" height="24" rx="3" style={f} />
      <rect x="20" y="34" width="60" height="32" rx="9" style={f} />
      <line x1="50" y1="66" x2="50" y2="90" style={{ stroke: "var(--blue)" }} strokeWidth="8" strokeLinecap="round" />
    </svg>
  );
}

export const Sun = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
);
export const Moon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" /></svg>
);
