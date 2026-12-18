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
  crewmap setup [dossier] [--global] [--yes]
                 installe la skill /crewmap-relier : dans Claude Code, elle lit tous les agents et
                 skills du dossier, propose les liens à créer, et écrit ceux que tu valides.
                 Avec --global : une seule fois pour tous tes projets (~/.claude/skills)
                 Au premier lancement de crewmap dans un dossier qui a des agents, la question est posée.
  crewmap uninstall [dossier] [--global] [--purge] [--yes]
                 enlève la skill /crewmap-relier du projet. Tes agents, skills et liens restent.
                 Avec --purge : aussi .claude/crewmap.json et .claude/.crewmap (sauvegardes et corbeille)
                 Avec --global : enlève la skill de ~/.claude/skills, les réponses « plus tard » et le paquet npm global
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
  // Sous-commandes : setup, uninstall, link.
  if (["setup", "uninstall", "link"].includes(argv[0])) { o.cmd = argv[0]; argv = argv.slice(1); }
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
    else if (o.cmd === "uninstall" && a === "--purge") o.purge = true;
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

/** Question oui/non dans le terminal ; sans terminal, il faut --yes. */
async function ask(question, hint) {
  if (!process.stdin.isTTY) { console.error(hint); process.exit(2); }
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return ["o", "oui", "y", "yes"].includes(a);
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
  const { installSkill, detectCommand, skillPath, SKILL_NAME } = await import("../src/setup.js");
  const command = await detectCommand(fileURLToPath(import.meta.url));
  // --global : une seule fois pour tous les projets, dans ~/.claude/skills (Claude Code la trouve partout).
  const scope = opts.global ? "global" : "project";
  const dest = skillPath(scope, root);
  if (!opts.yes && !await ask(`\n  Installer la skill /${SKILL_NAME} dans ${dest} ? [o/N] `, `Ajoute --yes pour installer ${dest} sans question.`)) {
    console.log("  Rien n'a été écrit."); process.exit(0);
  }
  const r = await installSkill(root, { command, scope });
  const what = { created: "installée", updated: "mise à jour", same: "déjà à jour" }[r.status];
  console.log(`
  ✓ Skill /${SKILL_NAME} ${what} : ${r.path}
    Commande utilisée par la skill : ${command}

  Dans Claude Code, ouvert dans ${scope === "global" ? "n'importe quel projet" : root} :
    /${SKILL_NAME}
  Claude lit tous les agents et skills (sous-projets compris), propose les liens, et n'écrit que ceux
  que tu valides.
`);
  process.exit(0);
}

if (opts.cmd === "uninstall") {
  if (opts.global && opts.purge) { console.error("--purge concerne un projet : lance « crewmap uninstall --purge » dans son dossier, sans --global."); process.exit(2); }
  const { uninstallPlan, uninstall, globalPackage, removeGlobalPackage } = await import("../src/setup.js");
  const plan = await uninstallPlan(root, { scope: opts.global ? "global" : "project", purge: opts.purge });
  const pkg = opts.global ? await globalPackage() : null;
  const more = opts.global ? "" : "\n  Pour enlever crewmap de l'ordinateur : crewmap uninstall --global";
  if (!plan.length && !pkg) { console.log(`\n  Rien à désinstaller ${opts.global ? "sur cet ordinateur" : `dans ${root}`}.${more}\n`); process.exit(0); }
  const what = { state: "réponses « plus tard »", skill: "skill /crewmap-relier", config: "couleurs et liens masqués", data: "sauvegardes et corbeille : les agents supprimés ne seront plus récupérables" };
  console.log(`\n  À enlever :\n${plan.map((x) => `    - ${x.path}  (${what[x.kind]})`).join("\n")}${pkg ? `${plan.length ? "\n" : ""}    - ${pkg}  (paquet npm global)` : ""}`);
  console.log("  Tes agents, tes skills et tes liens ne sont pas modifiés.");
  if (!opts.yes && !await ask("\n  Continuer ? [o/N] ", "Ajoute --yes pour désinstaller sans question.")) { console.log("  Rien n'a été enlevé."); process.exit(0); }
  try {
    const r = await uninstall(plan);
    for (const p of r.removed) console.log(`  ✓ enlevé : ${p}`);
    for (const p of r.kept) console.log(`  ! gardé, il contient d'autres fichiers : ${p}`);
  } catch (e) { console.error(`✗ ${e.message}`); process.exit(1); }
  if (pkg) {
    if (!await removeGlobalPackage()) { console.error("✗ npm n'a pas pu enlever le paquet. Lance toi-même : npm uninstall -g crewmap"); process.exit(1); }
    console.log(`  ✓ enlevé : ${pkg}`);
  }
  console.log(`${more}\n`);
  process.exit(0);
}

if (opts.json) {
  const { buildGraph } = await import("../src/graph.js");
  console.log(JSON.stringify(await buildGraph(root, { global: opts.global, nested: opts.nested }), null, 2));
  process.exit(0);
}

// Premier lancement dans un dossier qui a des agents : on propose la skill qui les relie, une seule fois.
if (!process.env.CREWMAP_CHILD && !opts.readOnly && process.stdin.isTTY && process.stdout.isTTY) await offerSetup();

async function offerSetup() {
  const { setupOffer, setupLater, installSkill, detectCommand, SKILL_NAME } = await import("../src/setup.js");
  const offer = await setupOffer(root, { nested: opts.nested }).catch(() => null);
  if (!offer) return;
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`
  ${offer.agents} agents dans ce dossier. La skill /${SKILL_NAME} les fait lire à Claude : il dit qui fait quoi,
  reconnaît les workflows, propose les liens entre agents, skills et serveurs MCP, et n'écrit que ce que tu valides.
`);
  const a = (await rl.question("  Installer la skill ?  [p] dans ce projet   [g] pour tous mes projets   [n] plus tard : ")).trim().toLowerCase();
  rl.close();
  if (a === "p" || a === "g") {
    const scope = a === "g" ? "global" : "project";
    const r = await installSkill(root, { command: await detectCommand(fileURLToPath(import.meta.url)), scope });
    console.log(`
  ✓ Skill installée : ${r.path}
  → Maintenant, dans Claude Code ouvert dans ${root}, tape :  /${SKILL_NAME}
    (crewmap uninstall pour l'enlever)`);
  } else {
    await setupLater(root);
    console.log(`  D'accord, la question ne reviendra pas pour ce dossier. Plus tard : crewmap setup`);
  }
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
