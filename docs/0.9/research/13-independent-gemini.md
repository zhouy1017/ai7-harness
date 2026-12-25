# AI7 0.9 算法选型独立调研报告

> 调研日期：2026-12-25 · 独立视角，仅基于项目设计文档与公开一手论文、官方文档、源码仓库。
>
> **阅读约定**：文中严格区分三类陈述——**来源事实**（直接附一手链接，注明数据集、模型与语言）、**【推断】**（由一手来源与本软件硬约束推导出的工程判断）、**【待测】**（缺乏中文长篇书稿实测数据，须在里程碑 `E` 或对应任务卡里实测验证）。涉及建议调整现有设计的条款一律标明**“建议改”**并附 ADR 或任务卡编号。

---

## 1　结论（一页速览）

AI7 0.9 现有架构底子非常扎实：读写分离单文件 SQLite、服务单方管 UTF-16 坐标、引文程序逐字回核、`RepeatGuard` 防重与 `UsageJournal` 黄金隔离、26 算子轻重门分治、双轨模型出口与定时继续、不带本地向量模型——这些核心骨架经一手文献检验，**大方向全部站得住脚，不需要推倒重来**。

但现有设计在**“全书分析怎么拆块与归并”“怎么从底账里把跨章矛盾筛出来”“怎么跨多家通道稳拿结构化输出”“怎么给中文资料库建检索”“怎么把改稿增量做得更细”**五个关键算法环节留了明显缺口或偏乐观假设（尤其是 `ADR 0010` 倾向“尽量整本塞进物理窗口直读”）。

### 最值得改的十件事（按 收益 ÷ 代价 排序）

| 排位 | 建议改什么（涉及编号） | 换来什么 | 代价 | 证据强弱 |
| --- | --- | --- | --- | --- |
| 1 | **【建议改】全书深读别迷信“塞满物理窗口”，改用“宏切块 Map + 本地确定性 Shuffle + 树形 Reduce + 双头核对”**（`ADR 0010`、`T-416`） | 避开长文本“中间盲区”与超长输出截断，跨章矛盾召回更稳，长书失败续做与改稿增量粒度从“整卷/整本”缩到“单块” | 工程中等：新增块级结构化抽取模式、树形合并与确定性预筛模块 | **强**（Lost in the Middle TACL 2024；RULER COLM 2024；NoLiMa 2025；LLMxMapReduce ACL 2025；ToM EMNLP 2025；ConStory-Bench 2026） |
| 2 | **【建议改】跨章/书系矛盾先由 Rust 程序按结构化事实表自动筛出高危候选，再交高档模型双头核对**（`ADR 0010`、`ADR 0018`、`T-412`、`T-416`） | 把年龄倒挂、时间算术冲突、死后复现、称谓突变、未收伏笔交给零花费 Rust 程序做 100% 确定性扫漏，大幅降低长书漏报与汇总步上下文膨胀 | 代价低：在 SQLite 里把事实表拆成“实体表 + 状态时间线表 + 关系边表 + 未决线索表”，写约几百行确定性对比规则 | **中高**（SLIDERS NeurIPS 2026 证明“结构化表对账”优于直接丢给大模型；【推断】纯规则无生成代码，守住 `ADR 0015`） |
| 3 | **【建议改】中文资料库与书内检索用 SQLite FTS5“结巴预分词 + Trigram”双索引加 RRF 融合，不裸用默认分词也不引入 DuckDB/向量库**（`FR-REF-030`、`T-521`） | 解决 SQLite FTS5 `unicode61` 切不开中文、`trigram` 搜不了二字中文词（如“曹操”“北京”）的硬伤，零新引擎依赖、事务同库备份 | 代价极低：`ai7-text` 已有 `jieba-rs`，只加约 100 行预分词写入与 RRF（$k=60$）合并逻辑 | **强**（SQLite FTS5 官方文档明示 `trigram` 不匹配 <3 字符；Cormack SIGIR 2009 RRF；Anthropic 2024 证明 BM25 显著降失误） |
| 4 | **【建议改】结构化输出分层降级 + “先说理由再填结论”字段序**（`ADR 0010`、`ADR 0020`、`T-300`） | 兼容 OpenAI/Anthropic/Gemini/`claude`/`codex` 的严格 JSON Schema 与 DeepSeek/`agy`/兼容网关的 `json_object`；同时避免强约束 JSON 导致推理变笨 | 代价极低：调整协议字段顺序（`rationale` 在前、枚举/坐标在后），写三档解析退路 | **强**（Tam 等 `arXiv:2408.02442` 实测强约束 JSON 降低推理表现；各家官方 API/CLI 文档） |
| 5 | **【建议改】严格按“缓存前缀稳定度”重排提示词拼装顺序**（`ADR 0010`、`ADR 0020`、`FR-REV-023`） | 同一波并行分块请求的公共前缀 100% 一致，直接吃到各家 90%–95% 的前缀缓存折扣，且不破坏官方客户端通道 | 代价极低：把动态变化的“本章底账/规则切片”严格挪到缓存断点之后，静态规则按 ID 稳定排序 | **强**（Anthropic/OpenAI/DeepSeek/Gemini/火山方舟官方文档均标明前缀逐 token 匹配且读缓存 0.02×–0.1× 折价） |
| 6 | **【建议改】把无锚点的 0–100 自由打分改为“分项清单算分 + 4 档带锚点口头把握度”**（`ADR 0021`、`T-416`、`T-541`） | 解决 `ADR 0021` 担心的“不同章、不同模型打出的必要度 0–100 分不可比”，且完全不依赖 `logprobs`（兼容官方 CLI 与 Anthropic） | 代价极低：把必要度拆成 4 个有明确分值档的子项由程序求和；发现把握度改用 4 档带示例锚点枚举 | **强**（Tian EMNLP 2023、Xiong ICLR 2024 证实黑盒模型口头概率普遍过自信；LLMxMapReduce ACL 2025 用上下文校准缓解冲突） |
| 7 | **【建议改】改稿增量刷新升级为“实体/章节依赖图脏节点传播（轻 IVM）”**（`ADR 0012`、`T-412`、`T-540`） | 第 7 章改了一个人物年龄，能精准找出引用该人物的 3 个跨章事实节点与 1 处报告依据，只重核这几处，既防漏牵连又省重算 | 代价中等：在 SQLite 加一张 `dependency_edges(src_para_or_entity, dst_artifact_id)` 表，改稿时做 BFS 标脏 | **中**（数据库 IVM 与 Salsa 红绿增量算法成熟，但在长篇中文改稿上的误标/漏标率【待测】） |
| 8 | **【建议改】本地规则检查改用“多字易混词表 + 嵌套成对标点状态机 + `aho-corasick` 最长左匹配”**（`ADR 0016`、`T-411`） | 彻底堵死“单字逢‘著’必报”的误报源，把候选噪声从每万字 50+ 条压到个位数，且不丢真实错别字与跨段引号漏配 | 代价低：`aho-corasick` 已在白名单，补一个栈式嵌套标点检查器与二字/四字易混词表即可 | **强**（`ADR 0016` 实测 0.8.2 五本样书 3,556 条候选里 3,120 条是“著→着”单字规则误报） |
| 9 | **【建议改】实体归并加“多键 Blocking + 字符 2-gram 近似 + 仅灰区交模型”并记双时态（卷/章有效时间 + 录入时间）**（`ADR 0011`、`ADR 0018`、`T-412`、`T-532`） | 长书和书系里人物跨卷改名、称谓变化、年龄增长不再误报矛盾，也不用把所有人物两两丢给模型比对 | 代价中等：事实表加 `valid_from_span / valid_to_span / ingested_at` 字段，Rust 写确定性 Blocking | **中高**（Zep/Graphiti `arXiv:2501.13956` 验证双时态图显著提升跨时点一致性；Fellegi-Sunter/Blocking 为 ER 经典方案） |
| 10 | **【建议改】里程碑 `E` 和 `Q` 补齐“中段位置回归（Lost in the Middle）+ 多跳聚合（RULER 风格）+ 实体纯度（$B^3$）”离线评测**（`ADR 0022`、`T-302`、`T-802`） | 避免只靠公版古今小说和普通埋错产生盲区，提前把“整本直读 vs 分块 Map-Reduce”在 10 万–50 万字中段漏检量量化出来 | 代价低：复用 `ai7-lab` 实验台，只增加 3 组合成长文回归探针与离线算分脚本 | **强**（RULER、NoLiMa、ALCE、ConStory-Bench 均为同行评审标准评测思路） |

### 现有设计已经够好、不用换的

1. **不带本地向量模型与本地 NER（`ADR 0012 第 14 条`）**：**维持原判，不推翻**。原因：普通办公本无独显、包体与内存受限；更关键的是，向量相似度抓不住“爱→恨”“十七→十九”“删一个‘不’字”这类字面微小但语义翻转的改稿；`bge-m3` 量化后仍约 570 MB 且 CPU 推理慢。只有在 `E-5`/`OQ-95` 实测证明字符配对在整段改写上失败率过高，或用户资料库规模膨胀到 BM25 明显召回不足时，才考虑在后续版本以**可选下载扩展**引入轻量 `bge-small-zh-v1.5`（MIT，~25–30 MB INT8 ONNX，经 `ort` 运行）。
2. **SQLite 单写队列 + WAL 读写分离 + 每书一库（`ADR 0006`）**：完全契合单进程桌面端；**不要换 DuckDB 或图/向量数据库服务**。
3. **服务单方管 UTF-16 坐标 + `{{quote:para_id:sN}}` 句号占位 + 程序逐字回核原文（`ADR 0008`、`ADR 0032`）**：这是防止大模型编造引文的最硬工程解，比任何模型自检都可靠。
4. **`RepeatGuard`（Fail-Closed）与 `UsageJournal`（Fail-Open）物理隔离 + `Attempt`/`Subscription` 解耦（`ADR 0009`、`ADR 0033`）**：内容寻址幂等、崩溃补投、结果不明永不盲重发，已达分布式系统工业级水准。
5. **评语与算分分离、程序按固定刻度算分（`ADR 0017`、`FR-DOC-051`）**：彻底治住大模型“随口给分、前后漂移”顽疾。
6. **26 算子轻重门分治 + v0.9 首发只落四项学习硬功夫、后置自动四组消融（`ADR 0032`、`ADR 0019`）**：非常清醒克制（设计文档已正确算出“5 本 4 胜”纯运气率 18.75%）。
7. **原始发现直落 `findings` 表、不回塞总管主对话、触顶轻量换场（`ADR 0031`、`ADR 0033`）**：直接对齐 Anthropic 上下文工程最佳实践（渐进式披露 + 状态外置 + 压缩换场）。

---

## 2　全书分析怎么做

### 2.1　三种范式各适合什么任务，及对现有设计（`ADR 0010`）的检验

先看一手论文给出的硬事实：
- **Lost in the Middle**（Liu 等，TACL 2024，[`arXiv:2307.03172`](https://arxiv.org/abs/2307.03172)）：在英文多文档问答（NaturalQuestions-Open，20–30 文档）与键值检索上，GPT-3.5-Turbo-16K、Claude-1.3-100K 等模型呈显著 U 型曲线——信息在开头和结尾召回高，埋在中段准确率掉幅超过 15–20 个百分点。
- **RULER**（Hsieh 等，COLM 2024，[`arXiv:2404.06654`](https://arxiv.org/abs/2404.06654)）：测试 17 个宣称 32K–128K+ 窗口的模型，在英文合成的多跳追踪（Multi-hop Tracing）与聚合（Aggregation）任务上，绝大多数模型的**有效上下文长度**远低于标称物理窗口。
- **NoLiMa**（Modarressi 等，2025，[`arXiv:2502.05167`](https://arxiv.org/abs/2502.05167)）：去掉问题与答案之间的字面重合后，测试 13 个标称 ≥128K 窗口的模型，**在 32K 长度时已有 11 个模型掉到短文本基线的 50% 以下**（GPT-4o 从 99.3% 掉到 69.7%）。
- **DetectiveQA**（[`arXiv:2409.02465`](https://arxiv.org/abs/2409.02465)，以**中文推理小说**为主，平均超 10 万 token）与 **NovelQA**（[`arXiv:2403.12766`](https://arxiv.org/abs/2403.12766)，完整英文长篇小说 >20 万 token）：直接整本输入做跨章多跳推理，商业顶模（如 GPT-4）在 NovelQA 生成式问答仅约 46.88%，在中文长篇推理线索关联上同样出现显著掉点。
- **ConStory-Bench**（2026，[`arXiv:2603.05890`](https://arxiv.org/abs/2603.05890)）：长篇故事一致性评测显示，一致性错误在文本中段激增，集中爆发在事实与时间维度。
- **LLM×MapReduce**（Zhou 等，ACL 2025，[`arXiv:2410.09342`](https://arxiv.org/abs/2410.09342)）：在 InfiniteBench（含英文与中文长文子任务如 `En.MC`、`Zh.QA`，>100K token）上，8K 窗口的 Llama3-70B-Instruct 配合结构化分块 Map-Collapse-Reduce 与上下文置信校准拿到 **68.66** 平均分，反超原生 128K 窗口的 Qwen2-72B-Instruct（54.74）与 GPT-4（57.34）。
- **ToM / DocTree**（Guo 等，EMNLP 2025，[`arXiv:2511.00489`](https://arxiv.org/abs/2511.00489)）：按标题层级构建 DocTree 做自底向上树形 MapReduce，在 LongBench/InfiniteBench（4.9K–192K token，测 GPT-4o、Qwen2.5-72B、DeepSeek-V3）的用户手册 QA 与长对话 QA 上，较直连 GPT-4o 分别提升 **+12.5** 和 **+15.8** 个百分点。

**【推断】三种范式的适用边界**：

| 范式 | 擅长什么出版任务 | 致命短板 | AI7 里该怎么用 |
| --- | --- | --- | --- |
| **整本连读（Full-Context）** | 短中篇（≤3–5 万汉字）整体氛围、结构节奏、主题评价；或对已汇总好的“全书底账+章梗概”（通常仅 1–4 万字）做全局审读 | 10 万–100 万字中文书稿放进单窗会触发中段盲区（NoLiMa/RULER）、单次输出上限截断（一口气写不完 60 章底账+全书断言+所有问题）、改一章就得重读整本、无法享受批内前缀缓存 | **仅用于 ≤5 万字短稿，或“读全书底账做审稿报告/衍生文章”**；绝不作为 10 万–100 万字长稿的默认主引擎 |
| **分块接力（Chain-of-Agents 变体）** | 强因果/强悬疑连贯阅读（如推理小说伏笔、人物心理连续弧光）、超长书的卷间接力 | 严格串行无法并行（P95 延迟随书长线性暴涨）；前段如果漏写进接力摘要（Communication Unit），后面永远找不回来 | **不作全书默认主流程**；仅用于“卷/部级”接力（最多 3–6 跳），且传递**结构化未决线索表 + 实体状态快照**而非纯自然语言滚动摘要 |
| **结构化 Map-Shuffle-Reduce-Verify** | 10 万–100 万字长篇的机械细查、全书事实底账构建、时间线/人物状态追踪、断言抽取、跨章矛盾全覆盖、临时全书专项、返稿增量局部更新 | 如果切块太碎（如 0.8.2 的 1,000 字）或 Reduce 只丢粗糙摘要，会丢跨块逻辑与长程语境 | **作为 AI7 全书分析主力引擎**，用“宏切块（6K–12K 字）+ 只读锚点 + 本地确定性 Shuffle 归并 + 树形 Reduce + 双头回原文核对”补齐跨块短板 |

**检验现有 `ADR 0010` 对不对**：
- **做对的地方**：保留本地规则零花费初筛、分段细查带本章底账与口语豁免、断言常抽打分、跨章矛盾由程序取回两头原文双头核对、区分“段落已读”与“跨卷疑点已核”。
- **存在风险的地方（建议改）**：`ADR 0010 第 3 条`要求“全书级连贯深读按所选模型物理容量尽量整本连贯直读”。对 20 万–50 万字中文书（约 15 万–50 万 tokens），即使某模型标称 1M 窗口能物理塞进去，**【推断】**这会同时撞上三颗雷：① 中段细节漏检（NoLiMa/Lost in the Middle）；② 单次输出令牌上限装不下几十章的章条目 + 评估笔记 + 全书断言，模型会静默偷懒跳过后半本书；③ 哪怕只改动两章返稿，如果按物理整本直读，粒度太粗，无法精细复用。

---

### 2.2　推荐落地方案（可直接照着在 Rust + SQLite 中实现）

命名为 **H-MSR（Hierarchical Map–SQLite Shuffle–Tree Reduce–Dual-Span Verify，分层宏块归并核对流水线）**。完全纯 Rust + SQLite，零本地模型依赖，同时兼容接口直连（A 轨）与官方客户端（C 轨，单轮有界交付）。

#### 第一步：切块（结构化 Macro-Chunking + 只读上下文锚点）

1. **导入构建章节树（DocTree 简化版）**：
   - 利用 `ai7-docx` 的标题层级（卷/部 → 章 → 节 → 段落 `para_id` → 句 `s1..sN`）构建确定的结构树（`ADR 0008` 已有永久段句坐标）。无标题样式时用 `FR-LIB-013` 的本机正则规则切分并由编辑确认。
2. **两套切块尺度（不设拦截硬顶，仅作最优工作区大小，数值【待测】）**：
   - **机械细查块（M1）**：目标 **5,000–8,000 汉字**（约 6K–10K tokens）。优先整章成块；短章（<2,500 字）同卷内合并，长章（>10,000 字）在节边界或空行场景切换处拆分，绝不在段落或句子中间切断。
   - **深读抽取块（M2）**：目标 **8,000–12,000 汉字**（约 10K–16K tokens，落在现代大模型注意力最强甜区内，兼顾单次输出容量）。若全书 ≤35,000 汉字（短中篇），可跳过分块，单块直接出全书底账。
3. **只读上下文锚点（Read-only Context Anchor）**：
   - 每个非首块，在块正文前拼入**前一块末尾 2–3 个自然段（约 300–500 汉字）**，用明确标签 `<context_anchor readonly="true">...</context_anchor>` 包裹，后接 `<target_chunk>...</target_chunk>`。
   - 硬规则：提示词明确“锚点只用于消除指代（他/她/这件事）与承接语境，**严禁对锚点内的段落报错或抽取新断言**”；入库时运行轻门用 `para_id` 白名单确定性拦截落在锚点区间的越界条目。

#### 第二步：Map 抽取（数据结构与前缀缓存布局）

1. **执行顺序调整（小技巧大收益）**：
   - 先跑 **M2 深读抽取**（产出本章底账、出场人物与口语豁免线索）+ **本机零花费规则初筛**；
   - 再跑 **M1 机械细查**（此时可直接带上刚产出的本章底账与口语豁免，落实 `ADR 0010 第 2 条`“细查带底账”，避免先细查时底账还没建好！）。
   - 如果编辑只想单独查错别字而不跑深读，M1 照常降级为不带底账直跑。
2. **前缀缓存严格排序（所有 Map 块共用同一静默前缀）**：
   ```text
   [可缓存静态前缀（同波所有块逐字节一致）]
   1. 系统指令与输出格式契约
   2. 挂载点已启用技能正文（按 skill_id 字典序固定）
   3. 本书简报（体裁、年代语体、风格禁区）
   4. 本书通用固定偏好与体例规则（按 rule_id 字典序固定）
   --- Anthropic/Gemini 显式缓存断点放这里；OpenAI/DeepSeek/豆包自动命中 ---
   [本块动态部分]
   5. 本块字面命中的词表/术语/保留用法（aho-corasick 现筛）
   6. （仅 M1）本章底账摘要与口语豁免线索
   7. <context_anchor readonly="true">前块尾段</context_anchor>
   8. <target_chunk>带 [P0123:s1] 坐标的正文</target_chunk>
   ```
3. **M2 Map 抽取数据结构（Rust `serde` 强类型，存入 SQLite）**：
   注意受 Tam 等（[`arXiv:2408.02442`](https://arxiv.org/abs/2408.02442)）启发，**推理字段 `rationale` 放前面，结构化结论放后面**，不压缩模型思考空间：
   ```json
   {
     "chunk_id": "ch07_part1",
     "summary": "本章梗概（篇幅指引 300-600 字，不截断）",
     "oral_exemptions": [
       {"term_or_pattern": "恁/俺", "speaker_or_scope": "老张台词", "para_id": "P0412"}
     ],
     "entity_mentions": [
       {
         "surface_name": "林大夫",
         "canonical_hint": "林知远",
         "entity_type": "person|place|org|item|concept",
         "aliases_seen": ["老林"],
         "para_id": "P0415"
       }
     ],
     "state_deltas": [
       {
         "entity": "林知远",
         "attribute": "age|status|location|relation|occupation|appearance|custom",
         "value": "42岁",
         "change_type": "established|updated|contradicted_within_chunk",
         "time_anchor": {"iso": "1983-09", "relative": "入秋后第三天", "chapter_order": 7},
         "para_id": "P0418",
         "sent_id": "s3",
         "quote_exact": "林知远今年四十二"
       }
     ],
     "events": [
       {
         "what": "离开县城赴省城开会",
         "actors": ["林知远"],
         "time_anchor": {"iso": null, "relative": "次日清晨", "chapter_order": 7},
         "location": "青山县车站",
         "para_id": "P0425",
         "sent_id": "s1"
       }
     ],
     "open_references": [
       {
         "thread_key": "青铜钥匙下落",
         "action": "opened|progressed|resolved",
         "detail": "寄存在邮局三号信箱",
         "para_id": "P0430"
       }
     ],
     "assertions": [
       {
         "quote_exact": "1958年全国粮食总产量……",
         "para_id": "P0433",
         "sent_id": "s2",
         "necessity_rubric": {
           "consequence_0_30": 25,
           "verifiability_0_25": 25,
           "non_fiction_0_25": 25,
           "non_common_0_20": 15
         },
         "reason": "具体历史统计数字，错写后果重"
       }
     ],
     "local_issues": [
       {
         "rationale": "先写判断理由……",
         "category": "plot_logic|continuity|expression",
         "confidence_tier": "certain|likely|uncertain|speculative",
         "para_id": "P0420",
         "sent_id": "s2",
         "quote_exact": "原文逐字摘录"
       }
     ],
     "eval_notes": [
       {"criterion_id": "C3_structure", "polarity": "pro|con", "note": "转折自然", "para_id": "P0429"}
     ]
   }
   ```
   - 所有 `quote_exact` 入库前立即由 Rust `check.quote_verify` 核对；`necessity_score` 由 Rust 对 `necessity_rubric` 四项求和得出（0–100），消除模型随意报分漂移。
   - **双轨结构化输出退路**：支持 `json_schema` 的渠道（OpenAI/Anthropic/Gemini/`claude -p --json-schema`/`codex exec --output-schema`）下发精简 Schema；DeepSeek 及兼容网关走 `json_object` + 示例；异常时用容错 JSON 提取器 + 单次定点修补；单条残缺只隔离该条，输出截断时先存完整条、再按最后完整 `para_id` 续补残段（对齐 `ADR 0020 第 12 条④`）。

#### 第三步：Shuffle 归并（本地 Rust + SQLite 确定性主干，仅灰区调模型）

不把全书所有原始 JSON 堆给高档模型硬合并，而是用 **SQLite 关系表当轻量属性图（Property Graph）**：
1. **五张结构化底账表**（放在每本书的 SQLite 里，不需图数据库）：
   - `entities(entity_id, canonical_name, entity_type, aliases_json, first_para_id, status)`
   - `entity_states(state_id, entity_id, attr_key, attr_val, valid_chapter_from, valid_chapter_to, time_iso, time_rel, para_id, sent_id, ingested_at, superseded_by)` —— **双时态建模**（记录书内剧情时间/章序有效区间 + 录入稿次时间）
   - `entity_edges(edge_id, src_entity, relation, dst_entity, valid_chapter, para_id)`
   - `open_threads(thread_id, thread_key, status, opened_para_id, resolved_para_id, events_json)`
   - `dependency_edges(src_key, dst_artifact_id, edge_kind)` —— 支撑改稿增量脏传播
2. **三段式实体消歧（ER / Canonicalization）**：
   - **第 1 段（确定性合并，0 模型调用）**：规范名完全一致 + 类型相同；或命中本块 `canonical_hint` / `aliases_seen` / 规则树已登记术语；或命中编辑历史更正记录（`ADR 0011 第 11 条`）。
   - **第 2 段（Blocking 召回灰区候选，0 模型调用）**：用三组轻量索引找疑似同一实体——① 姓氏/核心字共享（如“林知远”“林大夫”“老林”共享首字/尾字）；② 字符 2-gram Jaccard ≥ 0.4（纯 Rust 集合计算，百级实体耗时 <1 毫秒，无需大库 LSH；若书系超万级实体再用 MinHash+LSH 分桶）；③ 同章共现且身份属性一致。
   - **第 3 段（灰区模型裁决，极少量调用）**：只把不确定是否同一人的灰区对（每对附两处出现句，每批 20 对）交给中/高档模型做保守判断——输出 `same | distinct | unsure`，**守住 `ADR 0018`“拿不准不合并”**。

#### 第四步：矛盾候选怎么产生（确定性规则预筛 + 树形分层 Reduce 双保险）

这是相对现有 `ADR 0010` 最大的提质点，分两条路互补产生矛盾候选：

1. **路径 A：Rust 确定性规则预筛（零模型花费，100% 不受“中间盲区”影响）**：
   - **不可变/单调属性冲突**：同一 `entity_id` 在不同章出现冲突的籍贯、性别、血型、外貌特征，或年龄在时间顺行时倒减/增幅与时间跨度不符，或角色标记“死亡”后在非回忆/非闪回章节重新出场行动。
   - **时间线与算术冲突**：同一事件/章序列中解析出的 `ISO 8601` 日期倒流、星期与日期不匹配（Rust `chrono`/`time` 校验真日历！如“1985年5月1日星期五”实际是星期三）、明确间隔天数与前后日期差矛盾。
   - **称谓/专名写法漂移**：同实体在不同章使用不一致的译名或称谓（排除口语豁免与规则树保留用法）。
   - **未闭环伏笔（Open References）**：全书结束时 `open_threads` 中状态仍为 `opened` 且被提及 ≥2 次的线索，自动列为“疑似未收回伏笔”候选。
2. **路径 B：树形分层 Reduce（借鉴 ToM 的 DocTree + LLMxMapReduce 的 Map-Collapse-Reduce）**：
   - 专门捕捉规则抓不到的**隐性情节逻辑矛盾、动机断裂、设定吃书、风格割裂**。
   - 按文档的“块 → 章 → 卷/部 → 全书”层级自底向上合并：每 4–6 个相邻子节点（总字数控制在 ~8,000–15,000 字）做一次 **Collapse/Reduce**，把子节点摘要 + 状态变化 + 未决线索压成父节点摘要，并显式标出“本卷内新发现的跨块疑点”与“须继续向上传递的未决锚点（带 `para_id`）”。
   - 10 万字书通常只需 **1 层**（全书根 Reduce）；30 万–100 万字长书需要 **2 层**（卷级 Collapse → 全书根 Reduce）。这样任意一次 Reduce 输入都稳稳停在模型注意力最强区，绝不会把 50 万字压垮在一个请求里。
   - 借鉴 LLMxMapReduce 的**上下文置信校准**：当两块信息冲突时，Reduce 提示词要求模型并排列出两边的“原文证据强弱（直接陈述 > 侧面提及 > 角色猜测）”与置信档位，而不是胡乱二选一。

#### 第五步：回原文双头核对（Drill-down Verification）

- 路径 A（确定性预筛）与路径 B（树形 Reduce）合并去重得到全部矛盾候选列表。
- 程序按每条候选携带的 2–4 个 `para_id:sN`，从 SQLite 精确取回**原始段落及前后各 1 句**（贴 `ManuscriptExact` 标签），每 6–10 条打成一批交给高档模型做基于原文的 NLI 式核对：
  - 结论限定四选一：`confirmed_contradiction`（确凿矛盾）｜`intentional_or_explained`（原文已解释/回忆闪回/人物说谎）｜`uncertain`（证据不足，只记存疑不扣分）｜`extraction_error`（底账记错，顺手反向修正常驻底账！）。
- 只有 `confirmed_contradiction` 且通过 `check.quote_verify` 的条目才进入正式 `findings` 并可转 `marks`，同时挂上两端原文位置。

#### 第六步：失败续做与改稿后增量更新

1. **失败续做**：每个 Map 块、每个灰区 ER 批、每个树节点 Collapse/Reduce、每个 Verify 批都是独立 `WorkOrder` 子步，均以结构化内容指纹（`RepeatGuard` 键：输入块哈希 + 技能版本 + 规则版本 + 模型，不含 `account_id`）落盘；任何一步遇网络断开、限额拒单、崩溃重启，已落盘子步零重发，未发/明确未受理项精确续跑。
2. **改稿后增量更新（升级 `ADR 0012` 为轻 IVM 脏传播）**：
   - 保留 `ADR 0012` 的甲/乙/丙/丁四级单章判定与全书三档框架，但把“找受牵连旧结论”从粗粒度猜测升级为**依赖图追踪**：
     1. 改动落盘后，通过 `ai7-text` 算出变动的 `para_id` 集合；
     2. 仅重跑受影响的 **Map 块**（丙级走“旧条目+改动段旧新对照”增量更新；丁级重跑该块）；
     3. 比对新旧 `state_deltas / entities / open_references` 的**净差异（Delta）**：如果结构化事实零变化（只是改文笔），**跳过 Shuffle 与跨章重核**；
     4. 若某实体属性或线索变了，沿 `dependency_edges` 标脏：仅重算该实体的确定性矛盾规则、仅重跑**从该块到根节点的树路径**（时间复杂度 $O(\log N)$ 而非 $O(N)$！）、仅重核引用了该实体的旧 `findings` 与报告依据。

#### 第七步：每 10 万汉字的请求数与输入量估算（【推断】与【待测】）

按 10 万汉字（约 15–18 章，平均每章 ~6,000 字；中文约合 7 万–13 万 tokens）估算首次全面审阅（不含联网事实核查）：

| 步骤 | 默认档位 | 预估请求数 / 10 万字 | 原始输入字数 / 10 万字 | 其中可命中前缀缓存 | 说明 |
| --- | --- | ---: | ---: | ---: | --- |
| 本机规则字表初筛 | 无模型 | 0 | 0 | — | 零花费 |
| 本地候选复审（统一裁定 + 逐处） | 低 | 4–6 | 1.3–1.8 万字 | ~0.6 万字 | 前提是先修“著→着”规则 |
| M2 深读 Map 抽取（8K–12K/块） | 中或高【待测】 | 9–11 | 13.5–15.0 万字 | ~2.7–3.0 万字 | 含 ~500 字/块只读锚点 |
| Shuffle 确定性归并 + 规则预筛 | 无模型 | 0 | 0 | — | SQLite 本地算完 |
| 灰区实体消歧（仅未决对） | 中 | 0–2 | 0.4–0.8 万字 | — | 小说人物多时 1–2 次 |
| M1 分段细查（带底账，5K–8K/块） | 低 | 12–15 | 16.0–18.5 万字 | ~4.0–5.0 万字 | 带本章底账与口语豁免 |
| 树形 Reduce（卷/全书合并） | 高 | 1–2 | 1.2–2.0 万字 | — | 10 万字 1 步；50 万字摊 ~1.3 次/10万字 |
| 双头回原文核对（Drill-down Verify） | 高 | 2–4 | 1.5–2.5 万字 | ~0.5 万字 | 按 15–30 候选、每批 8 条估 |
| 审稿报告（含 0–1 次扣分反例复核） | 高 | 1–2 | 1.8–2.8 万字 | — | 读底账与笔记，不重读全文 |
| **首次全面审阅合计** | 混合 | **29–42 次** | **约 35.7–43.4 万字（3.6–4.3× 正文）** | **约 7.8–9.1 万字可享 90% 读缓存折扣** | 较 0.8.2（~420 次、~27× 正文）下降约 90% 请求与 85% 输入 |
| **返稿改动 1–2 章（增量更新）** | 混合 | **4–8 次** | **约 3.5–6.0 万字（0.35–0.6× 正文）** | — | 未动且未受牵连章 0 请求 |

> **关键待测项**：M2 Map 抽取本身用“中档还是高档”性价比最优，以及 8K–12K 字切块在中文小说上的伏笔遗漏率，均须在里程碑 `E` 实测。

### 2.3　备选方案与切换判据

- **备选方案：长窗分卷直读 + 轻接力（接近当前 `ADR 0010` 思路）**
  - 做法：≤8 万字书稿直接 1 次高档整本通读出底账与跨章问题；>8 万字按 6–8 万字/卷切成最少大块，用类似 Chain-of-Agents 的结构化“未决线索清单 + 人物状态快照”串行卷间接力；机械细查仍按 6K–8K 字并行。
  - 优点：实现简单；同一卷内不需要靠底账传递隐性氛围与微妙因果。
  - 缺点：长书串行等待长；卷内中段受 Lost in the Middle / NoLiMa 影响；单次输出长容易截断；返稿重审粒度粗（改 1 章牵连整卷）。
- **什么实测结果会让我们换成备选**：
  在里程碑 `E-5` 用《儒林外史》（32.8 万字）及埋入 30 处跨章矛盾（均匀分布在首/中/尾段，含 10 处隐性非字面矛盾）的合成长篇上跑同模型双方案盲评，**同时满足以下三条才切换到备选**：
  1. 备选方案在**中段（第 30%–70% 篇幅）跨章矛盾召回率**不低于 H-MSR（差值 ≤3 个百分点）；
  2. 备选方案单次输出**零静默截断**（全部章节条目与断言完整覆盖率 ≥98%）；
  3. 审稿报告匿名盲评中，备选方案显著胜出（评审认为 H-MSR 因分块损失了整体文学脉络判断）。
  即便切换为备选，**“本地确定性规则预筛矛盾候选”与“双头回原文核对”仍强烈建议保留**，作为零花费安全网。

---

## 3　Owner 关键词逐项核实与选型表（共 45 项，全覆盖）

> 判定口径五选一：`采用`｜`改造后采用`｜`只作对照试验`｜`不用`｜`以后再说`。

### 3.1　切块与定位（7 项）

| # | 关键词 | 一手来源与关键事实（含出处核实） | 合不合用 | 判定 | 理由一句 |
| --- | --- | --- | --- | --- | --- |
| 1 | **Macro-Chunking** | 见于长文档检索/Late Chunking 文献（如 Günther 等 2024 [`arXiv:2409.04701`](https://arxiv.org/abs/2409.04701) 中将超长文档切成窗口级大块再处理），非单一专名论文，属长文大块切分范式。 | 很合用 | **采用** | 6K–12K 字章节级宏切块既避开 0.8.2 的 1,000 字碎片化，又落在模型注意力甜区内。 |
| 2 | **Document Layout Analysis (DLA)** | 视觉版面分析标准领域，代表数据集 DocLayNet（Pfitzmann 等，KDD 2022，8 万页 PDF 11 类版面标签，[`arXiv:2206.01062`](https://arxiv.org/abs/2206.01062)）与多模态模型 LayoutLMv3（Microsoft，ACM MM 2022，[`arXiv:2204.08387`](https://arxiv.org/abs/2204.08387)）。 | 不合用 | **不用** | AI7 稿件是结构化 `.docx`（OOXML XML 直接含样式/标题/脚注），且非目标明定不做扫描件 OCR，无须重型视觉版面模型。 |
| 3 | **Hierarchical Chunking (Parent-Child / Small-to-Big)** | 工业界 RAG 标准模式，代表实现为 LlamaIndex `HierarchicalNodeParser` / `AutoMergingRetriever`（[官方文档](https://docs.llamaindex.ai/)）：小块索引、命中后回扩父块。 | 合用（资料库与取证） | **改造后采用** | 不用向量小块，直接复用“句/段做 FTS5 精确命中 → 取回所属完整段落/小节作上下文”的父子回扩思路。 |
| 4 | **Contextual Retrieval** | Anthropic 官方工程文章（2024 年 9 月，[anthropic.com](https://www.anthropic.com/news/contextual-retrieval)），非顶会论文。在其内部多领域评测集（代码、论文、小说，英文为主）上，给每块用 Claude 前置 50–100 token 上下文说明使 Top-20 检索失败率降 35%，叠 BM25 降 49%，再叠 Reranker 降 67%。 | 部分合用（资料库重度检索） | **改造后采用** | 书稿已有免费结构化路径（“书名>卷>章>节”），直接用零花费程序把章节标题路径拼进 FTS5 索引列，免去每块调 LLM 写上下文的开销。 |
| 5 | **Late Chunking** | Günther 等（Jina AI，2024，[`arXiv:2409.04701`](https://arxiv.org/abs/2409.04701)）：整篇喂入长上下文 embedding 模型，在 transformer 层之后、mean pooling 之前再按块切分池化。 | 不合用 | **不用** | 强依赖长上下文 token 级本地向量模型，直接违背不带本地大模型硬约束（`ADR 0012 第 14 条`），且商业向量 API 通常不暴露 token 级向量。 |
| 6 | **Sliding Window with Overlap & Read-only Context Anchor** | 滑动窗口重叠为经典通用法；“Read-only Context Anchor”**未查到单一专名论文**（近似词 AnLLM [`arXiv:2402.07616`](https://arxiv.org/abs/2402.07616) 做的是 KV 压缩 token，语义不同），属工程模式。 | 很合用 | **采用** | 块首带 300–500 字只读锚点解决跨块代词指代与句意断裂，程序用 `para_id` 白名单防锚点重复报错，零额外模型复杂度。 |
| 7 | **Span Grounding / Immutable Anchor ID** | 通用信息抽取与可靠引用工程术语（非单一论文专名），评测标准见 ALCE（EMNLP 2023）。AI7 已有 `para_id` + UTF-16 偏移 + 句号占位 `{{quote:para_id:sN}}`（`ADR 0008`）。 | 极其合用 | **采用** | AI7 现有设计已做到位，继续作为全系统“防假引文”的不可动摇底座。 |

### 3.2　Map 抽取与校准（7 项）

| # | 关键词 | 一手来源与关键事实（含出处核实） | 合不合用 | 判定 | 理由一句 |
| --- | --- | --- | --- | --- | --- |
| 8 | **Structured Outputs / Constrained Decoding (JSON Schema / Pydantic)** | OpenAI（`response_format: json_schema`）、Anthropic（`output_config.format: json_schema`）、Gemini（`response_schema`）、`claude -p --json-schema`、`codex exec --output-schema` 均官方支持；DeepSeek 仅原生支持 `json_object`。Tam 等（2024，[`arXiv:2408.02442`](https://arxiv.org/abs/2408.02442)）在 GSM8K 等英文推理集上证实，强约束 JSON 会显著拉低复杂推理表现，但对简单抽取/分类影响小。 | 很合用（须防退化与做退路） | **改造后采用** | Rust 侧用 `serde`/`schemars` 生成精简 Schema，`rationale` 放首字段保推理力；DeepSeek 与兼容网关降级为 `json_object` + 容错解析。 |
| 9 | **Open Information Extraction (OpenIE)** | Banko 等（IJCAI 2007，TextRunner，[aclanthology/ijcai](https://www.ijcai.org/Proceedings/07/Papers/429.pdf)）：无需预定义关系类型，直接从文本抽 `(主体, 关系, 客体)` 三元组。 | 半合用 | **改造后采用** | 纯无约束 OpenIE 关系名太碎（“去了”“前往”“抵达”拆成三种）没法程序比对；改为“核心属性固定枚举 + 开放关系补充”的半开放 Schema。 |
| 10 | **Event Extraction / State Delta Extraction** | 事件抽取为经典 NLP 任务；“State Delta Extraction”**未查到经典单一命名论文**（近似工作见多代理状态增量轨迹 [`arXiv:2506.19209`](https://arxiv.org/abs/2506.19209)），属工程状态建模法。 | 很合用 | **采用** | 只抽取实体属性变化（年龄、身份、生死、地点）而非重复抄写静默状态，直接喂给本地确定性矛盾预筛与双时态事实表。 |
| 11 | **Coreference Resolution** | 经典 NLP 任务；中文长篇小说因高频零代词（pro-drop）和称号/字号切换，本地小模型误差大。 | 合用（交 LLM + 锚点） | **改造后采用** | 不带本地指代模型（守 `ADR 0012`）；靠块首只读锚点让 Map LLM 在抽取时直接填 `canonical_hint`，跨块共指留给 Shuffle 阶段解决。 |
| 12 | **Temporal Expression Normalization (ISO 8601 / Relative Timeline)** | TimeML 标准 + 规则器 HeidelTime（Strötgen & Gertz，SemEval 2010 / LRE 2013，支持中文）与 SUTime（Stanford CoreNLP）。 | 很合用 | **改造后采用** | HeidelTime 是 Java 不引入；在 Map Schema 同时抽 `ISO 8601` 绝对日期与 `relative` 相对偏移+章序，再由 Rust 做公历星期/跨度算术校验。 |
| 13 | **In-Context Confidence Calibration (LLMxMapReduce, ACL 2025)** | **核实属实**：Zhou 等，ACL 2025 主会（[`arXiv:2410.09342`](https://arxiv.org/abs/2410.09342)）。在 InfiniteBench（含英中文）上，用结构化信息协议 + 上下文内置信校准解决跨块冲突，8K Llama3-70B 均分 68.66 超 GPT-4（57.34）。 | 很合用 | **改造后采用** | 无需 `logprobs` 完美适配双轨；在 Reduce 与 Verify 提示词里给“证据强弱分级锚点”让模型校准冲突，不直接信裸分数。 |
| 14 | **Open References Tracking** | **核实：在 arXiv/ACL Anthology 未查到以该短语命名的单一论文或标准算法**，属长文叙事/代码分析工程概念（近似基准见 ConStory-Bench [`arXiv:2603.05890`](https://arxiv.org/abs/2603.05890)）。 | 很合用 | **采用** | 在 Map 输出里显式设 `open_references(opened/progressed/resolved)`，全书收尾自动揪出“挖坑未填”的伏笔与失踪角色。 |

### 3.3　Shuffle 归并与索引（8 项）

| # | 关键词 | 一手来源与关键事实（含出处核实） | 合不合用 | 判定 | 理由一句 |
| --- | --- | --- | --- | --- | --- |
| 15 | **Entity Resolution (ER) / Canonicalization** | 经典记录链接领域，概率框架奠基为 Fellegi & Sunter（1969）。 | 极其合用 | **采用** | 本书事实表与书系档案的命脉：先规范化别名与确定性规则合并，仅把灰区疑似重名交模型保守裁决，守住“拿不准不合并”。 |
| 16 | **Blocking / MinHash + LSH** | Broder（1997）提出 MinHash 估计 Jaccard 相似度，配 LSH 将 $O(N^2)$ 两两比对压到亚线性。 | 合用（书系与大返稿） | **改造后采用** | 单本书人物通常数十到数百，精确键 + 字符 2-gram Blocking 已足够快；超长书返稿段落配对与大书系多卷去重可引入轻量 MinHash（纯 Rust 无重依赖）。 |
| 17 | **Property Graph / Knowledge Graph** | 标准图数据模型（节点+属性+有向带属性边）。 | 合用（落 SQLite 表） | **改造后采用** | 不起图数据库服务（硬约束），直接在 SQLite 用 `entities + entity_states + entity_edges` 三张表实现属性图，查跳数靠递归 CTE 或 Rust `petgraph` 内存加载。 |
| 18 | **Leiden Algorithm (GraphRAG)** | Traag, Waltman, van Eck（*Scientific Reports* 2019，[`arXiv:1810.08473`](https://arxiv.org/abs/1810.08473)），改进 Louvain 保证社区连通；微软 GraphRAG（Edge 等，[`arXiv:2404.16130`](https://arxiv.org/abs/2404.16130)）用它对实体图做分层社区摘要。 | 不合用 | **不用** | 书籍本身有清晰的卷/章/节与主线人物结构，不需要靠图社区发现去硬凑无序文档簇；GraphRAG 建图+社区摘要调用量极高，与 AI7 降本和增量目标背道而驰。 |
| 19 | **Multi-view Partitioning** | **核实：在 LLM MapReduce/GraphRAG 中未查到单一权威标准算法或代表论文**，散见于多视图文档表示与图划分文献。 | 概念可借鉴，算法不专指 | **不用** | AI7 已有清晰的正交视角划分（按任务类型分：时间线视图、实体状态视图、伏笔线索视图、评估笔记视图），无需再造复杂多视图图划分。 |
| 20 | **UMAP + GMM Soft Clustering / Collapsed-Tree Retrieval (RAPTOR)** | Sarthi 等（ICLR 2024，[`arXiv:2401.18059`](https://arxiv.org/abs/2401.18059)）：文本块向量化 → UMAP 降维 → GMM（BIC 选类数）软聚类 → LLM 递归摘要成树 → 检索时压平全树节点统一向量检索。 | 不合用 | **不用** | 强依赖向量嵌入 + 数值降维/聚类（Rust 无成熟 UMAP/GMM 轻量生态且破坏书稿线性时间序）；书稿天然是章节树，用 DocTree 分层远胜语义盲聚类。 |
| 21 | **LightRAG vs HippoRAG vs KAG vs GraphRAG** | **GraphRAG**（微软，[`arXiv:2404.16130`](https://arxiv.org/abs/2404.16130)）：社区层次全局总结，索引极贵；**LightRAG**（HKUDS，[`arXiv:2410.05779`](https://arxiv.org/abs/2410.05779)，EMNLP 2025 Findings）：双层实体/主题检索、支持增量；**HippoRAG**（NeurIPS 2024，[`arXiv:2405.14831`](https://arxiv.org/abs/2405.14831)）与 **HippoRAG 2**（ICML 2025，[`arXiv:2502.14802`](https://arxiv.org/abs/2502.14802)）：知识图谱 + 个性化 PageRank（PPR）做多跳联想，强在多跳问答；**KAG**（蚂蚁/浙大，[`arXiv:2409.13731`](https://arxiv.org/abs/2409.13731)，WWW 2025）：图与原文互索引 + 逻辑符号推理。 | 均不整套搬用；仅借思想 | **改造后采用**（仅借 KAG 互索引与 HippoRAG 轻量 PPR 思路） | 四者原版均深度绑定 Python + 向量模型。AI7 只借 **KAG 的“图节点↔原文段双向强绑定”** 和 **LightRAG 的增量更新思路**；资料库/书系多跳提问可在 `petgraph` 上用 30 行代码跑轻量 PPR，无需整套框架。 |
| 22 | **Hybrid Retrieval (BM25 + Dense + RRF + Cross-Encoder Reranker)** | RRF 源自 Cormack 等（SIGIR 2009，公式 $\sum \frac{1}{k+\text{rank}}$，$k=60$）；Anthropic（2024）展示混合检索+重排显著降低失败率；开源中文模型如 `bge-small-zh-v1.5`（MIT，24M）/`bge-reranker-v2-m3`（MIT，568M）。 | 部分合用（去掉本地 Dense/Cross-Encoder） | **改造后采用** | v0.9 用 **FTS5 结巴 BM25 + FTS5 Trigram + RRF（$k=60$）** 做零模型双路混合检索，重排沿用 `FR-REF-030` 可选低档 LLM 列表重排；本地 Dense 留到以后再议。 |

### 3.4　Reduce 合并与上下文（8 项）

| # | 关键词 | 一手来源与关键事实（含出处核实） | 合不合用 | 判定 | 理由一句 |
| --- | --- | --- | --- | --- | --- |
| 23 | **Map-Collapse-Reduce (LLMxMapReduce)** | **核实属实**：Zhou 等，ACL 2025（[`arXiv:2410.09342`](https://arxiv.org/abs/2410.09342)）。在 Map 与 Reduce 间加入可递归的 Collapse 层，把超长中间产物压回模型有效窗口内。 | 很合用 | **采用** | 专门解决 30 万–100 万字超长书的章条目合起来超过单次有效上下文的问题，是 H-MSR 的核心压缩机制。 |
| 24 | **Tree-oriented MapReduce / DocTree (ToM, EMNLP 2025)** | **核实属实**：Guo 等，EMNLP 2025 主会（[`arXiv:2511.00489`](https://arxiv.org/abs/2511.00489)，仓库 `gjn12-31/ToM`）。按文档标题结构建 DocTree，自底向上递归合并并解决兄弟节点冲突，LongBench/InfiniteBench 上较直连 GPT-4o 最高提 15.8 分。 | 极其合用 | **采用** | 图书天生有“卷→章→节”结构树，按树自底向上 Reduce 天然贴合书稿逻辑，且改一章只需重算一条树路径。 |
| 25 | **Database Reconciliation (SLIDERS, OpenReview 2026)** | **核实属实且已录用**：Joshi, Shethia, Dao, Lam（Stanford，[`arXiv:2604.22294`](https://arxiv.org/abs/2604.22294)，OpenReview 2026 评审并正式录用于 **NeurIPS 2026**，项目页 `sliders.genie.stanford.edu`）。在 3.9M–36M token 英文综述数据集（WikiCeleb100、FinQ100）上，先抽结构化证据表，再用编码代理自动写 SQL 清洗、去重、对账，显著超越 BM25/LongRAG/GraphRAG。 | 核心思想极合用，执行方式违背 `ADR 0015` | **改造后采用** | 坚决采纳“把非结构化全书先落结构化关系表再做数据库对账”的范式，但把“LLM 动态写 SQL 执行”替换为编译期写死的 Rust 对账算子。 |
| 26 | **Chain-of-Agents (CoA) & Communication Unit (CU)** | Zhang 等，NeurIPS 2024（[`arXiv:2406.02818`](https://arxiv.org/abs/2406.02818)）：多个 Worker 串行读块，通过自然语言 Communication Unit 传递累积证据/摘要，最后 Manager 综合；在 HotpotQA、NarrativeQA、QMSum 等英文集上较 RAG 与全窗最高提约 10%。 | 局部合用 | **只作对照试验**（仅保留卷级结构化接力） | 纯串行延迟太高且难增量复用；在里程碑 `E` 作为备选对照，并仅在超长书跨卷接力中借鉴“传结构化未决清单”。 |
| 27 | **Natural Language Inference (NLI) / Contradiction Detection** | 文档级 NLI 基准 DocNLI（Yin 等，ACL-IJCNLP 2021 Findings，[`arXiv:2106.09449`](https://arxiv.org/abs/2106.09449)）；长文档自相矛盾基准 ContraDoc（[`arXiv:2311.09182`](https://arxiv.org/abs/2311.09182)）；长故事一致性 ConStory-Bench（[`arXiv:2603.05890`](https://arxiv.org/abs/2603.05890)）。 | 很合用（用高档 LLM 做双头核对） | **改造后采用** | 不带本地 NLI 小模型；把双头回原文核对建模为严格的三分类+错误纠偏 NLI 任务（矛盾 / 不矛盾 / 存疑 / 底账误记），显著压低误报。 |
| 28 | **Drill-down Verification / Progressive Disclosure** | Progressive Disclosure 见于 Anthropic 官方工程指南（[Effective Context Engineering for AI Agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)）及 Agent Skills 三层按需加载；Drill-down Verification 属验证工程模式（近似研究 [`arXiv:2604.17002`](https://arxiv.org/abs/2604.17002)）。 | 极其合用 | **采用** | 完美匹配 AI7 既有理念：总管和底账先看摘要/索引（省上下文），遇到疑点、扣分依据或引文再逐条向下钻取原文核实。 |
| 29 | **Bitemporal Data Modeling** | SQL:2011 时态表标准；在 Agent 记忆中的最新实证见 Zep/Graphiti（Rasmussen 等，2025，[`arXiv:2501.13956`](https://arxiv.org/abs/2501.13956)）：区分事件有效时间（Valid Time）与系统录入时间（Transaction Time），在 LongMemEval 英文集上准确率提升最高 18.5%、延迟降 90%。 | 很合用 | **采用** | 书稿既存在“剧情/卷次时间演进”（有效时间），又存在“初稿/二稿返稿与旧卷定论修改”（录入时间），用双时态字段可彻底理顺两套时间。 |
| 30 | **Context Compaction / Tiered Memory Eviction** | MemGPT（Packer 等，[`arXiv:2310.08560`](https://arxiv.org/abs/2310.08560)）分层虚拟上下文管理；Anthropic 上下文工程官方指南（2025）推荐工具结果清理 + 触顶摘要压缩（Compaction）。 | 很合用（总管对话） | **采用** | 现有 `ADR 0031` 已有“子任务明细落 `findings` + 触顶轻量换场”，再补“旧工具返回只留句柄摘要、保留最近 N 轮原始对话”即可落地。 |

### 3.5　调度、存储、增量（8 项）

| # | 关键词 | 一手来源与关键事实（含出处核实） | 合不合用 | 判定 | 理由一句 |
| --- | --- | --- | --- | --- | --- |
| 31 | **Dynamic Fan-out/Fan-in (LangGraph Send API)** | LangGraph 官方文档（[Map-Reduce / Send API](https://langchain-ai.github.io/langgraph/how-tos/map-reduce/)）：运行时动态按输入切分数量扇出并行 Worker，完成后按 Reducer 汇聚。 | 思想合用，框架不用 | **改造后采用** | AI7 纯 Rust 且不引入外部框架（`ADR 0003`）；在 `ai7-tasks` 用 `WorkOrder` 树 + `tokio::sync::Semaphore`（全局并发节流）+ SQLite 栅栏计数即可 100% 复现，且持久化续跑比内存图更稳。 |
| 32 | **Content-addressed Caching / Idempotent Pipeline** | 编译系统与数据流水线经典模式（输入内容哈希+规则/模型版本作键）。 | 极其合用 | **采用** | `ADR 0033` 的 `RepeatGuard` 结构化键（不含 `account_id`）正是内容寻址幂等流水线，建议用 `blake3`（MIT/Apache-2.0）统一算指纹。 |
| 33 | **Incremental View Maintenance (IVM) / Dirty-node Propagation** | 数据库增量物化视图与增量计算框架 Salsa（Rust `rust-analyzer` 红绿查询算法，[salsa-rs](https://salsa-rs.github.io/salsa/)）/ Differential Dataflow（McSherry，Rust）。 | 很合用（轻量化落地） | **改造后采用** | 不必引入重型内存框架 Salsa/Differential Dataflow；在 SQLite 建一张 `dependency_edges` 表做“改稿→标脏实体/树路径→增量重算”的持久版红绿传播即可。 |
| 34 | **Embedded Storage (SQLite FTS5 / DuckDB / Parquet)** | SQLite FTS5 官方文档（[sqlite.org/fts5.html](https://www.sqlite.org/fts5.html)）：单文件、二进制增量 ~1 MB、`trigram` 不支持 <3 字符 `MATCH`；DuckDB（`duckdb-rs`，MIT）：分析型列存引擎、原生读 Parquet，静态链接增包体 ~15–30+ MB、基线内存 ~20–50 MB+、无内置等价 FTS5。 | SQLite FTS5 极合用；DuckDB/Parquet 不合用 | **采用**（SQLite FTS5）；**不用**（DuckDB/Parquet） | AI7 是事务型/文本检索型桌面应用，无百万行 OLAP 聚合需求，SQLite + WAL + 双 FTS5 完胜 DuckDB/Parquet。 |
| 35 | **Atomic Commit / Dead-Letter Queue (DLQ)** | 数据库事务与消息队列可靠性经典模式（先写稳状态、单条坏记录进死信表不拖垮全批）。 | 极其合用 | **采用** | `ADR 0006` 已有“一条坏记录只影响它自己”与同事务落盘；建议在 `ai7-store` 显式落一张 `dead_letter_items` 表存解析失败/核引文失败残条，供开发者排障与一键重问。 |
| 36 | **Circuit Breaker & Exponential Backoff** | Michael Nygard《Release It!》熔断器模式；Marc Brooker（AWS Architecture Blog 2015，[Exponential Backoff and Jitter](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)）：全抖动（Full Jitter）指数退避避免惊群。 | 很合用 | **采用** | `ADR 0020` 已有同池共享退避与连续非瞬时失败止损；补充 **Full Jitter** 随机抖动，并在同 `quota_pool_id` 上加半开探路熔断器（与定时继续的并发 1 探路天然统一）。 |
| 37 | **Tiered Model Cascading / Model Routing** | FrugalGPT（Chen 等，Stanford，[`arXiv:2305.05176`](https://arxiv.org/abs/2305.05176)，在 HEADLINES 等英文集上称最高省 98% 成本）；RouteLLM（Ong 等，ICLR 2025，[`arXiv:2406.18665`](https://arxiv.org/abs/2406.18665)，用偏好数据训练路由器在强弱模型间切分）。 | 静态分层采用；动态路由谨慎 | **改造后采用** | AI7 已有清晰的三档静默分工（低档细查/复审、中档归并/衍生、高档深读/核对/报告）+ 本地确定性 0 档；**不要引入需要额外训练分类器的动态黑盒路由**（违背 `ADR 0020`“不静默换模型”与透明原则），仅在显式设计下做“低档标 `uncertain` → 升级高档复核”的显式级联。 |
| 38 | **Prefix/Prompt Caching & Batch API** | 官方定价文档核实：Anthropic 读缓存 0.1×（写 1.25×/2×）、Batch 50% 折且可叠缓存；OpenAI 自动缓存（>1024 token）读 0.1×、Batch 50% 折；DeepSeek 硬盘自动前缀缓存读 0.1×–0.02×、无独立异步 Batch 产品线；Gemini 隐式/显式缓存读 0.05×–0.1×、Batch 50% 折；火山方舟（豆包）支持隐式/显式缓存及异步 Batch/Flex 低优推理。官方 CLI 轨不暴露 Batch API。 | 前缀缓存极合用；Batch 仅作以后可选 | **采用**（前缀缓存）；**以后再说**（Batch API） | 前缀缓存零延迟副作用、双轨天然受益（靠严格稳定前缀顺序）；Batch API 延迟数小时且 CLI 轨不支持，破坏编辑桌面实时交互，留作未来“过夜省钱模式”。 |

### 3.6　评测与可靠性（7 项）

| # | 关键词 | 一手来源与关键事实（含出处核实） | 合不合用 | 判定 | 理由一句 |
| --- | --- | --- | --- | --- | --- |
| 39 | **RULER Benchmark (Multi-hop & Aggregation)** | Hsieh 等，COLM 2024（[`arXiv:2404.06654`](https://arxiv.org/abs/2404.06654)）：合成可扩展长度基准，覆盖多针检索、多跳追踪、聚合统计、长问答，揭示真实有效窗口。 | 很合用（借鉴测法） | **采用** | 直接在 `ai7-lab` 复现中文长书版多跳追踪（人物转手物品/时间链）与聚合统计（全书某说法出现次数），量化不同切块方案的有效窗口。 |
| 40 | **Lost in the Middle Positional Regression Test** | Liu 等，TACL 2024（[`arXiv:2307.03172`](https://arxiv.org/abs/2307.03172)）：将关键事实分别埋入长文首/中/尾各分位点测召回衰减。 | 极其合用 | **采用** | 在合成长稿的 10%/30%/50%/70%/90% 位置均匀埋入同类硬伤与跨章矛盾，作为 `E` 和 `Q` 的必跑回归测试，专防“整本直读漏中段”。 |
| 41 | **Groundedness / Citation Precision & Recall** | ALCE（Gao 等，EMNLP 2023，[ACL Anthology](https://aclanthology.org/2023.emnlp-main.398/)）定义引用查准率（Citation Precision）与查全率（Citation Recall）；FActScore（Min 等，EMNLP 2023，[ACL Anthology](https://aclanthology.org/2023.emnlp-main.741/)）拆原子事实测长文本事实精度。 | 极其合用 | **采用** | 用程序核对率 + 报告/文案原子断言与原句支撑度，量化 AI7 核心红线 G3（零虚假引文、零无据扣分）。 |
| 42 | **Entity Resolution Precision/Recall/F1 & Cluster Purity** | ER 标准聚类指标：成对 F1（Pairwise F1）、簇纯度（Cluster Purity）及兼顾过合并与欠合并的 $B^3$（B-cubed）F1。 | 很合用 | **采用** | 在 `ai7-lab` 对公版长篇（如人物众多的《儒林外史》）手工标 30–50 个核心人物金标准，专测 Shuffle 归并是否把不同人合错（看 Purity/$B^3$ Precision）。 |
| 43 | **ECE / Brier Score / Conformal Prediction** | 期望校准误差（ECE）与 Brier 分为概率校准标准指标；黑盒 LLM 校准研究见 Tian 等（EMNLP 2023，[ACL Anthology](https://aclanthology.org/2023.emnlp-main.330/)）与 Xiong 等（ICLR 2024，[OpenReview](https://openreview.net/forum?id=gjeQKFxFpZ)）；Conformal Language Modeling 见 Quach 等（ICLR 2024，[`arXiv:2306.10193`](https://arxiv.org/abs/2306.10193)）。 | ECE/Brier 离线合用；在线 Conformal 不合用 | **采用**（离线 ECE/Brier）；**以后再说**（Conformal） | 离线 Golden Set 上用 ECE/Brier 校准必要度阈值与把握度档位；在线 Conformal 需多轮采样且依赖可交换假设，桌面端成本与适用性均不划算。 |
| 44 | **LLM-as-a-Judge & Golden Set** | Zheng 等，NeurIPS 2023（MT-Bench / Chatbot Arena，[`arXiv:2306.05685`](https://arxiv.org/abs/2306.05685)）：揭示裁判模型存在位置偏置、长度偏置和自我偏好，需成对盲评 + 交换位置消除偏置。 | 很合用（配位置交换） | **采用** | 已有 `E-5` 匿名盲评与合成埋错集；若引入自动裁判，必须做 **AB/BA 双向交换盲评**并仅用异族高档模型，绝不替代确定性埋错 Golden Set。 |
| 45 | **Token Budget / Cost-per-Document / P95 Latency** | 标准系统可观测与成本/延迟指标。注意 AI7 `ADR 0033` 严禁把 Token Budget 用作客户端自动拦截硬顶。 | 仅作离线观测指标 | **改造后采用** | 只在 `UsageJournal` 与 `ai7-lab` 评测报告里记录“每 10 万字净输入/缓存命中率/输出/P95 延迟”，**绝对禁止**将其接回自动派发或限流决策（守黄金观测隔离不变量）。 |

---

## 4　其他关键功能逐项算法选型（16 项全盘点）

每项均按“现在怎么做 → 建议用什么 → 核心步骤与参数初值 → 怎么测”给出可落地规格。

### 4.1　本地找错（`ADR 0016`、`T-411`）
- **现在怎么做**：本地规则查标点、数字、国标四表、词表术语产候选 → 出现 ≥3 次的统一裁定 → 其余带段交低档模型复审。遗留痛点：0.8.2“著→着”单字误报占 89.7%，异形词规则几乎不出声（160 处只报 3 处）。
- **建议用什么**：① `aho-corasick`（`MatchKind::LeftmostLongest`，MIT/Apache-2.0）多模匹配；② **词级易混词表 + 异形词全表**取代单字盲扫；③ **栈式嵌套成对标点状态机**；④ 基于 GB/T 15834/15835 的确定性标点与数字格式正则/状态机。
- **步骤与参数初值**：
  1. 规范字表内的单字（如“著”“覆”）**绝不触发单字规则**，仅当命中多字高频误用词形（如“沉著”“执著”按词表判定）或白名单外生僻异体字时才入候选；
  2. 全书高频重复写法阈值沿用 `≥3 次` 进统一裁定（每批上限 40 种写作，各带 2 句例句【待测】）；
  3. 成对标点状态机跟踪段落级栈深（`“‘’”`、`《》`、`（）`），跨段未闭合只在段尾报 **1 条**，不首尾各报 1 条；
  4. 保留用法命中直接静默滤除，不送复审。
- **怎么测**：在五本公开样书 + 当代合成样章（埋入 50 处异形词、20 处嵌套引号错、30 处“著/覆”合法陷阱）上验收：误报候选密度 ≤10 条/万字，异形词召回率 ≥95%，单字合法陷阱误报率 = 0。

### 4.2　联网核查（`ADR 0021`、`T-541`、`T-542`）
- **现在怎么做**：通读遍常抽断言并打 0–100 必要度分 → 编辑按必要度分档选择（取消 100/200/300 数字档）→ 排序分批联网（服务商自带搜索或外部搜索）→ 三类结论入库跨卷复用。痛点：不同章、不同模型的 0–100 自由打分不可比。
- **建议用什么**：**四维分项清单算分 + 断言归一化去重键 + 证据片段逐字对齐 + 权威源分级权重**。
- **步骤与参数初值**：
  1. 必要度改由模型填 4 项离散档（后果 0/10/20/30、可查性 0/10/20/25、非虚构陈述 0/15/25、非常识 0/10/20），Rust 求和得 0–100；初值高必要 `≥80`、中高必要 `≥60`【待测】；
  2. 断言去重键：规范化（去标点空白 + 实体别名归一 + 数字统一阿拉伯数字）+ `blake3` 哈希，跨章/跨卷复用前先核对核心主谓宾与数字未变；
  3. 外部搜索每条断言生成 1–2 个不含稿件私密长句的短检索词，每 5 条断言合并一次判断，每条搜索摘录截断上限 1,200 汉字防挤占；
  4. 三类结论有效期初值【待测】：历史/固定出版物事实 `长期有效`，在世人物职务/机构数据/政策法规 `180 天`，权威源失效未决 `7 天` 后允许重查。
- **怎么测**：用合成非虚构样章（埋入 20 条真、20 条假、10 条查无实据、15 条小说虚构台词陷阱）在 `E` 测四维算分排序的 NDCG@20、虚构台词过滤率（目标 ≥98%）与不同模型间分数一致性（Spearman ρ ≥0.75）。

### 4.3　引文定位与返稿对齐（`ADR 0008`、`ADR 0012`、`T-003`、`T-540`）
- **现在怎么做**：段落配对用唯一指纹 → 锚点间按顺序+相似度（初值 0.6）配对，识别拆并段与移动；逐字比对用 `similar`，分词用 `jieba-rs`，关键词用 `aho-corasick`。
- **建议用什么**：**四级渐进段落对齐（含 Patience/Myers 锚点 + 字符 2-gram Dice/LCS 相似度 + 拆并段动态规划）+ 严格分级引文模糊定位**。
- **步骤与参数初值**：
  1. **段落对齐**：Level 1 精确规范指纹且全书唯一（长度 `<8` 汉字的短段不单独作跨章移动锚点，防“好的。”“他说：”乱飘）；Level 2 锚点区间内用 **Myers/Patience diff**（`similar` 原生支持）配对高相似段（字符 2-gram Dice 相似度初值 `≥0.60`【待测】）；Level 3 检测 **1→2 拆段与 2→1 并段**（将相邻两段拼接后算相似度，若拼后相似度较单段提升 `≥0.15` 且总相似度 `≥0.70` 则判拆/并）；Level 4 同指纹多处且前后两段上下文仍无法消歧的，严格进“待重定位”，绝不瞎猜。
  2. **引文定位（`check.quote_verify`）**：Exact 逐字命中（允许批量采纳）→ Normalized 宽松命中（仅放宽全半角空白、直弯引号差异，记为“宽松匹配”，**禁止批量采纳**，对齐 `ADR 0008 第 7 条`）→ 段内多处命中时结合前后 8 字上下文锚点消歧，仍不唯一则标“未能唯一定位”。
- **怎么测**：按 `OQ-95` 造 9 类成对返稿（错字、改年龄、删“不”、爱→恨、挪章、重复短句、拆段、并段、整段重写），测量配错率（目标 <1%）、歧义误挂率（目标 = 0）与否定词识别精确/召回率（目标 ≥95%）。

### 4.4　文风与全书统一（`ADR 0010`、`ADR 0011`、`ADR 0013`）
- **现在怎么做**：通读遍记文风观察与口语豁免线索，细查带口语豁免；规则树按字面匹配带入。
- **建议用什么**：**程序化文体统计画像（零模型花费）+ 角色对话语体聚类档案**。
- **步骤与参数初值**：
  1. Rust 在导入/分章时免费算出每章的基础文体特征：平均句长、对话占比（引号内字数/总字数）、高频标点（叹号/省略号每千字密度）、第一/三人称代词分布；
  2. 若某章与全书均值偏离超过 `2.5σ`（例如突然视角从“我”滑到“他”或对话占比骤变），自动作为线索喂给树形 Reduce，提醒模型核查“是叙事视角有意切换还是写串了”；
  3. 专名/译名/数字全书统一：直接对所有 `entity_mentions` 和高频人名地名变体做**全书变体频次表**（如“张三”出现 84 次、“张山”出现 2 次，且编辑距离 = 1、拼音相同），零模型直接标出高置信笔误候选！
- **怎么测**：在合成长稿中埋入 10 处人名一字笔误（同音/形近）和 3 处人称视角意外漂移，测纯程序候选召回率（目标 ≥90%）与复审后误报率（目标 <10%）。

### 4.5　审稿打分（`ADR 0017`、`FR-DOC-051`、`E-4`）
- **现在怎么做**：模型交 5 项档位（卓越/优秀/合格/薄弱/不宜）+ 细位（低/中/高）+ 正反证据，程序按固定刻度换算（每项 20 分，总分 100），高风险未人工复核禁止选“推荐出版”。
- **建议用什么**：**保留现有程序算分骨架，补齐“合成阶梯锚点（Few-shot Anchors）+ 证据数量与扣分对应硬校验 + 偏移防漂移”**。
- **步骤与参数初值**：
  1. 提示词里给 5 项评分各配 1 条“合格 vs 优秀”边界锚点样例（来自合成样章，不含真书稿）；
  2. 程序硬校验：若某项给出“薄弱/不宜”，证据列表必须含至少 `2 条`经 `check.quote_verify` 通过的负面证据（或跨章硬伤），否则降格标“依据不足待复核”，绝不无据压分；
  3. 校准偏移（`check.score_compute` 的中位数偏移）：样本数 `<5` 本书时强制偏移 = 0，单次最大偏移幅值限 `±1.5 分/项`【待测】，防止早期少数书把尺子拉歪。
- **怎么测**：同一本公开样书在同模型下跑 5 次（温度 0–0.2），检验总分标准差 `σ ≤ 2.0 分`、五项档位一致率 `≥ 85%`；注入无证据差评反例，验证程序拦截。

### 4.6　书系（`ADR 0018`、`T-532`）
- **现在怎么做**：各卷事实表汇总成书系档案，按卷记时点，新稿对齐已出版卷，拿不准不合并，跨卷复用严守逐卷授权。
- **建议用什么**：**双时态实体演化链 + 保守跨卷 Blocking + 卷级状态单调性校验**。
- **步骤与参数初值**：
  1. 书系实体维护 `series_entity_states(series_entity_id, vol_no, is_published, attr_key, attr_val, origin_book_id, origin_para_id, intentionally_changed)`；
  2. 跨卷实体对齐仅对“完全同名”或“同姓+高相似度别名”进入灰区，且**强制带两卷的出场简介与关系边**交模型判定，无明确共指证据一律不合并；
  3. 跨卷核对先由程序比对“本卷事实表 vs 书系已出版定论”筛出冲突属性（跳过已标 `intentionally_changed` 且 `vol_no ≥ 改定卷` 的条目），再取回两卷原句双头核对；
  4. 移出一卷时按 `origin_book_id` 事务级联删除，0 模型调用。
- **怎么测**：构造 3 卷合成书系（含正常年龄增长、第 2 卷死亡第 3 卷复活、同名不同人陷阱、编辑标“有意改动”、移出第 2 卷），验证矛盾精准命中且同名陷阱零误合。

### 4.7　资料库检索（`FR-REF-04`、`T-521`）
- **现在怎么做**：本机提取全文建索引，按字词检索，连接低档模型时可选扩词和重排；精确取回原文后才能引用。
- **建议用什么**：**SQLite FTS5 双表（`jieba-rs` 搜索模式预分词 BM25 + `trigram` 子串兜底）+ RRF（$k=60$）融合 + 父子段落上下文回扩 + 可选低档 LLM 列表重排**。
- **步骤与参数初值**：
  1. 资料导入按自然段/小节切分（目标 300–600 字/子块，记父节 ID 与标题路径）；
  2. 写入两张 FTS5 虚表：`lib_fts_seg`（`tokenize='unicode61'`，写入 `标题路径 + 空格拼接的 jieba cut_for_search 分词结果`）与 `lib_fts_tri`（`tokenize='trigram'`，存原文）；
  3. 查询时：同时查 `lib_fts_seg`（取 BM25 Top 30）与 `lib_fts_tri`（查询词 ≥3 字走 `MATCH` Top 30，2 字词直接靠 `lib_fts_seg`），用 RRF（$k=60$）融合取 Top 15；
  4. 若开低档模型重排：只发 Top 15 的片段（每段 ≤400 字）做 1 次列表重排取 Top 5，回扩所属完整段落供精确取证。
- **怎么测**：建 50 份中英文混合公开资料（含 PDF 文本、DOCX、TXT，总计约 200 万字），设计 60 个测试问句（含 2 字专名、模糊长句、精确引语），测 Recall@5 与 Recall@15 及单次查询延迟（目标本地检索 <50 ms）。

### 4.8　总管规划与多代理（`ADR 0031`、`ADR 0033`、`T-404`、`T-560`）
- **现在怎么做**：`ai7-agent` 产声明式 `WorkOrder` 树，只持轻量摘要，子任务原始发现直落 `findings`，触物理容量轻量换场；多轮工具循环走接口直连（A 轨）；无步数/用量硬顶，靠 `RepeatGuard` 无进展止损。
- **建议用什么**：**确定性进展向量（Progress Monotonicity）+ 分层上下文压缩（Tiered Compaction）+ 结构化工具结果裁剪**。
- **步骤与参数初值**：
  1. **无进展止损量化**：每轮维护进展四元组 `(covered_para_union_count, resolved_open_questions_count, new_verified_findings_count, new_artifacts_count)`；连续 `3 轮`【待测】四元组无任何正向增量（或工具参数哈希与前轮完全重复），`RepeatGuard` 立即止损并向编辑报告卡住原因；
  2. **分层上下文压缩**：工具返回的超长列表在进对话前截为“前 5 条预览 + 总条数 + 库查询句柄”；当对话估算长度达所选模型有效窗口的 **60%**（按模型保守有效窗而非物理上限算，如 128K 模型取 ~60K tokens【待测】）触发轻量换场：保留系统锚点 + 最近 4 轮原文 + 库内当前状态摘要卡。
- **怎么测**：构造 4 类死循环/膨胀反例（重复查同一空检索词、28 万字全书专项产 2,000 条发现、子任务反复超时、长对话 30 轮），验证主对话输入呈线性不滚雪球、无进展 3 轮内止损。

### 4.9　提示词与配方改进（`ADR 0032`、`T-414`、`T-531`）
- **现在怎么做**：26 算子纯静态校验（无 V8 预算组），v0.9 首发人看同稿同条件对照单拍板，自动四组对照与免确认试用后置；五步可重入退版。
- **建议用什么**：**保持 v0.9 首发务实分期；在对照单与后置体检里引入“配对检验 + 硬红线否决器”**。
- **步骤与参数初值**：
  1. 同稿同条件对照单固定展示 6 项确定性指标：埋错召回变化、陷阱误报变化、引文核对通过率、跨章矛盾命中数、人工编辑采纳/返工率、效率参考（新读/缓存/输出/耗时）；
  2. 任何一条硬红线退步（引文核对失败率上升、硬伤漏检、对外泄底）在对照单标红置顶，阻止推荐；
  3. 未来启用自动四组对照时，样本量需达到至少 `≥15` 个独立章/书单元才做符号检验（Sign Test），彻底告别“5 本 4 胜”的伪显著性。
- **怎么测**：用合成回归集模拟“改好提示词”“改坏漏硬伤”“暗改写权限越界”“拆小改动绕审”四类候选，验证静态门与对照单判别 100% 准确。

### 4.10　从编辑处置里学（`ADR 0019`、`T-530`）
- **现在怎么做**：程序聚合同类处置（初值 3 次）→ 中档模型归纳为待确认规则建议；后台主动学习归纳表达习惯（严禁进入找错与判定）；移除实耗信号。
- **建议用什么**：**程序化聚类聚合（精确键 + 编辑操作差分）+ 贝叶斯置信收缩（防小样本过拟合）+ 时间衰减与反转自动撤回**。
- **步骤与参数初值**：
  1. 规则建议聚合键：`(category, normalized_original_phrase, normalized_replacement_or_reject, rule_or_skill_id)`；触发条件不仅看次数 `≥3 次`，还要求**同类接受/拒绝一致率 ≥80%**（如某写法接受 3 次、拒绝 3 次则不提规则建议，而是标“上下文依赖”）；
  2. 主动学习提取“表达习惯”时，采用**拉普拉斯平滑置信度** $\frac{k+1}{n+2} \ge 0.75$ 且有效证据 `n ≥ 5`（分布于至少 `≥2` 个不同章节，防止单章特殊语境污染全书习惯）【待测】；
  3. 一旦编辑连续 `2 次` 驳回或回改受某条习惯影响的拟改建议，自动将该习惯降权并提示停用。
- **怎么测**：构造模拟处置流（连续拒绝某方言词 3 次、某写法一半接受一半拒绝、单章 5 次集中修改、撤销处置回滚），验证规则建议触发精确且不污染找错步。

### 4.11　存储备份与两库合并（`ADR 0006`、`ADR 0007`、`T-104`、`T-206`）
- **现在怎么做**：SQLite WAL、单写队列高低优、每书一库 + 本社库、跨平台备份包带清单和哈希、恢复后未完外发转“已中断（从备份恢复）”。
- **建议用什么**：**`blake3` 内容寻址校验 + SQLite Online Backup API 原子热备 + 追加式事件日志（CRDT-lite / ULID）做两库合并**。
- **步骤与参数初值**：
  1. 导出备份禁止直接拷贝正在写入的 `.db`/`.db-wal` 文件，统一用 SQLite `VACUUM INTO` 或 Online Backup API 生成一致性快照，再用 `zstd`（BSD 许可，压缩率与速度俱佳）打包并写 `manifest.json` + 每文件 `blake3` 哈希；
  2. 所有实体主键使用 **UUIDv7 / ULID**（单调有序、全局不撞号），处置记录与规则版本采用**只追加（Append-Only）+ 逻辑时钟/版本号**，两台电脑合并同一本书时：追加型记录按主键幂等并集，正文/规则冲突项走三方比对（基于最近共同版本）明确列出交编辑裁决，不静默覆盖；
  3. 单写队列配置 `PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;`（Mac 另加 `PRAGMA fullfsync=ON`），与 `verification.md 第 7 节`一致。
- **怎么测**：在 `verification.md` 的 VFS 同步点丢写模拟、Win↔Mac 备份往返、两台机器并发修改同一本书不同章节与同一段落的合并用例上验证零损坏、零静默覆盖。

### 4.12　Word 往返（`ADR 0003`、`NFR-COMPAT-03`、`T-202`、`T-203`）
- **现在怎么做**：纯 Rust 实现 `.docx` 导入导出（`.doc` 转换后走同路径），保留段落、样式、脚注、表格、图片、修订与批注，未编辑段落行内格式不变。
- **建议用什么**：**基于 `zip` + `quick-xml`（MIT）的“原件 XML 骨架保留 + 差量节点修补（DOM Patch）”策略，而非破坏性全量重写**。
- **步骤与参数初值**：
  1. 导入时完整保存原始 `.docx` 归档，建立 `para_id ↔ w:p` 路径索引；表格、图片、域代码、复杂公式等 AI7 不编辑的 OOXML 节点作为**不透明保留块（Opaque Pass-through）**挂接在锚点上；
  2. 导出时，以原始 `.docx` 的 `document.xml` 为底板：**未修改的段落原样复制其 `<w:p>` XML 字节**（保证 100% 字体/缩进/行内样式无损）；仅对有改动或挂了修订/批注的段落做**最小 Run（`<w:r>`）拆分**，用 `similar` 算字级 diff 插入 `<w:ins>`/`<w:del>`，并用唯一整数 ID 精确配对 `<w:commentRangeStart>/<w:commentRangeEnd>/<w:commentReference>` 并同步更新 `comments.xml` 与 `[Content_Types].xml`；
  3. 导出前必过独立 XML 良构性与关系表（`.rels`）完整性自检。
- **怎么测**：用 `P-4` 封存的 Word 保真样例库（含跨 Run 批注、嵌套修订、脚注、表格、图片、超长拆段还原），自动化解包核对 OOXML 节点与净稿文本摘要，外加真机 Word 打开零“需要修复”弹窗。

### 4.13　编辑器与标记（`ADR 0004`、`ADR 0008`、`ADR 0026`、`T-205`）
- **现在怎么做**：Preact 11 + ProseMirror，页面切离用 `hidden` 保活，标记栏只处理视野内条目，位置由服务单方按 UTF-16 算。
- **建议用什么**：**区间树 / 按段落分桶的有序区间索引（Interval Index）+ 虚拟滚动标记栏 + 停顿防抖（Debounce）重排**。
- **步骤与参数初值**：
  1. 前端按 `para_id` 分桶存放当前窗口标记（每段内按 `start_utf16` 排序），渲染 ProseMirror Decoration 时**只遍历当前可视视口（Viewport ± 1 屏缓冲区，约 ±800px）内的段落**，确保 5,000 条标记下按键复杂度严格为 $O(k_{\text{visible}})$ 而非 $O(N)$；
  2. 标记栏卡片的垂直防重叠布局（贪心向下推挤算法）只在视口变化或输入停顿 `120 ms`【待测】后重算一次；输入法 `compositionstart` 至 `compositionend` 期间冻结标记栏重排与远程版本覆盖，组字结束统一对位；
  3. 位置推移：编辑本地先做乐观偏移映射（ProseMirror `StepMap`），服务确认回执到达后按版本号校平。
- **怎么测**：在 `web/tests/` 用 Playwright（Chromium + WebKit）跑 100 条 vs 5,000 条标记按键/组字/滚动耗时比值（要求单事件 <16.7 ms、两档差异 <10%），叠加输入法组字期间到达远程推送的竞态用例。

### 4.14　录制回放（`ADR 0022`、`T-301`、`T-800`）
- **现在怎么做**：按调用种类+技能+窗口内容标记匹配回放，不绑死请求字节；格式升级写升级函数；标注五种回放级别；生产严禁留原始报文。
- **建议用什么**：**分层语义匹配键 + 规范化结构快照（Canonical Hash）+ 故障注入矩阵**。
- **步骤与参数初值**：
  1. 回放索引键：`blake3(call_kind | skill_id | target_span_hash | normalized_upstream_digest)`，与提示词措辞哈希解耦存储，命中后自动计算并标注回放等级（逐字/改措辞/升级函数/派生/合成）；
  2. 升级函数写成纯函数 `fn upgrade_vN_to_vM(raw: Value) -> Result<Value, Incompatible>`，必须配正反单测；
  3. 故障库覆盖 7 类真实录制/构造样本：429 带 `Retry-After`、429 带 `resets_at`、429 无 `resets_at`、402 余额不足、输出半截断 JSON、HTTP 200 流中断（结果不明）、跨源 302 重定向。
- **怎么测**：改一条提示词措辞验证回放全绿且正确标“提示词有改动”；改一个必填输出字段验证未写升级函数时测试明确报错而非悄悄通过。

### 4.15　任务调度与限额（`ADR 0009`、`ADR 0020`、`T-402`、`T-403`）
- **现在怎么做**：统一 `WorkOrder` 树、`Attempt`/`Subscription` 解耦、全局并发节流（初值 4）、五类服务端拒单恢复契约、带 `resets_at` 的持久化定时继续（`+60s` 偏移、`+10min` 宽限、同池原子探路锁）。
- **建议用什么**：**按 `quota_pool_id` 分桶的 AIMD 自适应并发控制 + Full Jitter 指数退避 + 持久化状态机（单向 DAG 转移）**。
- **步骤与参数初值**：
  1. **并发节流细化**：在全局并发上限（初值 `4–6`【待测】）之下，按 `quota_pool_id / login_slot` 独立控并发（接口直连默认 `4`，官方 CLI 槽保守默认 `2` 防触发订阅短时并发风控【待测】）；
  2. **短时 429 退避**：优先遵从服务端 `Retry-After`；缺失时用 Full Jitter 退避 `rand(0, min(60s, base_2s * 2^attempt))`，并保持 `ADR 0020`“至多自动重试 1 次”的防浪费铁律；
  3. **定时继续恢复**：保持 `continue_at = resets_at + 60s + rand(0..15s)`（加 0–15 秒小抖动防多用户整点撞车），单条并发 1 探路成功后逐步恢复并发（1 → 2 → 目标并发）。
- **怎么测**：二层受控回环服务器验证同池双任务并发撞单仅发 1 次、429 重试总到达 ≤2 次、收件后断连到达 = 1 且挂起“结果不明”、精确定时器+巡检+手动重试并发抢锁只发 1 条探路。

### 4.16　评测（`ADR 0022`、`ADR 0024`、`T-302`、`T-802`）
- **现在怎么做**：五本公开样本埋错与陷阱 + 当代合成样章（离线）+ 匿名盲评 + 重复归零与黄金观测隔离回归。
- **建议用什么**：**四维自动化离线评测套件（埋错召回 + 位置均匀性 + 引用忠实度 + 实体归并纯度）+ 双向交换 LLM 裁判辅助**。
- **步骤与参数初值**：
  1. **合成当代长篇 Golden Set**（纯自拟，绝不源自真实来稿）：至少 1 篇小说（≥10 万字）+ 1 篇非虚构（≥8 万字），在 10%/30%/50%/70%/90% 五个位置区段**等量埋错**：机械硬伤 60 处、合法方言/专名陷阱 40 处、跨章显性矛盾 20 处、跨章隐性逻辑矛盾 15 处、可查真假断言 40 条、人工标定人物别名金标准 30 组；
  2. **核心门槛指标**【待测后定基线】：逐字引文定位率（Citation Groundedness）`≥98%`、中段 vs 首尾召回衰减差 `≤10%`、实体归并 Cluster Purity `≥95%`（宁漏勿错合并）、重复发送与黄金隔离违规数 `= 0`；
  3. 若在 `ai7-lab` 对报告/衍生文章跑自动裁判，强制执行 **AB / BA 交换顺序各评一次**，仅在两次胜负一致时计胜，消除位置偏置（Zheng 等，NeurIPS 2023）。
- **怎么测**：每次更改出厂起手式、切块参数或默认模型，在 `ai7-lab` 跑一遍 Golden Set 并输出与上版对比表；托管 CI 只跑离线回放与确定性指标，真实模型评测只在主开发机按授权跑。

---

## 5　和现有设计冲突的地方（按编号列明）

以下逐条标出本报告建议与现有 `docs/0.9/` 设计文档或 `tasks/cards/` 的冲突点、冲突性质及处理建议：

| # | 冲突位置（ADR / 任务卡） | 现有设计怎么写 | 本报告建议（建议改 / 补强） | 冲突性质与影响 |
| --- | --- | --- | --- | --- |
| 1 | **`ADR 0010 第 3、5 条`**、**`FR-REV-001/005`**、**`T-416`** | “全书级连贯深读按所选模型物理容量尽量整本连贯直读；超出单次物理容量时按卷、部或最少大块连贯接力”。 | **【建议改】** 不要以“模型标称物理容量”作切块上限；默认按 **8K–12K 汉字宏切块 Map + 本地确定性 Shuffle + 树形 Reduce**，仅对 ≤3.5–5 万字短稿直读，把“整本/大卷直读”降为 `E-5` 盲评备选对照。 | **直接冲突**。影响 `ai7-reading` 编排与 `T-416` 验收口径，但不影响 `ADR 0033` 无客户端硬顶原则（这是质量最优工作区，非拦截上限）。 |
| 2 | **`ADR 0010 第 2、5 条`**、**`T-416`** | 步骤表顺序是先“分段细查（带本章底账与口语豁免）”，后“全书级连贯深读（更新全书底账）”。 | **【建议改】** 首次全面审阅时，**先跑 M2 深读 Map 抽取建出本章底账与口语豁免，再跑 M1 分段细查**（本地零花费初筛可与 M2 并行），否则首次细查根本没有本章底账可带！ | **逻辑先后冲突**。只改 `ai7-reading` 默认起手式步骤顺序，改动极小、收益极大。 |
| 3 | **`ADR 0010 第 5 条`**、**`ADR 0011 第 4 条`**、**`T-412`**、**`T-416`** | 汇总与跨章核对由高档模型直接对比各章条目文本产出矛盾候选；事实表是自由文字每条约 150 字。 | **【建议改】** 把事实表升级为 SQLite 结构化多表（实体 + 双时态状态变化 + 关系边 + 未决线索），**在调模型汇总前增加零花费 Rust 确定性矛盾预筛**，与树形 Reduce 互补。 | **数据模型升级（补强型冲突）**。需在 `T-412`/`T-416` 增加结构化表结构与预筛算子，仍在 `ai7-archive`/`ai7-reading` 职权内。 |
| 4 | **`ADR 0012 第 2–7、12 条`**、**`T-412`**、**`T-540`** | 改稿后主要按章级百分比（2%/5%/20%）+ 关键词命中判四级，跨章牵连范围较粗，全书更新发全部改动段与旧结论。 | **【建议补强】** 保留三档框架，补充 **`dependency_edges` 脏节点传播**，精确算出受牵连实体与树路径；对纯文笔改动（结构化事实 Delta 为空）跳过跨章事实重核。 | **兼容增强**。不推翻 Owner 2026-12-24 拍板的三档规则，只让“受牵连章/结论”的判定更精准省钱。 |
| 5 | **`ADR 0021 第 2–3 条`**、**`FR-REV-103`**、**`T-541`** | 模型直接输出 0–100 必要度整数分（文档自身在“后果”段已指出跨章跨模型可能不可比）。 | **【建议改】** 模型输出 4 个带明确锚点的离散子项分，由 Rust 程序确定性求和得 0–100，消除模型主观分数漂移。 | **接口字段微调**。与 `ADR 0017`“模型交档位、程序算分”完全同构，改造成本极低。 |
| 6 | **`FR-REF-030`**、**`T-521`** | 资料库检索只写“在本机按字词进行”，未指定中文分词与双路融合方案。 | **【建议补强】** 明确在 `ai7-library` 落地 **SQLite FTS5 结巴预分词 BM25 + Trigram 双表 + RRF（$k=60$）**，避免直接踩 `unicode61` 或裸 `trigram` 的中文坑。 | **无冲突，纯落地补全**。仅依赖已在白名单中的 `rusqlite`（FTS5）与 `jieba-rs`。 |
| 7 | **`ADR 0012 第 14 条`（核查后无冲突）** | 已定：不带本地向量模型、NER 等本地模型。 | **维持不改**。仅建议在 `OQ-95` 与 `T-521` 留明清晰重议门槛（若返稿整段改写配对错率 >10% 或大资料库 BM25 召回不达标，后续版本再考虑可选下载 `bge-small-zh-v1.5` INT8 ONNX）。 | **无冲突**。 |
| 8 | **`ADR 0015` vs SLIDERS 原方案（主动避让）** | 严禁模型生成并执行任何代码/SQL。 | SLIDERS（NeurIPS 2026）原论文靠编码代理生成 SQL 对账，**明确不照搬其代码执行部分**，只吸收“关系表对账”思想并用编译期纯 Rust 算子实现。 | **已规避冲突**。 |
| 9 | **`ADR 0020 第 12 条`**、**`T-402`、`T-403`** | 短时限流重试退避未明确写随机抖动（Jitter）；全局并发节流未区分 A 轨与 C 轨槽位并发。 | **【建议补强】** 退避加入 Full Jitter；定时继续 `+60s` 加 `0–15s` 随机抖动；按 `quota_pool_id / login_slot` 细化并发（如 A 轨 4、C 轨 2【待测】）。 | **无冲突，纯稳定性加固**。 |

---

## 6　没查到、没把握的

为避免盲目乐观，把本次调研中**查不到一手实证、或跨语言/跨条件外推存在真实不确定性**的地方如实摊开：

1. **所有长文算法基准几乎缺乏“当代中文长篇出版书稿（10 万–100 万字）”的一手数据（最大不确定点）**：
   - Lost in the Middle、RULER、NoLiMa、NovelQA、SLIDERS、RAPTOR、GraphRAG、ALCE、FActScore、Let Me Speak Freely 等论文的核心数字绝大部分来自**英文短/长文、维基百科、科研论文或财报**；只有 InfiniteBench（含 `Zh.QA`）、DetectiveQA（含中文推理小说）与少量中文评测涉及中文长文，且均不是真正的“当代出版编辑精编审稿”场景。
   - **因此，H-MSR 宏切块（8K–12K 字）在当代中文长篇小说/非虚构上的最优块长、M2 抽取用中档还是高档模型不丢伏笔、以及与“大卷直读”的真实盲评胜负，目前全是【推断】和【待测】**，必须在里程碑 `E-5` 用真实模型跑公开长篇与合成当代长稿拍板。
2. **三家官方客户端（`claude`、`codex`、`agy`）的实测能力边界尚未验证**：
   - 官方文档证实 `claude -p --json-schema` 与 `codex exec --output-schema` 存在，但 **`agy` 官方客户端是否原生支持结构化 Schema 约束、三家在中文 1 万字以上 `stdin` 输入下的稳定度、流式截断行为、以及时段限额拒绝回执里到底是否稳定返回可解析的 `resets_at`**，本次公开文档检索未能全部核实，必须在 `E-7` 真机实测。
3. **程序化实体归并（ER）与矛盾规则预筛在“强文学性/多叙事视角/倒叙插叙”中文小说里的误报率【待测】**：
   - 非虚构和线性叙事小说里，时间线算术、年龄单调、人物生死规则非常有效；但遇到**倒叙、双线并行、不可靠叙述者、人物化名/昵称/古今称谓混杂**的文学小说时，确定性规则可能产生较多假矛盾候选（虽有双头回原文核对兜底，但会增加 Verify 调用次数）。这需要在 `E` 阶段用《儒林外史》及合成倒叙样例实测调参。
4. **未查到单一专名论文的几个关键词**：
   - 如第 3 节如实注明：**`Open References Tracking`**、**`Read-only Context Anchor`**、**`Multi-view Partitioning`**（在 LLM MapReduce 语境下）、**`State Delta Extraction`**、**`Drill-down Verification`** 均未在 arXiv / ACL Anthology 查到以该确切名称为题的单一奠基论文，属于工程设计模式或散见于多个相邻研究的概念；本报告未强行替它们“补造出处”。
5. **火山方舟（豆包）与国内多家模型商的细粒度缓存/批处理计费细节**：
   - 公开文档确认火山方舟支持隐式缓存、Responses API 显式缓存及异步批量/Flex 推理，但具体各型号的缓存写入倍率、最小缓存 token 门槛与最新折扣阶梯随版本与活动频繁变动，且未找到统一稳定的公开静态表，须在 `R3`/`R4e` 接入各家档案时按控制台最新接口规范实测确认。
6. **返稿“整段重写”场景下纯字符配对（不用本地向量）的真实失效比例【待测】**：
   - `ADR 0012 第 14 条` 与本报告都判断 v0.9 不应引入本地向量模型；但如果真实作者返稿中“意思没变但整段彻底换词重写”的比例远高于预期，纯 2-gram Dice 相似度（初值 0.6）可能把本该配上的段大量打进“待重定位”。这一边界只能在 `E-5`/`OQ-95` 与后续真实试用反馈中实测确认。
