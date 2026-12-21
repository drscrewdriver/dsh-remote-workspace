# dsh-remote-workspace

Remote workspaces for DeepSeek Harness. Browse a host, add a remote directory as
a workspace, bind sessions automatically by cwd, and read/write files on the
remote side — without mirroring anything locally.

> Status: `0.2.0-rc.1` release candidate (v0.2 remote terminal), working on real host cells.
> Last local gate: `size` / `build` / `typecheck` / `bdd` / `test-shadow` / `test`
> all PASS (`6 passed, 0 failed`), tests `450 pass / 0 fail / 6 skip` (the six
> skips are the `test:live` cases that need a real sshd; run them with
> `npm run test:live`). Host coverage: six cells — `0.3.0-alpha.1`,
> `0.3.0-rc.1`…`0.3.0-rc.4` (modern) and `0.2.3-alpha.4` (compat-0.2) — each ran
> doctor → create → bind → read → write green (`evidence/matrix.json`).

## What works today

- **Browse a host** — `listHosts` / `browse` list directories on a remote host
  over the host's own `ssh`; never preselected, never an implicit global active
  host, 200 entries per page with a truncation flag.
- **Add workspace** — a remote directory becomes a workspace whose local
  placeholder holds one `.dsh-remote-workspace` marker file only. Creating the
  same host+root twice returns the same id (`created:false`); no user files are
  copied.
- **Bind sessions** — a session whose cwd falls inside a bound root is routed to
  that host on `session/created` and on every `agent/pre-step`; a failed route
  returns `deny`, never a silent fallback to local. `resume`/`fork` restore the
  selection from the log; a removed host rejects instead of re-binding.
- **Read/write remote files** — explicit error codes (`unreachable`,
  `not-a-directory`, `outside-root`, `binary`, `too-large`, `conflict`), writes
  are version-checked (`stat` seconds-to-nanoseconds), no automatic overwrite,
  no binary content in the text channel, cancelled calls never cache a failure.
- **Files in the UI** — a Session panel section lists the remote root and saves
  edits with conflict handling; a file-link tab opens `file`-type remote links in
  this package's own tab; a read-only Changes view carries `git status`/`git diff`
  from the far side.

## Invariants

- The built-in file tree, preview and search are untouched when this plugin is
  disabled or removed: every registration (two `directoryFlow` slots, the panel
  section, the link tab, the listener, the reaper timer) goes through a disposer,
  and nothing registers a process-level route.
- Every path is checked against the binding root (component boundaries, `..`
  folded, no link following unless the root itself is a link, Windows case/UNC
  handled).
- Nothing is guessed: an unknown host shape reports `supported:false` and names
  what is missing; a version out of range is `supported:false` even when the
  services look right.
- A damaged `bindings.json` is moved aside as `.corrupt-<ts>` and reported; it is
  never read as an empty workspace set.

## Install

```console
dsh plugin add @drscrewdriver/dsh-remote-workspace
```

Requires DSH `>=0.3.0-alpha.1 <0.4.0-0`. The `compat-0.2` variant
(`npm run variant:build`, range `>=0.2.3-alpha.4 <0.3.0-0`) is built from the same
tree and verified on `0.2.3-alpha.4`.

## Known limitations

- **No remote `@` completion.** The host exposes no composer completion seam this
  version (`chatFileMentions` resolves prose links for a closing Turn; it does not
  feed the input palette), so the plugin does not patch one in. Remote paths are
  reachable through the workspace pages and file links instead.
- **Remote terminal runs on the plugin's own ssh PTY channel.** The Host
  terminal-controller accepts only a discovered `shellPath` per request (no
  argv/cwd), so for a bound session the plugin opens its own ssh child —
  `ssh -tt -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR -- <host>
  "cd -- '<root>' && exec \"${SHELL:-/bin/sh}\" -i"` — from a fenced allow verdict
  and streams it through `terminalOpen/Poll/Input/Close`. The panel's `Terminal`
  button renders plain lines only (ANSI/OSC stripped, CR/backspace folded): no
  colors, cursor addressing or full-screen TUIs. `@` completion still waits for a
  Host seam.
- **Browser e2e runs over CDP against a live farm cell.** `test/e2e/cdp.mjs` is a
  dependency-free Chrome DevTools Protocol driver (no playwright). The scripts
  `add-workspace.mjs` (12/12), `remote-files.mjs` (19/19), `local-viewer.mjs`
  (7/7 installed phase), `remote-terminal.mjs` (11/11) and `uninstall.mjs` (5/5)
  drive a real `0.3.0-rc.4` cell.
- **Published on npm.** `0.1.0` is the stable release (`latest`); the `0.2.0-rc.1`
  release candidate is the `rc` tag and previews the v0.2 remote terminal. Older
  prereleases keep their tags: `0.1.0-alpha.0` (`alpha`), `0.1.0-rc.2`, and the
  compat variant `0.1.0-compat.1` (`compat-0.2`).

## Verification

```console
npm run gate        # size, build, typecheck, bdd, test-shadow, test
npm run test:live   # the six sshd cases, against a real sshd
node scripts/verify-matrix.mjs --cell <version>   # one host cell, end to end
```

Evidence lives in `evidence/` (`matrix.json` for the six cells,
`cell-<version>.json` for a single rerun).

## License

MIT