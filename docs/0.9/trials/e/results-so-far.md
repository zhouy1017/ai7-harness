# 真实模型实验：到目前为止的结果

2026-12-25 记。全部记录、判据和原始数字在 [README.md](README.md) 和同目录的 `.json` 里，这一份只写结论和以后怎么接。

## 一、现在停在哪里

- **Owner 2026-12-25 决定暂停**，因为眼下的开发不靠它，第一个要用这些结论的是 T-400。
- **什么时候接着做：** Owner 收集到实际生产的参考资料（主要是能用的审稿报告样例）以后，连同报告的写法一起处理。T-400 开工前资料还没到，就问 Owner；不续就用现在的初值。
- **已花：** Claude 17.04 美元（上限 100），OpenAI 0.40 美元（上限约 7）。
- 现在没有任何程序会自己再发请求。

## 二、每项试了什么，结果如何

低档是 `claude-haiku-5-5`，高档是 `claude-opus-5-5`。稿件是公开样书和自拟短稿，错是代理埋的。没有能用的裁判，所以**没对上埋错的意见有多少是误报，一律未知**。

| 想知道什么 | 跑了什么 | 结果 | 能信多少 | 眼下设计用什么 |
| --- | --- | --- | --- | --- |
| 全书怎么读（B1） | 低档，21 份稿，跨章埋错 194 条，三种读法各一遍 | 整本读找回 27 条，分块读 34，建账再读 29，分不出高下。三种都很低 | 三种差不多，这一点可信。只试了低档 | 整本读，装不下才接力 |
| 高档比低档强多少 | 同样整本读六本，跨章 29 条 | 高档 24 条，低档 8 条；2.28 美元对约 0.16 | 条数少，只看方向，但方向很清楚 | 没有改；定跨章用哪一档时要看这一条 |
| 打分怎么问（B3） | 低档，四份短稿，两种问法各三遍 | 直接给档三遍平均差 4.5 分，是非题差 20 分 | 只证明更稳，没证明更准 | 模型直接给档 |
| 改稿后怎么更新旧结论（OQ-94） | 低档，九对改稿、159 条旧结论，两种问法各三遍 | 只给改动的段落：漏 0、误改 0，发出的字是重读的八分之一 | 界线没有逐条试到边上。整章挪位、一字没改的认不出来 | 初值不变。挪了章，涉及先后的旧结论要另外重核 |
| 裁判能不能用 | `gpt-6.1-terra`、`gpt-6.2-sol`，先判答案已知的 120 条，再判 Owner 标的 | terra 第一关没过。sol 第一关压线过，第二关没过：误报 14 条只判对 8 条 | 可信。再补 10 条标注也改不了 | 不用裁判，不找第三个模型 |
| Owner 标的 30 条意见 | 从低档的真实应答里抽 | 说得对 13，说得不对 14，拿不准 3 | 是目前唯一的人工判断。鲁迅的 5 条标的时候没说明标准 | 原样保留，以后当对照 |
| AI7 能不能自己定审阅标准（`standard`） | 低档，七本书各判两遍 | 14 遍对 13 遍，错的是给了书名作者的《老残游记》 | 只有七本，都是有名的书 | 开工前由 AI7 判断，不请人确认 |
| 把整份标准放进细查请求（`standard`） | 低档，13 份稿，章内埋错 103 条，一遍 | 看不出更好。漏报多了 14 条真错；没对上的用字类意见只少 15%，要求三成；当代稿反而多出一批加引号、改数字的意见 | 没量过细查自己的波动，14 条不能全算在标准头上 | 标准照定；怎么用没有定论，T-416 以前要试 `standard-2` |
| 标准怎么用才不丢真错（`standard-2`） | 一次没发 | 判据已写死 | 没有 | 同上 |
| 跨章两端怎么问（B4） | 低档。一起问跑完；分开问发了 487 次，计划 550 | 一起问找回 93 / 194，陷阱误报 0。**分开问暂停，未跑完，没有结论** | 一起问的数是把两处原文摆到面前的上限 | 一起问 |
| 每块多少字（B2） | 低档，21 份稿，章内埋错 153 条。3,000、5,000、8,000 字跑完；2,000 字发了 120 次，计划 454 | 找回 101、87、89 条，照判据看不出差别。**2,000 字暂停，未跑完，没有结论** | 换别家低档模型只作参考 | 3,000 字 |
| 拿不准时要不要多问两票（B5） | 低档，已问 174 次 | **暂停，未跑完，没有结论** | 没有裁判，跑完也算不出精确率 | 不加票 |
| 每批带几条规则、几项技能（B6） | 一次没发 | 没有 | 没有 | 规则 12 条，技能 3 项 |

眼下照初值走的任务：T-400 的契约，T-410、T-416 的块长、票数和跨章核对，T-412 的旧结论界线，T-413 的规则和技能批量。T-415 的审稿报告和文案没有可用的结论，等样例。

## 三、八题盲评

两份自拟短稿，都由高档模型写。“流程”先读稿记账再写，“原生”是一次直接请求。

| 题 | 交稿 | 稿件 | 甲 | 乙 | Owner 答 |
| --- | --- | --- | --- | --- | --- |
| 1 | 衍生文章 | 白石渡 | 流程 | 原生 | 都不行 |
| 2 | 审稿报告 | 白石渡 | 流程 | 原生 | 都不行 |
| 3 | 全书专项 | 白石渡 | 原生 | 流程 | 乙 |
| 4 | 精编 | 白石渡 | 流程 | 原生 | 甲 |
| 5 | 审稿报告 | 守时斋 | 流程 | 原生 | 都不行 |
| 6 | 全书专项 | 守时斋 | 流程 | 原生 | 平 |
| 7 | 精编 | 守时斋 | 流程 | 原生 | 都不行 |
| 8 | 衍生文章 | 守时斋 | 原生 | 流程 | 乙 |

Owner 的原话：「其中最重要的是审稿报告基本不符合写作的要求。这方面测试我们先暂停。等我收集一些可用的example之后再说」

- 流程 3 胜，原生 0 胜，1 平，4 题两份都不行。审稿报告两题全被否，精编和衍生文章各被否一题，这三种都不算过关。
- 这次的报告要求是临时写的一段通用的话，**不是 FR-DOC-051 的五部分模板**。精编、衍生文章和专项的要求也和设计不同，见 README。所以被否的是这次的要求，设计里的写法还没有试过。

## 四、我们自己的毛病，下次别再犯

1. **交稿要求没有照设计写。** 盲评前应当拿设计条目逐条核对提示词，先请 Owner 看一份样子，再出八题。
2. **细查请求没带每本书自己的标准**，只有一句“旧式用字、方言口语不算错误”；建账、归并疑难和分开问连这句也没有。老书的误报不能都算模型差。
3. **格式没跟模型说死。** 建账那种读法有 738 条意见写成整句话，读不懂，全丢了，它的成绩因此偏低。先用一两份稿试跑，看清应答的样子再放开。
4. **连接会断。** 分开问和 2,000 字都因为连不上停过，各用掉了唯一一次接着跑的机会。开跑前先确认网络稳。
5. **请 Owner 标的意见，有两条没给够依据**（第 1、18 条），该看的那一段不在页面上。
6. **花费少估了 2 到 3.5 倍**，漏算了模型思考写出的字。

## 五、资料到了以后，按这个次序做

1. **对照资料改设计和提示词，不发请求。** 先看 FR-DOC-051 的五部分模板、两种读者、篇幅和评分项，再看 F-DOC-04、FR-DOC-064 的文案种类和 FR-DOC-052 的专项。要对照的提示词在 `crates/ai7-lab/recipes/prompts/`：`deliver_report.md`、`deliver_edit.md`、`deliver_article.md`、`deliver_special.md`。样例里要是有真书稿的内容，不得进仓库；没有 Owner 同意，也不得发给模型。
2. **请 Owner 看改好的模板**，点头以后再写判据，出新的盲评题。上次八题约 6.74 美元。
3. **接着跑停下的几组**，次序和估价如下，合计约 7.5 美元。判据都写死了，不改。
4. 全部跑完，更新 README 和这一份，再定 T-400 的初值。

**要先问 Owner 的：** 恢复任何真实调用；新的盲评题；用真书稿或实际生产的资料发请求；官方客户端四条（要用 Owner 的订阅）；花费超过上限。

命令在 T-304 的工作区根目录下跑。**已有的应答都在那个工作区的 `.runtime/T-304/` 里，不在仓库；删掉工作区就要全部重跑。** 跑其中一行就会写下授权标记并开始花钱，所以要先得到同意。先设两个变量：

```bash
R=.runtime/T-304
S=$R/real/haiku/standard/.runtime/work/standards.json
```

| 组 | 还差多少次 | 约多少美元 |
| --- | ---: | ---: |
| 分开问（B4） | 63 | 0.1 |
| 2,000 字（B2） | 334 | 0.6 |
| 加票（B5） | 最多约 190 | 0.1 |
| 规则和技能批量（B6） | 618 | 1 |
| `standard-2` | 低档约 465，高档约 75 | 0.7 加 5 |

```bash
# B4 分开问。连不上再停，就写证据不足，不再接
bash $R/go3.sh haiku cross-separate haiku cross 0.3 0 run --recipe cross-separate --group cross-separate --manuscripts $R/books --repeats 1 --resume-stopped
# B2 2,000 字。规矩同上；5% 按整组 454 次算
bash $R/go3.sh haiku p2000 haiku close 0.8 0 run --recipe proofread-2000 --group p2000 --manuscripts $R/books --narrow --repeats 1 --resume-stopped
# B5 加票
bash $R/go3.sh haiku votes-3 haiku close 0.3 0 run --recipe votes-3 --group votes-3 --manuscripts $R/books --narrow --repeats 1 --from $R/real/haiku/p3000/.runtime/work/result-p3000.json
# B6
for n in 12 24; do bash $R/go3.sh haiku rules-$n haiku close 0.5 0 run --recipe rules-$n --group rules-$n --manuscripts $R/v1 --narrow --repeats 1 --rules crates/ai7-lab/trials/rules.jsonl; done
for n in 3 6; do bash $R/go3.sh haiku skills-$n haiku close 0.5 0 run --recipe skills-$n --group skills-$n --manuscripts $R/v1 --narrow --repeats 1 --skills crates/ai7-lab/trials/skills.jsonl; done
# standard-2：基准第二遍、短标准
bash $R/go4.sh haiku s2-base haiku standard-2 0.5 0 run --recipe proofread-3000 --group base-2 --manuscripts $R/std --narrow --repeats 1
bash $R/go4.sh haiku s2-short haiku standard-2 0.5 0 run --recipe proofread-standard-short --group short --manuscripts $R/std --narrow --repeats 1 --standards $S
# standard-2：两种模型各复核两遍基准，再复核 Owner 标的 27 条
B1=$R/redo/p3000/.runtime/work/result-p3000.json
B2=$R/real/haiku/s2-base/.runtime/work/result-base-2.json
for m in haiku opus; do
  bash $R/go4.sh $m s2-check-1 $m standard-2 3 0 run --recipe check-standard --group check-$m-1 --manuscripts $R/std --narrow --repeats 1 --standards $S --from $B1
  bash $R/go4.sh $m s2-check-2 $m standard-2 3 0 run --recipe check-standard --group check-$m-2 --manuscripts $R/std --narrow --repeats 1 --standards $S --from $B2
  bash $R/go4.sh $m s2-owner $m standard-2 1 0 run --recipe check-standard-all --group owner-$m --manuscripts $R/books --repeats 1 --standards $S --from $R/std2/owner-27.json
done
```

跑完以后的比较不花钱：B2、B4、B6 用 `compare`，`standard-2` 用 `standard-uses`，参数看 `ai7-lab` 不带参数时印出的用法。B4 要先把结果不明的那几对从两边去掉，这一步还没有写程序。
