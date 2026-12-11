# crewmap

See, run and edit your team of Claude Code agents as a live map, with one command.

crewmap reads the agents, skills and MCP servers of a project and draws them as a graph in your browser:
who calls whom, which skill each agent loads, which teams they belong to, and which files Claude Code
will silently ignore. From the same page you can edit the team, launch a prompt, and watch the
workflow run: the agent that is working glows, and every delegation lights up in green.

Everything stays on your machine. The server listens on `127.0.0.1` only.

![A prompt running live: the orchestrator has delegated, the reviewer is working, each delegation lights up in green](docs/images/crewmap-live.png)

<sub>A workflow in progress: the prompt (left) went to the orchestrator, which delegated to test-runner (done), then to reviewer (glowing: working now).</sub>

## Features

- **Map**: agents, skills and MCP servers, with the links between them and coloured teams.
- **Editing**:
  - add an agent, a skill or an MCP server;
  - link items by dragging; remove a link;
  - edit an agent's description, model, tools, skills, MCP servers, teams and prompt.

  crewmap changes only the frontmatter it needs to, and backs up every file before writing it.
- **Run a prompt**: pick the agent that receives it, choose read-only or edit mode, and press Launch.
- **Live view**: the halo shows the agent that is working right now. Green, numbered links show each
  delegation (prompt → agent → sub-agent). A feed lists the steps, and the final answer appears at the end.
  This also works for workflows started from a terminal.
- **History**: every past session of the project, with its prompts, sub-agents and tool calls.
- **MCP health**: crewmap reads the connection logs written by Claude Code. When a server fails, it shows
  "connection problem" with the error and a hint.
- **Checks**: invalid frontmatter, unknown tools, and calls that are impossible at runtime.

![The map of a team: agents, a skill, declared and deduced links, problems found in the files](docs/images/crewmap-map.png)

<sub>The map of a team, with its teams, links and the problems Claude Code would silently ignore.</sub>

## Quick start

```bash
git clone <this repo> crewmap && cd crewmap
npm install
npm run build                          # builds the web interface into dist/ui
node bin/crewmap.js /path/to/project   # or run it from inside the project
```

Your browser opens on `http://127.0.0.1:4800`.

Options:

- `--port <n>`
- `--global`: also read `~/.claude`, read-only
- `--read-only`
- `--no-open`
- `--json`: print the graph and exit

Requirements:

- Node.js 20 or later.
- The `claude` CLI on your `PATH`, only to launch prompts from the interface.

## Documentation

| | |
|---|---|
| [User guide](docs/user-guide.md) | The map, editing, teams, running prompts, the live view, history and MCP health |
| [Architecture](docs/architecture.md) | Modules, data flow, and the files crewmap reads and writes |
| [HTTP and WebSocket API](docs/api.md) | Every route and message of the local server |
| [Security](docs/security.md) | What the local server accepts, and what it never does |
| [Contributing](CONTRIBUTING.md) | Development loop, tests and conventions |

## Where links come from

| Source | Shown as | Example |
|---|---|---|
| Certain: official fields | solid grey line | `skills: [report]`, `tools: Agent(worker)`, `mcp__github__…` |
| Declared: `crewmap` field | solid white line (black in light mode) | `calls`, `next` |
| Deduced: name found in the text | dashed grey line | “Delegate the review to reviewer.” |
| Live run | green line, animated while running | a delegation made by the workflow in progress |

## The `crewmap` field

This field is optional and goes in the agent's frontmatter. Claude Code ignores unknown frontmatter fields,
and only the body of the file becomes the prompt.

```yaml
---
name: test-runner
description: Runs the tests and summarises failures.
tools: Agent, Read, Bash
crewmap:
  team: [frontend, quality]          # one or more teams, one colour each
  calls: ["frontend-coder: fix failures"]
  next: [reviewer]
---
```

Team colours and hidden deduced links are stored in `.claude/crewmap.json`:

```json
{ "teams": { "frontend": "#6a9bcc" }, "rejected": [{ "from": "reviewer", "to": "orchestrator" }] }
```

Add `.claude/.crewmap/` (backups and trash) to the project's `.gitignore`.

## Shortcuts

| Key | Action |
|---|---|
| `N` / `K` / `M` | new agent / skill / MCP server |
| drag the `+` handle | link to an agent, skill or MCP server |
| `⌫` | delete the selected link |
| `F` | fit the view |
| `⌘S` | save |
| `⌘↵` | launch the prompt |
| `1` / `2` | map / history |

## Status

Version 0.1, private for now. crewmap reads some files that Claude Code does not document: session history,
MCP logs and the `stream-json` output. It reads them defensively, but they may change between Claude Code releases.
