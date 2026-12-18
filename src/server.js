// Serveur local : sert l'interface, expose le graphe, pousse les mises à jour par WebSocket
// et applique les modifications demandées par l'interface (voir edit.js).
// Écoute uniquement sur 127.0.0.1 ; les écritures exigent la même origine et du JSON.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { watch } from "chokidar";
import { buildGraph } from "./graph.js";
import { listSessions, getSession } from "./history.js";
import { mcpHealth } from "./mcpHealth.js";
import { liveState } from "./live.js";
import { skillStatus, installSkill, detectCommand } from "./setup.js";
import { chooseHarness, HARNESS_IDS } from "./harness.js";
import { recorded, undo, redo, journalState, JournalError } from "./journal.js";
import { EditError, serialized, readAgent, createAgent, updateAgent, deleteAgent, moveAgent, addLink, removeLink,
  readSkill, createSkill, updateSkill, deleteSkill, saveMcp, deleteMcp, duplicateAgent, duplicateSkill, saveAgent, saveSkill, setProjectColor } from "./edit.js";

const UI_DIR = fileURLToPath(new URL("../dist/ui/", import.meta.url));
// Monté à chaque nouvelle route : l'interface (relue sur le disque) sait si ce serveur, peut-être lancé
// avant une mise à jour, la connaît.
export const API_LEVEL = 5;
const VERSION = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
const HOST = "127.0.0.1";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon" };

// Refuse les requêtes venant d'un autre nom d'hôte (protection contre le DNS rebinding).
function hostAllowed(req, port) {
  const h = (req.headers.host ?? "").toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

// Pour une écriture : la page doit venir de ce serveur (pas d'un autre site ouvert dans le navigateur).
function originAllowed(req, port) {
  const o = req.headers.origin;
  return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
}

const MAX_BODY = 512 * 1024;
async function readBody(req) {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new EditError("JSON attendu.", 415);
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new EditError("Requête trop grosse.", 413);
    chunks.push(c);
  }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; }
  catch { throw new EditError("JSON illisible."); }
}

async function serveStatic(req, res) {
  const url = new URL(req.url, "http://x");
  let p = decodeURIComponent(url.pathname);
  if (p === "/") p = "/index.html";
  const file = normalize(join(UI_DIR, p));
  if (!file.startsWith(UI_DIR.endsWith(sep) ? UI_DIR : UI_DIR + sep)) { res.writeHead(403).end(); return; }
  try {
    await stat(file);
    // Fichiers d'assets/ nommés par leur hash : immuables. Le reste (index.html) : toujours revalidé,
    // sinon le navigateur garde l'ancienne interface après une mise à jour.
    const cache = p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": cache });
    res.end(await readFile(file));
  } catch {
    try {
      res.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-cache" });
      res.end(await readFile(join(UI_DIR, "index.html")));
    } catch {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("Interface absente : lancez « npm run build » avant « crewmap ».");
    }
  }
}

function listen(server, port, tries = 10) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      if (err.code === "EADDRINUSE" && tries > 1) resolve(listen(server, port + 1, tries - 1));
      else reject(err);
    };
    const onListening = () => { server.off("error", onError); resolve(port); };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, HOST);
  });
}

export async function startServer({ root, port = 4800, global = false, nested = true, readOnly = false, log = console.log }) {
  let graph = await buildGraph(root, { global, nested });
  let actualPort = port;
  let watcher = null; // surveillance des fichiers, créée plus bas

  const broadcast = () => {
    const msg = JSON.stringify({ type: "graph", graph });
    for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
  };
  const rebuild = async () => { graph = await buildGraph(root, { global, nested }); watchProjects(); broadcast(); };
  // Dossiers des projets de la carte : l'historique de Claude Code est rangé par dossier de lancement.
  const projectDirs = () => (graph.projects ?? [{ key: "" }]).map((p) => ({ key: p.key, dir: join(root, p.key) }));

  // Écritures : une à la fois, sur le graphe le plus récent, puis la carte est reconstruite tout de suite.
  const write = (label, fn) => serialized(async () => {
    graph = await buildGraph(root, { global, nested });
    const result = await recorded(label, () => fn(graph)); // annulable avec ⌘Z
    await rebuild();
    log(`  ✎ ${label} : ${result.summary}${result.backup ? `  (sauvegarde ${result.backup})` : ""}`);
    return result;
  });

  // ⌘Z / ⇧⌘Z : défait ou refait la dernière écriture de crewmap, puis reconstruit la carte.
  const replay = (fn) => serialized(async () => {
    const result = await fn(root);
    await rebuild();
    log(`  ↺ ${result.summary}`);
    return result;
  });

  const server = createServer(async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { "content-type": TYPES[".json"], "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (!hostAllowed(req, actualPort)) { res.writeHead(403).end("Forbidden host"); return; }
    const path = new URL(req.url, "http://x").pathname;
    // Identifiant « nom » ou « nom@projet » (même nom dans deux projets), encodé dans l'adresse.
    const idIn = (re) => { const m = path.match(re)?.[1]; if (!m) return undefined; try { return decodeURIComponent(m); } catch { return undefined; } };
    const ID_RE = /^[\w.-]+(?:@[\w./-]+)?$/;
    const agentId = [idIn(/^\/api\/agents\/([^/]+)$/)].find((x) => x && /^[a-z0-9][a-z0-9-]*(?:@[\w./-]+)?$/.test(x) && !x.includes(".."));
    const moveId = [idIn(/^\/api\/agents\/([^/]+)\/move$/)].find((x) => x && /^[a-z0-9][a-z0-9-]*(?:@[\w./-]+)?$/.test(x) && !x.includes(".."));
    const skillId = [idIn(/^\/api\/skills\/([^/]+)$/)].find((x) => x && ID_RE.test(x) && !x.includes(".."));
    const mcpName = path.match(/^\/api\/mcp\/([A-Za-z0-9_-]+)$/)?.[1];

    try {
      if (req.method === "GET") {
        if (path === "/api/graph") return json(200, graph);
        if (path === "/api/meta") return json(200, { readOnly, version: VERSION, root, api: API_LEVEL });
        if (path === "/api/sessions") return json(200, await listSessions(projectDirs()));
        if (path === "/api/mcp-health") return json(200, await mcpHealth(root));
        if (path === "/api/live") return json(200, await liveState(projectDirs()));
        if (path === "/api/journal") return json(200, journalState());
        if (path === "/api/setup") return json(200, await skillStatus(root, graph.harness.current));
        const m = path.match(/^\/api\/sessions\/([A-Za-z0-9-]+)$/);
        if (m) {
          const s = await getSession(projectDirs(), m[1]);
          return s ? json(200, s) : json(404, { error: "Session introuvable" });
        }
        if (agentId) return json(200, await readAgent(root, graph, agentId));
        if (skillId) return json(200, await readSkill(root, graph, skillId));
        return serveStatic(req, res);
      }

      if (!path.startsWith("/api/")) { res.writeHead(405).end(); return; }
      if (!originAllowed(req, actualPort)) return json(403, { error: "Origine refusée." });
      if (readOnly) return json(403, { error: "crewmap est lancé en lecture seule (--read-only)." });
      const body = await readBody(req);

      if (req.method === "POST" && path === "/api/agents") return json(201, await write("création", (g) => createAgent(root, g, body)));
      if (req.method === "PATCH" && agentId) return json(200, await write(agentId, (g) => saveAgent(root, g, agentId, body)));
      if (req.method === "POST" && moveId) return json(200, await write(moveId, (g) => moveAgent(root, g, moveId, body)));
      if (req.method === "DELETE" && agentId) return json(200, await write(agentId, (g) => deleteAgent(root, g, agentId)));
      if (req.method === "POST" && path === "/api/skills") return json(201, await write("skill", (g) => createSkill(root, g, body)));
      if (req.method === "PATCH" && skillId) return json(200, await write(skillId, (g) => saveSkill(root, g, skillId, body)));
      if (req.method === "DELETE" && skillId) return json(200, await write(skillId, (g) => deleteSkill(root, g, skillId)));
      if (req.method === "POST" && path === "/api/mcp") return json(201, await write("mcp", (g) => saveMcp(root, g, body, { create: true })));
      if (req.method === "PUT" && mcpName) return json(200, await write(mcpName, (g) => saveMcp(root, g, { ...body, name: mcpName }, { create: false })));
      if (req.method === "DELETE" && mcpName) return json(200, await write(mcpName, (g) => deleteMcp(root, g, mcpName)));
      if (req.method === "POST" && path === "/api/undo") return json(200, await replay(undo));
      if (req.method === "POST" && path === "/api/redo") return json(200, await replay(redo));
      // Coller (⌘V) : toutes les copies en une seule opération, annulable d'un seul ⌘Z.
      if (req.method === "POST" && path === "/api/duplicate") {
        const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
        if (!items.length) return json(400, { error: "Rien à coller." });
        return json(201, await write("copie", async (g) => {
          const created = [];
          for (const it of items) {
            const fn = it?.kind === "skill" ? duplicateSkill : it?.kind === "agent" ? duplicateAgent : null;
            if (!fn) throw new EditError("Seuls les agents et les skills du projet se copient.");
            created.push({ from: String(it.id), ...(await fn(root, g, String(it.id))) });
            g = await buildGraph(root, { global, nested }); // le nom suivant doit voir cette copie
          }
          return { created, summary: created.length === 1 ? created[0].summary : `${created.length} copies collées : ${created.map((c) => c.id).join(", ")}.` };
        }));
      }
      // Bandeau « Relier tes agents avec Claude » : installe la skill /crewmap-link, dans le projet ou pour tous.
      if (req.method === "POST" && path === "/api/setup") {
        const scope = body.scope === "global" ? "global" : "project";
        const command = await detectCommand();
        return json(200, await write("skill crewmap-link", (g) => installSkill(root, { command, scope, harness: g.harness.current })));
      }
      // Outil utilisé dans ce dossier (Claude Code, Cursor…) : détecté au lancement, corrigé ici. Rien n'est écrit
      // dans le projet : le choix est gardé dans ~/.config/crewmap.
      if (req.method === "PUT" && path === "/api/harness") {
        const id = body.harness == null ? null : String(body.harness);
        if (id != null && !HARNESS_IDS.includes(id)) return json(400, { error: `Outil inconnu : ${id}.` });
        await chooseHarness(root, id);
        await rebuild();
        return json(200, graph.harness);
      }
      if (req.method === "PUT" && path === "/api/projects/color") return json(200, await write("couleur", (g) => setProjectColor(root, g, body)));
      if (req.method === "POST" && path === "/api/links") return json(201, await write("lien", (g) => addLink(root, g, body)));
      if (req.method === "DELETE" && path === "/api/links") return json(200, await write("lien", (g) => removeLink(root, g, String(body.id ?? ""))));
      return json(404, { error: "Route inconnue." });
    } catch (e) {
      if (e instanceof EditError || e instanceof JournalError) return json(e.status, { error: e.message });
      log(`  ! ${e.stack ?? e.message}`);
      return json(500, { error: e.message });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    // Un autre site ouvert dans le navigateur ne doit pas pouvoir lire la carte par WebSocket.
    if (!hostAllowed(req, actualPort) || !originAllowed(req, actualPort) || !req.url.startsWith("/ws")) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: "graph", graph }));
    });
  });

  // Surveillance : on reconstruit le graphe quand un fichier change, avec un petit délai pour regrouper.
  const targets = (keys) => keys.flatMap((k) => [join(root, k, ".claude"), join(root, k, ".mcp.json")]);
  const watched = new Set((graph.projects ?? [{ key: "" }]).map((p) => p.key));
  // Un sous-projet apparu après le lancement est surveillé dès la reconstruction suivante.
  function watchProjects() {
    if (!watcher) return;
    const fresh = (graph.projects ?? []).map((p) => p.key).filter((k) => !watched.has(k));
    for (const k of fresh) watched.add(k);
    if (fresh.length) watcher.add(targets(fresh));
  }
  watcher = watch(targets([...watched]), { ignoreInitial: true, depth: 4, ignored: (p) => p.includes(`${sep}.crewmap${sep}`) || p.endsWith(".tmp") });
  let timer = null;
  watcher.on("all", (event, path) => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        await rebuild();
        log(`  ↻ carte mise à jour (${event} ${path.replace(root, ".")})`);
      } catch (e) { log(`  ! erreur de lecture : ${e.message}`); }
    }, 200);
  });

  actualPort = await listen(server, port);
  return {
    url: `http://${HOST}:${actualPort}`,
    graph: () => graph,
    // Les pages ouvertes gardent une connexion en direct : on les coupe, sinon server.close attendrait sans fin.
    close: async () => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      const closed = new Promise((r) => server.close(r));
      server.closeAllConnections?.();
      await Promise.race([Promise.all([watcher.close(), closed]), new Promise((r) => setTimeout(r, 1500))]);
    },
  };
}
