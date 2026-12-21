# dsh-remote-workspace（远程工作区）

给 DeepSeek Harness 增加远程工作区：浏览远端主机目录、把远端目录添加为工作区、
按 cwd 自动绑定会话、直接读写远端文件——本地不镜像任何用户文件。

> 状态：`0.2.0` 稳定版（v0.2 远端终端），已在真实宿主格上跑通。
> 最近一次本地门禁：`size` / `build` / `typecheck` / `bdd` / `test-shadow` / `test`
> 全 PASS（`6 passed, 0 failed`），测试 `450 pass / 0 fail / 6 skip`（6 个 skip 是
> 需要真 sshd 的 `test:live` 用例，用 `npm run test:live` 单独跑）。宿主覆盖：六格 ——
> `0.3.0-alpha.1`、`0.3.0-rc.1`…`0.3.0-rc.4`（modern）与 `0.2.3-alpha.4`（compat-0.2），
> 每格 doctor → create → bind → read → write 全绿（`evidence/matrix.json`）。

## 现已可用

- **浏览主机**：`listHosts` / `browse` 通过宿主自己的 `ssh` 列远端目录；不预选、
  不存在隐式全局 active host，每页 200 条并带截断标志。
- **添加工作区**：远端目录成为工作区，本地 placeholder 只放一个
  `.dsh-remote-workspace` marker 文件。同一 host+root 建两次返回同一 id
  （`created:false`），不复制用户文件。
- **会话绑定**：cwd 落在绑定根内的会话在 `session/created` 与每次 `agent/pre-step`
  被路由到该主机；路由失败返回 `deny`，绝不静默回落本地。`resume`/`fork` 从日志恢复
  selection；旧 host 被删则拒绝，不改绑。
- **远端文件读写**：错误码显式（`unreachable`、`not-a-directory`、`outside-root`、
  `binary`、`too-large`、`conflict`），写入带版本校验（`stat` 秒→纳秒），不自动覆盖，
  二进制不进文本通道，取消不缓存失败。
- **界面内的文件**：Session 面板段列出远端根并带冲突处理保存；文件链接 tab 把
  `file` 类型远端链接开在本插件自己的 tab；只读 Changes 视图把远端的 `git status`/
  `git diff` 带过来。

## 不变量

- 禁用或卸载本插件后，内置文件树、预览与搜索完全不变：每一处注册（两个
  `directoryFlow` slot、面板段、链接 tab、listener、reaper 定时器）都走 disposer，
  且不注册任何进程级路由。
- 所有路径都按绑定根校验（组件边界、`..` 折叠、除根自身是链接外不跟随链接，
  Windows 大小写/UNC 已处理）。
- 绝不猜测：未知宿主形状报 `supported:false` 并说明缺什么；版本不在范围内即使
  服务看起来对也报 `supported:false`。
- `bindings.json` 损坏时隔离为 `.corrupt-<ts>` 并报错，绝不读成空工作区集。

## 安装

```console
dsh plugin add @drscrewdriver/dsh-remote-workspace
```

要求 DSH `>=0.3.0-alpha.1 <0.4.0-0`。`compat-0.2` 变体（`npm run variant:build`，
范围 `>=0.2.3-alpha.4 <0.3.0-0`）由同一份源码构建，已在 `0.2.3-alpha.4` 上验证。

## 已知限制

- **不提供远端 `@` 补全。** 本版宿主没有输入框补全的接缝（`chatFileMentions` 只解析闭轮
  正文里的文件链接，不喂输入面板），本插件不 monkey-patch 一个。远端路径通过工作区页面与
  文件链接进入。
- **远端终端走插件自有的 ssh PTY 通道。** 宿主 terminal-controller 每次只收一个「发现出来的
  `shellPath`」（没有 argv/cwd），因此对已绑定会话由插件自己拉起 ssh 子进程 ——
  `ssh -tt -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR -- <host>
  "cd -- '<root>' && exec \"${SHELL:-/bin/sh}\" -i"` —— 目标与 root 只来自由围栏放行的
  binding；输出经 `terminalOpen/Poll/Input/Close` 走既有 POST 桥。面板上的 `Terminal`
  按钮只渲染纯文本行（剥 ANSI/OSC、折叠 CR/退格）：不做颜色、光标寻址与全屏 TUI。
  `@` 补全仍等宿主接缝。
- **浏览器 e2e 走 CDP 直驱活格。** `test/e2e/cdp.mjs` 是无依赖的 Chrome DevTools
  Protocol 驱动（不用 playwright）。脚本 `add-workspace.mjs`（12/12）、
  `remote-files.mjs`（19/19）、`local-viewer.mjs`（装有插件时 7/7）、
  `remote-terminal.mjs`（11/11）与 `uninstall.mjs`（5/5）驱动真实 `0.3.0-rc.4` 格。
- **已发布 npm。** `0.2.0` 是稳定版（`latest`）；`0.2.0-rc.1` 是 `rc` 标签（同一份
  代码树）；`0.1.0` 仍可安装（上一稳定版）。更早的预发布保留各自标签：
  `0.1.0-alpha.0`（`alpha`）、`0.1.0-rc.2`，以及 compat 变体 `0.1.0-compat.1`（`compat-0.2`）。

## 验证

```console
npm run gate        # size、build、typecheck、bdd、test-shadow、test
npm run test:live   # 六个 sshd 用例，对真 sshd 跑
node scripts/verify-matrix.mjs --cell <version>   # 单格端到端
```

证据在 `evidence/`（`matrix.json` 为六格汇总，`cell-<version>.json` 为单格重跑）。

## 许可

MIT