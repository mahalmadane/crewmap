# Security

crewmap runs on your machine and can edit files in your project, so the local server is
locked down against the main risk of local web servers: another website open in your browser sending requests to it.

## The server

- It listens on **`127.0.0.1` only**, never on your network.
- Every request must use `Host: 127.0.0.1:<port>` or `localhost:<port>`. Any other host gets 403. This blocks DNS rebinding.
- Writes and WebSocket connections are refused unless the `Origin` header is the server's own origin. Another site
  cannot read the map or change anything, even if it knows the port.
- Writes require `Content-Type: application/json`. A plain HTML form cannot send that without a preflight, and the
  preflight is not answered.
- Bodies are limited to 512 KB. Names are checked against strict patterns, and file paths are resolved and confined
  to the project's `.claude/` folder and `.mcp.json`.
- Static files are served only from `dist/ui`.
- `--read-only` disables every write.

## Files

- Global agents and skills (`~/.claude`) are never written.
- Every write is backed up first, is atomic, and is refused if the file changed on disk in the meantime.
- Deleting moves the file to `.claude/.crewmap/trash/`. Nothing is permanently deleted.

## Secrets

- MCP environment values and headers are **never sent to the browser**, only their names. A field left empty in the
  form keeps the existing value.
- Tokens are redacted from MCP error messages before they are shown: bearer tokens, `key=` / `token=` parameters,
  and `sk-…` / `ghp_…`-style keys.
- crewmap makes no network request of its own. Session history and logs are read locally and never leave the machine.

## No command execution

crewmap never starts Claude Code or any other process. Prompts are written by you in your editor or terminal, with
Claude Code's own permission prompts. crewmap only reads the session files that Claude Code writes. No page, even one
served by crewmap, can make it run a command.

One command you type yourself is different: `crewmap uninstall --global` runs `npm uninstall -g crewmap`, after asking.

## Reporting a problem

Open an issue on GitHub.
