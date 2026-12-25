# 调研 02　map 阶段抽什么、怎么抽、把握怎么标

日期 2026-12-25。只是选型建议，没有改任何设计文件。文中“推断”指由来源推出来的，“待测”指要我们自己测的，“建议改”指现有设计里我认为该动的地方。

## 1　结论

1. 每个窗口发一次请求，回一个**扁平的 JSON 对象**：几个并列数组，每条自带证据位置。章归属、偏移、编号一律由程序算。
2. 能用服务商原生结构化输出的就用，但**永远不依赖它**：程序按条解析、按条校验，坏一条丢一条。
3. 不做通用三元组抽取（OpenIE）。用一张封闭的“状态记录”表加事件表，直接支撑归并、矛盾核对和时间线。
4. 指代、别名、伏笔都不另发请求，并进通读遍；程序只做逐字相同的合并，其余交给归并阶段裁定。
5. 相对时间和年龄：模型只填结构化的部件，换算、年龄推算和时间矛盾由程序算（区间约束网络）。
6. 把握不用分数，用有书面判据的三档，再由程序叠加可核对的事实得出“低把握”。LLMxMapReduce 的做法只能借鉴提示词写法，它没有证明分数可比。

## 2　逐项表

| 关键词 | 它是什么 | 一手来源和关键事实 | 合不合用 | 判定 | 理由 |
| --- | --- | --- | --- | --- | --- |
| Structured Outputs / Constrained Decoding（JSON Schema / Pydantic） | 让模型输出按给定 schema 生成 | [Claude](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)、[OpenAI](https://developers.openai.com/api/docs/guides/structured-outputs)、[火山方舟](https://docs.volcengine.com/docs/82379/1568221)支持；[DeepSeek](https://api-docs.deepseek.com/api/create-chat-completion) 的 `response_format` 只有 `json_object`。[Tam 等，EMNLP 2024 Industry](https://aclanthology.org/2024.emnlp-industry.91)：限定格式会让推理类任务变差（英文） | 合用，但各家能力不齐 | 改造后采用 | 当作“降低坏应答率”的手段，不当作保证。Pydantic 是 Python 库，Rust 里对应 serde + schemars |
| Open Information Extraction（OpenIE） | 不预设关系表，从句子里抽“主-谓-宾” | 中文有 SAOKE / [Logician](https://arxiv.org/abs/1904.12535)（句子级，百科语料） | 三元组关系词不归一，程序没法比对；长稿里数量很大 | 不用 | 归并和矛盾核对需要固定字段（推断） |
| Event Extraction / State Delta Extraction | 抽事件；抽实体状态的变化 | [ProPara，NAACL 2018](https://aclanthology.org/N18-1144/)、[OpenPI，EMNLP 2020](https://aclanthology.org/2020.emnlp-main.520/)（实体、属性、变前、变后，流程类文本）；[Kim & Schuster，ACL 2023](https://preview.aclanthology.org/setup/2023.acl-long.213)：实体状态追踪并非模型天然就会 | 合用 | 改造后采用 | 状态记录加事件表；状态演变由程序按时间串，不让模型心算整书 |
| Coreference Resolution | 判断哪些称呼指同一个人或物 | [BookCoref，ACL 2025](https://aclanthology.org/2025.acl-long.1197)：整书指代比短文难得多（英文）；[NovelCR，Findings ACL 2025](https://aclanthology.org/2025.findings-acl.268/)：含中文小说，基线离人类水平远；[中文小说人物指称归一，LREC-COLING 2024](https://aclanthology.org/2024.lrec-main.125) 用本地 BERT 类模型 | 做不到全自动准确；本地模型不带（ADR 0012 第 14 条） | 改造后采用 | 只做“人物与称呼归并”，不做逐个代词的链；拿不准就不合并 |
| Temporal Expression Normalization（ISO 8601 / Relative Timeline） | 把时间说法换成可计算的形式 | [HeidelTime 中文版，EACL 2014](https://aclanthology.org/E14-4026/)（规则，Java）；[EDTF / ISO 8601-2](https://www.loc.gov/standards/datetime/) 能表示不确定、约数、季节、开区间；[Test of Time，ICLR 2025](https://arxiv.org/abs/2406.09170)：模型时间算术不稳 | 借表示法，不引工具 | 改造后采用 | 小说多是相对时间，ISO 日期写不出“三天后”，要用锚点加区间 |
| In-Context Confidence Calibration（LLMxMapReduce，ACL 2025） | 在提示词里给打分原则和示例，让各块按同一尺度打分 | [ACL 2025 长文 1341](https://aclanthology.org/2025.acl-long.1341)、[arXiv](https://arxiv.org/abs/2410.09342)、[仓库](https://github.com/thunlp/LLMxMapReduce)。出处属实。细节见 §3.6 | 写法可借；分数本身不能信 | 改造后采用 | 只在英文问答类基准上测过下游得分，没测分数的校准度 |
| Open References Tracking | 记下前文提出、还没交代的事，后面关掉 | **没查到叫这个名字的论文或公认方法**。相邻工作：[CFPG](https://arxiv.org/abs/2601.07033)（预印本，“伏笔-触发-回收”三元组，用于生成不是审稿）；[FlawedFictions](https://arxiv.org/abs/2504.11900)（故事越长，情节漏洞越难查） | 需求真实，要自己定做法 | 改造后采用 | 做成一张程序管理的未决清单（§3.5）；ADR 0010 第 4 条的“未决问题接力”就是它 |

## 3　推荐方案

### 3.1　一次请求进什么、出什么

进（固定在前，为缓存）：固定说明、把握判据、技能、本书简报、匹配到的规则（带短号 `r1…`）；然后是已知人物表、未决清单（带短号）；最后是正文，每段带窗口内短段号 `p1…`。

短号由程序发、程序还原成永久段号。**模型不抄 UUID，不数字符偏移。**

出（通读遍；机械遍只出 `findings` 和 `claims`；建档遍不出 `findings`）：

```json
{
  "chapters": [{"ch": "c1", "summary": "", "notes": []}],
  "findings": [], "people": [], "facts": [], "events": [],
  "threads_new": [], "threads_update": [], "claims": [],
  "quotable": [], "style": [],
  "end": true
}
```

schema 约束（为了四家和三个客户端通用）：只用 object / array / string / integer / boolean / enum；全部字段 `required`；`additionalProperties: false`；嵌套不超过 4 层；不递归；不用长度、数值范围、`pattern`；“没有”用空串或 `-1`，不用 null；**schema 对所有窗口一字不变**（[Claude 文档](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)：改格式会使提示缓存失效），所以段号不能做成每窗不同的 enum。字段顺序上，理由排在结论前面（Claude 对必填字段、火山方舟都按 schema 顺序输出；对质量有没有帮助待测）。

### 3.2　数据结构

证据。模型交 `{p, quote, focus}`：`quote` 是能在该段里唯一定位的原话，`focus` 是其中真正有问题的几个字（没有就空串）。程序用现有的 `ai7_text::find_quote`：

```
定位(段, quote, focus):
  quote 在段内恰好一处 -> focus 在 quote 内恰好一处 -> (段号, UTF-16 区间, 逐字相符)
  多处 -> 记“待定位”，不取第一处
  没有 -> 该条隔离，计入“未能定位”（FR-REV-008）
```

这样不用在正文里逐句编号，也不让模型数句子。句号 `sN` 需要时由程序从区间反算（ADR 0008 同步条）。

**发现**（进 `findings`）：

| 字段 | 取值 | 谁填 |
| --- | --- | --- |
| `category` | 错别字、用词语法、标点数字、体例、称谓与名称、情节逻辑、时间、人物设定、事实存疑 | 模型 |
| `ev` | `{p, quote, focus}` | 模型给，程序核 |
| `related` | 0 到多个同样结构的证据（矛盾的另一头） | 模型 |
| `reason` | 一两句 | 模型 |
| `fix` | 替换 `focus` 的文字；没有就空串 | 模型 |
| `rule` | 请求里给过的规则短号；没有就空串 | 模型；空串由程序盖“未核实” |
| `sure` | `certain` / `likely` / `doubt` | 模型 |
| `finding_id`、稿次、子任务、模型、`low_confidence` | — | 程序 |

类别清单要和 ADR 0014 的内置类别对齐（OQ-07 未定），上表是初值。

**章条目里的记录**（进档案，只记事实，ADR 0011 第 1 条）：

| 数组 | 字段 |
| --- | --- |
| `people` | `key`（本次应答内 `n1…`）、`known`（已知人物短号或空）、`names[]`、`note`、`basis`、`ev` |
| `facts`（状态记录） | `who`、`attr`、`value`、`before`（变化前，没有就空）、`voice`、`time`、`basis`、`ev` |
| `events` | `gist`、`who[]`、`place`、`time`、`ev` |
| `quotable` / `style` | 位置加一句理由 / 一句观察或口语豁免线索 |

- `attr`：年龄、出生、身份职务、亲属关系、称呼、所在地、生死、伤病、持有物、外貌、籍贯出身、知情、其他。“其他”照收，只是不参与程序比对。
- `voice`：叙述、人物口中、回忆、梦或设想。**这是小说里避免假矛盾最关键的一个字段**：人物撒谎、记错不算书有矛盾。
- `basis`：`stated`（原文明写）/ `inferred`（推断）。
- 证据核对过后，档案里只存位置和段落内容指纹，不存引文（FR-REV-077）；发现里存核对过的原文（FR-REV-008）。
- 章归属由程序按 `ev.p` 推出，模型只在 `chapters[].summary` 上标 `ch`。
- 条目头按 FR-REV-081：最近依据的内容、上次整章读过的内容、格式版本、模型；ADR 0011 第 6 条另有技能版本。**建议改**：两处对齐成五样。

**断言**（进核查队列）：`{ev, claim, necessity(0–100), reason}`，照 ADR 0021 第 2、3 条。

归并阶段据此能做什么：按 `(人物, attr)` 分组，`voice=叙述` 且时间可比而 `value` 不同 → 矛盾候选 → 两端取原文交模型核对（FR-REV-011）。事件和 `time` 进时间约束网络。

### 3.3　时间和年龄

模型填的 `time`（事件和状态记录共用）：

```json
{"text":"三天后","kind":"relative",
 "cal":"unknown","era":"","year":-1,"month":-1,"day":-1,"season":"",
 "anchor":"e3","dir":"after","n_min":3,"n_max":3,"unit":"day"}
```

`kind`：`absolute`（公历或年号、农历的具体时间）、`relative`、`season`（那年冬天）、`age`（以某人年龄定时间）、`vague`。`anchor` 指本次应答内的事件短号、上一段接力带来的事件短号，或空（找不到就空，**不许猜**）。“几天后”这类由模型照原话留 `n_min/n_max = -1`，范围由程序查表。

程序做的事：

- **年号**换公元用随程序打包的小表（数据自己整理）。年号年与公历年在年头年尾差一点，换算结果一律给区间。
- **农历**第一版不换算，同历法内比较；历法不明不比。只有同一本书里公历、农历混用要对日子时才需要换算库（以后再说）。
- **汉字数字**由程序解析，沿用 `ai7-text` 自己的数字识别（ADR 0012 第 14 条）。
- **年龄**：叙事年 t、说 a 岁。周岁则生年 ∈ {t−a−1, t−a}，虚岁则生年 = t−a+1。没写明按并集 [t−a−1, t−a+1]。同一人各处的生年区间求交，交集为空才报候选。叙事年未知时改用相对天数做同样的约束。
- **时间矛盾**：每个事件一个节点，“B 在 A 后 n_min 到 n_max 天”就是一对差分约束，用简单时间网络（[Dechter、Meiri、Pearl，Temporal Constraint Networks，AIJ 1991](https://doi.org/10.1016/0004-3702(91)90006-6)）判断有没有负环（Bellman-Ford，O(点×边)，一本书几千个事件没有压力，推断）。有负环就把环上几条约束的原文位置一起交模型核对。它按约束算、不按叙述顺序算，倒叙不会误报。
- 初值表（待测）：一月 28–31 天；一年 365–366 天；“几天”2–9；“十来天”8–15；“半年”150–200；约数上下放宽两成。“冬天”取农历或公历冬季的并集。

时间矛盾只产候选，不直接成为标记：锚点填错是最常见的误报来源（推断）。

### 3.4　人物和称呼归并

- 顺序通读时带已知人物表（短号、本名、别称、一句身份），模型在 `known` 里指认。并行建档时不带，全交给归并阶段。
- 程序只自动合并两种：`known` 指向已有且称呼逐字出现过；完全同名且性别、辈分、生死没有冲突。
- 其余（别名、绰号、“老爷子”“她姐”、同名两人）列成合并候选，归并阶段分批裁定，可撤销；编辑的更正记录优先（ADR 0011 第 11 条）。
- 错合并比漏合并贵：错合并会造出大量假矛盾，拿不准就分着。
- 重名称谓用 `aho-corasick` 在正文里找出现位置，不靠模型报全。

### 3.5　未决问题（伏笔、悬念、没交代的指代）

```
thread { id(程序发), kind: 伏笔|悬念|约定|指代不明|待核数字,
         question, opened: 证据, people[], status: open|advanced|closed,
         history[]: {action, note, ev} }
```

- 模型只交 `threads_new`（kind、question、ev）和 `threads_update`（`id`、`action: advanced|resolved|unsure`、note、ev）。
- 程序：短号不认识 → 隔离；`resolved` 的证据核不上 → 不关；应答没提到的保持 open；关闭只追加记录不删除，稿件改到关闭证据时重开。
- 下一窗口带全部 open 项。装不下时，先带人物或名称在本窗正文里出现的，再带最近的；**没带上的记为“跨卷疑点未核”**（ADR 0010 第 4 条，段落已读和疑点已核分开记）。
- 并行的建档遍互相看不到清单，关闭动作放到归并阶段做。
- 读完全书仍 open 的，只作为“存疑”提给编辑，不算错、不扣分；覆盖不全时不提。

### 3.6　把握怎么标

**LLMxMapReduce 原文实际做了什么**（[论文](https://aclanthology.org/2025.acl-long.1341)、[仓库 V1 提示词 `config/qa_zh.yaml`、`qa.yaml`](https://github.com/thunlp/LLMxMapReduce/tree/main/LLMxMapReduce_V1/config)）：

- map 每块输出四项：提取的信息、分析、答案、置信度（满分 5）；无关就答 `[NO INFORMATION]`，后面丢弃。collapse 保持同样结构，reduce 按分数解决块间冲突。
- 打分规则：按“提取信息的完整性和可靠性，以及推理过程”打分。论文写的原则是：原文充分支持 → 高；模型推出来的 → 中；与原文无关 → 低。
- 示例原文（map、collapse、reduce 三处提示词都放同一段）：文本“Jerry今年18岁。他会游泳并且想成为一名运动员”，会游泳 5 分、将来成为运动员 3.5、将来成为游泳运动员 3、很强壮 3、会下棋 0、喜欢聊天 0。
- 效果（Llama3-70B-Instruct，InfiniteBench，英文为主）：总均分 68.66，对照 GPT-4 57.34。消融：去掉置信度校准，检索类 99.56→96.00、英文理解 41.23→39.18、代码 62.94→58.12、数学 91.43→90.00；两样都去掉时理解类掉到 25.93。
- **没有**：分数与实际正确率的对照、跨模型可比性、中文长稿结果。所以它只能说明“给判据和示例对归并有帮助”，不能说明分数可比。另外，口头置信度普遍偏高（[Xiong 等，ICLR 2024](https://arxiv.org/abs/2306.13063)，短题）。

**我们的做法**：

1. 固定前缀里写三档判据，各配两个中文审稿示例（用自拟内容）：
   - `certain`：只看所引原文和给定规则就能认定，换个编辑也会改。
   - `likely`：大概率是问题，但存在合理的另一种读法（方言、人物口吻、有意为之）。
   - `doubt`：要靠没给到的内容或书外知识才能定。
2. 程序算 `low_confidence = sure==doubt 或 basis==inferred 或 引文待定位 或（依赖的另一端在本窗之外）`。空来源单独盖“未核实”，不混进来。
3. 档位只用于排序、归并时的先后和“一键补查”，**永远不用来删条目**。
4. 块间可比靠同一份判据和可核对的事实；不同模型的档位不互相换算。上线前按模型测每档实际准确率。
5. 不做多次采样投票：要重复发请求，违背“不重复花钱”。

没有 logprobs 不是损失：直连一轨里有的服务商给（DeepSeek 有该参数），但客户端一轨没有，方案不能依赖它。

### 3.7　各通道的结构化输出

| 通道 | 官方支持 | 主要限制与坑 | 做法 |
| --- | --- | --- | --- |
| Claude API | `output_config.format` json_schema | [不支持递归、数值和长度约束，对象必须 `additionalProperties:false`](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules)；拒答或超长时可能不合格；与 citations 不能同用 | 原生 |
| OpenAI | `json_schema` + `strict` | [全部字段 required、嵌套 ≤10、属性 ≤5000](https://developers.openai.com/api/docs/guides/structured-outputs)；拒答不按 schema；超长为 incomplete | 原生 |
| DeepSeek | 只有 `json_object` | [提示里要有“json”和样例；可能回空白内容；会被截断](https://api-docs.deepseek.com/guides/json_mode)。[strict 工具调用是 beta](https://api-docs.deepseek.com/guides/tool_calls)，且思考模式下[强制指定工具返回 400](https://api-docs.deepseek.com/api/create-chat-completion) | `json_object` + 样例；不用 beta strict |
| 豆包 / 火山方舟 | `response_format` json_schema（[beta](https://docs.volcengine.com/docs/82379/1568221)） | 文档自己提醒生产慎用；不与 penalty 类参数同用；按模型清单支持 | 档案里按模型开关，默认开，失败退 `json_object` |
| 兼容网关（含转发 DeepSeek 的） | 不确定 | 可能忽略参数而不报错 | 按“无原生支持”处理，测连时探一次 |
| `claude` | [`--json-schema` + `--output-format json`](https://code.claude.com/docs/en/headless)，结果在 `structured_output` | [它靠内部工具 `StructuredOutput` 实现，不合格会自己重问，超限报 `error_max_structured_output_retries`](https://code.claude.com/docs/en/agent-sdk/structured-outputs)，即一次尝试可能花多次请求；与 `--tools ""` 同用是否正常**待测** | 用；失败记缺口，不由我们重发 |
| `codex` | [`exec --output-schema`](https://learn.chatgpt.com/docs/non-interactive-mode.md)、`-o` 取最后消息 | [schema 会套在中间消息上](https://github.com/openai/codex/issues/19816)，只能认最后一条；schema 规则大概同 OpenAI strict（推断） | 用，读 `-o` 文件 |
| `agy` | [`--json-schema`、`structured_output`](https://antigravity.google/docs/cli/headless.md) | Windows 下传文件路径；有[非终端下无输出的报告](https://github.com/google-antigravity/antigravity-cli/issues/76)，现状待核 | E-1 实测后定 |

本机只查了版本号和帮助：`claude` 2.1.357、`codex` 0.180.0 帮助里有上述参数。没有发任何模型请求。

顺带发现（属通道设计，建议交 E-1）：[`claude -p` 不带 `--bare` 会加载用户自己的钩子、MCP、CLAUDE.md](https://code.claude.com/docs/en/headless)，空目录挡不住用户级配置，稿件可能经过这些钩子。ADR 0020 第 10 条禁 `--bare` 是对的（它不读订阅登录），**建议**实测 `--safe-mode`（[CLI 参考](https://code.claude.com/docs/en/cli-reference)：停用自定义项、登录照常）。

### 3.8　解析和坏条目隔离

```
收应答 -> 查结束原因（拒答 / 超长 / 正常）
取文本：原生 structured_output；否则剥代码围栏，取最外层 { }
整体 serde_json 解析成 Value
  成功 -> 逐数组逐条反序列化成类型；失败的那条记隔离原因
  失败 -> 括号扫描（认字符串和转义），切出每个数组里完整的元素逐条解析；残缺的不补
逐条语义校验：短号存在、枚举合法、证据能定位、数值关系
超长截断 -> 完整条目先入库，只补缺（FR-REV-009、ADR 0020 第 12 条④）：
            缺哪些数组整段重要；末个数组按最后一条所在段之后续问
整份解析不出（含空白）-> 原样重问一次，仍不行记缺口
有隔离条目 -> 不重问，计数记入覆盖账
```

- **不用自动“修 JSON”的库**（`jsonrepair`、`llm_json`）：猜着补引号可能改掉内容。
- `end` 缺失或结束原因是超长，一律不算该窗口完成。
- 建议改：FR-REV-015 把“输出不完整”归为结果不明，FR-REV-009 和 ADR 0020④ 按截断补缺。应写清：收到带“超长”结束原因的完整回执属④，流中断属⑤。

### 3.9　窗口大小受输出长度限制

按 ADR 0011 的篇幅指引，每章约 800 字条目加 300 字笔记；5,000 字的章，光这两样就约占输入的两成，加上发现、状态记录和断言，输出/输入估 0.3–0.5（待测）。

```
窗口字数初值 = min(上下文可用量, 单次最大输出 token × 0.6 ÷ 输出比 × 每 token 字数)
```

以输出上限 32k token、比值 0.4、1 token 约 1 字（推断）算，约 4–5 万字。所以**读得进整本不等于一次写得出整本的条目**：ADR 0010 的“整本直读”在结构化产出上多半要分成几个大块顺序接力，或整本输入分几次按章要输出（靠缓存，花费更高）。两种都进 E-5 比较。

请求数随字数线性增长：`通读请求数 ≈ ⌈总字数 ÷ 窗口字数⌉`，另加截断补缺和至多一次重问。

### 3.10　分工和依赖

| 程序做 | 模型做 |
| --- | --- |
| 发短号、定位引文、算偏移和章归属、合并逐字同名、年号与年龄换算、时间网络、未决清单状态、解析和隔离、`low_confidence`、覆盖账 | 认人认称呼、写梗概、抽状态和事件、填时间部件、提发现和未决问题、判三档、断言打分 |

| 库 | 版本 / 许可（crates.io 2026-12-25 查） | 结论 |
| --- | --- | --- |
| serde、serde_json | 仓库已有 | 用 |
| [schemars](https://github.com/GREsau/schemars) | 1.2.3，MIT，在维护 | 推荐：类型与 schema 同源；它生成的内容要过一遍上面的通用子集（测试里比对）。备选：手写一份 schema 文件。由带锁文件的串行任务加 |
| jsonschema | 0.67.0，MIT | 不加，逐条反序列化够用 |
| [chinese-lunisolar-calendar](https://github.com/magiclen/chinese-lunisolar-calendar) | 0.2.5，MIT，[只覆盖 1901–2101](https://docs.rs/chinese-lunisolar-calendar/latest/chinese_lunisolar_calendar/) | 以后再说；古代题材超出范围 |
| [icu_calendar](https://github.com/unicode-org/icu4x) | 2.4.0，Unicode-3.0 | 以后再说；该许可不在白名单列举里 |
| 时间网络 | 自写几十行 | 不加图库 |

**换方案的条件**：某通道原生结构化的整份解析失败率仍高于 2%，或限定格式使找错召回比“先自由作答再转 JSON”低 5 个点以上 → 那一通道改两步（多花一次请求，需 Owner 同意）。

## 4　怎么测

样本：`SampleBooks/` 公开样书加自拟内容。埋入：错别字、称谓前后不一、年龄和日期矛盾、相对时间矛盾、收和不收的伏笔、陷阱（人物撒谎、倒叙、方言）。当代中文长稿的结论仍要靠自拟合成稿，古典和近现代样书代表不了（待测）。

| 指标 | 及格线建议（初值） |
| --- | --- |
| 整份可解析率（按通道） | ≥ 98% |
| 条目隔离率 | ≤ 2% |
| 引文一次定位成功率 | ≥ 97%，待定位单列 |
| 埋入错误召回 / 发现准确率 | 不低于“按类分开抽”的对照 |
| 陷阱误报 | `voice` 类陷阱零“确定错” |
| 三档准确率 | 单调递减，`certain` ≥ 90% |
| 别名错合并 | 主要人物零错合并 |
| 未决问题误关 | ≤ 5% |
| 时间和年龄换算 | 程序部分用单元测试全过 |

最便宜的对照组：同一批窗口，只在提示词里要 JSON（不传 schema、不给把握示例），用同一个解析器。再做两个单变量对照：去掉把握示例；不带未决清单。

## 5　和现有设计对照

一致：ADR 0010 的通读遍一次出齐、伏笔接力带位置锚点；ADR 0011 只记事实、带出处；ADR 0012 第 14 条不带本地模型（本调研没有发现足以重议的证据）；ADR 0016 依据由程序附；FR-REV-008、009、057。

缺：

- 发现和章条目的字段级结构还没定，T-410、T-412 的卡里也没有。建议在 T-412 开工前按 §3.2 定成契约（走 `CONTRACT_CHANGE_REQUEST` 或由主指挥写进卡）。
- `voice`（谁说的）和 `time` 结构在 ADR 0011 第 4 条里没有。
- 时间约束核对不在 26 个算子里（`check.fact_scan` 只扫文档草稿）。建议作为 `llm.judge_batch` 之前的本机步骤放进归并包。
- “低把握”在 FR-REV-057、061 里出现，但没有判定口径。建议用 §3.6 第 2 条。

建议改：

1. ADR 0021 第 3 条的必要度 0–100 分同样有跨块不可比的问题：加书面锚点示例，或改成和三个核查档对应的三级（随 E-5 定）。
2. ADR 0010：写明“单次输出长度”通常是通读窗口的实际约束（§3.9）。
3. ADR 0011 第 6 条与 FR-REV-081 的条目头字段对齐。
4. FR-REV-009 与 FR-REV-015 关于截断的归类写清（§3.8）。
5. ADR 0020 第 10 条：E-1 加测 `--safe-mode`、`--tools ""` 与 `--json-schema` 同用。

## 6　没查到、没把握的

- “Open References Tracking”没查到对应的文献，按一般需求处理。
- 中文长篇上，模型抽状态记录、认别名、填时间锚点的准确率没有一手数据。这是本方案最大的不确定点。
- 三档把握在各家模型上是否单调，全靠实测。
- 一次应答同时出发现、档案、断言，会不会比分开抽漏得多，待测（E-5 的“抽取稳定性”一并做）。
- 客户端结构化输出的实际行为（内部重问次数、与关工具同用、`agy` 非终端输出）只看了文档，没跑过。
- LLMxMapReduce 的表 1 从 PDF 提取文本时错位，本文只引用了正文里写明和能对上的数字。
- AIJ 1991 那篇时间网络论文凭既有知识引用，本次没有打开原文。
- 火山方舟各模型是否支持结构化输出的清单没有逐个核。
