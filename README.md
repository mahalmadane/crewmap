# crewmap

**The AI agents supervisor.** Supervise your team of AI agents live: see it as a map, follow every delegation,
and fix it from the same page, with one command.

crewmap works with Claude Code, and also reads the agents, skills and MCP servers of Cursor, Codex, Gemini CLI and
Antigravity in the same folder (shown and checked; the live view follows Claude Code). It detects which tool you use,
and you can change it from the page.

crewmap reads the agents, skills and MCP servers of a project and draws them as a graph in your browser:
who calls whom, which skill each agent loads, which teams they belong to, and which files Claude Code
will silently ignore. From the same page you can edit the team. Write your prompts as usual in your editor or terminal
(Claude Code), and watch the workflow on the map: the agent that is working glows, and every delegation
lights up in green. crewmap never runs anything itself: it observes.

Everything stays on your machine. The server listens on `127.0.0.1` only.

![A prompt running live: the orchestrator has delegated, the reviewer is working, each delegation lights up in green](https://cdn.jsdelivr.net/npm/crewmap/docs/images/crewmap-live.png)

<sub>A prompt written in the editor, shown live: it went to the orchestrator, which delegated to test-runner (done), then to reviewer (glowing: working now).</sub>

## Features

- **Map**: agents, skills and MCP servers, with the links between them and coloured teams.
- **Editing**:
  - add an agent, a skill or an MCP server;
  - link items by dragging; remove a link;
  - edit an agent's description, model, tools, skills, MCP servers, teams and prompt.

  crewmap changes only the frontmatter it needs to, and backs up every file before writing it.
- **Live view**: for any prompt written in your editor or terminal, the halo shows the agent that is working
  right now. Green, numbered links show each delegation (prompt → agent → sub-agent). A feed lists the steps,
  and the final answer appears at the end.
- **Several projects in one folder**: a folder that holds several projects, each with its own `.claude/`
  (an API and a mobile app, say), is one map. Each project gets its own frame. Links between projects are
  kept. When there are several projects, a new agent asks which project it belongs to. To move an agent to
  another project, drop it into that project's frame, or pick the project in its editor. crewmap asks
  before it moves the file, says which links now point to another agent, and ⌘Z puts it back. Each frame has its own colour:
  click anywhere in the empty area of a frame to select the project and pick its colour in the side panel (a
  palette, a custom colour or grey, saved in `.claude/crewmap.json`). Drag it from anywhere in that area to
  move the whole project with its agents, as in n8n. Frames never overlap: a frame or an agent stops against
  the other frames. Two projects may each have an agent
  with the same name; links go to the agent of the same project.
- **Parallel sessions**: sessions running at the same time (two terminals, two projects) are all drawn in
  green, with one tab per session in the feed.
- **History**: every past session of the project and its sub-projects, with its prompts, sub-agents and tool calls.
- **MCP health**: crewmap reads the connection logs written by Claude Code. When a server fails, it shows
  "connection problem" with the error and a hint.
- **Checks**: invalid frontmatter, unknown tools, and calls that are impossible at runtime.
- **French or English**: switch with the FR / EN button at the top of the page.

![The map of a team: agents, a skill, declared and deduced links, problems found in the files](https://cdn.jsdelivr.net/npm/crewmap/docs/images/crewmap-map.png)

<sub>The map of a team, with its teams, links and the problems Claude Code would silently ignore.</sub>

## Quick start

From the folder of your Claude Code project:

```bash
npx crewmap
```

Your browser opens on `http://127.0.0.1:4800`. To install it for good and type just `crewmap`:

```bash
npm install -g crewmap
crewmap                  # or: crewmap /path/to/project
```

Options:

- `--port <n>`
- `--global`: also read `~/.claude`, read-only
- `--root-only`: ignore sub-projects (sub-folders with their own `.claude/`, up to 3 levels deep;
  `node_modules`, build folders and test fixtures are skipped)
- `--read-only`
- `--no-open`
- `--json`: print the graph and exit
- `--brief`: print a compact summary for Claude: agents, skills, written links and suggested ones

Linking many agents at once:

```bash
crewmap setup            # installs the /crewmap-link skill in this project's .claude/skills/ (asks first)
crewmap setup --global   # once for all your projects, in ~/.claude/skills/
```

`.claude/` is created if the folder has none. You don't have to remember it: the first time the map opens on a
folder with at least two agents, a welcome window explains the steps and offers to install the skill (it then stays as
a banner; "Later" hides it for that folder); ⌘Z removes an install.

Then type `/crewmap-link` in Claude Code (or Cursor, Antigravity, Gemini CLI; `$crewmap-link` in Codex). Your agent reads every agent, skill and MCP server (`crewmap --brief`), says
who does what and which workflows it sees, proposes a numbered table of links with a reason for each, and writes only
the ones you approve, through `crewmap link <from> <to> --type calls|next|skill|mcp --note "…"` (a backup is made of
every file it changes).
On the map, a deduced link has **Confirm** buttons that write it as a real link.

To remove it: `crewmap uninstall` in the project, or `crewmap uninstall --global` for the computer, npm package included
(see [Uninstalling](docs/user-guide.md#uninstalling)).

Requirements:

- Node.js 20 or later.
- Claude Code, in your editor or terminal, to run the prompts that crewmap shows.

From source:

```bash
git clone https://github.com/mahalmadane/crewmap.git && cd crewmap
npm install
npm run build                          # builds the web interface into dist/ui
node bin/crewmap.js /path/to/project
```

## Documentation

| | |
|---|---|
| [User guide](docs/user-guide.md) | The map, editing, teams, the live view, history and MCP health |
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
| `1` / `2` | map / history |

## Status

Early version (0.x). crewmap reads some files that Claude Code does not document: session history,
and MCP logs. It reads them defensively, but they may change between Claude Code releases.

## License

[MIT](LICENSE) © 2026 MAHALMADANE
