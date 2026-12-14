#!/usr/bin/env node
// crewmap : la carte vivante des agents Claude Code d'un projet, dans le navigateur.
import { resolve } from "node:path";
import { spawn, fork } from "node:child_process";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const HELP = `
crewmap [dossier] [options]

  Affiche et modifie la carte des agents, skills et serveurs MCP d'un projet Claude Code.
  Chaque écriture ne touche que le frontmatter (ou le prompt si tu l'édites), après une
  sauvegarde dans .claude/.crewmap/backups.

Commandes
  crewmap setup [dossier] [--yes]
                 installe la skill /crewmap-relier : dans Claude Code, elle lit tous les agents et
                 skills du dossier, propose les liens à créer, et écrit ceux que tu valides
  crewmap link <de> <vers> [--type calls|next|skill|mcp] [--note "…"] [--in dossier]
                 écrit un lien dans le frontmatter de l'agent <de> (sauvegarde avant écriture)

Options
  --port <n>     port local (défaut 4800, le suivant libre si occupé)
  --global       inclut aussi ~/.claude/agents et ~/.claude/skills
  --root-only    ignore les sous-projets (sous-dossiers qui ont leur propre .claude/)
  --no-open      n'ouvre pas le navigateur
  --json         affiche le graphe en JSON et quitte
  --brief        affiche une liste courte (agents, skills, liens, suggestions) en JSON et quitte
  --read-only    interdit toute modification depuis l'interface
  -h, --help     affiche cette aide
`;

function parseArgs(argv) {
  const o = { dir: ".", port: 4800, global: false, open: true, json: false, readOnly: false, nested: true };
  // Sous-commandes : setup, link.
  if (argv[0] === "setup" || argv[0] === "link") { o.cmd = argv[0]; argv = argv.slice(1); }
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--port") o.port = Number(argv[++i]);
    else if (a === "--global") o.global = true;
    else if (a === "--no-open") o.open = false;
    else if (a === "--json") o.json = true;
    else if (a === "--read-only") o.readOnly = true;
    else if (a === "--root-only") o.nested = false;
    else if (a === "--brief") o.brief = true;
    else if (o.cmd && a === "--yes") o.yes = true;
    else if (o.cmd === "link" && a === "--type") o.type = argv[++i];
    else if (o.cmd === "link" && a === "--note") o.note = argv[++i];
    else if (o.cmd === "link" && a === "--in") o.dir = argv[++i];
    else if (a.startsWith("-")) { console.error(`Option inconnue : ${a}`); process.exit(2); }
    else pos.push(a);
  }
  if (o.cmd === "link") { [o.from, o.to] = pos; if (pos.length !== 2) { console.error("Usage : crewmap link <de> <vers> [--type calls|next|skill|mcp] [--note \"…\"] [--in dossier]"); process.exit(2); } }
  else if (pos[0]) o.dir = pos[0];
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) { console.error("Port invalide."); process.exit(2); }
  // Relance par Ctrl+R : même port, sans rouvrir le navigateur.
  if (process.env.CREWMAP_PORT) o.port = Number(process.env.CREWMAP_PORT);
  if (process.env.CREWMAP_NO_OPEN) o.open = false;
  return o;
}

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  try { spawn(cmd[0], cmd[1], { stdio: "ignore", detached: true }).unref(); } catch { /* pas grave */ }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) { console.log(HELP); process.exit(0); }
const root = resolve(opts.dir);
try { await stat(root); } catch { console.error(`Dossier introuvable : ${root}`); process.exit(1); }

if (opts.brief) {
  const { brief } = await import("../src/setup.js");
  console.log(JSON.stringify(await brief(root, { global: opts.global, nested: opts.nested }), null, 2));
  process.exit(0);
}

if (opts.cmd === "link") {
  const { linkFromCli } = await import("../src/setup.js");
  try {
    const r = await linkFromCli(root, { from: opts.from, to: opts.to, type: opts.type, note: opts.note }, { nested: opts.nested });
    console.log(`✓ ${r.summary}${r.file ? `  (${r.file})` : ""}`);
    process.exit(0);
  } catch (e) { console.error(`✗ ${e.message}`); process.exit(1); }
}

if (opts.cmd === "setup") {
  const { installSkill, commandFor, SKILL_NAME } = await import("../src/setup.js");
  const self = fileURLToPath(import.meta.url);
  // « crewmap » seulement si celui du PATH est bien ce fichier : un ancien crewmap global ne connaît pas --brief ni link.
  const found = await new Promise((ok) => {
    const p = spawn(process.platform === "win32" ? "where" : "which", ["crewmap"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", () => ok(out.split("\n")[0].trim()));
    p.on("error", () => ok(""));
  });
  const { realpath } = await import("node:fs/promises");
  const same = async (a, b) => { try { return (await realpath(a)) === (await realpath(b)); } catch { return false; } };
  const onPath = !!found && await same(found, self);
  // Node : le lien stable du PATH (/opt/homebrew/bin/node…) plutôt que le chemin versionné, qui casse à la mise à jour.
  const nodeOnPath = await new Promise((ok) => {
    const p = spawn(process.platform === "win32" ? "where" : "which", ["node"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", () => ok(out.split("\n")[0].trim()));
    p.on("error", () => ok(""));
  });
  const node = nodeOnPath && await same(nodeOnPath, process.execPath) ? nodeOnPath : process.execPath;
  const command = commandFor(self, { onPath, node });
  const dest = `${root}/.claude/skills/${SKILL_NAME}/SKILL.md`;
  if (!opts.yes) {
    if (!process.stdin.isTTY) { console.error(`Ajoute --yes pour installer ${dest} sans question.`); process.exit(2); }
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question(`\n  Installer la skill /${SKILL_NAME} dans ${dest} ? [o/N] `)).trim().toLowerCase();
    rl.close();
    if (!["o", "oui", "y", "yes"].includes(a)) { console.log("  Rien n'a été écrit."); process.exit(0); }
  }
  const r = await installSkill(root, { command });
  const what = { created: "installée", updated: "mise à jour", same: "déjà à jour" }[r.status];
  console.log(`
  ✓ Skill /${SKILL_NAME} ${what} : ${r.path}
    Commande utilisée par la skill : ${command}

  Dans Claude Code, ouvert dans ${root} :
    /${SKILL_NAME}
  Claude lit tous les agents et skills (sous-projets compris), propose les liens, et n'écrit que ceux
  que tu valides.
`);
  process.exit(0);
}

if (opts.json) {
  const { buildGraph } = await import("../src/graph.js");
  console.log(JSON.stringify(await buildGraph(root, { global: opts.global, nested: opts.nested }), null, 2));
  process.exit(0);
}

// Dans un terminal, crewmap tourne sous un petit superviseur qui lit le clavier :
// Ctrl+R relance le serveur (avec le code à jour), Ctrl+C l'arrête.
const child = !!process.env.CREWMAP_CHILD;
if (!child && process.stdin.isTTY && process.stdout.isTTY) {
  supervise();
} else {
  await serve();
}

function supervise() {
  let proc = null, port = opts.port, first = true, restarting = false, quitting = false;
  const start = () => {
    proc = fork(fileURLToPath(import.meta.url), process.argv.slice(2), {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      env: { ...process.env, CREWMAP_CHILD: "1", ...(first ? {} : { CREWMAP_PORT: String(port), CREWMAP_NO_OPEN: "1" }) },
    });
    proc.on("message", (m) => { if (m?.port) port = m.port; });
    proc.on("exit", (code) => {
      proc = null;
      if (quitting) return leave(0);
      if (restarting) { restarting = false; first = false; return start(); }
      console.log(`\n  Le serveur s'est arrêté (code ${code}). Ctrl+R pour le relancer, Ctrl+C pour quitter.`);
    });
  };
  const leave = (code) => { try { process.stdin.setRawMode(false); } catch { /* ignoré */ } process.exit(code); };
  const quit = () => {
    if (quitting || !proc) return leave(0); // deuxième Ctrl+C, ou plus de serveur : on quitte tout de suite
    quitting = true;
    proc.kill("SIGTERM");
    setTimeout(() => leave(0), 3000).unref();
  };
  const restart = () => {
    if (quitting || restarting) return;
    console.log("\n  ↻ Redémarrage de crewmap…");
    if (!proc) { first = false; return start(); }
    restarting = true;
    proc.kill("SIGTERM");
  };
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("data", (b) => {
    const k = b.toString();
    if (k === "\u0003" || k === "\u0004") quit();      // Ctrl+C, Ctrl+D
    else if (k === "\u0012") restart();                 // Ctrl+R
  });
  process.on("SIGTERM", quit);
  process.on("SIGHUP", quit);
  start();
}

async function serve() {
const { startServer } = await import("../src/server.js");

const srv = await startServer({ root, port: opts.port, global: opts.global, nested: opts.nested, readOnly: opts.readOnly });
const g = srv.graph();
const errors = g.issues.filter((i) => i.severity === "error").length;
const warnings = g.issues.length - errors;
console.log(`
  crewmap  ${root}
  → ${g.projects.length > 1 ? `${g.projects.length} projets, ` : ""}${g.stats.agents} agents, ${g.stats.skills} skills, ${g.stats.mcp} MCP, ${g.stats.edges} liens
  → ${errors} erreur(s), ${warnings} avertissement(s)
  → ${srv.url}   (${child ? "Ctrl+R pour redémarrer, " : ""}Ctrl+C pour quitter)${opts.readOnly ? "\n  → lecture seule" : ""}
`);
if (g.stats.agents + g.stats.skills === 0) {
  console.log("  Aucun agent ni skill dans .claude/ : essayez --global pour voir ceux de ~/.claude.\n");
}
if (opts.open) openBrowser(srv.url);

let stopping = false;
const stop = async () => {
  if (stopping) process.exit(0); // deuxième Ctrl+C : on quitte sans attendre
  stopping = true;
  console.log("\n  Arrêt de crewmap…");
  setTimeout(() => process.exit(0), 2000).unref(); // filet de sécurité
  try { await srv.close(); } finally { process.exit(0); }
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("disconnect", stop); // superviseur disparu : on ne reste pas orphelin
process.send?.({ port: Number(new URL(srv.url).port) });
}
