# Changelog

All notable changes to `@sigx/ai-agent-copilot-cli` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions
follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-24

### Changed

- **Breaking: the adapter uses `@microsoft/copilot-sdk` 2**, because
  `@github/copilot-sdk` is deprecated. Install `@microsoft/copilot-sdk` (peer
  `>=2.0.0 <3`) and remove `@github/copilot-sdk`. The options of `copilotCli()`
  and `session()` keep their names, except for what takes the SDK's own types:
  - `provider` is the SDK's `NamedProviderConfig`; its `name` is optional. The
    token limits, `modelId` and `wireModel` are no longer part of it, and the
    session needs a `model`.
  - `reasoningEffort` is any string, since a model can define its own levels.
  - `copilotCli({ client })` takes a client of the new SDK. Create it with
    `mode: 'coding-agent'` and `RuntimeConnection.forSpawnedStdio()`: by default
    the SDK runs Copilot inside your process, where a crash ends your app.
- Copilot still runs as a process of its own.
- Tested with the real Copilot runtime and a model provider of our own. A session
  signed in to GitHub Copilot was not tried with this SDK yet.
- The ranges on `@sigx/ai` and `@sigx/ai-agent` are `^0.3.0`.

### Added

- Live output of a shell command on stderr arrives as `stderr`.

### Fixed

- The `manual` permission mode is set before every prompt, not only when a session
  starts.

## [0.2.4] - 2026-12-24

### Security

- A policy now sees every file that a write plans, and where a path really
  leads.
- A "yes, for the session" covers exactly what was asked. For an MCP tool, it
  covered every later use, and Copilot could remember more on its own.
- A session always runs in Copilot's `manual` permission mode, in which its
  requests come to your policy, a resumed one too. If the runtime can't do that,
  `session()` fails.

### Changed

- Needs `@github/copilot-sdk` 1.0.13 or later (it was 1.0.0), for the permission
  mode.
- The `permissionKey` of a `write` or `read` that names several files has all of
  them, and that of an MCP tool, a hook or a memory its whole input. A "yes, for
  the session" covers just that, so users can see more questions than before.
- An allow is always sent as `approve-once`, never as `approve-for-session`: the
  session remembers it, and Copilot asks again. `toCopilotDecision` takes only
  the decision.

### Fixed

- A request to run outside the sandbox says so (`input.sandboxBypass`) and is a
  question of its own.
- A policy sees every file a `write` plans, and the file a `read` or `write`
  resolves to, in `input.paths`.

## [0.2.3] - 2026-12-23

### Changed

- Version bump in lockstep with `@sigx/json-ui` 0.2.3. No code change
  in this package.

## [0.2.2] - 2026-12-23

### Changed

- Version bump in lockstep with `@sigx/ai-agent-claude-code` 0.2.2. No code change
  in this package.

## [0.2.1] - 2026-09-22

### Changed

- Version bump in lockstep with `@sigx/ai-agent-claude-code` 0.2.1. No code change
  in this package.

## [0.2.0] - 2026-09-19

### Changed

- Version bump in lockstep with `@sigx/ai` 0.2.0 — the workspace
  moves to sigx core `^1.0.0` (rfc-1.0 §3). No code change in this package.

## [0.1.0] - 2026-09-17

> First publish of `@sigx/ai-agent-copilot-cli` (published from `main` before this repo had tag-driven releases; no git tag).

### Added

- `copilotCli({ id?, client?, cliPath?, env?, cwd?, baseDirectory?, logLevel?,
  gitHubToken?, useLoggedInUser?, models?, errorSettleMs? })` — GitHub Copilot
  CLI as an `Agent` on the official `@github/copilot-sdk`: Copilot sessions as
  sessions (`resume: 'local'`, `listSessions`), `send()` … `session.idle` as a
  turn, message and reasoning deltas as parts, tool executions as `tool-call`
  / `tool-update` with `coding.terminal` for shell output, the runtime's
  permission asks (`shell`, `write`, `read`, `url`, `mcp`, `custom-tool`,
  `memory`, `hook`) and `ask_user` through the session policy, `defineTool`
  tools declared on the session and run in-process, `assistant.usage` as
  `usage` under the shared `Usage` keys, `subagent.*` as `agent-start` /
  `agent-update` with the sub-agent's own events nested under its spawning
  call, `session({ agents })` as `customAgents`.
- A switchable `model` config option from the runtime's model list (or
  `copilotCli({ models })`, the session's own model always offered) and a
  `reasoningEffort` option from what the model supports; `configure({ model,
  reasoningEffort })` calls `setModel` and re-announces the whole list.
- `copilotCli({ client })` injects a `CopilotClientLike` — the SDK's classes are
  checked against it, and tests script one.
