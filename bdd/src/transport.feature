# @bdd-source: src/transport.ts
# @bdd-anchor: DEFAULT_RUN_TIMEOUT_MS
# @bdd-anchor: RunSpec
# @bdd-anchor: RunResult
# @bdd-anchor: RemoteRunner
# @bdd-anchor: posixQuote
# @bdd-anchor: isUsableHost
# @bdd-hash: e5ff0b1700ea

Feature: transport
  作为本仓维护者
  我需要 src/transport.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】transport 的导出面与锚点一致
    Given 源码文件 "src/transport.ts" 存在于当前工作树
    And 其导出面包含 `DEFAULT_RUN_TIMEOUT_MS`、`RunSpec`、`RunResult`、`RemoteRunner`、`posixQuote`、`isUsableHost`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/transport.feature 的锚点与源码导出一一对应

  Scenario: 【现状】transport 的镜像与源码同 commit 维护
    Given 源码文件 "src/transport.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
