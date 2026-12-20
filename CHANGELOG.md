# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `scripts/build-variants.mjs` and `npm run variant:build`: build the `compat-0.2`
  tarball from the one source tree — the manifest's `engines.dsh` is rewritten to
  `>=0.2.3-alpha.4 <0.3.0-0`, the version becomes `<base>-compat.<n>`, the two
  manifests stay in lockstep, and `src/`/`test/` are never staged. An unknown family
  or a `--dry` run writes nothing, so a typo cannot ship a range nobody tested.
  Covered by `test/build-variants.test.mjs` (5 cases; staging `src` reddens 3).

## [0.1.0-alpha.0] - 2026-12-21

### Added

- Repository scaffold: `package.json` (`@drscrewdriver/dsh-remote-workspace`,
  `engines.dsh >=0.3.0-alpha.1 <0.4.0-0`), `cordis.patch.yml` insert row,
  `dsh.plugin.json`, host/client tsconfigs, `tsdown.config.ts` two-artifact build,
  MIT LICENSE, bilingual README.
