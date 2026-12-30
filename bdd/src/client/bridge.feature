# @bdd-source: src/client/bridge.ts
# @bdd-anchor: BRIDGE_PATH
# @bdd-anchor: FetchLike
# @bdd-anchor: BridgeOptions
# @bdd-anchor: BridgeFace
# @bdd-anchor: BridgeError
# @bdd-anchor: createHttpFace
# @bdd-hash: 81e81a8f4b5f

Feature: client/bridge
  作为本仓维护者
  我需要 src/client/bridge.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】client/bridge 的导出面与锚点一致
    Given 源码文件 "src/client/bridge.ts" 存在于当前工作树
    And 其导出面包含 `BRIDGE_PATH`、`FetchLike`、`BridgeOptions`、`BridgeFace`、`BridgeError`、`createHttpFace`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/client/bridge.feature 的锚点与源码导出一一对应

  Scenario: 【现状】client/bridge 的镜像与源码同 commit 维护
    Given 源码文件 "src/client/bridge.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
