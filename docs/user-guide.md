# User guide

## Starting crewmap

```bash
node bin/crewmap.js [project-path] [options]
```

Without a path, crewmap uses the current folder. It reads `.claude/agents/*.md`, `.claude/skills/*/SKILL.md` and
`.mcp.json`. With `--global` it also reads `~/.claude/agents` and `~/.claude/skills`. Global items are marked
**G** and cannot be edited.

| Option | Effect |
|---|---|
| `--port <n>` | Port to use (default 4800). If it is taken, the next free port is used. |
| `--global` | Also show your global agents and skills, read-only. |
| `--root-only` | Ignore sub-projects (see [Several projects](#several-projects-in-one-folder)). |
| `--brief` | Print a short JSON summary (agents, skills, links, suggestions) and exit. Claude reads it. |
| `--read-only` | Disables every write. |
| `--no-open` | Does not open the browser. |
| `--json` | Prints the graph as JSON and exits. Useful in CI. |

The map refreshes by itself when a file changes on disk, whether you edit it in crewmap, in your editor or with Claude Code.

In the terminal where crewmap runs:

| Key | Effect |
|---|---|
| `Ctrl+R` | Restart the server, with the latest code (after a `git pull`, for example). Same port, the browser is not reopened, and the open page reconnects by itself. |
| `Ctrl+C` | Stop crewmap, even with a page open. Press it twice to quit without waiting. |

These keys need a real terminal. When crewmap runs in the background or from a script, stop it with `kill`.

## Language and theme

The **FR / EN** button at the top right switches the interface between French and English. The first time, crewmap
follows your browser's language. The button next to it switches between the dark and light themes. Both choices are kept
in the browser. The messages in the terminal stay in French.

## The map

- **Agents** are robots. The bar under the robot shows the agent's teams, one colour per team, and the model is written below the name.
- **Skills** are books in a dashed kraft circle.
- **MCP servers** are plugs in a dashed blue circle. A red **!** means the last connection failed.
- A red **?** is a name used in a link that matches no agent or skill.
- An amber or red badge counts the problems in a file. Click the node to read them.

Drag nodes to arrange them. Positions are remembered per project in your browser. **Tidy up** lays the map out again and straightens every link.

The **main session** node, on the left with a double border, is the main agent: the Claude Code session you
write to. It receives the prompt and decides to delegate with the `Agent` tool, so a dotted line goes from it to every
agent it can call. Select it to light those lines and read when it delegates. The **main agent** switch hides it.
In the live view, delegations start from this node when the session was not launched with `--agent`.

Links do not pile up on each other:
- several links between the same two nodes are drawn side by side, each on its own curve;
- the links leaving or reaching a node are spread along its edge instead of meeting at one point;
- a link that goes back to the left loops under the nodes instead of crossing the map.

To move a link yourself, drag its label (or the small square that shows on a selected link without a label): the curve passes through the point where you release it. Double-click the label to straighten the link again. Bent links are remembered per project in your browser, like node positions; nothing is written to your files.
The team chips at the top filter the map, and the **deduced links** switch shows the links guessed from the text. They are hidden by default; your choice is remembered in the browser.

The right panel shows the overview when nothing is selected: counts, problems and MCP connections.
When you click a node, the panel shows a summary: its links, model, tools and problems. Clicking an agent, a skill or an MCP server of the project opens its editor directly, with every field. Items crewmap cannot write (global, plugin or built-in) show the summary, with an **Edit** button when a copy can be edited. Clicking a problem in the overview opens the editor of the file at fault.

## Editing

| What | How |
|---|---|
| New agent | `N` or **+ Agent**. A live preview shows the file that will be written. |
| New skill | `K` or **Skill**. It is created in `.claude/skills/<name>/SKILL.md`, and can be linked to agents right away. |
| New MCP server | `M` or **MCP**. It is written to `.mcp.json`, as stdio (command + args + env) or http/sse (url + headers). |
| Link two items | Drag the `+` handle of an agent and drop it on another agent, a skill or an MCP server. |
| Choose the link type between two agents | **calls** (it may call it) or **next** (it hands over after it). |
| Remove a link | Select it, then press `⌫` or the button in the panel. A deduced link is hidden rather than deleted. |
| Edit an agent | Click it and change name, description, model, tools, skills, MCP servers, teams or prompt, then press `⌘S`. |
| Edit a skill | Click it: name, description and instructions. |
| Edit an MCP server | Click it: the form (name, type, command, args, env, url, headers) is in the side panel. Env values already set are never sent to the browser; leave them empty to keep them. |
| Other frontmatter fields | **Advanced · other frontmatter fields** shows the keys the form does not handle (`color`, `permissionMode`, `hooks`…) as YAML. Edit them there; a key the form handles is refused. |
| Rename | Change **Name**. The file (or the skill folder) is renamed when its name matched, and every written link pointing to it (`calls`, `next`, `skills`, `mcpServers`…) is updated in the other agents. Prompts are not rewritten: a mention in a prompt keeps the old name. `⌘Z` undoes the whole rename. |
| Fix "Missing name field" | Click the agent: the **Name** field is filled with the file name. Save to add `name:` at the top of the frontmatter. |
| Delete an agent, a skill or an MCP server | Use the button at the bottom of the editor. The file goes to `.claude/.crewmap/trash/` (an MCP server is removed from `.mcp.json`). The written links pointing to it are removed from the other agents too, and the dialog lists them first. |

What happens on disk when you save:

- Only the frontmatter fields you changed are rewritten. Comments and list styles are kept.
- The prompt is rewritten only when you edit it.
- The previous version is copied to `.claude/.crewmap/backups/` first. The write is atomic.
- If the file changed since you opened it, saving is refused, so nothing is overwritten.
- Deleting cascades: `calls`, `next`, `Agent(name)`, `skills`, `mcpServers` and `mcp__…` entries that point to the deleted
  item are removed from the other project agents, each file backed up first. All files are checked before the first
  write. Global agents are never modified, and prompts are never rewritten: deduced links disappear on their own.
- MCP environment values never reach the browser, only their names. Leaving a field empty keeps the
  existing value. Prefer `${VAR}` references to real tokens.

## Several projects in one folder

Open crewmap on a folder that holds several projects, each with its own `.claude/` (an API and a mobile app,
say), and you get one map. crewmap looks for sub-folders with `.claude/agents`, `.claude/skills` or `.mcp.json`,
up to 3 levels deep. It skips `node_modules`, build folders and test fixtures.

- **Frames.** Each project is drawn in its own frame. Click the empty area of a frame to select the project, and
  pick its colour in the side panel: a palette, a custom colour, or grey. The colour is saved in
  `.claude/crewmap.json`. Drag a frame from anywhere in its empty area to move the whole project. Frames never
  overlap: a frame or an agent stops against the others.
- **Names.** Two projects may each have an agent with the same name. A link goes to the agent of the same
  project first, then to the root project, then anywhere. Links between projects are kept and marked as such.
- **New agent.** When there are several projects, the form asks which project the agent belongs to. Opened from
  a frame or from an agent's `+`, the project is filled in.
- **Moving an agent.** Drop an agent into another project's frame (the frame lights up), or pick another
  project in its editor. crewmap asks first, then moves the file to that project's `.claude/agents/`
  unchanged. Links keep their names, so some may now point to another agent of the same name: the message
  lists them. `⌘Z` moves it back.
- **Parallel sessions.** Sessions running at the same time in several projects are all drawn in green, with
  one tab per session in the feed.

## Other agent tools

crewmap reads the files of several agent tools in the same folder, and draws them on the same map:

| Tool | Agents | Skills | MCP servers |
| --- | --- | --- | --- |
| Claude Code | `.claude/agents/*.md` | `.claude/skills/` | `.mcp.json` |
| Cursor | `.cursor/agents/*.md` | `.cursor/skills/` | `.cursor/mcp.json` |
| Codex | `.codex/agents/*.toml` | `.agents/skills/` | `.codex/config.toml` (`[mcp_servers.…]`) |
| Gemini CLI | `.gemini/agents/*.md` | `.gemini/skills/` | `.gemini/settings.json` |
| Antigravity | | `.agents/skills/`, `.agents/workflows/` | `.agents/mcp_config.json` |

A node that does not come from Claude Code carries its tool's name (Cursor, Codex, Gemini CLI, `.agents`), in the map
and in the side panel. A sub-folder becomes a project as soon as one of these tools stores something in it. When
two tools of the same project have an agent with the same name, the second one is called `name@tool`
(`reviewer@cursor`). The same MCP server declared for two tools is drawn once, with both files.

### Which tool you use

When it starts, crewmap **detects the tool you use** in the folder: the one with the most agents (then skills and MCP
servers); Claude Code when there is a tie or nothing yet. The **tool** selector at the top of the page, next to FR / EN,
shows it ("Codex · detected") and lets you pick another one if the guess is wrong; the welcome window has the same
selector. The first entry goes back to detection. The choice is kept per folder in `~/.config/crewmap/state.json`,
never in your project, and `crewmap uninstall --global` removes it.

The tool you use decides:

- which nodes carry another tool's name: only those your tool does not read (Cursor also reads `.claude/` and
  `.codex/agents/`; Codex, Cursor and Antigravity share `.agents/skills/`);
- whether the main session is drawn: it is Claude Code's, so it shows only when Claude Code is the tool;
- where the `/crewmap-link` skill goes, and the command shown to run it (`$crewmap-link` in Codex). A copy also goes
  to every other tool used in the folder.

`crewmap setup` uses the same tool; `crewmap setup --tool cursor` forces one (`claude`, `cursor`, `codex`, `gemini`,
`antigravity`).

What differs from Claude Code:

- crewmap **shows and checks** these files but does not edit them: open them in their own tool. The `calls` and
  `next` links are the exception: they are written in the `crewmap:` field of Markdown agents (Cursor, Gemini CLI),
  which those tools ignore. A Codex agent (TOML) gets no link.
- The **live view** and the **history** follow Claude Code sessions only.
- `crewmap uninstall` removes every copy of the skill (`.claude/skills/`, `.agents/skills/`, `.gemini/skills/`).

These locations were checked in December 2026 against each tool's documentation; tell us if one has moved.

## Linking many agents at once

With 20 or 30 agents, linking them one by one takes time. crewmap installs a Claude Code skill that does it
with you:

```bash
crewmap setup            # in this project: .claude/skills/crewmap-link/SKILL.md (.claude/ is created if needed)
crewmap setup --global   # once for all your projects: ~/.claude/skills/crewmap-link/SKILL.md
```

You don't have to remember it: the first time the map opens on a folder with at least two agents, a welcome window
explains the steps and offers to install the skill **in this project** or **for all your projects**. Once it is
installed, the window shows the command to type, with a button that copies it. Closing the window leaves the same
offer in a banner above the map; **Later** hides both for that folder, and `⌘Z` removes an install. The skill was
called `/crewmap-relier` up to 0.2: installing `/crewmap-link` replaces it.

Then type `/crewmap-link` in Claude Code, opened in the same folder (it works the same in Cursor, Antigravity and
Gemini CLI, and as `$crewmap-link` in Codex; see [Other agent tools](#other-agent-tools)). The agent:

1. reads every agent, skill and MCP server with `crewmap --brief`, sub-projects included;
2. shows what it understood: **who does what** (one line per agent, with the skills and MCP servers it needs), the
   **workflows** it recognises (for example `orchestrator → frontend-coder → test-runner → reviewer`, with what is
   already linked and what is missing), and the problems that keep an agent from working;
3. proposes a numbered table of links per project and workflow, with a reason for each (it skips negated mentions
   such as "never call reviewer");
4. asks which ones to write: all, a list of numbers, or none;
5. writes only those, with `crewmap link <from> <to> --type calls|next|skill|mcp --note "…"`. A backup is made of
   every file it changes, and `⌘Z` on the map undoes it.

`calls` and `next` links are for the map; Claude Code itself ignores them, and `next` is what draws a workflow.
A `skill` link changes the agent's behaviour, since the skill is loaded into its context, and an `mcp` link gives it
access to the server. On the map, a deduced link also has **Confirm** buttons
that write it as a real link.

## Undo, copy and paste

| Keys | What it does |
|---|---|
| `⌘Z` / `Ctrl+Z` (or **↶** in the toolbar) | Undo the last action: a node moved, a link pulled, **Tidy up**, or a change crewmap wrote to a file (edit, creation, deletion with its links, new link, paste…). |
| `⇧⌘Z` or `⌘Y` (or **↷**) | Redo. |
| `⌘A` | Select every agent, skill and MCP server. `⇧` + click adds or removes one node. Dragging one node moves the whole selection. |
| `Ctrl+R` or `⌘R` | Refresh the page, on Mac too. What you had open and your unsaved drafts come back. |
| `⌘C` | Copy the selected agents and skills of the project. The text of their files also goes to the system clipboard, to paste in an editor. |
| `⌘V` | Paste: each one is duplicated as `name-copie` (then `-copie-2`…), with the same frontmatter, prompt and outgoing links, and only `name` changed. A skill is copied with its whole folder. One `⌘Z` removes the whole paste. |

Inside a text field, these keys keep their usual effect on the text.

Undoing a file change rewrites the file only if it is still exactly as crewmap left it. If you or Claude Code changed it
since, the undo is refused and nothing is touched. A file created by crewmap is moved to `.claude/.crewmap/undo/`, not
erased. The list of file changes lives in the crewmap server: it starts empty each time crewmap starts.

## What crewmap remembers

Refresh the page or close the tab and open crewmap again: you find the interface as you left it. Everything is kept in
your browser (`localStorage`), per project. Nothing is sent anywhere or written to your files.

- the page (Map or History), the theme and the language;
- on the map: the zoom and position, the node positions and bent links, the team filter, the **deduced links** switch,
  the selected item and whether its editor is open, the feed folded or open, and the workflows you cleared;
- in History: the open session and what you expanded;
- **changes you have not saved yet** in an agent or skill editor. The draft comes back only if the file has not changed
  since; if it was modified elsewhere in the meantime, the draft is dropped and a message says so, so nothing is
  overwritten. Saving or pressing **Cancel** clears it.

A form for a new agent, skill or MCP server is not kept.

## The live view

crewmap does not run prompts. You write them as usual in Claude Code, in your editor or in a terminal,
for example:

```bash
claude --agent orchestrator "Check the site and have the reviewer go over it"
```

crewmap reads the project's active sessions in `~/.claude/projects/` every 1.5 seconds and draws what happens. Every
active session is shown, even when the main agent works alone without delegating: its node then shows **working**.

- A green **prompt** card on the left, tagged **editor** or **terminal**, is linked to the agent that received it.
  - That agent is the one passed with `--agent`. Without it, a **main session** node stands in for it.
  - The tag comes from the `entrypoint` that Claude Code records. A terminal opened inside VS Code counts as the editor.
- The agent **working right now** is wrapped in a rotating halo, with the tag **working**.
- An agent that has **delegated** and is waiting has a green outline and the tag **delegates**.
- Each **delegation** lights its link in green. The link is numbered in order, labelled with the task, and animated
  until the sub-agent finishes. If no link was declared between the two agents, a green link is drawn anyway.
  An agent that is not on the map, such as a built-in `general-purpose`, appears as a temporary node.
- **Several levels.** A sub-agent can launch sub-agents of its own: up to three levels below the main session by
  default in Claude Code (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`). Each level lights its own link, for example
  session → orchestrateur → reviewer, and the numbers follow the order in which the delegations started.
  An agent called again by a sub-agent (A → B → A) is a new run of A, with a fresh context.
- **Resumes.** When Claude continues a sub-agent that already finished (`SendMessage` to its id or name), the link
  lights again with the label **resumed** and the feed shows "resumes … where it stopped". The resumed agent
  keeps its earlier conversation. The map shows the agent that was really resumed, whatever the final answer says.
- The rest of the map fades out, and the view frames the whole flow.
- The **feed** at the top right lists each step: prompt received, delegations, returns, the tool in use and the final
  answer. Click a line to centre the map on that agent. Use **–** to collapse the feed, **History** to open the session,
  and **Clear** to clear the flow from the map.
  Once a workflow has ended, a click anywhere on the map clears it too; the run stays in **History**.

When nothing is running, a note at the bottom of the map reminds you where to write the prompt.

In **History**, each sub-agent shows its level, and a resumed one is tagged **↺ resumed**. If a session has been
silent for 10 minutes and a sub-agent never recorded its end (the process stopped, a background agent was cut off),
it is shown as **interrupted** instead of running forever.

Rules:

- A plain conversation, with no delegation and no `--agent`, does not light up the map.
- If several sessions are active, the one running wins, then the most recent.
- An exchange counts as finished when no sub-agent is running and the session has written nothing for 20 seconds.
- The map follows with a delay of 1 to 2 seconds. To stop a workflow, use Claude Code itself (Esc, or Ctrl+C).

## History

The **History** tab (`2`) lists the project's sessions, most recent first. Open one and you see diagrams first,
texts only when you ask for them:

1. **The exchanges** of the session, numbered, as a strip at the top: one per prompt, with its time and how many agents
   it used. The last one is open by default; a red edge marks one with an error.
   Above it, filters keep only some exchanges: a search in prompts, instructions and answers, an agent that was called,
   **With sub-agents** and **Errors**. Exchanges keep their number; **Clear filters** shows them all again.
2. **The diagram** of the open exchange: you → main session → each agent it called, at every level. The numbers on the
   links give the order of the delegations; a dashed link is a resume or an agent that was interrupted, a red one an
   agent that failed. Under the main session, the number of tools it used itself.
3. **Messages**: what travelled on the diagram, in order: your prompt, the instructions each agent received, the answer
   each one gave back to its caller, and the final answer. Click an agent or a link to keep only its messages (click
   **you** or the main session for your prompt and the final answer); **Show all** shows them all again.
4. **Details**: the full prompt, each tool call step by step (sub-agents nested, with durations) and an excerpt of the answer.

Sub-agents started in the background stay "running" until their completion notice arrives. These texts come from Claude
Code's local history and never leave your machine.

## MCP health

crewmap does not start MCP servers itself. It reads the logs that Claude Code writes each time it connects:

| System | Location |
|---|---|
| macOS | `~/Library/Caches/claude-cli-nodejs/<project>/mcp-logs-<server>/` |
| Linux | `~/.cache/…`, or `$XDG_CACHE_HOME` |
| Windows | `%LOCALAPPDATA%` |

The latest log of each server gives its state:

- **connected**;
- **connecting…**;
- **connection failed**: crewmap shows the error message, a hint (for example "authentication
  required: run /mcp"), and the path of the log.

Tokens are removed from messages before they are shown. Failed servers appear in the overview, in the server's panel,
in a notification and in the status bar.

The state is the one from the **last connection attempt** by Claude Code. To refresh it, start a Claude Code session in the project.

## Uninstalling

```bash
crewmap uninstall            # in this project: removes the /crewmap-link skill
crewmap uninstall --purge    # also removes .claude/crewmap.json and .claude/.crewmap/
crewmap uninstall --global   # from the computer: the skill in your home folder, the tool chosen per folder and the global npm package
```

Each command lists what it will remove and asks first (`--yes` skips the question). Your agents, your skills and the
links written in them are never touched.

`--purge` deletes the backups and the trash: agents you deleted from crewmap can no longer be recovered. Run it in each
project before `--global` if you want no trace left. If you only used `npx crewmap`, there is no package to remove, and
`npx crewmap uninstall` works the same way. The interface's preferences stay in your browser until you clear the site
data of `127.0.0.1`.
