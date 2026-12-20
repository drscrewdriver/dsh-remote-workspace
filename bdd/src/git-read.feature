# @bdd-source: src/git-read.ts
# @bdd-anchor: MAX_STATUS_ENTRIES
# @bdd-anchor: MAX_DIFF_BYTES
# @bdd-anchor: GIT_STATUS_SCRIPT
# @bdd-anchor: GIT_WORKTREES_SCRIPT
# @bdd-anchor: GIT_DIFF_SCRIPT
# @bdd-anchor: GitEntry
# @bdd-hash: eb8bb36624be

Feature: git-read
  作为本仓维护者
  我需要 src/git-read.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】git-read 的导出面与锚点一致
    Given 源码文件 "src/git-read.ts" 存在于当前工作树
    And 其导出面包含 `MAX_STATUS_ENTRIES`、`MAX_DIFF_BYTES`、`GIT_STATUS_SCRIPT`、`GIT_WORKTREES_SCRIPT`、`GIT_DIFF_SCRIPT`、`GitEntry`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/git-read.feature 的锚点与源码导出一一对应

  Scenario: 【现状】git-read 的镜像与源码同 commit 维护
    Given 源码文件 "src/git-read.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
