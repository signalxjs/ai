# Changelog

All notable changes to `@sigx/json-ui` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[SemVer](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-24

### Changed

- Version bump in lockstep with `@sigx/ai-agent` 0.3.0. No code change in this
  package.

## [0.2.4] - 2026-12-24

### Changed

- Version bump in lockstep with `@sigx/ai-agent` 0.2.4. No code change
  in this package.

## [0.2.3] - 2026-12-23

### Security

Update if your app shows a spec it didn't write itself, such as one from a
model. Every earlier version is affected.

- A spec renders only components from your registry, and uses only actions,
  helpers and computed values that exist by that name. Some other names were
  accepted before.
- The `http` step reaches only the own origin and the hosts in
  `http.allowHosts`, however the address is written.
- A prop your catalog declares as text reaches the component as text, also when
  the spec gives an object. For a number or a boolean, and for a prop the catalog
  doesn't declare, an object is left out.

### Changed

- `http` no longer follows redirects: the step fails. Give the final address.
- `http` accepts the full address of the own origin without listing the host.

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

- Peers on sigx core `^1.0.0` (`@sigx/reactivity`, `@sigx/runtime-core`);
  0.1.0 peered on `^0.15.0`. Core 1.0 promises additive minors, so the range
  is the major, and the app owns the single copy (rfc-1.0 §3).

## [0.1.0] - 2026-09-17

> First publish of `@sigx/json-ui` (published from `main` before this repo had tag-driven releases; no git tag).

### Added

- The package (proof of concept; born as `@sigx/ai-ui`, renamed before any release): a streamable JSON UI spec (`UISpec` /
  `UINode`), a safe JS-subset expression language (`{"$": "…"}` values and
  `{{…}}` interpolation, no `eval`), `defineCatalog` with the base catalog,
  `validateSpec` / `uiSpecSchema`, `specJsonSchema` and `describeCatalog` for
  the model, the `applyUIChunk` stream reducer with identity-preserving
  merges, the async action runtime (`state.*`, `http`, `delay`, `emit`,
  `call`, `seq`, `all`, `ui.patch`, host actions; `uiTool()` lives on
  `@sigx/ai/ui`), `UIView` / `createUIRuntime` on `@sigx/json-ui/app`, and the web
  component pack on `@sigx/json-ui/web`.
