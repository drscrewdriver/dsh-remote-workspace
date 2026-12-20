# @bdd-source: src/placeholder.ts
# @bdd-anchor: MARKER_NAME
# @bdd-anchor: MARKER_VERSION
# @bdd-anchor: MARKER_FIELDS
# @bdd-anchor: PlaceholderErrorCode
# @bdd-anchor: PlaceholderError
# @bdd-anchor: PlaceholderMarker
# @bdd-hash: 71a705de0b4d

Feature: placeholder
  作为本仓维护者
  我需要 src/placeholder.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】placeholder 的导出面与锚点一致
    Given 源码文件 "src/placeholder.ts" 存在于当前工作树
    And 其导出面包含 `MARKER_NAME`、`MARKER_VERSION`、`MARKER_FIELDS`、`PlaceholderErrorCode`、`PlaceholderError`、`PlaceholderMarker`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/placeholder.feature 的锚点与源码导出一一对应

  Scenario: 【现状】placeholder 的镜像与源码同 commit 维护
    Given 源码文件 "src/placeholder.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
