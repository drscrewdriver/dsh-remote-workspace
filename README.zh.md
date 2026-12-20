# dsh-remote-workspace（远程工作区）

给 DeepSeek Harness 增加远程工作区：浏览远端主机目录、把远端目录添加为工作区、
按 cwd 自动绑定会话、直接读写远端文件——本地不镜像任何用户文件。

> 状态：`0.1.0-alpha.0` 脚手架。尚未注册任何能力，家族探测在 Phase 2 接入。

## 将提供的能力

- **浏览主机**：列出远端目录；不预选、不存在隐式的全局 active host。
- **添加工作区**：远端目录成为工作区，本地 placeholder 只放一个 marker 文件，
  不复制用户文件。
- **会话绑定**：cwd 落在绑定根内的会话路由到该主机；路由失败即拒绝，
  不静默回落到本地。
- **远端文件读写**：错误显式、写入带版本校验、不自动覆盖、二进制不进文本通道。

## 不变量

- 禁用或卸载本插件后，内置文件树、预览与搜索完全不变。
- 所有路径都按绑定根校验（组件边界，除根自身是链接外不跟随链接）。
- 绝不猜测：未知宿主形状报 `supported:false`。

## 安装

```console
dsh plugin add @drscrewdriver/dsh-remote-workspace
```

要求 DSH `>=0.3.0-alpha.1 <0.4.0-0`。

## 已知限制

- **不提供远端 `@` 补全。** 本版宿主没有输入框补全的接缝（`chatFileMentions` 只解析闭轮正文里的
  文件链接，不喂输入面板），本插件不 monkey-patch 一个。远端路径通过工作区页面与文件链接进入。
- **远端终端只到位围栏，未接线。** `src/launcher-fence.ts` 已能判定某 cwd 是否可起远端 shell，并
  恰好产出 `ssh -t -- <host>`；但宿主 terminal-controller 的 `create()` 只收「发现出来的
  `shellPath`」，没有 argv/cwd 覆盖字段，因此在宿主给出该接缝之前无法按 binding 起终端。

## 许可

MIT
