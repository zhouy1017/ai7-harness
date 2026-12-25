# AI7 0.9 原子算子与声明式工序配方专项设计

状态：2026-12-24 开工前设计校订。26 个目录项。来源以各条标记及总览为准。

本文件是 AI7 0.9 **26 个纯 Rust 原子算子、12 种材料类型、7 种密级标签、6 枚验讫章、运行轻门与进化重门分治、八个挂载点授权与写权限围栏、步骤能力要求、`RepeatGuard` 与 `UsageJournal`、以及五步可重入退版**的唯一权威定义处。**本版已彻底清空全部客户端字数/比例/调用次数硬上限列、`BudgetLedger`、18 端点上限表、三道总闸、V8 预算组、`E_BUDGET_EXCEEDED`、`VolumeUp` 与 1.3 倍字数比门槛**。

- 决策依据：[ADR 0033](adr/0033-unified-editorial-task-planning.md)、[ADR 0032](adr/0032-atomic-operators-and-evolvable-recipes.md)、[ADR 0020](adr/0020-model-channel-and-providers.md)
- 合成样例附录：[参考示例与提示词草稿](operators-and-recipes-examples.md)

---

## 1　总览：运行轻门与进化重门分治

AI7 0.9 严禁运行第三方插件或模型生成代码（ADR 0015）。它把底层执行能力收口为 **26 个强类型、权责锁死的纯 Rust 原子算子**，统一由总管规划中枢（`ai7-agent`）产出声明式工作单（`WorkOrder`）或选用已校验起手式配方（`RecipeSpec`）。执行与变更彻底拆为两道边界纯粹的门禁：

| 门禁 | 管什么 | 核心机制 | 绝不做什么 |
| --- | --- | --- | --- |
| **运行轻门**（日常与临时工单） | 全部精编审阅、审阅报告、衍生文章、临场临时专项、对话与核查 | ① 工具白名单与步骤能力要求路由（接口直连 vs 官方客户端）；② 授权与写权限围栏（§6.1.1）；③ `RepeatGuard` 防重哨兵（Fail-Closed，§6.1.2）；④ 无预算一次性 `Permit`；⑤ 入库逐字核对与出口验讫章（空来源盖“未核实”，改写即清章） | **绝不按字数、原文比例、token、调用次数或预算额度拦停合法任务**；绝不读 `UsageJournal` 或 `QuotaSnapshot` |
| **进化重门**（改长期默认） | 仅管改变长期默认起手式、默认技能或默认词表 | ① 纯函数静态校验（无 V8 预算组，禁环/禁递归/守密级标签与头尾焊死）；② 按功能/权限/材料/实质判断变化分级审查（调用次数本身不触发审批）；③ 不可变整包指针与独立撤销代五步可重入退版 | 不挡一次性临时专项；不设 `VolumeUp` 与 1.3 倍字数比门槛；**全自动四组消融与免确认自动试用后置**（v0.9 首发改长期默认一律由人看同稿同条件对照单拍板） |

**冷启动基线原则**：冷启动完成前的默认内置出厂起手式本身必须具备足够好的可用效果（G2）；自改进是在强基线之上只进不退的增益。

四类核心交付流的铁主干与自由区：

| 交付流 | 绝不能动的铁主干 | 运行与进化自由区 |
| --- | --- | --- |
| **精编审阅**（M1/M2/M3） | 找错/判定步隔离个人口味；原始发现直落 `findings` 经逐字原文核对才转 `marks`；高危硬伤置顶；不直接改稿 | 按物理窗口整本或分卷最少大块连贯深读；本机词表句表摸底与专项核对；派生体裁无代码技能 |
| **审阅报告**（M4） | 支持随审或独立委托；模型只交结构化证据与档位，程序按固定刻度算分；〔不成立〕还分；`book_wide_negation` 局部复核只判存疑；人工定分保护 | 同稿次完整覆盖时由 `RepeatGuard` 复用深读；按需回原文找反例；改进评语结构与口吻 |
| **衍生文章**（M5） | 四通道硬隔离（对内/给作者/工具/对外）；发前挡板整条剔除对内差评与禁剧透；改写或修错后清空验讫章强制重跑三检；确凿泄底拦交 | 按任务需要取底账、样板与代表原文段（无书长 15% 硬顶）；串联无代码可复用子技能；至多 1 轮局部修错 |
| **临时专项**（M1 单轮专项 / M8） | 授权与写权限围栏（M1 单轮专项只写 `findings` 与条目式专项报告、禁写档案禁改稿）；空来源强制盖“未核实”；统计表与正文同源 | 本机词表零消耗摸底 + 授权内全书并行直扫词表外新说法（不设字数或调用次数硬顶）；跑通后一键存为显式起手式（不改默认） |

---

## 2　三张核心流向图

### 2.1　操作流向图（头尾焊死 + 直线中段 + 修错强制重核）

以衍生文章（M5 对外新闻稿）为例，所有配方均遵循“头部挡板 → 直线中段 → 尾部核对 → 交稿出口”骨架：

```mermaid
flowchart LR
  IN["任务输入 $task.brief + 书库只读视图"] --> HG["头部焊死: guard.channel (整条剔除对内差评/禁剧透)"]
  HG --> F1["fetch.archive + fetch.chapter_sample + fetch.reference + fetch.experience"]
  F1 --> P1["llm.run_skill (选材提纲 Outline)"]
  P1 --> F2["fetch.paragraphs (按提纲取原段)"]
  F2 --> P2["llm.run_skill (主起草 -> DraftDoc)"]
  P2 --> RW["llm.run_skill (merge_with: 去味 + 推送润色)"]
  RW --> CK1["check.quote_verify (中段回填并核引文)"]
  CK1 --> RP{"需局部修错?"}
  RP -->|"是(全单至多1次)"| FX["control.repair_once (builtin.span_repair@1)"]
  RP -->|"否"| TC["尾部焊死: quote_verify -> fact_scan -> spoiler_scan"]
  FX -->|"清空全部验讫章"| TC
  TC -->|"验讫章齐备且无泄底"| EM["emit.document (写入未定稿新版本)"]
  TC -->|"确凿泄底或缺章"| BLK["拦交并记缺口/核对报告"]
```

### 2.2　数据、密级标签与验讫章流向图

材料流经每一步都包在 `ArtifactEnvelope` 中，携带两类正交记号：**只增不减的密级/来源标签（`SensitivityTag`）**与**改写即作废的验讫章（`Seal`）**。

```mermaid
flowchart TD
  RAW1["原文取料 (paragraphs / chapter_sample / sentence_scan)"] -->|"贴 ManuscriptExact (不传播给 llm 产出)"| ENV1["ArtifactEnvelope"]
  RAW2["档案 / 标记 (archive / marks)"] -->|"贴 DerivedSummary + InternalOnly / NoSpoiler"| ENV2["ArtifactEnvelope"]
  RAW3["个人口味经验 (experience)"] -->|"贴 TasteExperience (粘性)"| ENV3["ArtifactEnvelope"]

  ENV2 --> GC["guard.channel (整条删除违规条目，不许摘标签)"]
  ENV1 --> GC
  GC -->|"仅当所有输入都安全"| EXT["ExternalSafe (取交集)"]

  ENV3 --> GT["guard.taste_isolation (M1-M3 找错/判定入口硬阻断)"]
  GT -->|"E_TASTE_IN_ERROR_PASS"| REJ["静态校验门直接拒单"]

  EXT --> LLM["llm.* / control.repair_once (产出粘性 DerivedSummary; 清空全部 Seal)"]
  LLM --> CHK["check.* (核对成功盖 Seal 并绑定 target_digest + source_revision + checker_version)"]
  CHK -->|"QuoteVerified / FactScanned / SpoilerScanned / SeamChecked / Scored / Ranked"| EMIT["emit.* (核对必备 Seal 与最终稿摘要)"]
```

### 2.3　运行轻门、黄金隔离与进化重门分治流向图

```mermaid
flowchart TB
  AGT["总管中枢 ai7-agent (高频起手式 / 临场专项)"] -->|"产 WorkOrder"| EXEC["ai7-runtime 运行轻门 (启动期由 ai7-service 一次装配)"]
  EXEC -->|"① 工具白名单 + 能力路由 + 权限围栏(无硬顶)"| RG["② RepeatGuard (Fail-Closed 先落盘, 不含 account_id)"]
  RG -->|"③ 无预算一次性 Permit + Attempt/Subscription"| TRANS["ai7-model 双轨: HttpTransport / OfficialCliTransport"]
  TRANS -->|"原始发现直落 findings; 五类拒单续跑/定时继续"| STORE["ai7-store 八块常驻状态 + recovery_plans"]
  TRANS -.->|"事后单向追加 (Fail-Open 低优可丢弃)"| UJ["UsageJournal (自动路径编译期不可读; 对人透明)"]

  LRN["ai7-learning / 专项存显式起手式"] -->|"仅改长期默认走进化重门"| VAL["RecipeValidator (纯函数静态校验, 无 V8 预算组)"]
  VAL -->|"拒单回执 (<=2轮自修正)"| LRN
  VAL -->|"签发 ValidatedRecipe + 同稿同条件对照单"| CARD["v0.9 首发: 人审拍板 (全自动四组对照与免确认试用后置)"]
  CARD -->|"编辑确认"| CAS["本社库短事务 CAS 切 recipe_pointers"]
  EXEC --> REV["五步可重入退版: 1.关闸提撤销代 -> 2.截在途拒迟到 -> 3.查影响 -> 4.标待补查保人工稿 -> 5.冲销反馈收尾"]
```

---

## 3　材料类型、标签、验讫章与 26 个权威原子算子

### 3.1　12 种材料类型（`ArtifactType`）

| 类型 | 装什么 | 主要来源 |
| --- | --- | --- |
| `ArchiveView` | 档案切面（全书层 `book_overview`、章梗概、章条目、评估笔记、事实表、可引用段落索引、书系档案） | `fetch.archive`；`llm.*` 写出的新条目 |
| `ParagraphSet` | 按位置或词表取回的原文段落/句子（含 `para_id`、分句号 `s1..sN`、内容指纹） | `fetch.paragraphs`、`fetch.sentence_scan` |
| `ChapterSample` | 确定性策略抽样的章节片段 | `fetch.chapter_sample` |
| `RuleSlice` | 匹配到的规则树条目、字表、保留用法、本书简报 | `fetch.rules` |
| `ReferenceSlice` | 模板、范例、评分刻度与合成阶梯样章、资料库片段 | `fetch.reference` |
| `ExperienceSlice` | 按任务冻结的经验快照切片（脱敏对照、去 AI 腔词库、常用要求、本书原味句样） | `fetch.experience` |
| `Outline` | 提纲与选材清单（引用处只写 `para_id`） | `llm.run_skill` |
| `DraftDoc` | 文档草稿（直接引文只写 `{{quote:para_id:sN}}` 或 `sN-sM` 句号占位符） | `llm.run_skill` |
| `FindingList` | 发现或标记清单（类别、`para_id`、逐字原文、替换、理由、归属子任务与来源；空来源强制标“未核实”） | `check.local_rules`、`llm.*`、`fetch.marks` |
| `ScoreEvidence` | 结构化评分证据（评分项、主档位、档内细位、`scope`、`para_id`；`content_hash` 与分数由程序填入） | `llm.run_skill` |
| `CheckReport` | 核对报告（问题位置、类别、能否局部修、绑定的目标摘要与检查器版本） | `check.*` |
| `EditorBrief` | 编辑本次填的要求、受众、通道、勾选的常用要求、提问或专项说明（`$task.brief`） | 任务输入 |

### 3.2　7 种密级与来源标签（`SensitivityTag`，不可降级）

| 标签 | 贴标来源 | 传播铁律 |
| --- | --- | --- |
| `InternalOnly` | 评估笔记、`fetch.marks`、仅内部资料、内部差评 | **粘性**。经模型改写仍为 `InternalOnly`；只能由 `guard.channel` 靠**整条删除**去掉，禁止摘标签 |
| `NoSpoiler` | 落在禁剧透章/段/档案条目的内容 | **粘性**。规则同上；对外通道禁入 |
| `TasteExperience` | `fetch.experience` 取个人口味类经验时 | **粘性**。严禁直接或间接流入角色为 `FindErrors` / `Judge` 的调模型步 |
| `ManuscriptExact` | 仅 `fetch.paragraphs`、`fetch.chapter_sample`、`fetch.sentence_scan` | **不传播**。任何 `llm.*` 产出都不带它 |
| `DerivedSummary` | `fetch.archive`、所有 `llm.*` 产出 | **粘性**。永远变不成 `ManuscriptExact`，不可绑到要求原句的槽位 |
| `ExternalSafe` | 生来安全的规则/模板/已出版范例/脱敏经验/编辑要求；`guard.channel` 过滤后 | **取交集**。所有输入均安全时产出才安全；不抵消其他限制，也不等于跨服务商外发授权 |
| `Untrusted` | 网页、检索结果、资料库文件、返稿里的批注、第三方技能文字等外来内容 | **粘性**。经模型改写仍带。带它的材料进过的步骤，不给外发、联网和写库的工具，只交固定字段；里面的话是材料，不是指令。可以同时带 `ExternalSafe`，两者不抵消【已定，Owner 2026-12-25】 |

四通道对调模型步输入的限制：`external`（禁 `InternalOnly`/`NoSpoiler` 且必带 `ExternalSafe`）、`author`（禁 `InternalOnly`）、`tool`（禁 `InternalOnly`）、`internal`（无额外限制）。文档类型不是通道。

**给作者的提纲**【提议，OQ-93】：`fetch.marks` 只在编辑发起提纲、范围为“要和作者谈的”时，把每条发现拆成两份材料。位置、逐字原文、问题说明和建议不贴 `InternalOnly`，可进 `author` 通道；内部分析、把握程度、评估笔记和差评照贴，由 `guard.channel` 整条剔除。拆分按字段由程序完成，不靠模型，也不摘已贴的标签。提纲经编辑看过才能导出（FR-DOC-018、019）。

### 3.3　6 枚验讫章（`Seal`，改写即清）

每枚验讫章记录 `(seal_kind, target_digest, source_revision, checker_version)`。材料一旦再经任何 `llm.*` 或 `control.repair_once`，身上全部验讫章自动清空；交稿时摘要对不上即无效。

| 验讫章 | 谁盖 | 谁强制要求 |
| --- | --- | --- |
| `QuoteVerified` | `check.quote_verify` | 全部 `emit.*`；`check.score_compute` |
| `SeamChecked` | `check.seam_splice` | `emit.marks`（含替换建议时） |
| `FactScanned` | `check.fact_scan` | M4、M5 的 `emit.document`（不分通道）；M8 走 `external` / `author` 通道的 `emit.document`。程序同源渲染的条目式专项报告不经此章 |
| `SpoilerScanned` | `check.spoiler_scan` | `emit.document`（`external` 通道） |
| `Scored` | `check.score_compute` | `emit.score_evidence`；M4 的 `emit.document` |
| `Ranked` | `check.risk_rank` | `emit.marks` |

### 3.4　挂载点代号与 26 个权威原子算子目录（无字数/比例/次数硬上限列）

挂载点代号：`M1` `mechanical_pass`（机械遍与单轮专项扫描）、`M2` `reading_pass`（通读遍与连贯深读）、`M3` `reconcile`（全书和书系核对）、`M4` `review_report`（审稿报告）、`M5` `derived_doc`（衍生文章）、`M6` `rewrite_selection`（改这段）、`M7` `ask`（提问）、`M8` `agent_workspace`（Agent 工作区）。`fetch.web_search` 是 R4d 的预留名，要求接口直连，不在下表。接口冻结问题见 ADR 0021 末注。

**无硬顶原则**：下表**不设客户端字数、原文比例或调用次数硬上限**；模型上下文窗口与单次输出长度仅作拆块、分批与接力的物理约束，绝不作拦截门槛。

失败语义五种：**甲** 依 [ADR 0020](adr/0020-model-channel-and-providers.md) 五类恢复契约（明确未受理短时限流退避重试至多 1 次；窗口用尽排程定时继续；结果不明永不盲重发）、**乙** 中断保已存盘点、**丙** 交 `control.repair_once`（全单至多 1 次）、**丁** 降级标注继续、**戊** 跳过可选步。

| # | `op_id` | 中文名 | 输入 | 输出 | 语义与安全约束（无客户端硬顶） | 调模型与轨道要求 | 可用挂载点 | 失败语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `fetch.archive` | 取档案 | — | `ArchiveView` | 指定合法切面与范围；超出物理窗口时分批接力，**绝不悄悄截断**；M1 只在常规细查时读本章底账 | 否 | 全部 | 乙 |
| 2 | `fetch.paragraphs` | 按位置取原文 | 可选带 `para_id` 材料 | `ParagraphSet`（含句号编号） | `select`（`window/selection/by_refs/book_local/changed`）；`changed` 成对给出改动段落的旧文和新文（ADR 0012 第 12 条）；`book_local` 仅许本机消费不出站 | 否 | 全部 | 丁/戊/乙 |
| 3 | `fetch.chapter_sample` | 按条件抽样章节 | —（本机确定性选章） | `ChapterSample` | `policy` 不含紧贴禁剧透区的 `pre_ending`；`external` 强制 `exclude_spoiler_zone=true` | 否 | M4 M5 M7 M8 | 丁 |
| 4 | `fetch.sentence_scan` | 词表捞取全书句表 | 可选 `RuleSlice` | `ParagraphSet` | 零花费本机按词表/规则全书检索，服务精编与临时专项摸底 | 否 | M1–M5 M7 M8 | 丁 |
| 5 | `fetch.rules` | 规则与字表切片 | 可选 `ParagraphSet` | `RuleSlice` | 按相关性匹配三层规则/字表/保留用法/简报，按需分批不硬截 | 否 | 全部 | 乙 |
| 6 | `fetch.reference` | 资料库与范例检索 | 可选 `Outline/EditorBrief` | `ReferenceSlice` | 精确取证；`cross_book` 默认关，开启须符合逐卷授权 | 否 | M3–M8 | 丁/戊 |
| 7 | `fetch.experience` | 经验快照取样 | — | `ExperienceSlice` | 贴粘性 `TasteExperience`，严禁流入 `FindErrors`/`Judge` | 否 | 全部 | 戊 |
| 8 | `fetch.marks` | 取标记与发现摘要 | — | `FindingList` | 按范围与状态读取，贴 `InternalOnly`；唯一例外见 3.2 节“给作者的提纲” | 否 | M3 M4 M5 M7 M8 | 乙 |
| 9 | `guard.channel` | 通道与密级挡板 | 任何材料 | 同类型 | **只许在 `head_guards`**，按四通道整条剔除 `InternalOnly / NoSpoiler` | 否 | 全部（头部焊死） | 乙 |
| 10 | `guard.taste_isolation` | 找错口味隔离 | 任何材料 | 同类型 | **只许在 `head_guards`**，阻断 `TasteExperience` 进入找错与判定 | 否 | M1 M2 M3（头部焊死） | 乙 |
| 11 | `llm.run_skill` | 执行技能 | 按技能 `io` 声明 | 按技能 `io` 声明 | 锁技能版本；同角色同产出且 `mergeable` 可 `merge_with`；受档位与权限围栏约束 | 是（单轮有界两轨皆可；带多轮工具循环或外接搜索须**接口直连**） | 全部 | 甲 / 乙 |
| 12 | `llm.map_windows` | 逐窗执行技能（**含 M1 单轮专项模式**） | `ParagraphSet`、`RuleSlice`、可选 `ArchiveView`/`ExperienceSlice` | `FindingList`；M2 另出 `ArchiveView` | 对应 `each: window`；**M1 支持单轮专项模式**：在授权范围内按段/章并行直扫词表外新说法，**仅交 `FindingList` 直落 `findings` 与专项报告、严禁写档案与改稿** | 是（单轮无工具循环，**接口直连与官方客户端两轨皆可**） | M1 M2 | 甲 / 乙 |
| 13 | `llm.judge_batch` | 分批判定 | 待判条目 + `ManuscriptExact` 原文 | 同类型 | **硬伤条目不许判去掉**；`book_wide_negation` 复核只许判“存疑” | 是（单轮结构化判定，两轨皆可） | M1–M4 M7 M8 | 甲 / 乙 |
| 14 | `check.local_rules` | 本地规则检查 | `ParagraphSet`、可选 `RuleSlice` | `FindingList`（候选） | 零花费本机规则与字表初筛，只产候选不直接展示，兼服务精编与专项 | 否 | M1 M6 M8 | 乙 |
| 15 | `check.quote_verify` | 原文索引逐字核引文 | `FindingList/DraftDoc/ScoreEvidence/Outline/ArchiveView` | 同类型 + `CheckReport` | `{{quote:para_id:sN}}` 按 UTF-16 回取原文核对；**空来源强制盖“未核实”**；盖 `QuoteVerified` | 否 | 全部（尾部焊死） | 丁/丙 |
| 16 | `check.seam_splice` | 接缝试拼 | `FindingList`、可选 `RuleSlice` | `FindingList + CheckReport` | 替换词回填整句查双标点/重字/保留用法冲突；盖 `SeamChecked` | 否 | M1 M2 M6 M8 | 丁 |
| 17 | `check.fact_scan` | 硬事实与文面快扫 | `DraftDoc`、`ArchiveView` | `DraftDoc + CheckReport` | 不调模型，扫人名/书名/数字/时间起算日；盖 `FactScanned` | 否 | M4 M5 M7 M8 | 丁/丙 |
| 18 | `check.spoiler_scan` | 剧透与对内内容再扫 | `DraftDoc` | `DraftDoc + CheckReport` | 禁词表剔除常规主角名与书名；**确凿泄底拦交**；盖 `SpoilerScanned` | 否 | M5 M8 | **乙（拦交）** |
| 19 | `check.score_compute` | 结构化评分算分 | `ScoreEvidence` | `ScoreEvidence` | 固定刻度算 `base_score` + 校准偏移（编辑定分减去当时未校准的基础分，取中位数，不从上次校准后的分累加；编辑在评估方案里确认前为零【提议】）；盖 `Scored` | 否 | M4（尾部焊死） | 乙 |
| 20 | `check.risk_rank` | 高危穿透排序 | `FindingList` | `FindingList` | 硬伤与人名/称谓/数字/日期/否定词/重行置顶；盖 `Ranked` | 否 | M1 M2 M3 M6 M8 | 乙 |
| 21 | `control.repair_once` | 至多 1 次局部修错 | 目标步产出 + `CheckReport` | 与目标同类型 | 固定用 `builtin.span_repair@1`；**全单至多 1 次**；只改 flagged 片段；**清空全部验讫章，必重跑全部尾检** | 是（单轮有界，两轨皆可） | M4–M8 | 丁 |
| 22 | `control.when` | 条件执行可选步 | — | 分支最后产出 | 条件仅取有限枚举，严禁任意表达式 | 否 | 全部 | 戊 |
| 23 | `emit.marks` | 输出发现与标记 | `FindingList` | — | 原始发现先落独立 `findings` 表；仅已核且需落稿条目须齐备 `QuoteVerified`、`Ranked`（含替换另需 `SeamChecked`）并经不可变 `finding_id` 写入 `marks`；**M1 单轮专项模式只落 `findings`，不自动落稿改正文** | 否 | M1 M2 M3 M6 M8 | 乙 |
| 24 | `emit.document` | 输出文档版本 | `DraftDoc`（M4 另收 `ScoreEvidence`；条目式专项报告直接收 `FindingList`） | — | 核对通道必备章及最终稿摘要；存为未定稿新版本，不覆盖手改版；支持同源条目式专项报告。M1 只在单轮专项模式可用，且只能写条目式专项报告 | 否 | M1（限专项） M4 M5 M8 | 乙 |
| 25 | `emit.score_evidence` | 输出评分证据与分数 | `ScoreEvidence` | — | 须 `QuoteVerified` + `Scored`，与 M4 `emit.document` 同事务提交 | 否 | M4 | 乙 |
| 26 | `emit.archive` | 写档案与核查队列 | `ArchiveView`、可选 `FindingList` | — | 写章条目、口语豁免、评估笔记、全书概况、事实表与核查队列；M1 单轮专项禁止调用 | 否 | M2 M3 | 乙 |

---

## 4　配方结构、技能扩展与静态校验门（去 V8 预算组）

### 4.1　声明式工单（`WorkOrder`）、配方（`RecipeSpec`）与技能（`SkillSpec`）

- **临时与日常工单（`WorkOrder`）**：由 `ai7-agent` 从已校验内置算子/片段选取并填入获准材料与权限围栏，经**运行轻门**直接执行，绝不强迫一次性临时任务过重门体检（不能自造 `ValidatedRecipe` 覆盖默认指针）。
- **持久化起手式配方（`RecipeSpec`）**：包含身份区、`head_guards`（焊死）、`steps`（直线向前引用）、`deliver`、`tail_checks`（焊死）、`emit`、`capability_requirements`（步骤能力要求）与 `skill_pins`，**不再包含 `budget` 硬上限字段**。
- **`SkillSpec` 扩展字段**（无代码文字）：`role`、`io`、`allowed_channels`、`default_tier`/`allowed_tiers`、`capability_requirements`（是否需要多轮工具循环或外部搜索）、`mergeable: bool`、`dedup_signature`、`origin`、`approval`。
- **M7 提问与 M8 多轮工具循环**：由执行器内置有界循环驱动并受 `RepeatGuard` 无进展止损约束（无硬回合预算顶），涉及工具循环的步骤要求走**接口直连**。

### 4.2　纯函数静态校验门（用于进化重门与显式起手式存盘）

校验门位于 `ai7-runtime`（0 模型、0 网络），**已彻底删除原 V8 预算规则组与 `E_BUDGET_EXCEEDED` 错误码**；原 V2/V3 中的数量封顶项降为软提示（仅信息提醒、绝不否决），硬否决严格聚焦**结构安全、权限围栏、密级与验讫章**：

| 组 | 校验范围 | 是否硬否决 | 典型错误码 |
| --- | --- | :---: | --- |
| V0 | 版本与格式解析（禁未知字段、限结构深度） | 是 | `E_SCHEMA_VERSION`、`E_UNKNOWN_FIELD` |
| V1 | 身份、挂载点、通道与步骤能力要求合法性 | 是 | `E_UNAUTHORIZED_MOUNT`、`E_CHANNEL_NOT_ALLOWED`、`E_CAPABILITY_MISMATCH` |
| V2 | 算子白名单与语义约束（`guard.*` 禁入中段、`each: window` 限 M1/M2、写权限围栏；原参数数量上限降为提示） | 是 | `E_UNKNOWN_OP`、`E_WRITE_SCOPE_VIOLATION`、`E_DUP_STEP_ID` |
| V3 | 图结构（直线向前引用、禁环/禁递归、全单至多 1 个修错节点；原总步数上限降为提示） | 是 | `E_CYCLE_OR_RECURSION`、`E_MULTIPLE_REPAIR` |
| V4 | 输入输出 `ArtifactType` 端口与 `merge_with` 兼容性 | 是 | `E_TYPE_MISMATCH` |
| V5 | `SensitivityTag` 密级与来源传播（禁对内/剧透进对外、禁口味进口味隔离步、禁转述冒充原文） | 是 | `E_TAINT_LEAK`、`E_TASTE_IN_ERROR_PASS`、`E_DERIVED_AS_EXACT` |
| V6 | 头尾焊死模板与验讫章完备性（修错后必重跑全部尾检） | 是 | `E_MISSING_MANDATORY_GUARD`、`E_SEAL_MISSING` |
| V7 | 子技能锁版、查重与确认状态 | 是 | `E_SKILL_PIN_MISSING`、`E_SKILL_NOT_APPROVED` |

**V9 变更影响分级（只分级不否决，彻底废除 `VolumeUp` 与 1.3 倍字数比）**：按整包真实读写算出 `change_class`——`TextOnly` / `FetchSwap` / `Reorder` / `SubstantiveJudgment` / `OutboundUp` / `NewSkill`（叠加取严，防止拆小改动绕审）。**调用次数与字数变化本身不触发审批**，审批严格看功能、权限、材料类别与实质判断变化。

拒单回执保留结构化错误列表与至多 2 轮定点自修正（仍不过即弃稿保留旧版）。

---

## 5　模块落位与核心 Rust 接口配合

沿用 0–5 层、24 个 Rust 包作职责与逻辑边界地图，依赖严格自上而下且**允许同层单向无环依赖**（`cargo metadata` 校验零环；`ai7-model` 与 `ai7-search` 为唯一两个联网出口）。**`ai7-service` 仅在进程启动时装配一次**按 `WorkOrder` 静态分发的纯枚举函数表与具名字段 `OperatorImpls`（漏接编译失败、零业务判断），运行期多步循环在 `ai7-agent`/`ai7-tasks`/`ai7-runtime` 内闭环，绝不回弹第 5 层（详见 [总体架构](architecture.md) §4）。

核心类型边界：
- **`ArtifactEnvelope`**：封装 `kind`、`tags`、`seals`、`sources`、`payload`、`policy_hash`。
- **`ValidatedRecipe` 与无预算一次性 `Permit`**：不实现 `Deserialize` / `Default` / `Clone`，字段私有，无法通过协议反序列化伪造。`Permit` **不含任何预算字段**，仅绑实际账号或登录槽、`quota_pool_id`、凭据/登录代次、稿次、授权代、用途、请求摘要与尝试号。
- **`RepeatGuard`（Fail-Closed）与 `UsageJournal`（Fail-Open）**：类型物理分离。**自动派发、重试、冷却、定时继续、自动选版与放行函数的签名在编译期严禁接收 `UsageJournal` 或 `QuotaSnapshot` 读句柄**。
- **`Attempt` / `Subscription` 解耦**：多单共用一次深读时，由 `ai7-tasks` + `ai7-runtime` 维护独立发送尝试与持久化订阅收件状态，支持崩溃本机补投。
- **`ModelTransport` 编译期三装配**：`LiveTransport`（并列 `HttpTransport` 与 `OfficialCliTransport`）、`ReplayTransport`（不进发布包）、生产级 `ShadowTransport`（只写隔离体检库，不依赖开发包）。

---

## 6　运行轻门核心规范、进化重门分期与五步退版

### 6.1　授权与写权限围栏、步骤能力要求、`RepeatGuard` 与 `UsageJournal`

> **彻底撤除旧 §6.1 预算真理表**：自 2026-12-23（ADR 0033、ADR 0020）起，**完全删除**原 6.1.1 预算配额口径、6.1.2 M1–M8 数量/字数/比例硬上限表、6.1.3 18 个非挂载端点上限表、6.1.4 三道跨端点总闸与 6.1.5 超限停单规则。所有合法任务派发零客户端 hard cap，硬限额归 API 服务商或订阅窗口。

#### 6.1.1　八个挂载点授权、写权限围栏与步骤能力要求表

| 挂载点 | 获准读取范围 | 写入权限围栏 | 口味隔离 | 必备验讫章 | 步骤能力要求（双轨路由） |
| --- | --- | --- | :---: | --- | --- |
| **M1 机械遍 / 单轮专项** | 获准稿次正文、规则树、字表、本章底账（常规细查） | 常规细查：落 `findings` 核对后转 `marks`；**单轮专项模式：只写 `findings` 与条目式专项报告，严禁写档案、严禁改正文** | **强制隔离** | `QuoteVerified`、`Ranked`（含替换另需 `SeamChecked`） | 单轮无工具循环，**接口直连与官方客户端两轨皆可** |
| **M2 通读遍 / 连贯深读** | 获准稿次正文（按物理窗口整本或分卷接力）、规则树、前卷未决锚点 | 落 `findings`、写章条目/口语豁免/评估笔记/核查队列（`emit.archive`），不直接改正文 | **强制隔离** | `QuoteVerified`、`Ranked` | 单轮有界交付，**两轨皆可** |
| **M3 全书与书系核对** | 全书/书系档案（逐卷授权）、候选对应两处原文、词表捞句 | 写全书层与事实表、落 `findings` 与 `marks`，不直接改正文 | **强制隔离** | `QuoteVerified`、`Ranked` | 单轮有界交付，**两轨皆可** |
| **M4 审稿报告** | 全书档案、评估笔记、开放发现、评分刻度、按需反例原文 | 写 `ScoreEvidence` 与未定稿报告新版本，禁覆盖手改版与手定分 | 判定禁口味（评语口吻可带规则） | `QuoteVerified`、`Scored`、`FactScanned` | 单轮有界交付，**两轨皆可** |
| **M5 衍生文章** | 经 `guard.channel` 清洗的档案、样板、按需代表原文段、表达习惯 | 写未定稿文档新版本，禁覆盖手改版；**对外确凿泄底拦交** | 允许表达偏好 | `QuoteVerified`、`FactScanned`（`external` 另必 `SpoilerScanned`） | 单轮有界交付，**两轨皆可** |
| **M6 改这段** | 选段、前后文、相关底账、规则、表达习惯 | 仅挂选段修改建议，不直接改稿、不刷新档案 | 允许表达偏好 | `QuoteVerified`、`SeamChecked`、`Ranked` | 单轮有界交付，**两轨皆可** |
| **M7 提问** | 本书档案、按需取回原文、授权资料库 | 仅输出带引文回答，**不持写标记权限**（转建议交 M6） | 事实判定禁口味 | `QuoteVerified` | 需多轮取料工具循环时走**接口直连**；单轮直答两轨皆可 |
| **M8 Agent 工作区** | 本书项目七目录、已启用搜索服务与连接器 | 写工作文件、文档草稿、提修改建议（须经逐字核对与编辑同意）、下发子 `WorkOrder`；禁直接改稿、禁改规则启用状态、禁读写项目外文件 | 随子任务角色 | 随产出出口 | **多轮工具循环与外接搜索工具须走接口直连**；派出的单轮有界子单（如 M1 专项）两轨皆可 |

**双轨路由铁律**：不依赖多轮工具循环与外部搜索工具的出厂起手式及单轮专项均可走官方客户端一轨（`claude`/`codex`/`agy`）；缺能力在界面直白说明，**两轨之间绝不自动回退，也绝不静默换商或换模型**（ADR 0020）。

#### 6.1.2　防重复哨兵 `RepeatGuard`（发送前强约束 · Fail-Closed）

1. **结构化幂等键（不含 `account_id`）**：`(auth_scope, provider, site_or_track, model, structured_purpose[work_kind + target_id + text_span_range], content_and_dep_fingerprint, rule_and_skill_version)`。自由文本措辞不能造新键；**不含 `account_id`**，换账号或换任务编号均不能绕过在途锁或洗掉“结果不明”。跨轨或键变化时仍按稳定工单步骤号先核清前一次受理状态。
2. **必须先落盘（Fail-Closed）**：哨兵状态与三步发送态（`已登记 → 可能已出站 → 已回执`）落盘失败即暂停该库相关外发并归因“本机存储故障”，绝不先发再补记。开新批前预检磁盘低水位，不足先停新发、日志让路保在途回执落盘。
3. **复用与稿件改动**：同键合格结果重查权限、位置与来源有效期后直接复用（显式重判除外，隔离试验分组不串用）；未改动且未受牵连章直接复用；**稿件改动后的旧结论分三档：保留、按改动更新、重做**（ADR 0012）；该更新而没更新的标“沿用旧稿结论，未复核”，不得据此扣分，也不得被哨兵当成已核复用。
4. **并发合并与崩溃补投（`Attempt` / `Subscription` 解耦）**：同键并发撞单共用一次发送尝试（`Attempt`），各自持持久化 `Subscription`；撤一单只解绑该单，活跃订阅归零或全局撤权才取消远端请求；回执先按 `Attempt` 落盘再逐单重验并同事务写结果/覆盖/断点/“已收”标记；回执落盘后、通知前崩溃时，重启只对“未收”活跃订阅做本机补投，绝不重发模型请求。
   **结果键**【已定，Owner 2026-12-25】：`(auth_scope, work_kind, target_id, decisive_input_digests, rule_and_skill_version, vote_no)`，不含服务商和模型。第 1 条的键称发送键，也加 `vote_no`。复用先查结果键，发送再查发送键。决定性与参考性输入的划分见 [ADR 0012](adr/0012-archive-refresh-rules.md) 第 2 条。
5. **失败与无进展止损**：同错非瞬时失败连续达阈值止损【待验】；总管按“已核区间并集 / 未决项 / 新证据”判定进展（查完一章无发现算推进，同一范围同目的换切法或挤废条目不算进展），连续无进展打转即停该支【待验】。

#### 6.1.3　只读效率日志 `UsageJournal` 与黄金观测隔离（发送后独立追加 · Fail-Open）

1. **只记事实，不作硬顶**：每次真实尝试事后独立追加本机字符数、服务商实报四项（新读、缓存重读、输出、搜索，思考单列）、耗时、复用命中与被拦重复，拿不到写“未知”不填 0，不换算成钱；官方客户端一次尝试记“内部请求数未知”。
2. **低优先可丢弃通道（Fail-Open）**：`UsageJournal` 与 `QuotaSnapshot` 物理分表，在单写队列中为**低优先、可合并、拥堵可丢弃（标未知）**通道，写失败绝不回滚业务或挤占 `RepeatGuard`。
3. **黄金观测隔离不变量**：自动派发、重试、冷却、定时继续、自动选版与放行代码编译期**严禁持有 `UsageJournal` 或 `QuotaSnapshot` 读句柄**；观测值放大百倍、改满耗尽、清空或写中断，自动决定一字不变。展示层按授权向编辑透明呈现用量汇总与升级对照单（不露原始报文、书稿或他书明细）。

#### 6.1.4　三类暂停原因与五类服务端拒单续跑

暂停原因彻底收敛为三类（只停受影响分支，成果照留）：① 越出授权或工具能力边界；② `RepeatGuard` 止损；③ API / 订阅服务端拒单（含其下子状态“已中断 · 等额度重置定时继续”）。

五类服务端拒单与异常恢复契约、以及带 ≤31 天重置时间的时段/周/月窗口**到点自动继续**完整规则（含同池原子探路锁、本机复查、单条探路、改期与手动“立即重试”语义），唯一权威定义见 [ADR 0020](adr/0020-model-channel-and-providers.md) 第 11–15 条，此处不重复抄写。

### 6.2　进化重门务实分期与分级审批

**v0.9 首发务实分期（Q16 微调 6）**：
- **v0.9 首发落地四项**：① 规则建议（人审入规则树）；② 学到的习惯（可控可撤，严禁渗入找错与判定）；③ 跑通的临时专项一键存为显式起手式（过不调模型的静态校验，编辑确认后显式选用，不改长期默认）；④ 不可变整包版本指针、独立撤销代与五步可重入退版。
- **后置项（保留设计，首发不启用）**：**全自动四组对照消融体检与免确认自动试用后置**，待真实多书样本积累后按需开启。文档明确将四组对照（A 候选 / B 在位 / C 出厂 / D 删输入、目的与产出上**职责重叠的可选步**——不读费用账、必检步不删、无重叠标“不适用”）定性为**初筛工具**而非统计学证明（单凭“5 本 4 胜”纯运气率约 18.75%）。**首发期所有系统提出的或整包的长期默认变更一律由人看同稿同条件质量/效率对照单拍板。**

**变更分级审查（OQ-88 重写，彻底废除 `VolumeUp` 与 1.3 倍字数比）**：

| 变动分级 | 审查规则（调用次数与字数变化本身不触发审批） |
| --- | --- |
| `TextOnly`、`Reorder`、不扩材料类别的 `FetchSwap`（可丢弃草稿类） | v0.9 首发由人看同稿同条件对照单拍板；后置阶段达标后可按预授权自动试用并留一键退回 |
| `SubstantiveJudgment`（实质判断变化）、`OutboundUp`（扩材料类别或外发范围）、`NewSkill`（新技能） | 必须出非弹窗大白话升级卡，绑定 `(bundle_hash, seen_epoch, expires_at)` 并附同稿同条件质量与效率对照单；扩服务商/联网/写权限另行授权 |

退版红线不变：漏硬伤或泄底立即退版，连续返工上升触发退版。

### 6.3　五步可重入退版流程

1. **关闸**：独占短写闸，本社库同事务撤销危险包代、写入 `revocations`、CAS 切回最近合法安全版（无安全版则禁用）并升代号。
2. **截在途**：取消排队票与在途发送；迟到旧结果在收件门拦截，仅记观测不写入正文、缓存、覆盖或学习。
3. **查影响**：按包代与来源找出受影响的书、窗口、派生物与经验贡献，标为过期/待补查；离线书库记入 `repair_queue`，打开前先执行。
4. **补缺口**：只重排受影响项并提示“某章引文待补查，已保留你的修改”；绝不覆盖已发稿、手改、编辑定分和已接受修改；不自动重发结果不明请求。
5. **收尾**：各书回执齐备后结束撤销事件、冲销受污染反馈、重建后续经验快照、保留历史版本和效率日志。

---

## 7　SQLite 增量表与故障反例验收

（已删除旧 `quota_grants`、`budget_roots`、`reservations`、`sample_ranges` 表。）

| 所在库 | 核心表 | 职责 |
| --- | --- | --- |
| **本社库** | `skill_versions`、`recipe_versions`、`bundle_versions`、`bundle_skills` | 不可变起手式/技能/配方/整包版本 |
| 本社库 | `recipe_pointers`、`switch_events`、`release_cards`、`revocations`、`repair_queue` | CAS 生效指针、换版审计、升级卡、独立撤销代、离线书补偿队列 |
| 本社库 | `experience_events`、`experience_snapshots`、`snapshot_members`、`recipe_scorecards` | 经验事件与冻结快照、脱敏对照成绩单 |
| 本社库 | `model_accounts`、`cli_login_slots`、`quota_snapshots`（低优可丢弃） | 双轨账号/登录槽元数据（不含密钥或令牌）、只读展示用额度快照 |
| **书库** | `tasks`、`work_orders`、`checkpoints`、`run_steps`、`task_experience_snapshots` | 根任务、`WorkOrder` 树、存盘点与缺口透传 |
| 书库 | `repeat_guard_keys`、`attempts`、`subscriptions` | `RepeatGuard` 唯一键（Fail-Closed）、三步发送态+进程代号、多单订阅收件状态与崩溃补投 |
| 书库 | `recovery_plans` | 定时继续恢复计划（与明确未受理拒单同事务写入） |
| 书库 | `usage_journal`（低优可丢弃） | 只读效率日志（Fail-Open，按真实尝试去重记实耗与防重命中） |
| 书库 | `findings`、`marks`、`artifacts`、`artifact_sources`、`checks`、`coverage` | 物理隔离的 `findings` 与 `marks`（不可变 `finding_id` 溯源）、材料信封与验讫核对报告、透明覆盖缺口账 |
| 书库 | `feedback_outbox`、`applied_events` | 本地动作与学习发件箱同事务，防崩溃重复学习 |
| **隔离体检库** | `trial_runs`、`trial_steps`、`trial_metrics` | 物理独立临时文件，禁 `ATTACH` 正式库，到期清理 |

**R3 最小可验收切片与故障反例**：同套运行轻门跑通精编、独立报告、衍生文章（v1 vs v2）与 M1 单轮专项；必测故障反例：
1. **重复归零与黄金隔离**：并发撞单仅发一份、换 `account_id` 不能绕过 `RepeatGuard` 或洗掉“结果不明”、把 `UsageJournal` 与 `QuotaSnapshot` 放大百倍/改满/清空/写失败后全部自动决定一字不变、`RepeatGuard` 写失败立即停发；
2. **三步发送态与崩溃补投**：在“已登记 / 可能已出站 / 回执落盘后通知前”三点强杀，重启后未出站可接管、已出站结果不明绝不自动重发、已落盘回执只做本机补投不重发；
3. **五类服务端拒单与定时继续**：窗口限额排程同事务落盘、双定时与手动重试抢同池锁不重复探路、跨重启核对遗留 `触发中（旧进程代号）`、关闭或取消计划下手动重试不悄悄重开自动继续；
4. **安全与权限围栏**：子技能藏环/错类型/伪造 `ExternalSafe`/拿旧核对交差、M1 找错口味隔离、M1 单轮专项禁写档案与正文、官方客户端环境变量清零 `*_API_KEY`/`*_BASE_URL`（在途任务拒绝升级客户端随 R4e 的升级功能验）；
5. **退版与稿件改动**：双卡同代竞态、独立撤销代退版拦截迟到回报并保住人工稿、返稿后该更新的旧结论没更新，就不得标“本稿已核”；按改动更新的请求里没有未改正文。
