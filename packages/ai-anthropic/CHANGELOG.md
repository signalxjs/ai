# Changelog

All notable changes to `@sigx/ai-anthropic` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions
follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-24

### Changed

- Version bump in lockstep with `@sigx/ai-agent` 0.3.0; the ranges on the other
  `@sigx/ai*` packages are `^0.3.0`. No code change in this package.

## [0.2.4] - 2026-12-24

### Changed

- Version bump in lockstep with `@sigx/ai-agent` 0.2.4. No code change
  in this package.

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

> First publish of `@sigx/ai-anthropic` (published from `main` before this repo had tag-driven releases; no git tag).

### Added

- `anthropic({ apiKey?, client?, defaultOptions? })` → `.model(id)`: a
  `LanguageModel` on `@anthropic-ai/sdk` — streaming, tool use (parallel
  calls, `strict`), adaptive thinking with signed-block replay, `refusal`
  and `max_tokens` stop reasons, usage. `providerOptions` passthrough.
- A tool call's arguments stream: `input_json_delta` becomes a
  `tool-input-delta` carrying the block's id AND its tool name, so the UI can
  label the call before it is assembled.
- User `image` parts become `image` blocks (base64 for JPEG/PNG/GIF/WebP, or
  a URL source) and `file` parts become `document` blocks (base64 PDF, plain
  text as a text source, or a URL source) with `filename` as the title. An
  unsupported media type is refused at request time with a clear error.
