# 行为规格（R1–R6）——手写 Gherkin，影子镜像不参与这里
#
# 每个 Scenario 带一个 @REQ-Rx（需求）与一个 @MP-n（Must Pass 场景）。
# test/bdd-map.test.mjs 反向校验：feature 里的标签集合 == 映射表里的集合；
# 一旦映射表里的 owner 任务在 tasks.md 里被勾选，对应测试必须已存在且带同标签。

@REQ-R1 @MP-1
Feature: R1 入口——选主机 → 选远端目录 → 创建
  作为使用者
  我需要从工作区添加入口挑一台远端主机和一个目录
  以便把远端目录当作工作区用

  @REQ-R1 @MP-1
  Scenario: 两个 directoryFlow slot 依次选主机与目录
    Given 宿主注册了 directoryFlow slot（id `dsh-remote-workspace`，priority -100）
    And 至少有一台非 local 主机可用
    When 用户打开添加入口
    Then 先出现主机列表且没有预选项
    And 选定主机后才出现该主机的目录浏览
    And 创建成功后该工作区出现在工作区列表

@REQ-R2 @MP-2
Feature: R2 绑定——workspaceId ↔ host ↔ root
  作为使用者
  我需要每个远端工作区只对应一台主机和一个根
  以便多台主机的多个工作区可以并行

  @REQ-R2 @MP-2
  Scenario: 同 host+root 幂等，且不存在全局 active host
    Given 已存在 host A + root /data/proj 的绑定
    When 再次用 host A + root /data/proj 创建
    Then 不产生第二个工作区
    And 不存在“全局当前主机”这种状态

@REQ-R3 @MP-3
Feature: R3 会话路由——自动选中 host+root
  作为使用者
  我需要绑定工作区里的会话自动在远端执行
  以便工具看到的是远端文件

  @REQ-R3 @MP-3
  Scenario: 新建/恢复/fork 的会话按 cwd 绑定；失败显式拒绝
    Given 一个会话的 cwd 落在绑定根内
    When 该会话新建、恢复或 fork
    Then selection 被设为该绑定的 host 与 root
    And 路由失败时会话被拒绝而不是回落到本地

@REQ-R4 @MP-4
Feature: R4 远端文件——列表/读取/保存/搜索/文件链接
  作为使用者
  我需要直接读写远端文件且冲突不静默覆盖
  以便聊天里的文件链接打开的是远端内容

  @REQ-R4 @MP-4
  Scenario: 保存带版本冲突，文件链接落到远端内容
    Given 一个已绑定的会话与一个远端文件
    When 读取后以过期 version 保存
    Then 返回 conflict 且旧内容不被覆盖
    And 本地 placeholder 里不出现该文件

@REQ-R5 @MP-5
Feature: R5 远端终端（v0.2）——终端页签落到同一 host+root
  作为使用者
  我需要终端与文件落在同一台远端的同一个根
  以便命令看到的就是那些文件

  @REQ-R5 @MP-5
  Scenario: 绑定会话的终端 cwd 等于远端 root
    Given 一个绑定了 host+root 的会话
    When 在该会话打开终端
    Then 终端通过 `ssh -t -- <host>` 进入
    And `pwd` 等于绑定 root

@REQ-R6 @MP-6
Feature: R6 本地零影响——不接管本地工作区
  作为使用者
  我需要禁用或卸载本插件后本地功能完全不变
  以便它不是不可回退的

  @REQ-R6 @MP-6
  Scenario: 本地会话与内置文件树不经过本插件
    Given 本插件已启用但没有绑定
    When 打开一个本地会话的文件树与预览
    Then 走的是内置 provider
    And 禁用本插件后文件树、预览与搜索行为不变
