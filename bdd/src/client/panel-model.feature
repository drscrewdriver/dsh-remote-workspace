# @bdd-source: src/client/panel-model.ts
# @bdd-anchor: PanelRow
# @bdd-anchor: PanelSection
# @bdd-anchor: DEFAULT_LABEL
# @bdd-anchor: sectionOf
# @bdd-anchor: PanelEntry
# @bdd-anchor: ENTRY_CAP
# @bdd-hash: e3f8665122bf

Feature: client/panel-model
  作为本仓维护者
  我需要 src/client/panel-model.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】client/panel-model 的导出面与锚点一致
    Given 源码文件 "src/client/panel-model.ts" 存在于当前工作树
    And 其导出面包含 `PanelRow`、`PanelSection`、`DEFAULT_LABEL`、`sectionOf`、`PanelEntry`、`ENTRY_CAP`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/client/panel-model.feature 的锚点与源码导出一一对应

  Scenario: 【现状】client/panel-model 的镜像与源码同 commit 维护
    Given 源码文件 "src/client/panel-model.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
