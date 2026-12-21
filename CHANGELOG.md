# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-21

First stable release. The plugin turns a remote SSH directory into a native DSH
workspace: pick a host, walk and create directories, add one as a workspace whose
only local artifact is a marker placeholder, auto-bind every new session by its
cwd, and read / edit / save / search / git-diff remote files without mirroring
them.

### Highlights

- **Hosts and workspaces.** The host list comes from the Host own exec-host
  service, or the user ssh config when the Host offers none; an empty host
  answer falls through to that config. Nothing is preselected. A selection
  ssh-<alias> handle is mapped to the ssh alias for every remote call, and the
  reverse mapping hands toolExecHosts.set() the handle it expects.
- **Sessions.** session/created and agent/pre-step bind a session under the
  workspace its cwd names (realpath + component boundaries). Resume/fork keep
  the selection; a removed workspace rejects instead of rebinding.
- **Files and UI.** Two directoryFlow occupants (sidebar + picker), a session
  panel section that lists the remote root and edits files with conflict
  handling, a file-link tab, read-only git status/diff and remote search.
- **Safety.** Every path is folded and checked by component under one resolved
  root; symlinks are not followed; binary and oversized files are refused;
  writes are atomic and guarded by the read version. Lifecycle registrations
  all return disposers.
- **Release line.** 0.1.0-alpha.0 (alpha), 0.1.0-rc.1 / 0.1.0-rc.2 (rc) and the
  compat-0.2 variant 0.1.0-compat.1 (engine range >=0.2.3-alpha.4 <0.3.0-0) are
  on npm. This stable release is tagged v0.1.0 and published as latest.

### Known limitations

- The remote terminal page and composer @ completion wait for Host seams (v0.2).

## [0.1.0-rc.2] - 2026-12-21

One blocker fix. A bound session's automatic selection handed the Host's
`toolExecHosts.set()` the ssh alias (`wslremote`) where the Host expects its
execution-host handle (`ssh-wslremote`); the selection was rejected, so a session
opened under a remote workspace still ran its shell on the local placeholder.
`bash pwd` now answers the remote root on a real 0.3.0-rc.4 farm cell.

### Fixed

- `src/session-admission.ts` / `src/hosts.ts`: `execHostHandleOf()` maps the ssh
  alias a binding names to the execution-host handle `set()` takes; `selectionOf`
  still reports the handle, and the claim path maps it back to the ssh alias
  (findings 22). Covered by red→green unit tests and the live farm walk.

## [0.1.0-rc.1] - 2026-12-21

Feature freeze for the first release candidate: the six-cell version matrix, the
full local gate, and the browser e2e walks (add-workspace, remote-files, local-viewer)
are green against a real 0.3.0-rc.4 farm cell; the alpha line is published on npm
under the `alpha` dist-tag.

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
