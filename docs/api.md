# HTTP and WebSocket API

The server listens on `http://127.0.0.1:<port>`, 4800 by default. It is meant for the crewmap interface only.
See [security.md](security.md) for the rules that apply to every request.

All write requests need:

- an `Origin` header equal to the server's own origin;
- `Content-Type: application/json`;
- a body of at most 512 KB.

Errors are returned as `{ "error": "<message in French>" }` with a matching status. The main statuses:

| Status | Meaning |
|---|---|
| 400 | invalid input |
| 403 | wrong origin, or crewmap is read-only |
| 404 | not found |
| 409 | conflict, or a workflow is already running |
| 415 | the body is not JSON |

## Reading

| Route | Returns |
|---|---|
| `GET /api/graph` | the graph (see [architecture.md](architecture.md#the-graph)) |
| `GET /api/meta` | `{ readOnly, version, root }` |
| `GET /api/agents/:id` | `{ id, file, frontmatter, prompt, hash }` for the editor |
| `GET /api/skills/:id` | the same, for a skill |
| `GET /api/sessions` | `{ dir, sessions: [{ id, title, start, end, prompts, agents }] }` |
| `GET /api/sessions/:id` | `{ id, title, agent, turns: [{ prompt, kind, start, end, steps, answer }] }` |
| `GET /api/mcp-health` | `{ dir, servers: [{ log, status, message, at, transport, kind, hint, file }] }` |
| `GET /api/live` | `{ at, sessions, runs }`: active sessions, and terminal workflows as runs |
| `GET /api/runs/current` | `{ run }`: the last workflow launched from the interface, or `null` |

## Writing

| Route | Body | Effect |
|---|---|---|
| `POST /api/agents` | `{ name, description, model?, tools?, teams?, skills?, mcpServers?, prompt? }` | creates `.claude/agents/<name>.md` |
| `PATCH /api/agents/:id` | any of the fields above, plus `baseHash` | updates the agent |
| `DELETE /api/agents/:id` | `{}` | moves the file to the trash |
| `POST /api/skills` | `{ name, description, prompt?, agents? }` | creates the skill, and links it to `agents` |
| `PATCH /api/skills/:id` | `{ description?, prompt?, baseHash }` | updates the skill |
| `DELETE /api/skills/:id` | `{}` | moves the folder to the trash |
| `POST /api/mcp` | `{ name, type, command?, args?, env?, url?, headers?, agents? }` | adds a server to `.mcp.json` |
| `PUT /api/mcp/:name` | the same | updates it; env and headers that are left out are kept |
| `DELETE /api/mcp/:name` | `{}` | removes it from `.mcp.json` |
| `POST /api/links` | `{ from, to, type, note? }`, where `type` is `calls`, `next`, `skill` or `mcp` | adds a link |
| `DELETE /api/links` | `{ id }` | removes a link, or hides a deduced one |
| `POST /api/runs` | `{ prompt, agent, mode }`, where `mode` is `read` or `edit` | launches `claude -p` and returns `{ run }` |
| `DELETE /api/runs/current` | `{}` | stops the running workflow |

Every successful write returns a `summary`, plus `file`, `backup` or `trash` when they apply.

## WebSocket

Connect to `ws://127.0.0.1:<port>/ws`, from the same origin. The server sends:

| Message | When |
|---|---|
| `{ "type": "graph", "graph": … }` | on connection, and after every change on disk |
| `{ "type": "run", "run": … }` | on connection when a run exists, then at most about 6 times per second while it changes |

The client sends nothing.
