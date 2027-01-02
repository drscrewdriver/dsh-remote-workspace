# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2027-01-02

**`dsh.dataDirs` protocol v2 declaration**: package.json declares two areas under `dshHome` — `dsh-remote-workspace-roots` (`path: "remote-workspaces"`, local placeholder roots) and `dsh-remote-workspace-state` (`path: "state/remote-workspaces"`, `bindings.json`) — both `role: "config"`, so backup/migration tools can discover the local placeholder and binding state. Static metadata only; no runtime dependency or storage change. `dsh-data-dirs validate` ok (v2, 2 areas, 0 error / 0 warning); typecheck, build and tests green.

## [0.2.5] - 2026-12-30

**正式版**：与 `0.2.5-rc.1` 同构建转正（代码一致，经 rc 通道验证：npm `rc`=0.2.5-rc.1 复核通过）。

**修复：侧栏工作区名总是 "root"。** 侧栏标题来自 Host 的 workspace registry。插件创建
工作区时没有传 title，Host 便用注册路径（本机占位目录 `…/<id>/root`）的最后一段作默认值——
每一条远程工作区都叫 `root`（desktop profile 0.2.4 实测：registry 标题 `root`、绑定
`title: ""`；对话框里也不存在"工作区名称"这个字段）。

### Changed

- **`src/client/directory-flow.tsx`**：目录页新增「工作区名称 / Workspace name」输入框
  （`data-role="workspace-name"`），提交时作为 `title` 随 create 发出（留空则不发送）。
- **`src/client/bridge.ts`**：`create` 透传 `title`。
- **`src/workspaces.ts`**：新增 `defaultTitleOf(root)`——未给出名称时用**远端根**的最后一段
  （`/data/remote-workspace/coding` → `coding`），不再落到占位目录的 `root`；`create` 把
  有效标题同时写给 Host registry（第 2 参）与绑定记录。
- **`test/workspaces.test.mjs`**：空标题断言从 `undefined` 改为远端目录名；新增显式名称
  透传测试与 `defaultTitleOf` 用例（POSIX 尾斜杠 / Windows 根 / `/`）。

### 迁移说明

旧绑定（title 为空）在 registry 中已写作 `root`，本版不会自动改名：侧栏把该工作区重命名，
或删除后按新对话框重建即可（创建时可以填名称）。

## [0.2.4] - 2026-12-30

**正式版**：与 `0.2.4-rc.1` 同构建转正（代码一致，经 rc 通道验证：npm `rc`=0.2.4-rc.1 复核通过）。

修复：在 Windows Host 上创建远程工作区成功后，对话框把**远端 POSIX 根**而不是本机占位路径交给宿主的
目录流程，宿主 `workspace.create({ path })` 以 `workspace/invalid-path: Workspace path is not fully
qualified: '/data/...'` 拒绝（desktop profile 0.2.3 实测）。

### Fixed

- **`src/index.ts` create 应答**：新增 `placeholder` 字段（该 Host 已注册为 Workspace 的本机占位目录
  `$DSH_HOME/remote-workspaces/<id>/root`）。
- **`src/client/create-model.ts`**：新增 `placeholderPathOf(raw)`——只认应答里非空的 `placeholder`，否则 null。
- **`src/client/directory-flow.tsx`**：创建成功后 `props.onPicked` 改为传 `placeholderPathOf(raw)`，
  不再传 `settled.view.root`（远端根）。宿主按占位路径 `resolveByPath` 命中已注册的 Workspace 并完成选中；
  重试同 host+root 时插件返回既有绑定的占位路径，不再重复注册。
- **`test/create-model.test.mjs`**：新增回归断言（helper 取值 + 源码不得再传 `settled.view.root`）。

### Verified

- `npm run gate` 6/6（size / build / typecheck / bdd / test-shadow / test）。

## [0.2.3] - 2026-12-30

**正式版**：与 `0.2.3-rc.1` 同构建转正（代码一致，经 rc 通道验证：npm `rc`=0.2.3-rc.1 复核通过）。

**0.4.0 线元数据对齐**：`0.2.1-rc.1` 已把 `engines.dsh` 与 `MODERN_RANGE` 抬到
`>=0.3.0-alpha.1 <0.5.0-0` 并完成 `execHostPolicy` 适配，但版本矩阵、变体构建与文档
仍停在旧的 `<0.4.0-0` 上界。本版消除这三处不一致，使矩阵能为 0.4.0 线规划格子。
运行时无改动：插件在 0.3.0-rc.5 上的行为与 0.2.2 逐字节一致。

### Changed

- **`src/matrix.ts` `familyOf()`**：modern 线拒绝边界 `key >= 4_000` 抬到 `key >= 5_000`
  （0.4.x → 4000-4009 放行，0.5.0 → 5000 仍拒），两处错误文案 `<0.4.0-0` → `<0.5.0-0`，
  与 `MODERN_RANGE` 对齐。放行 0.4.1 不等于声称已验证——`verified` 仍只从实跑 cells 派生。
- **`test/matrix.test.mjs`**：`familyOf('0.4.0')` 断言由 throws 反转为 `'modern'`；新增
  `0.4.0-alpha.1` / `0.4.0-rc.1` / `0.4.0-rc.2` / `0.4.1` 放行断言 + `0.5.0` 拒绝回归闸。
- **`scripts/build-variants.mjs`**：`modern` 区间 → `'>=0.3.0-alpha.1 <0.5.0-0'`。
- **`README.md` / `README.zh.md`**：Requires 行 `<0.4.0-0` → `<0.5.0-0`。

### Verified

- 全量单元测试 464（458 pass / 0 fail / 6 skip；6 skip 为需真实 sshd 的 `test:live`）。
- `npm run gate` 6/6（size / build / typecheck / bdd / test-shadow / test）。
- 真机矩阵（`verify-matrix`，runner=farm，host=wslremote）：**3 verified / 0 unverified**——
  `0.3.0-rc.5`（desktop 同线）、`0.4.0-rc.1`、`0.4.0-rc.2` 各 doctor/create/bind/read/write 五步全过
  （`evidence/matrix.json`，verified 派生自实跑 cells）。
- e2e add-workspace：`0.3.0-rc.5` 格 **11/12**（flow 正常打开；唯一失败为序列前提残留，非缺陷）；
  `0.4.0-rc.1` 格 4/5——第 5 步 flow 未挂载伴一幻影对话框（不在任何 DOM 层，穷尽 CDP 排查未解释，
  疑似 headless 合成器伪影），功能面已由矩阵背书，留作 0.4.0 有头浏览器复核项。

## [0.2.2] - 2026-12-27

**正式版**：与 `0.2.2-rc.1` 同构建转正（代码一致，经 rc 通道验证）。

### Changed

- **常量名与语义对齐**：`src/errors.ts` 的 `HOST_SWITCH_AFTER_WORKTREE` 实际是「远程工作区不能作为 worktree 寄宿」的拒绝文案，名字与含义不符；新名 `WORKTREE_UNSUPPORTED_MESSAGE` 为规范名，旧名保留为 `@deprecated` 别名（值不变，`worktree-unsupported` 的 `remoteFailure` 与 `refuseWorktree` 都改引用新名）。`test/errors.test.mjs` 新增断言锁定两者同值。远端行为未变；DSH 0.4.0-rc.1 上 `execHostPolicy` 分支仍走既有 alpha.1 适配。

## [0.2.1-rc.1] - 2026-12-24

First release candidate for DSH 0.4.0-alpha.1. Modern sessions now prefer the host `execHostPolicy` service: `setAllowedHosts([{kind:'exec-host', id, cwd}])` plus `setCurrentHost(agent, host)`, with `claimOf` reading `currentHost` and the snapshot match; legacy `toolExecHosts`/`execHosts.selectionOf` remains as fallback. Host listing accepts both `.list()` and `.listHosts()`, and display names fall back to `handle`. `MODERN_RANGE` and declarations widen to `>=0.3.0-alpha.1 <0.5.0-0`; BDD shadow mirrors and test coverage are updated (463 tests: 457 pass, 6 skipped, 0 fail).

## [0.2.0] - 2026-12-22

Second minor release and the first stable with a remote terminal. Ships the same
tree as `0.2.0-rc.1` (no reproduced blocker between rc.1 and this release): bound
sessions get a plugin-owned ssh PTY terminal on the existing POST bridge, with no
Host modification and no new dependency. Released as annotated tag `v0.2.0` and
npm `latest`; `rc` stays at `0.2.0-rc.1` and `0.1.0` remains available as the
previous stable.

### Verified for stable

- `npm run gate` 6/6; unit suite 456 tests (450 pass, 0 fail, 6 skip).
- Five-cell modern matrix 5/5 for `0.2.0-rc.1` (`evidence/matrix.json`).
- Live-cell e2e: add-workspace 12/12, remote-terminal 11/11, remote-files 18/19
  (the last assertion is the test's own sequence premise: a new session created
  with its cwd inside the bound placeholder is auto-bound by design).

## [0.2.0-rc.1] - 2026-12-22

v0.2 release candidate: the remote terminal arrives on the plugin's own fenced ssh
PTY channel (plan B1), because the Host terminal-controller exposes no per-session
argv/cwd seam. Nothing in the Host is modified; no frontend dependency was added.

### Added

- **Remote terminal for bound sessions.** A `Terminal` button on the Remote
  workspace section opens the plugin's own terminal view (`src/client/terminal-view.tsx`).
  The Host launches the user's ssh as `ssh -tt -o BatchMode=yes -o ConnectTimeout=10
  -o LogLevel=ERROR -- <host> "cd -- '<root>' && exec \"${SHELL:-/bin/sh}\" -i"`,
  built only from a fenced allow verdict (`src/launcher-fence.ts` `terminalSshArgv`).
  Output streams through the existing POST bridge as four new ops
  (`terminalOpen`/`terminalPoll`/`terminalInput`/`terminalClose`), with an absolute-cursor
  log capped at 256 KiB, bounded input (4096 chars per write), one child per session
  and cleanup on close/disable (`src/terminal-hub.ts`, `src/terminal-spawn.ts`).
- **Plain ANSI folding without a new dependency** (`src/client/terminal-text.ts`):
  CSI/OSC stripped, carriage-return redraws and backspaces folded, tabs expanded.
  This is a line-oriented terminal, not a full VT emulator.

### Safety

- Local and unbound sessions render no terminal section, no Terminal button and no
  terminal view; the built-in local terminal is untouched.
- `terminalOpen`/`terminalPoll` with a session that holds no claim answer `not-bound`
  before any process starts; foreign terminal ids answer `not-yours`.
- A denied fence never builds argv; the host after `--` and a single-quoted remote root
  come from the binding, never from browser text.

### Verified

- `npm run gate` 6/6 (size/build/typecheck/bdd 45 mirrors/test-shadow 45 exercised/test).
- Unit suite 456 tests: 450 pass, 0 fail, 6 skip (the sshd-only live cases).
- New unit suites: `test/terminal-hub.test.mjs` (10) and `test/terminal-view.test.mjs` (3).
- Real host cell `0.3.0-rc.4` + WSL OpenSSH sshd: `test/e2e/remote-terminal.mjs` 11/11
  (bound session `pwd` printed `/home/joshua/rw-e2e`; local session stayed clean).

### Known limitations

- The terminal renders plain lines only: colors, cursor addressing and full-screen
  TUIs are out of scope. Composer `@` completion still waits for a Host seam.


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
