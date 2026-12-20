# @bdd-source: src/ssh-search.ts
# @bdd-anchor: SEARCH_SCRIPT
# @bdd-anchor: MAX_HITS_DEFAULT
# @bdd-anchor: MAX_HITS_CEIL
# @bdd-anchor: MAX_QUERY_LENGTH
# @bdd-anchor: QueryRefusal
# @bdd-anchor: queryRefusal
# @bdd-hash: cdb27a66eb6a

Feature: ssh-search
  作为本仓维护者
  我需要 src/ssh-search.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】ssh-search 的导出面与锚点一致
    Given 源码文件 "src/ssh-search.ts" 存在于当前工作树
    And 其导出面包含 `SEARCH_SCRIPT`、`MAX_HITS_DEFAULT`、`MAX_HITS_CEIL`、`MAX_QUERY_LENGTH`、`QueryRefusal`、`queryRefusal`
    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）
    Then 镜像 bdd/src/ssh-search.feature 的锚点与源码导出一一对应

  Scenario: 【现状】ssh-search 的镜像与源码同 commit 维护
    Given 源码文件 "src/ssh-search.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
