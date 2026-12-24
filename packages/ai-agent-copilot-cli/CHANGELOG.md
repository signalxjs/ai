# Changelog

All notable changes to `@sigx/ai-agent-copilot-cli` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions
follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.2.4] - 2026-12-24

### Security

- A policy now sees every file that a write plans, and where a path really
  leads.
- A "yes, for the session" covers exactly what was asked. For an MCP tool, it
  covered every later use, and Copilot could remember more on its own.
- A session always runs in the permission mode in which Copilot's requests come
  to your policy.

### Changed

- Needs `@github/copilot-sdk` 1.0.13 or later (it was 1.0.0), for the permission
  mode below.
- The `permissionKey` of a `write` or `read` that names several files has all of
  them, and that of an MCP tool, a hook or a memory its whole input. A "yes, for
  the session" covers just that, so users can see more questions than before.
- An allow is always sent as `approve-once`, never as `approve-for-session`: the
  session remembers it, and Copilot asks again. `toCopilotDecision` takes only
  the decision.

### Fixed

- A session always starts in Copilot's `manual` permission mode, a resumed one
  too, and stays in it. If the runtime can't do that, `session()` fails.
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
