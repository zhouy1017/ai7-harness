# AI7 0.9 原子算子与声明式工序配方专项设计

状态：**第三版新增专项（已定框架，OQ-88 至 OQ-90 已于 2026-12-23 拍板）；所有具体数字初值均为【待验】。** 日期：2026-12-22；2026-12-23 更新预算指标与治理决定，补齐计数口径、非挂载端点上限与三道总闸。

本文件是 AI7 0.9 **26 个纯 Rust 原子算子、12 种材料类型、6 种密级标签、6 枚验讫章、48 条静态校验规则（18 个错误码）、各处预算上限初值（挂载点、非挂载端点、总闸）与增量表设计**的唯一权威定义处。其他文档只引用本文件，不重复抄写上限数值。

- 决策依据与替代关系：[ADR 0032](adr/0032-atomic-operators-and-evolvable-recipes.md)
- 算子手册卡片、提示词草稿、子技能模板与完整伪配方：[参考示例与提示词草稿](operators-and-recipes-examples.md)

---

## 1　总览：铁主干焊死，中段用安全算子自由编排

AI7 0.9 不运行任何第三方或模型生成的脚本（ADR 0015）。它把底层执行能力收口成 **26 个强类型、权责锁死的纯 Rust 原子算子**，把八个挂载点里的每道工序写成一份**不可变的声明式配方（`RecipeSpec`）**：

- **铁主干与出厂基线质量**：入口处的密级/通道/口味挡板（`head_guards`）、出口处的核对与验收（`tail_checks` + `emit.*`）、以及基于输入/输出字数、占原文比例和调用次数的宽松硬上限，任何模型或配方都删不掉、跳不过；且**冷启动完成前的默认内置出厂工序本身必须具备足够好的效果**，自进化是在强基线之上锦上添花，而非补短板。
- **中段是一条无循环直线清单**：模型可在白名单与预算上限内改取料方式、增删或重排可选步骤、调整提示词或串联自己总结出来的无代码子技能（`llm.run_skill`），还可挂全单至多 1 次的局部修错（`control.repair_once`）。

三大核心场景的边界：

| 场景 | 绝不能动的铁主干 | 允许自进化的中段自由区 |
| --- | --- | --- |
| **精编审阅**（M1/M2/M3） | 机械遍与通读遍读全每窗；找错/判定步隔离个人口味；发现回原文逐字核对；硬伤高危置顶；不直接改稿 | 增设全书词表句表捞取与专项核对（如历史官职年号）；调整复审/拟改取例；派生体裁专项无代码技能 |
| **审阅报告**（M4） | 模型只交结构化证据与档位，不报精确分、不算总分；程序算分与偏移公式；〔不成立〕还分；首屏防锚定；人工定分保护 | 调整档案取材；增设扣分依据按 `para_id` 回原文复核步（`book_wide_negation` 复核只判存疑）；改进评语结构与口吻 |
| **衍生文章**（M5） | 四通道硬隔离；发前删对内差评与禁剧透；改写或修错后强制重跑引文、事实、剧透三检；确凿泄底拦交；导出定稿才入学习 | 档案外按限额补抽代表章节；主提示词 `P1→P2`；派生并串联可复用子技能（先 `merge_with` 合并，不够好再拆步）；至多 1 轮局部修错 |

---

## 2　三张核心流向图

### 2.1　操作流向图（头尾焊死 + 直线中段 + 修错强制重核）

以衍生文章（M5 新闻稿 `v2` 合并主例）为例，所有配方均遵循同一“头部挡板 → 直线中段 → 尾部核对 → 交稿出口”骨架：

```mermaid
flowchart LR
  IN["任务输入 $task.brief + 书库只读视图"] --> HG["头部焊死: guard.channel (剔除对内差评/禁剧透)"]
  HG --> F1["fetch.archive + fetch.chapter_sample + fetch.reference + fetch.experience"]
  F1 --> P1["llm.run_skill (选材提纲 Outline)"]
  P1 --> F2["fetch.paragraphs (按提纲取原段)"]
  F2 --> P2["llm.run_skill (主起草 P2 -> DraftDoc)"]
  P2 --> RW["llm.run_skill (merge_with: 去味 + 人文社润色)"]
  RW --> CK1["check.quote_verify (中段回填并核引文)"]
  CK1 --> RP{"需局部修错且余量够?"}
  RP -->|"是(全单至多1次)"| FX["control.repair_once (builtin.span_repair@1)"]
  RP -->|"否"| TC["尾部焊死: quote_verify -> fact_scan -> spoiler_scan"]
  FX -->|"清空全部验讫章"| TC
  TC -->|"验讫章齐备且无泄底"| EM["emit.document (写入未定稿新版本)"]
  TC -->|"确凿泄底或缺章"| BLK["拦交并记缺口/核对报告"]
```

### 2.2　数据、密级标签与验讫章流向图

材料流经每一步都包在 `ArtifactEnvelope` 里，携带两类正交记号：**只增不减的密级/来源标签（`SensitivityTag`）**与**改写即作废的验讫章（`Seal`）**。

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

### 2.3　调用、全单预算总账与五步退版流向图

```mermaid
flowchart TB
  LRN["ai7-learning (后台提案 / 四组体检单)"] -->|"只交草稿，不改指针"| SKL["第2层 ai7-skills (不可变版本 + 整包 + 经验快照冻结)"]
  AGT["ai7-agent (存为技能)"] -->|"同道门提交草稿"| SKL
  SKL --> VAL["第3层 ai7-runtime: RecipeValidator (48条规则 / 18错误码)"]
  VAL -->|"拒单回执 (<=2轮自修正)"| LRN
  VAL -->|"签发私有 ValidatedRecipe"| TRL["隔离体检库 trial_* (ShadowTransport 四组: A候选 / B在位 / C出厂 / D减法)"]
  TRL -->|"change_class + 实测比值"| GATE{"自动试用 or 升级卡?"}
  GATE -->|"预授权小改"| CAS["本社库短事务 CAS 切 recipe_pointers (升 pointer epoch)"]
  GATE -->|"增量/扩料/新技能"| CARD["非弹窗升级卡 (绑定 bundle_hash + seen_epoch + expires_at)"]
  CARD -->|"编辑点头"| CAS

  CAS --> EXEC["ai7-runtime: RecipeExecutor (service 启动注入 OperatorImpls)"]
  EXEC --> LED["根号 BudgetLedger (预占 Hold -> begin_send 签发 Permit -> settle 实耗)"]
  LED --> TRANS["编译期三装配: LiveTransport / ReplayTransport / ShadowTransport"]
  EXEC --> REV["退版五步: 1.关闸提撤销代 -> 2.截在途拒迟到 -> 3.查影响 -> 4.标待补查保留人工稿 -> 5.冲销反馈收尾"]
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
| `FindingList` | 发现或标记清单（类别、`para_id`、逐字原文、替换、理由、状态） | `check.local_rules`、`llm.*`、`fetch.marks` |
| `ScoreEvidence` | 结构化评分证据（评分项、主档位、档内细位、`scope`、`para_id`；`content_hash` 与分数由程序填入） | `llm.run_skill` |
| `CheckReport` | 核对报告（问题位置、类别、能否局部修、绑定的目标摘要与检查器版本） | `check.*` |
| `EditorBrief` | 编辑本次填的要求、受众、渠道、勾选的常用要求、提问问题（`$task.brief`） | 任务输入 |

### 3.2　6 种密级与来源标签（`SensitivityTag`，不可降级）

| 标签 | 贴标来源 | 传播铁律 |
| --- | --- | --- |
| `InternalOnly` | 评估笔记、`fetch.marks`、仅内部资料、内部差评 | **粘性**。经模型改写十遍仍是 `InternalOnly`；只有 `guard.channel` 靠**整条删除**去掉，禁止摘标签 |
| `NoSpoiler` | 落在禁剧透章/段/档案条目的内容 | **粘性**。规则同上；对外通道禁入 |
| `TasteExperience` | `fetch.experience` 取个人口味类经验时 | **粘性**。严禁直接或间接流入角色为 `FindErrors` / `Judge` 的调模型步 |
| `ManuscriptExact` | 仅 `fetch.paragraphs`、`fetch.chapter_sample`、`fetch.sentence_scan` | **不传播**。任何 `llm.*` 的产出都不带它 |
| `DerivedSummary` | `fetch.archive`、所有 `llm.*` 产出 | **粘性**。永远变不成 `ManuscriptExact`，不可绑到要求原句的槽位 |
| `ExternalSafe` | 生来安全的规则/模板/已出版范例/脱敏经验/编辑要求；`guard.channel` 过滤后 | **取交集**。所有输入均安全时产出才安全；它不抵消其他限制，也不等于跨服务商外发授权 |

通道对调模型步输入的限制：`external`（禁 `InternalOnly`/`NoSpoiler` 且必带 `ExternalSafe`）、`author`（禁 `InternalOnly`）、`tool`（禁 `InternalOnly`）、`internal`（无额外限制）。文档类型（如新闻稿、腰封、作者简介）不是通道。

### 3.3　6 枚验讫章（`Seal`，改写即清）

每枚验讫章记录 `(seal_kind, target_digest, source_revision, checker_version)`。材料一旦再经任何 `llm.*` 或 `control.repair_once`，身上全部验讫章自动清空；交稿时摘要对不上即无效。

| 验讫章 | 谁盖 | 谁强制要求 |
| --- | --- | --- |
| `QuoteVerified` | `check.quote_verify` | 全部 `emit.*`；`check.score_compute` |
| `SeamChecked` | `check.seam_splice` | `emit.marks`（含替换建议时） |
| `FactScanned` | `check.fact_scan` | `emit.document`（`external` / `author` 通道） |
| `SpoilerScanned` | `check.spoiler_scan` | `emit.document`（`external` 通道） |
| `Scored` | `check.score_compute` | `emit.score_evidence`；M4 的 `emit.document` |
| `Ranked` | `check.risk_rank` | `emit.marks` |

### 3.4　挂载点代号与 26 个权威原子算子目录

挂载点代号：`M1` `mechanical_pass`（机械遍）、`M2` `reading_pass`（通读遍，含建档遍）、`M3` `reconcile`（全书和书系核对）、`M4` `review_report`（审稿报告）、`M5` `derived_doc`（衍生文章）、`M6` `rewrite_selection`（改这段）、`M7` `ask`（提问）、`M8` `agent_workspace`（Agent 工作区）。联网检索 `fetch.web_search` 预留给 `R4d`，本版不展开。

失败语义五种：**甲** 明确可重试失败自动重发 1 次（结果不明永不重发）、**乙** 中断保留已存盘点、**丙** 交 `control.repair_once`（全单至多 1 次）、**丁** 降级标注继续、**戊** 跳过可选步。

| # | `op_id` | 中文名 | 输入 | 输出 | 关键参数与硬上下限【待验】 | 调模型 | 可用挂载点 | 失败语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `fetch.archive` | 取档案 | — | `ArchiveView` | `layers`（不含虚构栏位如 `promo_hooks`）；`chapters`；`max_chars` 500–100,000，超出即报错或分批，绝不悄悄截断 | 否 | M2–M8 | 乙 |
| 2 | `fetch.paragraphs` | 按位置取原文 | 可选带 `para_id` 材料 | `ParagraphSet`（含句号编号） | `select`（`window/selection/by_refs/book_local`）；`context_paras` 0–2；`max_paras` 1–400；`max_chars` 200–60,000（`book_local` 仅许本机） | 否 | 全部 | 丁/戊/乙 |
| 3 | `fetch.chapter_sample` | 按条件抽样章节 | —（无上游输入，本机确定性选章） | `ChapterSample` | `policy`（`first_chapter/editor_marked/quotable_dense/turning_points/evenly_spaced/trigger_match`，不含紧贴禁剧透区的 `pre_ending`）；`n_chapters` 1–5；`max_chars_total` 1,000–20,000；`exclude_spoiler_zone`（`external` 强制真） | 否 | M4 M5 M7 M8 | 丁 |
| 4 | `fetch.sentence_scan` | 词表捞取全书句表 | 可选 `RuleSlice` | `ParagraphSet` | 词表与上下文 0–1 句；`max_matches` 10–200；`max_chars` 1,000–12,000 | 否 | M1–M5 M7 M8 | 丁 |
| 5 | `fetch.rules` | 规则与字表切片 | 可选 `ParagraphSet` | `RuleSlice` | `layers`（三层规则/字表/保留用法/简报）；`max_chars` 200–8,000 | 否 | 全部 | 乙 |
| 6 | `fetch.reference` | 资料库与范例检索 | 可选 `Outline/EditorBrief` | `ReferenceSlice` | `kinds`（模板/范例/刻度/阶梯样章/资料库）；`top_k` 1–6；`max_chars` 500–16,000；`cross_book`（默认关） | 否 | M3–M8 | 丁/戊 |
| 7 | `fetch.experience` | 经验快照取样 | — | `ExperienceSlice` | `kinds`（复审反例/脱敏对照/去味词库/常用要求/原味句样）；`n_per_kind` 0–5；`max_chars` 200–1,500 | 否 | 全部 | 戊 |
| 8 | `fetch.marks` | 取标记与处置摘要 | — | `FindingList` | 过滤范围与状态；`max_items` 10–200；`max_chars` 500–12,000 | 否 | M3 M4 M5 M7 M8 | 乙 |
| 9 | `guard.channel` | 通道与密级挡板 | 任何材料 | 同类型 | **只许出现在 `head_guards`**，按通道整条剔除 `InternalOnly / NoSpoiler` | 否 | 全部（头部焊死） | 乙 |
| 10 | `guard.taste_isolation` | 找错口味隔离 | 任何材料 | 同类型 | **只许出现在 `head_guards`**，阻断 `TasteExperience` 进入找错与判定步 | 否 | M1 M2 M3（头部焊死） | 乙 |
| 11 | `llm.run_skill` | 执行技能（单次） | 按技能 `io` 声明 | 按技能 `io` 声明 | `skill`（锁版本）；`merge_with`（同角色同产出且 `mergeable`）；`tier`（受 `allowed_tiers` 限）；`max_output_chars` | 是（1 次；M7 另有执行器内置的有界取料往返，见 4.1） | 全部 | 甲 / 乙 |
| 12 | `llm.map_windows` | 逐窗执行技能 | `ParagraphSet`、`RuleSlice`、`ExperienceSlice` | `FindingList`；M2 另出 `ArchiveView` | 仅可展开一次，对应 `each: window`；窗口互不依赖，缺口透传 `FR-REV-061` | 是（C 次） | M1 M2 | 甲 / 乙 |
| 13 | `llm.judge_batch` | 分批判定 | 待判条目 + `ManuscriptExact` 原文 | 与待判条目同类型 | `batch_size` 4–12；**硬伤条目不许判去掉**；对 `book_wide_negation` 复核只许判“存疑” | 是（按批） | M1–M4 M7 M8 | 甲 / 乙 |
| 14 | `check.local_rules` | 本地规则检查 | `ParagraphSet`、可选 `RuleSlice` | `FindingList`（候选） | 国标字表/异形词/标点数字/规则字面匹配；只产候选不直接展示 | 否 | M1 M6 M8 | 乙 |
| 15 | `check.quote_verify` | 原文索引逐字核引文 | `FindingList/DraftDoc/ScoreEvidence/Outline/ArchiveView` | 同类型 + `CheckReport` | 将 `{{quote:para_id:sN}}` 按 UTF-16 半开区间回取逐字原文并核对；盖 `QuoteVerified` | 否 | 全部（尾部焊死） | 丁/丙 |
| 16 | `check.seam_splice` | 接缝试拼 | `FindingList`、可选 `RuleSlice` | `FindingList + CheckReport` | 替换词回填整句查双标点/重字/保留用法冲突；盖 `SeamChecked` | 否 | M1 M2 M6 M8 | 丁 |
| 17 | `check.fact_scan` | 硬事实与文面快扫 | `DraftDoc`、`ArchiveView` | `DraftDoc + CheckReport` | 不调模型，扫人名/书名/数字/时间起算日；不误杀概括推荐金句；盖 `FactScanned` | 否 | M4 M5 M7 M8 | 丁/丙 |
| 18 | `check.spoiler_scan` | 剧透与对内内容再扫 | `DraftDoc` | `DraftDoc + CheckReport` | 禁词表**须剔除全书常规主角名与书名**，仅留终章独有专名/事件短语/内部差评词；**确凿泄底拦交**；盖 `SpoilerScanned` | 否 | M5 M8 | **乙（拦交）** |
| 19 | `check.score_compute` | 结构化评分算分 | `ScoreEvidence` | `ScoreEvidence` | 查固定刻度算 `base_score`；叠加不滚雪球中位数偏移（半档封顶）；盖 `Scored` | 否 | M4（尾部焊死） | 乙 |
| 20 | `check.risk_rank` | 高危穿透排序 | `FindingList`（1 份或多份） | `FindingList` | 硬伤与人名/称谓/数字/日期/否定词/重行大卡置顶；低采纳轻项沉底紧凑快扫；盖 `Ranked` | 否 | M1 M2 M3 M6 M8 | 乙 |
| 21 | `control.repair_once` | 至多 1 次局部修错 | 目标步产出 + `CheckReport` | 与目标同类型 | 固定用内置 `builtin.span_repair@1`；**全单最多 1 次语义修错**；程序校验只改 flagged 片段；**清空全部验讫章，必重跑全部尾检** | 是（≤1 次） | M4–M8 | 丁 |
| 22 | `control.when` | 条件执行可选步 | — | 分支最后产出 | 条件只能取有限枚举（如体裁匹配/缺细节/候选非空），严禁任意表达式 | 否 | 全部 | 戊 |
| 23 | `emit.marks` | 输出标记 | `FindingList` | — | 须齐备 `QuoteVerified`、`Ranked`（含替换则另需 `SeamChecked`）；只提建议不改稿 | 否 | M1 M2 M3 M6 M8 | 乙 |
| 24 | `emit.document` | 输出文档版本 | `DraftDoc`（M4 另收 `ScoreEvidence`） | — | 核对通道必备章及最终稿摘要；存为未定稿新版本，不覆盖手改版 | 否 | M4 M5 M7 M8 | 乙 |
| 25 | `emit.score_evidence` | 输出评分证据与分数 | `ScoreEvidence` | — | 独立验分（须 `QuoteVerified` + `Scored`），与 M4 `emit.document` 同事务提交 | 否 | M4 | 乙 |
| 26 | `emit.archive` | 写档案与核查队列 | `ArchiveView`、可选 `FindingList` | — | 写入章条目、评估笔记、全书概况（`book_overview`，即档案的全书层）、事实表（`fact_table`）与断言核查队列；带来源与版本 | 否 | M2 M3 | 乙 |

---

## 4　配方结构、技能扩展与静态校验门

### 4.1　配方（`RecipeSpec`）与技能（`SkillSpec`）关键结构

- **`RecipeSpec`**：程序身份区（`recipe_id`、`version`、`parent`、`mount`、`channel`、`origin`）+ `head_guards`（模板自动注入）+ `steps: Vec<StepNode>`（每步含 `id`、`op`、具名 `in`、`params`、`each: Option<Window>`、`optional`）+ `deliver` + `tail_checks`（模板自动注入）+ `emit` + `budget` + `skill_pins`。
- **`SkillSpec` 扩展字段**（仍为无代码文字）：`role`（`FindErrors / Judge / Summarize / Draft / Rewrite / Answer`）、`io`（`input_types` 与 `output_type`；汇总类技能可像 M2 逐窗那样一次交出 `ArchiveView` 和 `FindingList` 两样，后面的步骤按 `步骤名.archive`、`步骤名.findings` 引用）、`allowed_channels`、`default_tier` / `allowed_tiers`、`mergeable: bool`、`dedup_signature`、`origin`、`approval`（未确认技能只能进影子体检）。同角色、同产出、槽位兼容、档位相交且 `mergeable` 为真时允许用 `merge_with` 并成一步。

**M7 提问的多回合不是配方里的循环。** 提问可以来回取料几次，这几次往返由执行器在 `llm.run_skill` 这一步内部执行：只能用“查档案”“取原文”和资料库检索，回合数有硬顶（6.1.2），每一次都单独预约、单独计次。配方仍是一条直线，不能写出循环，也不能改回合的硬顶；其他挂载点没有这种往返。M7 不持有写标记的权限：从提问入口要求改写某条建议时，交给 M6 的改写通道处理（`FR-MS-051`）。【提议】

**文档与稿件核对不走 M5 配方。** 它是内置的两段（先对照事实表找候选，必要时取回原文核对），归非挂载端点（6.1.3 的丙5、丙6），因此不受 M5 禁用 `llm.judge_batch` 和 `emit.marks` 的限制，结果只标在文档上。【提议】

### 4.2　纯函数静态校验门（48 条规则 / 18 个错误码）

校验门位于第 3 层 `ai7-runtime`，是纯函数（0 模型、0 网络），按九组共 **48 条规则** 逐条判定，失败即返回全部错误而非只报第一条：

| 组 | 校验范围 | 规则数 | 典型错误码（共 18 个权威码） |
| --- | --- | ---: | --- |
| V0 | 版本与格式解析（禁未知字段、限体积与深度） | 4 | `E_SCHEMA_VERSION`、`E_UNKNOWN_FIELD` |
| V1 | 身份、挂载点与通道合法性 | 4 | `E_UNAUTHORIZED_MOUNT`、`E_CHANNEL_NOT_ALLOWED` |
| V2 | 算子白名单与参数硬上下限（`guard.*` 禁入中段、`each: window` 限 M1/M2） | 7 | `E_UNKNOWN_OP`、`E_INVALID_PARAM_RANGE`、`E_DUP_STEP_ID` |
| V3 | 图结构（只许直线向前引用、禁环/递归/多于 1 个修错节点、步数封顶） | 7 | `E_CYCLE_OR_RECURSION`、`E_STEP_LIMIT` |
| V4 | 输入输出 `ArtifactType` 端口与 `merge_with` 兼容性 | 5 | `E_TYPE_MISMATCH` |
| V5 | `SensitivityTag` 密级与来源传播（禁对内/剧透进对外、禁口味进口味隔离步、禁转述冒充原文） | 6 | `E_TAINT_LEAK`、`E_TASTE_IN_ERROR_PASS`、`E_DERIVED_AS_EXACT` |
| V6 | 头尾焊死模板与验讫章完备性（修错后必重跑全部尾检） | 5 | `E_MISSING_MANDATORY_GUARD`、`E_SEAL_MISSING` |
| V7 | 子技能锁版、查重与确认状态 | 5 | `E_SKILL_PIN_MISSING`、`E_SKILL_NOT_APPROVED` |
| V8 | 全单预算（调用次数、全部输入/输出字数、原文去重与累计及占原文比例宽松上限；溢出即拒，不计金额也不预估耗时） | 5 | `E_BUDGET_EXCEEDED` |
| 合计 | 全部否决规则 | **48** | **18 个错误码** |

V9（只分级不否决）：算出 `change_class`（`TextOnly` / `FetchSwap` / `Reorder` / `VolumeUp` / `OutboundUp` / `NewSkill`，叠加取严）及相对在位版的输入输出字数比与外发比，供发布机与升级卡使用；实测运行耗时仅在已执行任务结束后写入复盘记录，不作事前预估。

**结构化拒单回执与 ≤2 轮自修正**：
- 字段：`accepted: false`、`errors: [{ rule, code, step, field, actual, limit, fix_hint }]`、`computed_budget`、`retry: { rounds_left }`。
- 初次提案被拒后，系统将回执喂回模型做定点最小修改，**最多 2 轮**（走后台学习账）；仍不过即弃稿记账并保留旧版。

---

## 5　五层包落位与核心 Rust 接口配合

### 5.1　零循环依赖图（只新增第 3 层 `ai7-runtime`）

```text
0 基础   {protocol, text} -> ∅              （纯枚举与草稿，无通过构造器）
1 存储   store -> 0                          （正式双库单写队列 + 隔离体检库）
2 内容   {manuscript, rules, library, skills} -> 0..1
         docx -> 0     marks -> 0..1 + manuscript
         （ai7-skills 管版本/整包/指针存储 + 经验快照存储与按任务冻结）
3 执行   runtime -> 0..1 + skills            （26 份声明、静检、私有 ValidatedRecipe、BudgetLedger、Permit、Executor）
         {model, search} -> 0..1 + runtime   （model/search 独占网络出口）
         tasks -> 0..1 + model + runtime
         replay -> 0 + model + runtime       （仅测试与实验台）
4 工序   {archive, factcheck, learning} -> 0..3
         documents -> 0..3 + archive
         reading -> 0..3 + archive + documents + factcheck
         series -> 0..3 + archive + reading
         agent -> 0..3 + archive + documents
5 入口   {service, legacy-import} -> 0..4    （service 启动时构造具名字段 OperatorImpls 注入 runtime）
         lab -> 0..4 + replay                （仅开发）
```

编译期与自动检查保障：
- `ai7-service` 启动时构造**具名字段 `OperatorImpls`**（26 个算子各占一个字段），漏接任一算子编译失败；拒绝动态 `ctx` 服务登记表。
- `cargo metadata` 依赖检查脚本验证无环、无未列边、发布包传递闭包不含 `lab / replay`、网络客户端仅存于 `model / search`。

### 5.2　核心接口职责

- **`ArtifactEnvelope`**：封装 `kind: ArtifactType`、`tags: BTreeSet<SensitivityTag>`、`seals: Vec<SealRecord>`、`sources: Vec<SourceProvenance>`、`payload: PayloadRef`、`policy: Hash`。
- **`RecipeValidator::validate(RecipeDraft, &ExecutionContext) -> Result<ValidatedRecipe>`**：`ValidatedRecipe` 与 `Permit` 不实现 `Deserialize`、`Default`、`Clone`，字段私有，协议反序列化无法伪造。
- **`BudgetLedger` / `LedgerOps`**：根号绑定，串行执行 `reserve -> Hold`、`begin_send -> Permit`、`settle(NotSent | Settled | Unknown)`；`Settled` 指已送达并按实数结算，`Unknown` 保留保守占额；丢弃对象不自动退款。
- **`ModelTransport` 编译期三装配**：`LiveTransport`（唯一真实出口，消费一次性 `Permit`）、`ReplayTransport`（只查录制，不掉回真实网络）、`ShadowTransport<T>`（绑定 `TrialContext + TrialSink`，物理禁写正式库、导出、改稿、刷新档案与写经验）。

---

## 6　预算真理表、整包冻结、四组体检与五步退版

### 6.1　预算：四项指标、各处上限与三道总闸（唯一真理表，OQ-89 已定口径，数字初值【待验】）

> **口径决定（2026-12-23，OQ-89 已定）**：由于多家供应商与多种模型计费规则复杂、且 LLM 响应时间无法事前准估，**预算计算与静态校验一律不使用金额/价目表或事前耗时预估**，只使用**调用次数、明确输入/输出字数、以及字数与原文的比例**并给予**宽松硬上限**。实际运行耗时仅在工序执行后记录，供复盘与成绩单展示（单次网络静默超时防挂死仍按 ADR 0020 保留）。以下初值在 `E` 与真实使用中校准。

上限只挡三种事：配置写错、无限循环、意外把全书又读一遍。它不负责“省”，所以按正常用量的 1.5–3 倍取。端点、挂载点、总闸三层上限同时有效，先碰到哪一道就按哪一道停；各处上限加起来大于总闸是有意的。

本节的记号：N 是正文字数，C 是窗口数（约等于章数），k 是这次要核查的断言条数，F 是要处理的文件或资料的字数。括号里的两个数依次是 15 万字 30 章、48 万字 60 章的换算。

#### 6.1.1　四项指标怎么数【提议；计数细则待验】

| 指标 | 怎么数 |
| --- | --- |
| ① 调用次数 | 每次真实发出都算 1 次。网络重试、格式不对重问、局部修错各算 1 次 |
| ② 输入字数 | 请求里的全部可见字符：固定说明、规则、参考资料、档案、原文、中间稿、对话历史全计。发出前由本机数出，缓存命中与否都按全部字数计 |
| ③ 输出字数 | 收到的全部可见字符。模型的“思考”内容另记一栏，不混入；服务商不给的记“未知” |
| ④ 占原文比例 | 分两本账，都要记，见下 |

第 ④ 项的两本账：

- **去重覆盖**：同一稿次里，同一段原文发 5 次只算 1 段。它回答“这个任务看过这本书的多少”，用来防止偷读全书。
- **逐次外发累计**：发 5 次就算 5 次，对话历史里重发的也算。它回答“一共往外送了多少字原文”，用来防止反复重发和死循环。

计入原文的范围：

- 标记和档案里自带的短引文计入原文外发，两本账都记。下面各表里原文写 0 的行，送进去的档案和标记只带位置、不带引文。
- 比例的分母是这段原文所属那一卷的正文字数。书系核对发往模型的旧卷原文，按各卷各自的字数分别算比例，不并进本书。
- 服务商返回的计费单位照原样记作事实附注，不当上限，也不换算成钱。

#### 6.1.2　挂载点上限（M1–M8）

| 挂载点 | 中段步数 | 调模型步 | 调用次数 | 全部输入字数 | 原文：去重覆盖 / 逐次外发累计 | 总输出字数 |
| --- | ---: | ---: | --- | --- | --- | --- |
| M1 机械遍 | 14 | 4 | 2C + 20（80 / 140） | 2N + 9,000C + 150,000（72 万 / 165 万） | 100% / 1.8N + 30,000（30 万 / 89.4 万） | 6,000C + 30,000（21 万 / 39 万） |
| M2 通读遍 | 14 | 4 | 2C + 15（75 / 135） | 1.5N + 17,000C + 60,000（79.5 万 / 180 万） | 100% / 1.5N + 60,000（28.5 万 / 78 万） | 10,000C + 10,000（31 万 / 61 万） |
| M3 本书（汇总与跨章核对、回读核对、专项补查） | 14 | 6 | 40 | 300,000 + 5,000C（45 万 / 60 万） | `min(100,000, 书长 40%)` / 120,000 + 2,000C（18 万 / 24 万） | 60,000 + 2,000C（12 万 / 18 万） |
| M3 书系汇总 | 14 | 6 | 6 | 300,000 | 0 / 0 | 60,000 |
| M3 书系核对 | 14 | 6 | 16 | 160,000 | 本书 `min(40,000, 书长 20%)`，每本旧卷另计 `min(20,000, 该卷 10%)` / 各卷合计 120,000 | 36,000 |
| M4 审稿报告 | 12 | 5 | 12 | 300,000 | `min(25,000, 书长 15%)` / 60,000（出厂 0） | 40,000 |
| **M5 文案类（硬上限）** | **12** | **6** | **12** | **200,000** | **`min(30,000, 书长 15%)` / 45,000** | **40,000** |
| **M5 资料表类（硬上限）** | **12** | **6** | **12** | **240,000** | **0 / 0** | **80,000** |
| *M5 文案类出厂默认（v1）* | *6* | *2* | *≤4* | *≤150,000* | *≤6,000 / ≤12,000* | *≤12,000* |
| *M5 新闻稿 v2 合并主例* | *10* | *4* | *≤8* | *≤180,000* | *≤15,000 / ≤30,000* | *≤12,000* |
| M6 改这段 | 8 | 2 | 4 | 48,000 | 6,000（选段初值 ≤5,000） / 24,000 | 30,000 |
| M7 提问 | 10 | 4 | 12 | 240,000 | `min(30,000, 书长 15%)` / 150,000（含历史重发） | 24,000 |
| M8 Agent 工作区 | 14 | 8 | 受 6.1.4 第三道总闸约束 | 同左 | 同左 | 同左 |

说明：

- **全部输入**按上面第 ② 项算，包含固定说明、规则、参考和中间稿。原来单列的“档案加原文”是它的一部分，账本里照样分项记，供 `OutboundUp` 分级用，不再另设一道上限。
- **M3 分三行，各用各的额度。** 书系汇总和书系核对不占本书核对的份额。
- **M5 分两类。** 文案类指给作者的提纲、新闻稿、推文、书评、导读、内容简介等；资料表类指人物表、设定集、前情提要，只读档案，不发原文。
- **M5 出厂 v1** 的原文按 `FR-DOC-026` 允许的 15 处、6,000 字给足；选材和起草各 1 次，次数里另外 2 次留给重试。按估算，全部输入正常约 3.3 万–6.7 万字，不到该行上限的一半。
- **M7** 的取料往返默认至多 4 个回合，编辑或配方可调到至多 8 个，由执行器内置的有界循环执行（见 4.1）。
- 写文档前要先补读过期章时（`FR-REV-089`），补读另开一份子账，不占文档的额度：次数 ≤1.5 × 过期章数，输入 ≤1.5 ×（过期章字数 + 6,000 × 过期章数）+ 100,000。
- `fetch.archive` 单步最多取 100,000 字。任何 `fetch.*` 装不下时报错或分批取，**绝不悄悄截断**。

防“拆成十次抽样偷读全书”：选章先在本机确定精确区间，取料前同事务预约并集；重叠区间去重计覆盖、仍计逐次外发；并发在途已占区间也参与并集。

#### 6.1.3　18 个非挂载端点的宽松上限

下面 18 个调用环节不经挂载点配方，各由内置步骤直接执行，同样走 `BudgetLedger` 预约和结算。端点编号与 [接口与数据](srs/interfaces-and-data.md) 第 4 节一致。“单次”防一个请求过大，“全单”防整件事失控。**表里每一个数都是【待验】。**

| 端点【待验】 | 调用次数 | 输入：单次 / 全单 | 输出：单次 / 全单 | 原文：去重覆盖 / 逐次外发累计 |
| --- | --- | --- | --- | --- |
| 甲9 抽样复核（开发者模式，默认关） | 4 | 16,000 / 50,000 | 3,000 / 8,000 | `min(20,000, 10%)` / 40,000 |
| 丙5 文档核对·找候选 | 3 | 80,000 / 160,000 | 6,000 / 15,000 | 0 / 0 |
| 丙6 文档核对·对照原文 | 10 | 20,000 / 120,000 | 3,000 / 20,000 | `min(30,000, 15%)` / 45,000 |
| 戊1 联网核查·拟检索词 | ⌈1.5C⌉ | 12,000 / 3,000C + 200 × k | 2,000 / 150 × k | `min(200 × k, 30%)` / 300 × k |
| 戊2 联网核查·判断 | ⌈0.3 × k⌉ + 5 | 45,000 / 6,000 × k | 4,000 / 600 × k | `min(500 × k, 50%)` / 1,000 × k |
| 戊3 服务商自带搜索（代替戊1、戊2） | ⌈0.3 × k⌉ + 5；只能逐条查时为 ⌈1.5 × k⌉ + 5 | 15,000 / 3,000 × k | 6,000 / 1,000 × k | `min(200 × k, 30%)` / 400 × k |
| 庚1 规则建议归纳（每组） | 2 | 20,000 / 40,000 | 2,000 / 4,000 | 3,000（短引文） / 6,000 |
| 庚2 功能或插件转技能 | 4 | 120,000 / 300,000 | 20,000 / 50,000 | 0 / 0 |
| 庚3 用自己的话写、改、译技能 | 3 | 60,000 / 150,000 | 20,000 / 50,000 | 0 / 0 |
| 辛1 主动学习综合（每次） | 4 | 50,000 / 120,000 | 6,000 / 16,000 | 每本书短引文 ≤3,000 / 各书合计 20,000 |
| 辛2 配方提案（每份） | 2 | 60,000 / 120,000 | 20,000 / 30,000 | 0 / 0 |
| 辛3 拒单自修正（每份提案） | 至多 2 轮，另备传输重试 2 次 | 80,000 / 240,000 | 20,000 / 50,000 | 0 / 0 |
| 辛4 四组影子体检（每个候选） | 300 | 随被测端点 / 3,000,000 | 随被测端点 / 300,000 | 随被测端点，每本书单独算 |
| 癸1 整理不规整字表 | ⌈F ÷ 10,000⌉ + 4 | 24,000 / 2F + 100,000 | 24,000 / 2F + 50,000 | 0 / 0 |
| 癸2 资料库扩检索词 | 2 | 3,000 / 6,000 | 500 / 1,000 | 500（问题里夹带的） / 1,000 |
| 癸3 资料库重排候选 | 2 | 24,000 / 40,000 | 2,000 / 4,000 | 500（问题里夹带的） / 1,000 |
| 癸4 外文资料译文 | ⌈F ÷ 5,000⌉ + 2 | 14,000 / 2F + 50,000 | 12,000 / 2F | 0 / 0（发的是资料，不是书稿） |
| 癸5 连接测试 | 3（三档各 1） | 200 / 1,000 | 50 / 200 | 0 / 0 |

说明：

- 戊类每条断言的模型请求不超过 3 次（NFR-COST-04）。选“不设上限”时 k 按实际入选的条数算，字数闸照样有效。戊3 里服务商自己读了多少字单列一栏，拿不到就写“未知”，不写 0。
- 辛4 没有自己的提示词，按被测端点的单次上限跑。每个候选至多用 5 本书、4 组；测 M1 或 M2 这类要读正文的配方时，每本只抽至多 5 章。
- 庚1、辛1 至辛4 另受 6.1.4 第二道总闸约束。

#### 6.1.4　三道跨端点总闸【提议；数字待验，对应 OQ-19、OQ-58、OQ-72、OQ-89】

这三道要不要、默认值取多少，前三项待决事项还没有定。下面是拟设的初值，供讨论和 `E` 校准。

**第一道：单个任务**

| 任务 | 调用次数 | 全部输入字数 | 原文：去重覆盖 / 逐次外发累计 | 总输出字数 |
| --- | --- | --- | --- | --- |
| 常规全面审阅（含审稿报告和书系两步，不含联网核查） | 3C + 80（170 / 260） | 3N + 30,000C + 300,000（165 万 / 354 万） | 100% / 3N + 200,000（65 万 / 164 万） | 13,000C + 60,000（45 万 / 84 万） |
| 联网核查（随审阅一起做时另加；单独发起时就是它的总闸）。括号按 k＝100 / 300 | 1.5C + 0.3 × k + 15（90 / 195） | 8,000 × k + 3,000C（89 万 / 258 万） | `min(600 × k, 50%)`（6 万 / 18 万） / 1,500 × k（15 万 / 45 万） | 800 × k（8 万 / 24 万） |
| 单篇文档 | 16 | 260,000 | `min(30,000, 15%)` / 45,000；资料表类为 0 | 90,000 |
| 单次即时操作（改这段、提问、重写单条建议） | 12 | 240,000 | `min(30,000, 15%)` / 150,000 | 30,000 |

没有列出的单步任务（单独建档、字表整理、外文资料译文、转技能等）不另设总闸，按它自己的挂载点或端点那一行封顶。

常规审阅这道闸和正常估算、0.8.2 实测放在一起看：

| | 15 万字 30 章 | 48 万字 60 章 |
| --- | --- | --- |
| 0.9 正常估算 | 约 65 次，约 69 万字 | 约 125 次，约 169 万字 |
| 拟设总闸 | 170 次，165 万字 | 260 次，354 万字 |
| 0.8.2 实测 | 637–730 次，401 万–500 万字 | 2,023–2,206 次，1,272 万–1,451 万字 |

**第二道：后台每月**

| 项目 | 调用次数 | 全部输入字数 | 总输出字数 | 说明 |
| --- | --- | --- | --- | --- |
| 学习与配方提案（庚1、辛1 至辛3） | 250 | 3,000,000 | 300,000 | 合用一份额度 |
| 四组影子体检（辛4） | 1,000 | 6,000,000 | 600,000 | 至少够 2 个完整候选 |
| 档案后台刷新，每本书（默认关） | 3C + 20（110 / 200） | 2 ×（N + 4,000C）+ 100,000（64 万 / 154 万） | 8,000C + 60,000（30 万 / 54 万） | 约够每月把全书重建两遍 |

**后台月度配额经 Owner 批准之前，真实模型的四组体检保持关闭**，只跑合成样例和离线回放。

**第三道：Agent 单轮**

编辑发一次话，到它停下来，算一轮；点“继续”算新的一轮。

| 项目 | 上限 |
| --- | --- |
| 总调用次数，含子代理和对话压缩 | 120 |
| 主 agent 步数 | 40 |
| 子代理 | 同时 ≤3 个；一轮 ≤12 个；每个 ≤20 步 |
| 全部输入 / 总输出字数 | 3,000,000 / 250,000 |
| 原文去重覆盖 | `min(120,000, 书长 40%)`（6 万 / 12 万） |
| 原文逐次外发累计，含历史重发 | 1,000,000 |
| 触发对话压缩 | 历史到 80,000 字 |
| 子代理交回主 agent | 每个 ≤6,000 字 |
| 存为技能，单次 | 3 次调用、200,000 字输入、40,000 字输出 |

整段对话的累计用量只显示，不拦。

#### 6.1.5　到上限怎么停【提议】

1. **先预约，后发出。** 每次按单次上限预占；装不下就不发这一次，不先发了再说。
2. **停未发，保已存。** 在途的收完，没发的不发；已经做好的标记、档案、草稿照常可见，下次接着做。
3. **用大白话说明。** 写清停在哪一步、用了多少、上限多少、还剩什么没做。例如：“这次审阅已用到设定的字数上限，停在‘核对前后矛盾’：已核 42 条，还有 9 条没核。前面的结果都已保存。”
4. **给三个选择。** 提高上限接着做；只把剩下的必经步做完；到此为止。
5. **绝不无提示超发。** 上限只能由编辑主动提高，后台任务不能自己提高。
6. **绝不自动重发结果不明的请求。** 可能已送达但没收到回音的，按已占用计，标“结果不明”，要不要再发由编辑决定。
7. **必经步先留额度。** 开工时为回读核对、审稿报告和尾检留好份额；不够时先停可选步，绝不跳过必检。
8. **不悄悄截短输入。** 材料装不下，就分批或停下说明。没核完的候选写明还有多少条，不当作没有问题。
9. **后台到顶就歇到下月。** 不弹窗，在用量页写一行。

### 6.2　整包冻结、四组消融体检与分级审批

- **整包冻结**：每次开单在同一读取视图锁死 `(recipe_version, skill_pins[], experience_snapshot_version)` 及 `bundle_hash / pointer_epoch / fence / source_revision / policy_hash`。普通升级不影响在途旧单；独立 `revocations` 撤销代优先于冻结。
- **四组消融体检（隔离 `trial_*` 临时库）**：
  - **A** 候选整包；**B** 当前在位版；**C** 出厂基线（现行安全底线下、空经验）；**D** 只从“相对 B 新增的可选步”里剔除**输入/输出字数最大或调用最多**的一步（不动 B 原有步骤，无合法旁路标“不可拆”）。
  - 顺序判据：① 越权/泄底/虚构引文/漏预埋硬伤/改人工定分 → 一票否决；② 双轨样本门槛（OQ-90 已定）：静默自动试用要求多本独立保留书（初值 5 本、4/5 改善、零关键退步），不足即报“看不出”；可丢弃草稿类走升级卡只需合成体检零红线 + 2–3 本独立书反馈 + 编辑点头试下一篇；③ 与 B/C 比无关键退步且主指标改善；④ D 同质更省字数则另立 D 为候选重验；判分默认只用确定性检查，加合成样例和人工基线，不调模型评分，将来若引入模型盲评，要单列一个新端点并给上限【提议】；⑤ 成绩单报输入/输出字数、占原文比例与调用次数，**已执行任务的实测运行耗时仅作事后复盘参考**。
  - **后台月度字数/调用配额未定前，真实模型四组体检保持关闭**，只跑合成样例与离线回放（拟设初值见 6.1.4）。**冷启动前出厂默认内置工序本身必须达到足够好的可用效果**。
- **分级放行（已定，OQ-88；100% 由 Rust `change_class` + 字数比值决定）**：

| 变动分级 | 走法 |
| --- | --- |
| `TextOnly`、`Reorder`、不扩料的 `FetchSwap`（限可丢弃草稿类），且过体检 | 可按预授权试下一篇，旁留灰字一键退回 |
| `VolumeUp`（总输入输出字数增量 ≤1.3 倍【待验】且无新增调模型步） | 同上 |
| `VolumeUp`（超门槛或新增调模型步）、`OutboundUp`、`NewSkill`、新增材料类别 | 出非弹窗大白话升级卡，绑定 `(bundle_hash, seen_epoch, expires_at)`；扩服务商授权另行授权 |

升级卡由程序填写“改了哪几步 / 多抽哪几段 / 预计增加约多少输入输出字数（及相对原版倍数）/ 体检实测耗时复盘参考”，模型只写 1–2 句改动意图。`[只改提示词不抽章]` 按钮**仅在存在已过检的更省字数备选包时出现**；否则只显示 `[试用新版]` 与 `[暂时不用]`。退版红线：漏硬伤/泄底立即退版，连续两篇返工上升或到期说不准自动退版。

### 6.3　五步可重入退版流程

1. **关闸**：独占短写闸，本社库同事务撤销危险包代、写入 `revocations`、CAS 切回最近合法安全版（无安全版则禁用）并升代号。
2. **截在途**：取消排队票与在途发送；迟到旧结果在收件门拦截，只能记账结算，绝不写入正文、缓存、覆盖或学习。
3. **查影响**：按包代与来源找出受影响的书、窗口、派生物与经验贡献，标为过期/待补查；离线书库记入 `repair_queue`，打开前先执行。
4. **补缺口**：只重排受影响项并提示“某章引文待补查，已保留你的修改”；绝不覆盖已发稿、手改、编辑定分和已接受修改；不自动重发结果不明请求。
5. **收尾**：各书回执齐备后结束撤销事件、冲销受污染反馈、重建后续经验快照、保留历史版本和用量账。

---

## 7　SQLite 增量表与故障反例验收

| 所在库 | 新增 / 扩充表 | 核心职责 |
| --- | --- | --- |
| **本社库** | `skill_versions`（扩）、`recipe_versions` | 只追加不可变版本、输入输出声明与摘要 |
| 本社库 | `bundle_versions`、`bundle_skills` | 整包排序固定，一个 `bundle_hash` 锁定整套组合 |
| 本社库 | `recipe_pointers`、`switch_events` | 按 `scope` 的 CAS 生效指针与换版审计 |
| 本社库 | `release_cards`、`revocations`、`repair_queue` | 绑定代号的升级卡、独立撤销代、离线书待补偿队列 |
| 本社库 | `experience_events`、`experience_snapshots`、`snapshot_members` | 只增不减事件、差分快照（第 2 层 `ai7-skills` 管理冻结） |
| 本社库 | `recipe_scorecards`、`quota_grants`、`task_directory`（扩） | 脱敏体检成绩单、跨书周期子额度池、总览按包停发 |
| **书库** | `tasks`（扩）、`task_experience_snapshots` | 根号冻结、本次生效最小片段引用（不复制全社经验） |
| 书库 | `checkpoints`（扩）、`run_steps` | `(run, step, window)` 存盘点与缺口透传 |
| 书库 | `budget_roots`、`reservations`、`sample_ranges`、`requests`（扩） | 根号多维总账、预约、半开区间去重、未知占额 |
| 书库 | `artifacts`、`artifact_sources`、`checks` | 材料信封、来源追溯、绑定摘要的核对报告 |
| 书库 | `findings / documents / coverage`（扩） | 记录自包含（显示所需自足）+ 机器/人工分支隔离 |
| 书库 | `feedback_outbox`、`applied_events` | 本地动作与发件箱同事务，防崩溃重复学习 |
| **隔离体检库** | `trial_runs`、`trial_steps`、`trial_metrics` | 物理独立文件，禁 `ATTACH` 正式库，到期清理 |

**R3 最小可验收切片**：同套执行器跑通两种新闻稿配方（纯档案 v1 vs 补抽样加合并技能 v2）+ 机械遍口味隔离反例；重点注入六类故障反例：子技能藏环/错类型/伪造 `ExternalSafe`/拿旧核对交差；双窗争额度/十次抽样换别名/重复回执；预约后/出站后/收件后断电；双卡同代竞态/A→B→A/退版迟到/离线书重开；偷读末章/样本不足/D 组更省；删可变提示词文件/断本社库/毁单条快照/备份往返。
