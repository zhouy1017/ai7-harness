# 服务商档案

一家一个 `<id>.json`，现在 17 家。结构照 `deepseek.json`，检查在 `tests/fast/providers/mod.rs`：

`cargo test --locked -p ai7-tests --test fast providers::`

程序把这些文件编进去照着发，读法在 `crates/ai7-model/src/profile/`。加一家或删一家，要同时改检查里和那里的清单。

## 怎么改一个数

- 只看服务商自己的官方页面（文档站、官方仓库），不凭记忆，不用第三方文章。
- `sources` 里记 `键: {url, read}`（`https` 网址和查阅日期），块里的 `src` 引用这些键；每个键都要有地方引用。重新查过就改日期。
- 页面写 `1M`、`128K` 记 1000000、128000；写了精确整数用精确的。同一家几页打架时记较保守的。
- `"未知"`：有这回事，官方页面没写清。要在 `unknown` 里记 `"/路径": {"pages": [查过的页的键], "note": "可不写"}`。
- `"厂商未提供"`：这家没有这个东西（只用于用量、错误、模型列表、查额）。
- `"模型密钥查不了"`：只用于 `balance.url`。官方有查余额的接口，但要另外的管理密钥或云账号（阿里、百度、火山、腾讯、xAI、MiniMax），`src` 指向那个官方页面；不写 `kind`、`fields`，也不记进 `unknown`。
- `verified` 默认 `"未验证"`；实测过写 `{date, what}`。

## 字段

- `id` 同文件名。`credential` 是凭据名，一般同 `id`，智谱两站必须不同。`site` 是 `国内站`、`国际站` 或 `不分站`。`billing.mode` 是 `按量` 或 `套餐`。
- `display_name`、`note` 给编辑看，用大白话；按量的说明以“按用量计费”开头。同一个模型在各家用同一个名字。
- `endpoints[]`，每种请求格式一项：
  - `format`：`ChatCompletions` `AnthropicMessages` `Responses` `Gemini`。
  - `base_url`：后面程序接 `chat/completions`、`v1/messages`、`responses`、`v1beta/models/...`，照此决定带不带版本段。
  - `auth`：请求头名（小写）和密钥前的字（`"Bearer "`，没有写 `""`）。
  - `headers`：固定要带的 `{name, value}`，官方写明必填的和示例里带的都写上（如 `anthropic-version`），程序不另外补；每个对话一个编号写 `"{session}"`，程序名写 `"{program}"`。
  - `output_limit_field`：输出上限的参数名，嵌套用点。
  - `cache`：`mode` 为 `自动`、`显式标记`、`两者` 或 `无`；`marker` 是请求里要写的字段名，不用标写 `"无"`。
  - `usage`：`fresh`（新读，含写缓存）、`cache_read`、`output`（含思考）、`thinking`。值是相对应答 `usage`（Gemini 是 `usageMetadata`）的字段名数组，相加；前面带 `-` 的减掉。
  - `web_search_tool`：联网工具的名字，有模型在这种格式上自带联网时必须写。放进 `tools` 数组的写 `{type}`（接口要求时加 `name`）；写成请求体字段的写 `{field}`。只记名字，开关和子参数照官方页面。
  - `errors`：`rate_limit`、`balance`、`window`（时段、周、月额度）、`context_too_long`。每项 `{status}`，要看内容时加 `field` 和 `equals` 或 `starts_with`。`order` 是这四类比对的先后，`window`、`balance` 必须在 `rate_limit` 前面。`rate_limit` 的一条加 `needs_wait: true`：官方写明按天、按月的量用完也报这个码（Mistral 的 `1300`、OpenAI 的 `rate_limit_exceeded`）。
- `models[]`：`id`、`display_name`、`formats`、`context_tokens`、`max_output_tokens`、`effort`（每种格式 `{format, field, values, default}`，不支持写 `[]`）、`tools`（`true`、`false`；只有部分格式能调工具时写格式名单，有附加条件才行的格式不列入）、`web_search`（哪些格式自带联网搜索，没有写 `[]`）、`cache_min_tokens`（没有下限写 `"无"`）、`legacy`。
  - 某个模型和端点写的不一样时才写例外：`cache`（`[{format, mode, marker}]`）、`web_search_tool`（`[{format, type 或 field}]`），例外优先于端点。
- `model_list`：`url` 和 `format`（用哪种鉴权）。`balance`：`url`、`kind`（`<id>-balance`）、`fields`（`available` `currency` `remaining` `used` `limit` `granted` `topped_up` `resets_at` 到应答路径）。套餐有几层时段额度的不写 `fields`，写 `windows`：一层一项，`span`（`5小时` `每周` `每月`）加上面这些到应答路径。没有接口只写 `url: "厂商未提供"`。

## 读档案的程序要照做的

- 按 `errors.order` 一类一类比，先中的算数：几类常常同是 429，`rate_limit` 有时只写了状态码；装不下和余额也可能同一个状态码。
- `equals`、`starts_with` 比对前把应答里的值转成文字（腾讯、智谱的错误码可能是整数）。`starts_with` 不分大小写。
- `window` 或 `balance` 是“未知”的，额度用完和短时限流分不开，`rate_limit` 写了 `field` 也一样：服务商说了等多久才当限流，没说就按结果不明。所以官方归为额度的名字没收全之前，不要把“未知”改掉。
- 限流规则带 `needs_wait` 的，同样是说了等多久才当限流，没说就按结果不明；同一家别的限流规则不受影响。
- 应答里有、档案没写的不猜：错误按结果不明，用量记未知。
- 缓存标记：`显式标记` 都写；`两者` 只给 `models` 里登记过的模型写；其余不写。火山的 `caching` 要服务商存下内容，稿件不让存，也不写。
- `field` 相对应答整体；Mistral 的错误码在最外层的 `code`。`[]` 表示数组里任意一项。
