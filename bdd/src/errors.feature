# @bdd-source: src/errors.ts
# @bdd-anchor: RemoteCode
# @bdd-anchor: RemoteFailure
# @bdd-anchor: WORKTREE_UNSUPPORTED_MESSAGE
# @bdd-anchor: HOST_SWITCH_AFTER_WORKTREE
# @bdd-anchor: HostFailureInput
# @bdd-anchor: classifyHostFailure
# @bdd-hash: 7e36560d9a39

Feature: errors
  作为本仓维护者
  我需要 src/errors.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】errors 的导出面与锚点一致
    Given 源码文件 "src/errors.ts" 存在于当前工作树
    And 其导出面包含 `RemoteCode`、`RemoteFailure`、`WORKTREE_UNSUPPORTED_MESSAGE`、`HOST_SWITCH_AFTER_WORKTREE`、`HostFailureInput`、`classifyHostFailure`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/errors.feature 的锚点与源码导出一一对应

  Scenario: 【现状】errors 的镜像与源码同 commit 维护
    Given 源码文件 "src/errors.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
