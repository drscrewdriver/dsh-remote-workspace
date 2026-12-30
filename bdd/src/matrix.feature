# @bdd-source: src/matrix.ts
# @bdd-anchor: MATRIX_SCHEMA_VERSION
# @bdd-anchor: REQUIRED_STEPS
# @bdd-anchor: StepName
# @bdd-anchor: CellStep
# @bdd-anchor: Family
# @bdd-anchor: MatrixRow
# @bdd-hash: 0a8a18f6ae8b

Feature: matrix
  作为本仓维护者
  我需要 src/matrix.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】matrix 的导出面与锚点一致
    Given 源码文件 "src/matrix.ts" 存在于当前工作树
    And 其导出面包含 `MATRIX_SCHEMA_VERSION`、`REQUIRED_STEPS`、`StepName`、`CellStep`、`Family`、`MatrixRow`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/matrix.feature 的锚点与源码导出一一对应

  Scenario: 【现状】matrix 的镜像与源码同 commit 维护
    Given 源码文件 "src/matrix.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
