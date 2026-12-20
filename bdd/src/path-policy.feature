# @bdd-source: src/path-policy.ts
# @bdd-anchor: PathCode
# @bdd-anchor: PathVerdict
# @bdd-anchor: RootPolicy
# @bdd-anchor: RootOptions
# @bdd-anchor: LstatLike
# @bdd-anchor: DEFAULT_LINK_POLICY
# @bdd-hash: baa308671b58

Feature: path-policy
  作为本仓维护者
  我需要 src/path-policy.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】path-policy 的导出面与锚点一致
    Given 源码文件 "src/path-policy.ts" 存在于当前工作树
    And 其导出面包含 `PathCode`、`PathVerdict`、`RootPolicy`、`RootOptions`、`LstatLike`、`DEFAULT_LINK_POLICY`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/path-policy.feature 的锚点与源码导出一一对应

  Scenario: 【现状】path-policy 的镜像与源码同 commit 维护
    Given 源码文件 "src/path-policy.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
