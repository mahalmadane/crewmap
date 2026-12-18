# Contributing

## Development loop

```bash
npm install
node bin/crewmap.js --no-open /path/to/a/project   # terminal 1: the server, on port 4800
npm run dev:ui                                      # terminal 2: the interface with hot reload (Vite)
```

The Vite dev server proxies `/api` and `/ws` to port 4800, and rewrites the `Origin` header so that writes are
accepted. Before running `node bin/crewmap.js` without Vite, build the interface with `npm run build`.

## Tests

```bash
npm test
```

The suites use `node:test` and work on a copy of `test/fixtures/demo`. They cover:

- parsing, validation and the graph;
- every write in `edit.js`: backups, conflicts, YAML style preserved, secrets kept out of the graph;
- MCP log analysis, with redaction;
- the conversion of editor and terminal sessions into live runs.

Add a test with every change to `src/`. The interface has no automated tests yet: check changes in a browser, in
the light and dark themes and in both languages.

`scripts/demo-workflow.sh` (`npm run demo:workflow`) is an example workflow for a project that has `orchestrateur`,
`teter-front`, `test-runner` and `reviewer` agents and a `test-site/` folder. Adapt it to your own project to watch
a terminal workflow on the map.

## Conventions

- Plain ES modules and Node 20+. Server dependencies are limited to `ws`, `chokidar`, `yaml` and `smol-toml` (Codex files).
- The server and the terminal write their messages in French; the interface shows them in French or English. Code
  identifiers and documentation are in English.
- **Every write** goes through `edit.js`: backup, atomic write, hash check and validation. Never write a project file
  directly from `server.js`.
- **Never** send an MCP env value, header value or token to the browser.
- crewmap observes and never runs prompts or commands: keep it that way.
- Read Claude Code's internal files (history, logs) defensively. Their format is not documented and
  may change.
- The interface uses the `cm-` prefix for CSS classes and the variables in `styles.css` for colours. The visual
  identity is monochrome (near-black `#0a0a0a`, off-white `#f0f0f0`), JetBrains Mono everywhere,
  square corners, uppercase spaced labels and inverted blocks for emphasis. Only three colours carry meaning:
  green for the live flow, red for errors, amber for warnings. Do not add others.
- **Two languages**: wrap every visible text in `tr("…")` (or ``tr`… ${x}` ``), with the French text as the key, and add
  its English version to `ui/src/en.js`. Messages written by the server go in `EN_SERVER`. `npm test` fails when one is missing
  from the interface.
- No product name or logo of a third party in the interface.

## Adding an API route

Bump `API_LEVEL` in both `src/server.js` and `ui/src/api.js`. The interface is read from disk on each load, so it can
be newer than a crewmap server started earlier: with the level, it tells the user to restart instead of failing with
"Route inconnue".

## Releasing

`main` is the published version. Every push to `main` runs [.github/workflows/publish.yml](.github/workflows/publish.yml):
it installs, builds the interface and runs the tests. If they pass and the version in `package.json` is not on npm yet,
the workflow publishes it, with a provenance attestation.

To release an update:

```bash
npm version patch     # or minor / major: bumps package.json and creates a git tag
git push --follow-tags
```

A push that keeps the same version only runs the checks. Pull requests to `main` run the checks too, never the publish.

The workflow publishes without a token, through npm's Trusted Publishing: in the package settings on npmjs.com,
the repository `mahalmadane/crewmap` and the workflow `publish.yml` are declared as a trusted publisher.
The very first version has to be published by hand (`npm publish`), since the package must exist before it can be configured.
