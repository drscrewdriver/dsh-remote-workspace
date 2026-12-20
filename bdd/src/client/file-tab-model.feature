# @bdd-source: src/client/file-tab-model.ts
# @bdd-anchor: FILE_TAB_ID
# @bdd-anchor: FILE_TAB_KIND
# @bdd-anchor: FILE_TAB_PATTERNS
# @bdd-anchor: FILE_TAB_PRIORITY
# @bdd-anchor: BindingsOf
# @bdd-anchor: bindingIndex
# @bdd-hash: 874d32248614

Feature: client/file-tab-model
  作为本仓维护者
  我需要 src/client/file-tab-model.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】client/file-tab-model 的导出面与锚点一致
    Given 源码文件 "src/client/file-tab-model.ts" 存在于当前工作树
    And 其导出面包含 `FILE_TAB_ID`、`FILE_TAB_KIND`、`FILE_TAB_PATTERNS`、`FILE_TAB_PRIORITY`、`BindingsOf`、`bindingIndex`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/client/file-tab-model.feature 的锚点与源码导出一一对应

  Scenario: 【现状】client/file-tab-model 的镜像与源码同 commit 维护
    Given 源码文件 "src/client/file-tab-model.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
