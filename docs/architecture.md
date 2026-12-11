# Architecture

crewmap is a small Node.js server and a React single-page app. It has no database and no build step on the
server side. Everything it knows comes from files on disk.

```
bin/crewmap.js        CLI: parses options, starts the server, opens the browser
src/
  parse.js            frontmatter parsing (yaml), line numbers kept for messages
  validate.js         checks agent and skill files: required fields, known tools, crewmap keys
  detect.js           deduced links: agent names mentioned in a prompt, with a verb and a confidence
  graph.js            builds the graph: nodes (agents, skills, MCP), edges, teams, issues
  edit.js             every write: agents, skills, links, .mcp.json (backup, atomic write, conflict check)
  history.js          reads ~/.claude/projects/<project>/*.jsonl into sessions → turns → steps
  live.js             active sessions (editor or terminal) → "runs": root agent, nested delegations, events
  mcpHealth.js        reads Claude Code's MCP logs, gives one status per server, redacts tokens
  server.js           HTTP + WebSocket on 127.0.0.1, file watcher, routes (see api.md)
ui/src/
  App.jsx             shell: header, tabs, status bar, WebSocket and polling
  MapView.jsx         the map (React Flow + dagre), panels, editors, live overlay
  RunView.jsx         live feed, prompt node, runOverlay() (who works, who waits)
  Resources.jsx       skill and MCP panels and dialogs, MCP status
  HistoryView.jsx     sessions and turns
  ui.jsx              toasts, dialogs, confirmations, shortcuts, form pickers
  styles.css          theme (light / dark), grid paper, nodes, live effects
test/                 node:test suites, on test/fixtures/demo
```

## Data flow

```
.claude/agents, .claude/skills, .mcp.json ──▶ graph.js ──▶ server ──WebSocket "graph"──▶ map
          ▲                                            │
          └──────────── edit.js ◀── POST/PATCH/DELETE ◀┘ (same origin, JSON)

~/.claude/projects/<p>/*.jsonl ──▶ history.js ──▶ live.js ──GET /api/live──▶ live overlay
                                             └──▶ GET /api/sessions ──▶ history tab
Claude Code MCP logs ──▶ mcpHealth.js ──GET /api/mcp-health──▶ MCP status
```

A file watcher (chokidar) rebuilds the graph 200 ms after a change and pushes it to every open page. It ignores
`.claude/.crewmap/` and temporary files.

## The graph

`buildGraph(root, { global })` returns `{ root, generatedAt, nodes, edges, teams, issues, stats }`.

- **Nodes**: `agent`, `skill` and `mcp`.
  - Agent ids are their `name`, or the file name when `name` is missing.
  - MCP ids are `mcp:<name>`.
  - A node has a `scope` (`project`, `global` or `unknown`), `editable`, `valid` and `issues`.
  - MCP nodes from `.mcp.json` carry a `config` with the names of env variables and headers, never their values.
- **Edges**: `{ id, from, to, type, source }`.
  - Types: `skill`, `spawn` (from `Agent(x)`), `mcp`, `calls` and `next`.
  - Sources: `certain`, `declared` and `deduced`.
  - Deduced edges carry `confidence` and `mentions`.
- **Teams** come from `crewmap.team` and get colours from a fixed palette. They can be overridden in `.claude/crewmap.json`.

## Runs

crewmap never starts Claude Code. Prompts are written in the editor or the terminal, and `live.js` rebuilds the last
exchange of each active session (written less than 2 minutes ago) into a run:

```js
{
  id, origin,            // origin: "éditeur" | "terminal" | "externe", from the session's entrypoint
  sessionId, title, prompt, agent, delegated,
  status,                // running | done
  startedAt, endedAt, result,
  nodes: [{ key, agent, parent, status, task, tools, lastTool, start, end }],  // key "root" = the receiving agent
  events: [{ at, kind, agent, from, text }]  // kind: prompt | delegate | tool | done | fail | end
}
```

- The root agent comes from the session's `agent-setting` line, which Claude Code writes for `--agent`. Without it, the
  root is `session`.
- Sub-agents come from `history.js`:
  - `Agent` / `Task` tool calls are linked to their transcripts in `<session>/subagents/`;
  - background agents stay running until their `<task-notification>` arrives.
- In the UI, `runOverlay(run)` turns a run into the agents' states.
  - `work` is a running node with no running child.
  - `wait` is a running node with a running child.
  - `done` and `failed` are the end states.
  - It also returns the ordered list of delegations (`hops`) that the map draws in green.

## Files crewmap writes

| File | When |
|---|---|
| `.claude/agents/<name>.md` | create, edit, link: frontmatter only, plus the body when you edit the prompt |
| `.claude/skills/<name>/SKILL.md` | create or edit a skill |
| `.mcp.json` | create, edit or delete a server, keeping the other keys |
| `.claude/crewmap.json` | hidden deduced links (`rejected`), team colours |
| `.claude/.crewmap/backups/` | a copy before every write |
| `.claude/.crewmap/trash/` | deleted agents and skills |

All writes go through one queue (`serialized`). Each write re-reads the file and checks a hash against the version
the editor opened, which gives a 409 conflict when the file changed. It then validates the resulting YAML, writes a
temporary file and renames it.
