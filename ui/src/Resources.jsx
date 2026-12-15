// Skills et serveurs MCP : création, modification, suppression, rattachement aux agents.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { draft } from "./persist.js";
import { api } from "./api.js";
import { Modal, Field, NamePicker, useConfirm, useHotkeys } from "./ui.jsx";
import { NAME_RE } from "./shared.js";
import { CascadeNote } from "./common.jsx";
import { tr, locale } from "./i18n.js";

const MCP_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]|_(?!_)){0,63}$/;
const agentsOf = (graph) => graph.nodes.filter((n) => n.kind === "agent" && n.editable).map((n) => n.id);

/** Découpe une ligne de commande en arguments, en respectant les guillemets simples et doubles. */
export function splitArgs(line) {
  const out = []; let cur = ""; let q = null; let any = false;
  for (const ch of line) {
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ""; any = false; continue; }
    cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}
const joinArgs = (args) => args.map((a) => (/[\s"']/.test(a) || a === "" ? JSON.stringify(a) : a)).join(" ");

function parseEnv(text) {
  const env = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) throw new Error(tr`Ligne d'environnement invalide : « ${line} » (attendu NOM=valeur).`);
    env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return env;
}

/** Liste des agents qui utilisent une ressource, avec retrait et ajout. */
function UsedBy({ graph, id, type, onSelectEdge, removeEdge, onAdd, readOnly }) {
  const edges = graph.edges.filter((e) => e.to === id && e.type === type);
  const others = agentsOf(graph).filter((a) => !edges.some((e) => e.from === a));
  return (
    <>
      {edges.length ? (
        <div className="cm-links">
          {edges.map((e) => (
            <div key={e.id} className="cm-linkrow" onClick={() => onSelectEdge(e.id)}>
              <span>← <b>{e.from}</b></span><span className="t">{e.evidence?.split(":")[0]}</span>
              {!readOnly ? <button className="cm-x" title={tr("Retirer à cet agent")} onClick={(ev) => { ev.stopPropagation(); removeEdge(e); }}>×</button> : <span />}
            </div>
          ))}
        </div>
      ) : <p className="cm-muted small">{tr("Aucun agent ne l'utilise encore.")}</p>}
      {!readOnly && others.length > 0 && (
        <select className="cm-input cm-link-to" value="" onChange={(e) => e.target.value && onAdd(e.target.value)}>
          <option value="">{type === "skill" ? tr("+ Charger dans un agent…") : tr("+ Donner accès à un agent…")}</option>
          {others.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Skills

export function SkillEditor({ n, graph, readOnly, onSelectEdge, removeEdge, done, fail, onDeleted, onRenamed }) {
  const confirm = useConfirm();
  const [name, setName] = useState(n.id);
  const [extra, setExtra] = useState("");
  const [description, setDescription] = useState(n.description ?? "");
  const [file, setFile] = useState(null);
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  // Brouillon gardé dans le navigateur, repris seulement si le fichier n'a pas changé depuis.
  const dkey = `crewmap-draft:${graph.root}:skill:${n.id}`;
  const restored = useRef(false);
  const load = useCallback(() => api.readSkill(n.id).then((f) => {
    setFile(f);
    const d = restored.current ? null : draft.read(dkey);
    restored.current = true;
    if (d && d.hash === f.hash) { setDescription(d.description); setBody(d.body ?? f.prompt); setName(d.name ?? n.id); setExtra(d.extra ?? f.extra ?? ""); return; }
    if (d) { draft.clear(dkey); fail(new Error(tr`Brouillon de « ${n.id} » abandonné : le fichier a été modifié ailleurs entre-temps.`)); }
    setBody(f.prompt);
    setExtra(f.extra ?? "");
  }).catch(fail), [n.id, fail, dkey]);
  useEffect(() => { load(); }, [load]);

  const changed = [];
  if (description.trim() !== (n.description ?? "")) changed.push("description");
  if (file && body !== file.prompt) changed.push("instructions");
  if (name.trim() !== n.id) changed.push("nom");
  if (file && extra !== (file.extra ?? "")) changed.push(tr("autres champs"));
  const nameOk = NAME_RE.test(name.trim());
  useEffect(() => {
    if (!file) return;
    if (changed.length) draft.write(dkey, { hash: file.hash, description, body, name, extra });
    else draft.clear(dkey);
  }, [description, body, name, extra, file]); // eslint-disable-line react-hooks/exhaustive-deps
  const pristine = useRef(true);
  pristine.current = !changed.length;
  useEffect(() => { if (pristine.current) setDescription(n.description ?? ""); }, [n.description]);

  const save = async () => {
    if (!changed.length || saving || !description.trim() || !nameOk) return;
    const patch = { baseHash: file?.hash };
    if (changed.includes("description")) patch.description = description.trim();
    if (changed.includes("instructions")) patch.prompt = body;
    if (changed.includes("nom")) patch.name = name.trim();
    if (changed.includes(tr("autres champs"))) patch.extra = extra;
    setSaving(true);
    try {
      const r = await api.updateSkill(n.id, patch);
      done(r);
      draft.clear(dkey);
      if (r.renamed && r.renamed !== n.id) { onRenamed?.(n.id, r.renamed); return; }
      await load();
    } catch (e) { fail(e); } finally { setSaving(false); }
  };
  useHotkeys({ "mod+s": save }, [changed.join(), description, body, name, extra, file, saving]);

  const del = async () => {
    const ok = await confirm({ kicker: n.file, title: tr`Supprimer la skill « ${n.id} » ?`, danger: true, ok: tr("Déplacer à la corbeille"),
      body: <><p>{tr("Son dossier sera déplacé dans ")}<code>.claude/.crewmap/trash/</code>{tr(", pas effacé.")}</p><CascadeNote graph={graph} id={n.id} /></>,
      note: tr("une sauvegarde de chaque fichier modifié est faite avant") });
    if (!ok) return;
    try { done(await api.deleteSkill(n.id)); draft.clear(dkey); onDeleted(); } catch (e) { fail(e); }
  };

  return (
    <>
      <div className="cm-panel-body">
        <div className="cm-kind"><span className="dot" style={{ background: "var(--kraft)" }} />skill</div>
        <h2>{n.id}</h2>
        <div className="cm-file">{n.file}</div>
        <h3>{tr("Définition")}</h3>
        <Field label={tr("Nom")} hint={tr("champ name · nom du dossier")} bad={!nameOk}
          help={!nameOk ? tr("Minuscules, chiffres et tirets.") : name.trim() !== n.id ? tr("Renommer : le dossier est renommé aussi, et skills: des agents qui la chargent suit le nouveau nom.") : null}>
          <input className="cm-input mono" value={name} readOnly={readOnly} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description" hint={tr("quand l'utiliser")} bad={!description.trim()} help={!description.trim() ? tr("Obligatoire : sans description, Claude ne sait pas quand l'utiliser.") : null}>
          <textarea className="cm-textarea" rows={3} value={description} readOnly={readOnly} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <h3>{tr("Chargée par")}</h3>
        <UsedBy graph={graph} id={n.id} type="skill" readOnly={readOnly} onSelectEdge={onSelectEdge} removeEdge={removeEdge}
          onAdd={async (agent) => { try { done(await api.addLink({ from: agent, to: n.id, type: "skill" })); } catch (e) { fail(e); } }} />
        <h3>Instructions</h3>
        {file ? <textarea className="cm-textarea code" rows={12} value={body} readOnly={readOnly} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
          : <div className="cm-muted small">{tr("chargement…")}</div>}
        <h3>{tr("Autres champs du frontmatter")}</h3>
        <Field label="YAML" hint="allowed-tools, model…" help={tr("Les autres clés de SKILL.md, une par ligne. Effacer une ligne retire la clé à l'enregistrement.")}>
          <textarea className="cm-textarea code" rows={Math.max(3, extra.split("\n").length + 1)} value={extra} readOnly={readOnly} disabled={!file}
            onChange={(e) => setExtra(e.target.value)} spellCheck={false} placeholder="allowed-tools: Read, Grep" />
        </Field>
        {!readOnly && (
          <div className="cm-danger-zone">
            <p>{tr("Déplacer le dossier de la skill dans la corbeille de crewmap.")}</p>
            <button className="cm-btn danger sm" onClick={del}>{tr("Supprimer la skill")}</button>
          </div>
        )}
      </div>
      {!readOnly && (
        <div className="cm-actions">
          <span className={`grow ${changed.length ? "dirty" : ""}`}>{changed.length ? tr`● modifié : ${changed.join(", ")}` : tr("✓ à jour")}</span>
          {changed.length > 0 && <button className="cm-btn ghost sm" onClick={() => { setDescription(n.description ?? ""); setBody(file?.prompt ?? ""); setName(n.id); setExtra(file?.extra ?? ""); }}>{tr("Annuler")}</button>}
          <button className="cm-btn primary sm" disabled={!changed.length || saving || !description.trim() || !nameOk} onClick={save}>{saving ? "…" : tr("Enregistrer")} <kbd>⌘S</kbd></button>
        </div>
      )}
    </>
  );
}

export function NewSkillModal({ graph, initialName = "", initialAgents = [], onClose, onCreated, fail }) {
  const [f, setF] = useState({ name: initialName, description: "", prompt: "", agents: initialAgents });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const taken = graph.nodes.some((n) => n.id === f.name);
  const nameOk = NAME_RE.test(f.name) && !taken;
  const ok = nameOk && f.description.trim();
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try { onCreated(await api.createSkill(f), f.name); } catch (e) { fail(e); setBusy(false); }
  };
  return (
    <Modal wide kicker={tr("nouvelle skill")} title={tr("Ajouter une skill")} onClose={onClose}
      footer={<>
        <span className="grow">{tr("écrit dans .claude/skills/")}{f.name || "…"}/SKILL.md</span>
        <button className="cm-btn ghost" onClick={onClose}>{tr("Annuler")}</button>
        <button className="cm-btn primary" disabled={!ok || busy} onClick={submit}>{busy ? tr("Création…") : tr("Créer la skill")}</button>
      </>}>
      <div className="cm-split">
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label={tr("Nom")} hint={tr("minuscules et tirets")} bad={!!f.name && !nameOk}
            help={f.name && !NAME_RE.test(f.name) ? tr("Uniquement a-z, 0-9 et « - ».") : taken ? tr("Ce nom est déjà pris.") : null}>
            <input className={`cm-input mono ${f.name && !nameOk ? "bad" : ""}`} autoFocus value={f.name} placeholder={tr("rapport-api")}
              onChange={(e) => set("name")(e.target.value.toLowerCase().replace(/\s+/g, "-"))} />
          </Field>
          <Field label="Description" hint={tr("Claude s'en sert pour savoir quand l'utiliser")}>
            <textarea className="cm-textarea" rows={3} value={f.description} onChange={set("description")} placeholder={tr("Met en forme un rapport d'erreurs d'API : route, statut, cause probable.")} />
          </Field>
          <Field label="Instructions" hint={tr("le contenu de la skill")}>
            <textarea className="cm-textarea code" style={{ minHeight: 130 }} rows={6} value={f.prompt} onChange={set("prompt")} placeholder={tr("Étapes, format attendu, exemples…")} />
          </Field>
          <Field label={tr("Charger dans")} hint={tr("ajoute le nom dans skills: de ces agents")}>
            <NamePicker value={f.agents} onChange={set("agents")} options={agentsOf(graph)} empty={tr("Aucun agent modifiable.")} />
          </Field>
        </form>
        <div className="cm-preview">
          <div className="bar"><i /><i /><i /><span>.claude/skills/{f.name || "…"}{tr("/SKILL.md · aperçu")}</span></div>
          <pre>
            <span className="d">---</span>{"\n"}
            <span className="k">name:</span> <span className="s">{f.name || "…"}</span>{"\n"}
            <span className="k">description:</span> <span className="s">{f.description.trim() || "…"}</span>{"\n"}
            <span className="d">---</span>{"\n"}
            <span className="b">{f.prompt.trim() || f.description.trim()}</span>
          </pre>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Serveurs MCP

export function McpPanel({ n, graph, health, readOnly, onSelectEdge, removeEdge, done, fail, onEdit, onDeclare, onDeleted, onRenamed }) {
  const confirm = useConfirm();
  const name = n.label ?? n.id.replace(/^mcp:/, "");
  const c = n.config;
  const declared = n.file === ".mcp.json" && !!c;

  const del = async () => {
    const ok = await confirm({ kicker: ".mcp.json", title: tr`Retirer le serveur « ${name} » ?`, danger: true, ok: tr("Retirer"),
      body: <><p>{tr("L'entrée sera retirée de ")}<code>.mcp.json</code>.</p><CascadeNote graph={graph} id={n.id} /></>,
      note: tr("une sauvegarde de chaque fichier modifié est faite avant") });
    if (!ok) return;
    try { done(await api.deleteMcp(name)); onDeleted(); } catch (e) { fail(e); }
  };

  return (
    <div className="cm-panel-body">
      <div className="cm-kind"><span className="dot" style={{ background: "var(--blue)" }} />{tr("serveur mcp")}</div>
      <h2>{name}</h2>
      <div className="cm-file">{declared ? ".mcp.json" : tr`cité par ${n.file}`}</div>
      <McpStatus health={health} />
      {declared && !readOnly ? (
        <McpModal inline key={JSON.stringify(c)} graph={graph} edit={n} fail={fail}
          onSaved={(r, newName) => { done(r); if (r.renamed && newName !== name) onRenamed?.(n.id, `mcp:${newName}`); }} />
      ) : declared ? (
        <>
          <dl>
            <dt>Type</dt><dd><code>{c.type}</code></dd>
            {c.type === "stdio"
              ? (<><dt>{tr("Commande")}</dt><dd className="mono">{joinArgs([c.command, ...c.args].filter(Boolean))}</dd></>)
              : (<><dt>{tr("Adresse")}</dt><dd className="mono">{c.url}</dd></>)}
            {c.envKeys.length > 0 && (<><dt>Variables</dt><dd className="mono">{c.envKeys.join(", ")} <span className="cm-muted small">{tr("(valeurs masquées)")}</span></dd></>)}
            {c.headerKeys.length > 0 && (<><dt>{tr("En-têtes")}</dt><dd className="mono">{c.headerKeys.join(", ")}</dd></>)}
          </dl>
          {!readOnly && <button className="cm-btn sm" onClick={onEdit}>{tr("Modifier la configuration")}</button>}
        </>
      ) : (
        <>
          <p className="cm-lead">{tr("Ce serveur est cité par un agent mais n'est pas déclaré dans le ")}<code>.mcp.json</code>{tr(" du projet. Il vient peut-être de ta configuration personnelle (")}<code>~/.claude.json</code>{tr("), que crewmap ne lit pas.")}</p>
          {!readOnly && <button className="cm-btn primary sm" onClick={onDeclare}>{tr("Le déclarer dans .mcp.json")}</button>}
        </>
      )}
      <h3>{tr("Agents qui y ont accès")}</h3>
      <UsedBy graph={graph} id={n.id} type="mcp" readOnly={readOnly || !declared} onSelectEdge={onSelectEdge} removeEdge={removeEdge}
        onAdd={async (agent) => { try { done(await api.addLink({ from: agent, to: n.id, type: "mcp" })); } catch (e) { fail(e); } }} />
      {!readOnly && declared && (
        <div className="cm-danger-zone">
          <p>{tr("Retirer ce serveur de .mcp.json.")}</p>
          <button className="cm-btn danger sm" onClick={del}>{tr("Retirer le serveur")}</button>
        </div>
      )}
    </div>
  );
}

/** Création ou modification d'un serveur MCP (`edit` = le nœud existant). */
export function McpModal({ graph, edit, initialName = "", onClose, onSaved, fail, inline = false }) {
  const c = edit?.config;
  const [f, setF] = useState(() => ({
    name: edit ? edit.label : initialName,
    type: c?.type === "http" || c?.type === "sse" ? c.type : "stdio",
    commandLine: c ? joinArgs([c.command, ...c.args].filter(Boolean)) : "",
    url: c?.url ?? "", env: "", agents: [],
  }));
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const original = edit?.label;
  const taken = (!edit || f.name !== original) && graph.nodes.some((n) => n.id === `mcp:${f.name}` && n.file === ".mcp.json");
  const nameOk = MCP_NAME_RE.test(f.name) && !taken;
  const argv = useMemo(() => splitArgs(f.commandLine), [f.commandLine]);
  const remote = f.type !== "stdio";
  const ok = nameOk && (remote ? /^https?:\/\/\S+$/.test(f.url.trim()) : argv.length > 0);

  let envError = null, env = undefined;
  try { env = f.env.trim() ? parseEnv(f.env) : edit ? undefined : {}; } catch (e) { envError = e.message; }

  const def = remote ? { type: f.type, url: f.url.trim() } : { command: argv[0] ?? "", ...(argv.length > 1 ? { args: argv.slice(1) } : {}),
    ...(env && Object.keys(env).length ? { env: Object.fromEntries(Object.keys(env).map((k) => [k, "•••"])) } : {}) };

  const submit = async () => {
    if (!ok || busy || envError) return;
    const body = remote ? { type: f.type, url: f.url.trim() } : { type: "stdio", command: argv[0], args: argv.slice(1), ...(env !== undefined ? { env } : {}) };
    setBusy(true);
    try {
      const r = edit ? await api.updateMcp(original, { ...body, ...(f.name !== original ? { rename: f.name } : {}) })
        : await api.createMcp({ ...body, name: f.name, agents: f.agents });
      onSaved(r, f.name);
      if (inline) setBusy(false);
    } catch (e) { fail(e); setBusy(false); }
  };

  const content = (
      <div className="cm-split">
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label={tr("Nom")} hint={tr("servira dans mcp__nom__outil")} bad={!!f.name && !nameOk}
            help={f.name && !MCP_NAME_RE.test(f.name) ? tr("Lettres, chiffres, « - » ou « _ », sans « __ ».") : taken ? tr("Ce serveur existe déjà.") : null}>
            <input className={`cm-input mono ${f.name && !nameOk ? "bad" : ""}`} autoFocus={!edit} value={f.name} placeholder="github" onChange={set("name")} />
          </Field>
          <Field label="Type">
            <div className="cm-toggles">
              {[["stdio", "local (commande)"], ["http", "distant (http)"], ["sse", "distant (sse)"]].map(([v, l]) => (
                <button type="button" key={v} className={`cm-tog ${f.type === v ? "on" : ""}`} onClick={() => set("type")(v)}>{l}</button>
              ))}
            </div>
          </Field>
          {remote ? (
            <Field label={tr("Adresse")} hint="https://…">
              <input className="cm-input mono" value={f.url} onChange={set("url")} placeholder="https://mcp.example.com/mcp" />
            </Field>
          ) : (
            <>
              <Field label={tr("Commande")} hint={tr("comme dans un terminal")}>
                <input className="cm-input mono" value={f.commandLine} onChange={set("commandLine")} placeholder="npx -y @modelcontextprotocol/server-github" />
              </Field>
              <Field label={tr("Variables d'environnement")} hint={tr("NOM=valeur, une par ligne")} bad={!!envError}
                help={envError ?? (edit && c?.envKeys.length ? tr`Laisser vide garde les variables actuelles (${c.envKeys.join(", ")}).` : tr("Ne mets pas de vrai jeton si .mcp.json est commité : utilise ${MA_VARIABLE}."))}>
                <textarea className="cm-textarea code" style={{ minHeight: 64 }} rows={3} value={f.env} onChange={set("env")} placeholder={"GITHUB_TOKEN=${GITHUB_TOKEN}"} />
              </Field>
            </>
          )}
          {!edit && (
            <Field label={tr("Donner accès à")} hint={tr("ajoute le nom dans mcpServers: de ces agents")}>
              <NamePicker value={f.agents} onChange={set("agents")} options={agentsOf(graph)} empty={tr("Aucun agent modifiable.")} />
            </Field>
          )}
        </form>
        <div className="cm-preview">
          <div className="bar"><i /><i /><i /><span>{tr(".mcp.json · aperçu")}</span></div>
          <pre><span className="s">{JSON.stringify({ mcpServers: { [f.name || "…"]: def } }, null, 2)}</span></pre>
        </div>
      </div>
  );
  // Dans le panneau de droite : le même formulaire, modifiable dès le clic sur le serveur.
  if (inline) {
    const renamed = edit && f.name !== original;
    return (
      <div className="cm-mcp-inline">
        {content}
        {renamed && nameOk && <p className="cm-muted small">{tr("Renommer : la clé change dans .mcp.json, et mcpServers: des agents qui y ont accès suit le nouveau nom.")}</p>}
        <div className="cm-row-actions">
          <button className="cm-btn primary sm" disabled={!ok || busy || !!envError} onClick={submit}>{busy ? "…" : tr("Enregistrer")}</button>
        </div>
      </div>
    );
  }
  return (
    <Modal wide kicker={edit ? tr("serveur mcp") : tr("nouveau serveur mcp")} title={edit ? tr`Modifier « ${original} »` : tr("Ajouter un serveur MCP")} onClose={onClose}
      footer={<>
        <span className="grow">{tr("écrit dans .mcp.json · Claude Code demandera de l'approuver")}</span>
        <button className="cm-btn ghost" onClick={onClose}>{tr("Annuler")}</button>
        <button className="cm-btn primary" disabled={!ok || busy || !!envError} onClick={submit}>{busy ? "…" : edit ? tr("Enregistrer") : tr("Ajouter le serveur")}</button>
      </>}>
      {content}
    </Modal>
  );
}

function McpStatus({ health }) {
  if (!health) return <div className="cm-mcp-status unknown"><b>{tr("État inconnu")}</b><span>{tr("Claude Code ne s'est pas encore connecté à ce serveur dans ce projet.")}</span></div>;
  const when = health.at ? new Date(health.at).toLocaleString(locale, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  if (health.status === "ok") return <div className="cm-mcp-status ok"><b>{tr("● Connecté")}</b><span>{health.transport ? `${health.transport} · ` : ""}{when}</span></div>;
  if (health.status !== "error") return <div className="cm-mcp-status unknown"><b>{tr("Connexion en cours…")}</b><span>{when}</span></div>;
  return (
    <div className="cm-mcp-status error">
      <b>{tr("✕ Problème de connexion")}{health.kind === "auth" ? tr(" : authentification requise") : ""}</b>
      <code>{health.message}</code>
      <span>{health.hint}</span>
      <small>{when}{tr(" · journal : ")}{health.file}</small>
    </div>
  );
}
