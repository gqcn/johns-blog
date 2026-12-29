---
slug: "/ai/engineering/data-contract-codegen-and-idempotent-sql"
title: "14 | 数据契约驱动生成实战：幂等SQL演进、强类型数据层派生与软删除防呆"
hide_title: true
keywords:
  - AI工程化设计与实践
  - 数据契约驱动
  - 幂等SQL演进
  - 数据库迁移规范
  - GoFrame代码生成
  - make dao
  - DAO与DO对象
  - 强类型数据层
  - Entity实体映射
  - 禁用裸Map更新
  - 软删除自动拦截
  - deleted_at防呆
  - mock-data隔离
  - 主干基线顺延
  - ORM防误用
  - MySQL契约建模
description: "多分支并行开发时，AI随意回改历史建表脚本、手写非幂等迁移语句或拼凑裸字典更新字段，极易酿成升级报错与软删除漏判事故。详解以主干为基线的幂等SQL演进契约、强类型数据层自动派生管线与禁用手写软删除的防呆实践。"
toc_max_heading_level: 3
date: "2026-12-29"
last_update:
  date: "2026-12-29"
---

## 以主干为基线的幂等SQL契约演进

![以主干分支最大序号为锚点的单迭代唯一顺延幂等SQL契约规范及初始化数据与演示模拟数据的物理隔离](<assets/数据契约驱动生成实战：幂等SQL演进、强类型数据层派生与软删除防呆/image.webp>)

### 历史脚本不可变铁律与单迭代三位顺延命名

在全栈应用持久层研发中，数据库表结构与系统级元数据是整座大厦最底层的**数据契约源**。当多个功能分支上的`AI Agent`并行推进业务需求时，如果没有严密的迁移脚本演进纪律，极易出现两类高危事故：一是`Agent`图省事直接打开半年前早已合入主干投产的`001-bootstrap.sql`原地增删字段，导致存量生产环境升级时完全不会触发变更；二是同一次迭代里零散生成了三四个带随心所欲编号的`SQL`文件，合入主干时序号冲突报错。

为此，生产级数据契约层必须立下**以主干分支（`origin/main`）为唯一客观锚点**的三条演进铁律：

1. **已合入历史`SQL`绝对只读**：凡存在于`origin/main`上的历史`manifest/sql/{NNN}-*.sql`均属不可变历史事实，任何常规功能开发与缺陷修复一律禁止回改；
2. **单次迭代有且仅有一个顺延三位序号文件**：新分支动工前先扫描主干最大三位序号（例如`014`），本次迭代的全部表结构与系统初始化变更统一收敛至唯一的`015-{feature-name}.sql`中；
3. **合并前变基自动顺延对齐**：若合并请求提交前远端主干已有其他分支抢先合入了`015`，变基对齐主干后静态守卫脚本会立即精准提示将其重命名为`016`，从机制上根除并行序号踩踏。

### 可重复执行的幂等语法与测试假数据物理隔离

为了让本地仿真沙盒、自动化测试环境与线上升级流水线能够随时安全地重复执行全量初始化指令（`make db.init`）而不中断报错，每一份入库迁移脚本都必须满足**严格幂等性**，并与测试假数据彻底物理隔离：

| `SQL`资产类别 | 存放目录路径 | 编写与幂等语法约束 | 适用运行环境 |
| :--- | :--- | :--- | :--- |
| **表结构演进（`DDL`）** | `manifest/sql/{NNN}-{feature}.sql` | 建表强制`CREATE TABLE IF NOT EXISTS`；增改列或索引采用存在性条件保护，反复重跑零报错 | 本地沙盒、`CI`、预发与生产全环境 |
| **系统级种子数据（`Seed DML`）** | 同上迭代`SQL`文件内 | 仅限内置角色、权限字典与默认配置；强制使用`INSERT ... ON DUPLICATE KEY UPDATE`幂等写入 | 本地沙盒、`CI`、预发与生产全环境 |
| **演示与测试假数据（`Mock`）** | **`manifest/sql/mock-data/*.sql`** | 模拟租户、测试队列与样例告警流水，**严禁混入正式迭代`SQL`主目录** | **仅本地仿真沙盒与`E2E`按需显式加载** |

把演示假数据物理隔离进`mock-data/`子目录，彻底掐断了`AI`把测试账号或虚假业务记录误带入生产库的风险。

## 强类型数据访问层确定性派生管线

![从真实本地数据库表结构经make db.init与make dao确定性派生GoFrame只读DAO、DO与Entity三件套管线](<assets/数据契约驱动生成实战：幂等SQL演进、强类型数据层派生与软删除防呆/image-1.webp>)

### 先落库再反射：由真实表结构一键派生三类只读模型

写好幂等迭代`SQL`文件后，绝不允许`AI`凭肉眼看着`SQL`文本去手敲`Go`结构体。以[`GoFrame`](https://goframe.org)工程体系为例，数据层代码生成遵循**“先在本地仿真[`MySQL`](https://www.mysql.com/)真实执行迁移、再连接真实库表元数据反射派生”**的确定性管线：

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFFFFF", "primaryBorderColor": "#2563EB", "primaryTextColor": "#0F172A", "lineColor": "#475569", "edgeLabelBackground": "#FFFFFF", "fontFamily": "PingFang SC, Hiragino Sans GB, Inter, Microsoft YaHei, sans-serif"}, "flowchart": {"curve": "basis", "wrappingWidth": 420, "nodeSpacing": 18, "rankSpacing": 40, "padding": 12}}}%%
flowchart LR
    Sql["① 编写幂等源契约<br/>manifest/sql/015-alert.sql"] ==>|"make db.init<br/>真实落库校验语法"| Db["② 本地仿真 MySQL<br/>暴露真实列类型与注释"]
    Db ==>|"make dao (gf gen dao)<br/>元数据 1:1 反射"| Out["③ 只读数据层三件套<br/>dao/ · model/entity/ · model/do/"]

    classDef c1 fill:#EFF6FF,stroke:#2563EB,stroke-width:1.5px,color:#0F172A;
    classDef c2 fill:#F5F3FF,stroke:#7C3AED,stroke-width:1.5px,color:#0F172A;
    classDef c3 fill:#ECFDF5,stroke:#059669,stroke-width:1.5px,color:#065F46;
    class Sql c1;
    class Db c2;
    class Out c3;
```

这一步同时完成了两项硬核验证：首先，`make db.init`当场验证了新写的`SQL`语法与幂等性在真实数据库引擎上`100%`可执行；紧接着，`make dao`从数据库元数据精准派生出职责分明的三类只读代码资产：

- **`internal/model/entity/`（表记录只读映射实体）**：字段类型与数据库列`1:1`精确对应，专用于承接查询结果反序列化；
- **`internal/model/do/`（领域数据操作对象`Domain Object`）**：所有字段均为`any`或可选指针包装类型，专用于构建`WHERE`动态过滤条件与`Data`按需字段写入（未赋值的零值字段会被`ORM`自动忽略，不会误覆盖存量列）；
- **`internal/dao/`（强类型访问入口与列常量表）**：自动生成事务安全的链式查询入口及`Columns()`强类型字段名结构体，彻底消灭业务代码里的硬编码列名字符串。

### 锁死生成层读写红线：上游改契约、下游零手改

派生产出的`dao/`、`do/`、`entity/`全量文件均带有顶部只读标记，严格受控于`L2`工具生成区规则：如果业务开发到一半发现某张表少了一个状态字段，`Agent`唯一合法的路径是**回退修改当前迭代新增的那份`015-*.sql` $\rightarrow$ 重跑`make db.init && make dao`一键刷新**，任何直接编辑生成文件的企图都会在代码差异审查与云端重新生成校验时被当场拦截。

## 根除裸字典写入与软删除漏过滤隐患

![强类型DO与列常量淘汰脆弱裸字符串Map操作及底层ORM软删除自动注入取代手写deleted_at过滤防呆对比](<assets/数据契约驱动生成实战：幂等SQL演进、强类型数据层派生与软删除防呆/image-2.webp>)

### 禁用裸字符串Map：用强类型DO与列常量让拼写错误编译即爆

有了自动派生的`DAO / DO / Entity`三件套后，必须在数据库领域规则（`.agents/rules/database-sql.md`）中配套封杀大模型从互联网零散教程中学来的坏习惯——**使用裸字符串字典（如`map[string]any`或`g.Map`）拼装查询条件与更新载荷**。

对比一下两者的工程安全性：当表字段从`notify_channel`重构更名为`alert_channel`时，手写的`g.Map{"notify_channel": "inbox"}`在编译期毫无波澜，直到上线触发更新时才会抛出运行期`Unknown column`数据库异常；而强制要求在`Service`层使用自动派生的强类型`do.QuotaAlertRule{AlertChannel: "inbox"}`配合`cols := dao.QuotaAlertRule.Columns()`列常量引用后，任何列名变更或类型不兼容都会在敲下编译命令的第一秒被`Go`编译器精准捕获。

### 软删除透明治理：信任框架自动注入而非手写条件

另一个在`AI`维护代码库时极易酿成隐蔽数据事故的重灾区，是**软删除（`Soft Delete`）过滤逻辑的双重混乱**。

在采用`GoFrame`等现代`ORM`组件的工程中，只要数据表按规范定义了`deleted_at`时间戳列，`DAO`引擎在执行一切常规查询、关联统计、单条更新及删除动作时，都会在底层**自动透明注入`WHERE deleted_at IS NULL`过滤条件，并将`Delete()`操作自动转换为写入当前删除时间**。如果缺乏明确领域约束，`AI`常会犯下两类错误：

1. **画蛇添足手写软删除条件**：在业务查询里到处手拼`.Where("deleted_at IS NULL")`，不仅冗余啰嗦，在需要真正查询已归档回收站记录（本应显式调用`.Unscoped()`）时反而造成逻辑冲突；
2. **误用原生裸`SQL`绕过软删除保护**：手写原始`SELECT`或`DELETE`语句时漏掉了`deleted_at`判断，导致已被用户删除的废弃配置在线上幽灵般重新生效，甚至把审计表数据物理抹除。

通过在数据库领域规则中明确立下**“表是否启用软删除由设计阶段显式决策；凡含`deleted_at`列的表一律交由`DAO`层自动维护生命周期，业务代码严禁手写`deleted_at`过滤或裸`DELETE`语句”**的硬契约，持久层的数据安全边界便被彻底锁死在确定性轨道之上。

## 参考资料

- [GoFrame ORM & DAO Code Generation Guide (`gf gen dao`)](https://goframe.org/docs/cli/gen-dao)
- [GoFrame ORM Soft Delete & Time Maintenance Mechanism](https://goframe.org/docs/core/gdb-senior-softtime)
- [MySQL 8.4 Reference Manual — Data Definition Statements](https://dev.mysql.com/doc/refman/8.4/en/sql-data-definition-statements.html)
