# Word、WPS 往返怎么试

文件只用自拟稿和公开样书。测试机上只在新建的目录里做，不动别的东西。本目录的工具只出稿和核对，结论由主指挥下。

## 1. 出稿（开发机）

    python tools/word-wps/run.py make --out <空目录>

得到 `zini.docx`（自拟稿）、`yangshu.docx`（公开样书 sample1）、对照稿、清单 `drafts.tsv`、`drive.ps1`、本说明和核对程序 `word_wps.exe`。把整个目录拷到测试机的新目录。

目录里已经有出稿时 `make` 不覆盖：批注编号每次都不一样，盖掉以后核对会全报成变了。要重出就换一个空目录。

对照稿一份只比前面多一样东西，用来认出是哪样东西打不开：

| 文件 | 里头有什么 |
|---|---|
| `zini-a.docx` | 自拟稿原件，没经过导出 |
| `zini-b.docx` | 导出过，没有挪动段 |
| `zini-c.docx` | 有挪动段，段里没有脚注和图 |
| `zini-d.docx` | 挪动段只带脚注 |
| `zini-e.docx` | 挪动段只带图片 |
| `zini.docx` | 挪动段带脚注和图 |
| `yangshu.docx` | 公开样书导出 |

## 2. 开、改、存（测试机）

### 先建标记文件（只做一次）

`drive.ps1` 要在自己所在的目录里找到 `test-machine.txt`，内容是这台机器的名字，才会启动 Word 或 WPS。**只在确认这是测试机以后**，在出稿目录里手工执行：

    Set-Content -Encoding utf8 test-machine.txt $env:COMPUTERNAME

出稿工具不生成这个文件。没有它、或里面写的是别的机器名，脚本不启动任何程序，退出码非 0。

开发机上只有主指挥可以建（Owner 2026-12-27 同意在那台上试 Word），别的代理不许。跑以前先看 Word 没有开着，加 `-Background` 不露窗口，跑完把标记文件删掉。

### 跑

先确认 Word、WPS 里没有开着的文档。

    powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App word
    powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App wps

脚本记下版本号，先把清单里每一份只打开、不存、关掉，逐份说打得开还是打不开和软件的原话（记在 `returned/opens.<软件>.txt`）；打得开的 `zini.docx`、`yangshu.docx` 再各做“只存”和“改一处再存”，结果在 `returned/`。把它打印的话一起带回。有一份没做成，退出码非 0。

重跑时，上一次同名的结果（手工做的也算）先挪到 `returned/previous/`，不会被当成这一次的。

用程序驱动 Word、WPS 这部分还没有在真机上跑过。脚本说“叫不起”“没做成”“要人点”时，照下面手工做。

### 手工做法（Word 和 WPS 各一遍）

文件名里的 `<软件>` 写 `word` 或 `wps`。

脚本叫不起软件时，清单里的每一份也要手工只打开一遍（不存），记下打得开打不开和原话。

1. 把出稿拷成 `returned/<名字>.<软件>.open.docx`，打开。出现“发现无法读取的内容”“是否修复”这类提示，记下原话，这一份记为打不开。
2. 什么都不改，在正文里敲一个空格再删掉，保存，关闭。
3. 把出稿拷成 `returned/<名字>.<软件>.edit.docx`，打开，在“审阅”里打开“修订”。
4. 改这一处：第一条批注所在的那一段，在段末的句号后面打“（试改）”。
5. 回复第一条批注，内容“试回复”。
6. 保存（保持 `.docx`），关闭。

### 只能人看的（记“是 / 否”）

打开 `zini.docx`、`yangshu.docx` 时各看一遍，程序查不了。

| 看什么 | Word | WPS |
|---|---|---|
| 打开时没有修复提示 | | |
| 修订显示为插入和删除，署名是“编辑”“AI7（高档模型）” | | |
| 批注末尾的短号看得见，回复挂在原批注下面 | | |
| 自拟稿挪过的那一段：原处划掉、新处出现，脚注和图在 | | |
| 全部接受后只剩一张图、脚注不重复；全部拒绝后回到原样（看完不存） | | |

## 3. 核对（开发机）

把 `returned/` 拷回出稿目录，跑：

    python tools/word-wps/run.py check --out <出稿目录>

一张核对表加一张“哪份打得开”的表，另存为 `result.md`。没拿回来的列为“未测”。

“改一处再存”那两份里，下面这些是照第 2 节改出来的，属于预期：

- “多出来的批注”1 条（回复“试回复”；程序加不了、又没有人点时是 0 条）；
- “多出来的修订”1 条（插入“（试改）”）；
- “正文和脚注的字”变了 1 段（多了“（试改）”）。

超出这些的，以及“只存”那两份里任何一处变了、丢了、多出来的，都要看。“正文和脚注的字”逐段对照，丢了字会写明是哪一段。
这一行只管字：字体、字号、加粗、段落样式这些格式变没变，它看不出来。

## 4. 补试文件

只用测试机上现有的文件，不上网找，不拷回开发机，不进仓库。没有就记“未测”。核对程序只打印数目，不打印内容和文件名；带回来的只有这些数目和下面的记录。

每一份先数一遍（`<文件>` 是原件）：

    .\word_wps.exe probe <文件>

程序启动不了（缺运行库）就记下提示，这一项记“未测”。

### 4.1 WPS 存的 .doc

| 步骤 | 记什么 |
|---|---|
| 确认是 WPS 存出来的（文件属性里的程序名称） | 是 / 否 |
| `probe` | 能不能读；各项数目 |
| 用 WPS 打开，数批注和修订 | 和 `probe` 的数目差多少 |
| `powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App wps -File <文件> -To <新目录>`，再 `.\word_wps.exe probe <新目录>\wps.doc` | 和存之前差多少 |

现有的文件里没有时，可以用 WPS 把 `zini.docx` 另存为“Word 97-2003（.doc）”当作这一类，记明是这样来的。

### 4.2 快速保存的 .doc

这种文件只有老版本的 Word、WPS 打开“允许快速保存”后才存得出。

| 步骤 | 记什么 |
|---|---|
| 来历（哪个软件、哪一版存的；说不清就写说不清） | |
| `probe` | 能不能读；“旧版格式转换不了的”有几处 |
| 用 Word 打开，对照段数、批注数、修订数 | 少了或多了什么（只记数目和种类） |

### 4.3 带 Mendeley 引文的 .docx

| 步骤 | 记什么 |
|---|---|
| `probe` | “Mendeley 引文域”“Mendeley 引文内容控件”各几条 |
| Word 打开，Mendeley 插件认不认得引文 | 认 / 不认 / 没装插件 |
| `powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App word -File <文件> -To <新目录>`，再 `.\word_wps.exe probe <新目录>\word.docx` | 引文条数有没有少 |
| `powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App wps -File <文件> -To <新目录>`，再 `.\word_wps.exe probe <新目录>\wps.docx` | 引文条数有没有少 |
