#!/usr/bin/env node
// crewmap : la carte vivante des agents Claude Code d'un projet, dans le navigateur.
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { startServer } from "../src/server.js";
import { buildGraph } from "../src/graph.js";

const HELP = `
crewmap [dossier] [options]

  Affiche et modifie la carte des agents, skills et serveurs MCP d'un projet Claude Code.
  Chaque écriture ne touche que le frontmatter (ou le prompt si tu l'édites), après une
  sauvegarde dans .claude/.crewmap/backups.

Options
  --port <n>     port local (défaut 4800, le suivant libre si occupé)
  --global       inclut aussi ~/.claude/agents et ~/.claude/skills
  --no-open      n'ouvre pas le navigateur
  --json         affiche le graphe en JSON et quitte
  --read-only    interdit toute modification depuis l'interface
  -h, --help     affiche cette aide
`;

function parseArgs(argv) {
  const o = { dir: ".", port: 4800, global: false, open: true, json: false, readOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--port") o.port = Number(argv[++i]);
    else if (a === "--global") o.global = true;
    else if (a === "--no-open") o.open = false;
    else if (a === "--json") o.json = true;
    else if (a === "--read-only") o.readOnly = true;
    else if (a.startsWith("-")) { console.error(`Option inconnue : ${a}`); process.exit(2); }
    else o.dir = a;
  }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) { console.error("Port invalide."); process.exit(2); }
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

if (opts.json) {
  console.log(JSON.stringify(await buildGraph(root, { global: opts.global }), null, 2));
  process.exit(0);
}

const srv = await startServer({ root, port: opts.port, global: opts.global, readOnly: opts.readOnly });
const g = srv.graph();
const errors = g.issues.filter((i) => i.severity === "error").length;
const warnings = g.issues.length - errors;
console.log(`
  crewmap  ${root}
  → ${g.stats.agents} agents, ${g.stats.skills} skills, ${g.stats.mcp} MCP, ${g.stats.edges} liens
  → ${errors} erreur(s), ${warnings} avertissement(s)
  → ${srv.url}   (Ctrl+C pour quitter)${opts.readOnly ? "\n  → lecture seule" : ""}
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
