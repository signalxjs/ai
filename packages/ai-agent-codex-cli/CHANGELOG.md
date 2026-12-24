# Changelog

All notable changes to `@sigx/ai-agent-codex-cli` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions
follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-24

### Changed

- **Breaking: a session without a `policy` starts with `approvalPolicy: 'untrusted'`**, as
  one with a policy does. It was `'on-request'`, so Codex decided itself when to
  ask, and could run commands and change files in its folder without a question.
  You see more `request` events now, and a session with `interactive: false` and
  no policy refuses what it let Codex do before. To allow that, give the session
  a policy, or pass `approvalPolicy: 'on-request'` for the old behaviour.

## [0.2.4] - 2026-12-24

### Security

- A policy now sees the files of a file change.
- A "yes, for the session" covers exactly what was asked. For a file change, it
  covered every later one.

### Changed

- The `permissionKey` of a file change names its files (it was `apply_patch` for
  every change), so a "yes, for the session" covers just those and users can see
  more questions than before. A change that names no file has no key. The key
  of a command includes its folder and what else is asked for.
- An allow is always sent as `accept`, never as `acceptForSession`: the session
  remembers it, and Codex asks again. `toCodexDecision` no longer takes the
  available decisions.

### Fixed

- The question for a command shows the network access or the additional
  permissions it is about (`input.network`, `input.additionalPermissions`).
- A policy sees the files of a file change: `input.paths` has the paths of the
  item, both the old and the new one for a move.

## [0.2.3] - 2026-12-23

### Changed

- Version bump in lockstep with `@sigx/json-ui` 0.2.3. No code change
  in this package.

## [0.2.2] - 2026-12-23

### Changed

- Version bump in lockstep with `@sigx/ai-agent-claude-code` 0.2.2. An internal protocol
  type is newer; nothing changes for users.

## [0.2.1] - 2026-09-22

### Changed

- Version bump in lockstep with `@sigx/ai-agent-claude-code` 0.2.1. No code change
  in this package.

## [0.2.0] - 2026-09-19

### Changed

- Version bump in lockstep with `@sigx/ai` 0.2.0 — the workspace
  moves to sigx core `^1.0.0` (rfc-1.0 §3). No code change in this package.

## [0.1.0] - 2026-09-17

> First publish of `@sigx/ai-agent-codex-cli` (published from `main` before this repo had tag-driven releases; no git tag).

### Added

- `codexCli({ command?, args?, env?, cwd?, transport?, passEnv?, clientInfo? })` —
  Codex as an `Agent` over `codex app-server`: threads as sessions
  (`resume: 'local'`, `fork`, `listSessions`), turns as prompts, approvals and
  questions through the session policy, `defineTool` tools as dynamic tools,
  structured output via `outputSchema`, `coding.*` extension events for
  commands, patches and plans, `config` from `model/list`.
- `thread/tokenUsage/updated` is reported under the well-known `Usage` keys
  every adapter shares instead of Codex's own spellings:
  `reasoningOutputTokens` → `reasoningTokens`, `cachedInputTokens` →
  `cacheReadInputTokens`, `cacheWriteInputTokens` → `cacheCreationInputTokens`.
- Steering (`steer: true`): `prompt()` while a turn runs is sent as
  `turn/steer` on the running Codex turn and shows up as a further
  `user-message` of that turn; the returned handle is the running turn's. A
  refused steer is a recoverable `error` inside the turn; one Codex answers
  after the turn already ended is a recoverable session-level `error`.
- Sub-agents (`subagents: 'control'`): `collabAgentToolCall` items are
  `tool-call { name: 'collab/<tool>' }` / `tool-update`, a `spawnAgent`'s
  child thread an `agent-start { kind: 'subagent' }` bound to that call, and
  every change in the reported agent states an `agent-update` (one terminal
  per agent). `subAgentActivity` items update the thread they name; a
  `started` activity for a thread not yet seen is the spawn itself, as Codex
  0.154 reports it (a `collab/spawnAgent` call under the activity's id).
  Running sub-agents are cancelled with an interrupted turn and when the
  session closes; otherwise they may outlive their turn. The `Thread` type
  carries `parentThreadId`, `source`, `agentNickname` and `agentRole`.
- Sub-agent threads are routed to the session that spawned them (verified live
  against Codex CLI 0.154, #100): their turns stream as parts and tool calls
  nested under the spawn call and spoken by the agent, frames that arrive
  before the activity naming the child are held and replayed, their requests
  go through the session policy with the same `parentCallId`, and their token
  usage is reported as `agent-update.usage` instead of the host's totals.
  `cancel({ agentId })` interrupts the child's running turn (or its next one,
  when it has none yet) and ends the agent `cancelled` when that turn does; a
  finished or unknown agent is refused with `protocol_error`.

### Changed

- A prompt carrying a `file` or `resource` part is refused before any event
  (`promptParts: 'text+image'` is enforced by the session core) — the turn used
  to start, emit its `user-message`, and only then fail.

### Fixed

- The adapter connects to a real `codex app-server`. The server omits the `jsonrpc` member on
  everything it sends and the JSON-RPC peer dropped those messages, so `initialize` never
  settled and `session()` hung; the peer now opens with `requireVersion: false` (#126). The
  test fake speaks the same dialect, so the suite exercises what Codex actually sends.
- `configure({ sandbox })` was recorded in the `config` event but never sent:
  the next `turn/start` now carries the matching `sandboxPolicy`.
- A `config` option's `current` is always one of its `values` — a granular
  approval policy or a sandbox we do not model (`externalSandbox`) is listed
  as its own value instead of pointing at nothing.
- `plan` items (and `item/plan/delta`) were passed through as `ext
  { name: 'item.plan' }` with their deltas dropped; they are text parts now.
  `coding.plan` stays the structured `turn/plan/updated` step list.
