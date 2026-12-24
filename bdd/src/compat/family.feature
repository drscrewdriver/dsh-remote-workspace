# @bdd-source: src/compat/family.ts
# @bdd-anchor: EXEC_HOST_SERVICES
# @bdd-anchor: EXEC_POLICY_SERVICES
# @bdd-anchor: ENVIRONMENT_SERVICES
# @bdd-anchor: ServiceProbe
# @bdd-anchor: FamilyReport
# @bdd-anchor: detectFamily
# @bdd-hash: e4a9ae878be2

Feature: compat/family
  作为本仓维护者
  我需要 src/compat/family.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】compat/family 的导出面与锚点一致
    Given 源码文件 "src/compat/family.ts" 存在于当前工作树
    And 其导出面包含 `EXEC_HOST_SERVICES`、`EXEC_POLICY_SERVICES`、`ENVIRONMENT_SERVICES`、`ServiceProbe`、`FamilyReport`、`detectFamily`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/compat/family.feature 的锚点与源码导出一一对应

  Scenario: 【现状】compat/family 的镜像与源码同 commit 维护
    Given 源码文件 "src/compat/family.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
