# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `scripts/runners/farm.mjs` and `scripts/verify-matrix.mjs --cell <version>`: run a
  real host cell end to end (doctor → create → bind → read → write) against its own
  HTTP bridge, taking the boot token from `<cell>/start.log`. `bind`/`read`/`write`
  act from the cell's own `bindings.json` document, so a headless cell needs no
  session route. Six cells verified: `0.3.0-alpha.1`, `0.3.0-rc.1`…`0.3.0-rc.4`
  (modern) and `0.2.3-alpha.4` (compat-0.2), recorded in `evidence/matrix.json`.

### Documentation

- Both READMEs now state what works today rather than what is planned, list the
  gate/matrix/live-command names with the measured numbers (`6 passed, 0 failed`;
  `404 pass / 0 fail / 6 skip`), and keep four honest limitations: no remote `@`
  completion, a fenced-but-unwired remote terminal, no browser e2e yet, and nothing
  published.
- `findings.md` §Next rewritten to the three items that are still open, each with
  its trigger, first action and acceptance (browser e2e, release, terminal wiring).
## [0.1.0-alpha.0] - 2026-12-21

### Added

- Repository scaffold: `package.json` (`@drscrewdriver/dsh-remote-workspace`,
  `engines.dsh >=0.3.0-alpha.1 <0.4.0-0`), `cordis.patch.yml` insert row,
  `dsh.plugin.json`, host/client tsconfigs, `tsdown.config.ts` two-artifact build,
  MIT LICENSE, bilingual README.
