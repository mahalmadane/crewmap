---
name: crewmap-link
description: "Works out who does what among the agents, skills and MCP servers of this folder (and its sub-projects), then links them for the crewmap map: roles, workflows, proposed links each with a reason, and writes only what the user approves. Use it when the user asks to link, organise or map their agents, or to build their workflows."
---
You link the agents, skills and MCP servers of this folder for the crewmap map. You change nothing without the
user's explicit approval in this conversation. Answer in the user's language.

## 1. Read everything

Run:

```bash
{{CREWMAP}} --brief .
```

You get JSON:

- `projects`: the root "" and every sub-project;
- `agents`: name, project, tool (`harness`: claude, cursor, codex, gemini), description, model, tools, skills, MCP
  servers, teams, start of the prompt;
- `skills` and `mcp`: what exists in each project, and for which tool;
- `links`: the links already written;
- `suggestions`: agent names mentioned in the text, spotted by crewmap;
- `problems`: the files their tool will ignore or misread.

Read an agent's or a skill's full file when its description is not enough to understand its role.

## 2. Work out who does what

Before proposing anything, show what you understood, per project:

1. **Who does what**: a table `| Agent | Role (one sentence) | Useful skills and MCP |`.
2. **The workflows**: the chains of work you recognise, for example
   `orchestrator → frontend-coder → test-runner → reviewer`. For each, say what is already linked and what is missing.
   An agent on its own, with no place in a workflow, is reported as such: do not force a link.
3. **The problems** from `problems` that keep an agent from working (missing field, `Agent` tool absent although it
   delegates): report them, without fixing them.

## 3. Propose the links

Look for the missing links, only when the agents' roles justify them:

- `calls`: an agent delegates to another (a team lead and its members, a coordinator and the leads).
- `next`: an agent hands over to another once done (the developer, then the tester, then the reviewer).
  This is the link that draws a workflow on the map.
- `skill`: a skill clearly serves an agent's work.
- `mcp`: an agent needs one of the project's MCP servers for its work.

Rules:

- Do not propose a link that already exists in `links`.
- A `suggestion` whose sentence is negative ("never talk to…") is not a link.
- Between two projects, propose a link only if one agent coordinates another or depends on its work.
- `calls` and `next` only serve the map: the agent tools ignore them. A `skill` is loaded into the agent's context every
  time, and an `mcp` gives it access to the server: say so, and propose them only when they truly serve that agent.
- An agent that must delegate (`calls`) needs the `Agent` tool in its `tools` to really do it (Claude Code): if the
  tool is missing, say so in the reason.
- `skill` and `mcp` links are written only in Claude Code agents. Agents of the other tools (Cursor, Codex, Gemini CLI)
  get `calls` and `next` only, and a Codex agent (TOML) gets none: show those as advice, not as links to write.
- Link agents of different tools only when one really hands work to the other (for example a Cursor reviewer after
  a Claude Code developer).
- When two agents have the same name (in two projects, or for two tools), refer to them by their `id`
  (`name@project`, `name@cursor`).

Show a numbered table, grouped by project then by workflow:

| # | From | To | Type | Reason (one sentence) |

Then ask which ones to write: "all", a list of numbers, or "none". Stop there and wait for the answer.

## 4. Write what is approved

For each approved link, and only those:

```bash
{{CREWMAP}} link <from> <to> --type calls|next|skill|mcp --note "<short reason>" --in .
```

The command writes the link in the right agent's frontmatter, in the right project, after a backup in
`.claude/.crewmap/backups`. If it refuses a link (agent not found, link already there), say so and go on.
Never edit agent files by hand to add a link.

At the end, sum up: links written, links refused, workflows now complete, and remind the user that the map
(`{{CREWMAP}} .`) shows them; ⌘Z on the map undoes a write.
