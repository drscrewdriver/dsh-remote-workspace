# @bdd-source: src/ssh-files.ts
# @bdd-anchor: LIST_SCRIPT
# @bdd-anchor: HOME_SCRIPT
# @bdd-anchor: firstLine
# @bdd-anchor: parseListing
# @bdd-anchor: SshFilesOptions
# @bdd-anchor: createSshFilesAdapter
# @bdd-hash: 38bf6def3c17

Feature: ssh-files
  作为本仓维护者
  我需要 src/ssh-files.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】ssh-files 的导出面与锚点一致
    Given 源码文件 "src/ssh-files.ts" 存在于当前工作树
    And 其导出面包含 `LIST_SCRIPT`、`HOME_SCRIPT`、`firstLine`、`parseListing`、`SshFilesOptions`、`createSshFilesAdapter`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/ssh-files.feature 的锚点与源码导出一一对应

  Scenario: 【现状】ssh-files 的镜像与源码同 commit 维护
    Given 源码文件 "src/ssh-files.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
