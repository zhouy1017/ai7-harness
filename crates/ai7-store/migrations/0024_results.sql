-- 书库：步骤交出来的材料、每条结果读过什么、盖过哪些验讫章、稿件改动以后旧结论还算不算数、查过哪里。

-- 一步交出来的一份材料。做完的事能不能直接用，按 result_key 查，同一个键有几份的用最后一份。
CREATE TABLE artifacts (
    id TEXT PRIMARY KEY,
    task TEXT NOT NULL REFERENCES tasks,
    -- 哪一步交的。
    step TEXT NOT NULL,
    -- 哪种材料，协议的 Artifact。
    kind TEXT NOT NULL,
    -- 中间材料没有。
    result_key TEXT,
    -- 依据哪个稿件版本。
    version TEXT NOT NULL,
    -- 不调模型的没有。
    model TEXT,
    -- 密级和来源标签，一列协议的 Tag（JSON）。
    tags TEXT NOT NULL,
    -- body 的摘要。验讫章按它认；重算出来和旧的一样，就不往下传。
    digest BLOB NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    -- 书稿文字和由它写出来的（JSON）。
    body TEXT NOT NULL
) STRICT;
CREATE INDEX artifacts_by_key ON artifacts (result_key, at) WHERE result_key IS NOT NULL;
CREATE INDEX artifacts_by_step ON artifacts (step);

CREATE TRIGGER artifacts_keep BEFORE UPDATE ON artifacts
BEGIN SELECT RAISE(ABORT, 'artifacts do not change'); END;

-- 每条结果读过哪些输入，协议的 ResultInputs。一次查询也算输入：清单、命中变了，结论可能要变。
CREATE TABLE result_inputs (
    -- 结果自己的号：材料、发现、档案条目、归并决定、文档那一版（document_versions 的 id）、冲突、改稿或回答。
    result TEXT NOT NULL,
    -- 是哪一种，协议的 ResultKind。档案条目和归并决定都算 archive，号不会相同。
    result_kind TEXT NOT NULL,
    -- 读的是哪一种，协议的 InputKind。
    input_kind TEXT NOT NULL,
    -- 段落、规则写它的号；豁免写标记号；事实写“条目号/第几条”；别的结果写“result_kind/result”；人写查的称呼，
    -- 词和没搜到的写查的词（称呼和词是书稿文字）。审阅标准、简报、编辑的原话、章节清单一条结果只读一份，
    -- 没有号，写它的 input_kind。
    input TEXT NOT NULL,
    -- 当时内容的摘要。没搜到的没有内容，空着。
    digest BLOB,
    -- 协议的 Weight：decisive 是决定性的，变了要重判；reference 只作参考（本章底账、只读的邻句），变了只记来源。
    weight TEXT NOT NULL CHECK (weight IN ('decisive', 'reference')),
    PRIMARY KEY (result, input_kind, input),
    CHECK ((input_kind = 'not_found') = (digest IS NULL))
) STRICT, WITHOUT ROWID;
-- 哪些结果用过它。
CREATE INDEX result_inputs_used ON result_inputs (input_kind, input, weight);

CREATE TRIGGER result_inputs_keep BEFORE UPDATE ON result_inputs
BEGIN SELECT RAISE(ABORT, 'result_inputs do not change'); END;

-- 验讫章：过了哪一样检查。盖在内容的摘要上，改一个字摘要就变，旧的章自然不作数。
CREATE TABLE checks (
    digest BLOB NOT NULL,
    -- 哪一种章，协议的 Seal。
    seal TEXT NOT NULL,
    -- 对着哪个稿件版本查的，检查程序是第几版。
    version TEXT NOT NULL,
    checker INTEGER NOT NULL,
    -- 核对报告（JSON）。里面有引文，是书稿文字。
    report TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (digest, seal, version, checker)
) STRICT, WITHOUT ROWID;

-- 稿件改动以后比过一次，一次一行：各章改了多少、挪了哪几章、删了哪几章、全书算哪一档（JSON，只有章号段号）。
-- 和同一个稿件版本比过几次的，用 at 最晚的一行，同一刻看 seq；写的时候 at 不能比已有的小。
CREATE TABLE change_reports (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    -- 和哪个稿件版本比的。
    version TEXT NOT NULL,
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX change_reports_latest ON change_reports (version, at, seq);

-- 每条旧结论现在还算不算数。每次比完整个重算，所以不随合并走。
-- 没有这一行，或者 version 不是现在的稿件版本，就是还没比过，不能当作查过来用。
CREATE TABLE standings (
    -- 哪条结果，写法和 result_inputs 一样。
    result TEXT PRIMARY KEY,
    result_kind TEXT NOT NULL,
    version TEXT NOT NULL,
    -- 协议的 Standing：keep 保留、update 按改动更新、redo 重做。
    fate TEXT NOT NULL CHECK (fate IN ('keep', 'update', 'redo')),
    -- 为什么不能原样保留，和挪动前后的章序（JSON）。
    reasons TEXT NOT NULL DEFAULT '[]',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT, WITHOUT ROWID;
CREATE INDEX standings_to_redo ON standings (result_kind, fate) WHERE fate <> 'keep';

-- 哪里查过了。一个阶段里的一段一行；整章、整卷、整本的结论按章号、卷号、稿件号另记。
-- “段落已读”和“跨卷疑点已核”是两个阶段，分开记。
CREATE TABLE coverage (
    -- 协议的 CoverageStage。
    stage TEXT NOT NULL,
    -- 协议的 CoverageUnit。
    unit_kind TEXT NOT NULL CHECK (unit_kind IN ('paragraph', 'chapter', 'volume', 'manuscript')),
    unit TEXT NOT NULL,
    -- 在哪一章，按章数数用。第一章以前的内容没有章号，写稿件自己的号，和 version_chapters 一样；它整个算一章的
    -- 那一行，unit 也写这个号。整卷、整本的没有。
    chapter TEXT,
    -- 协议的 CoverageState。两种平时不用写：没有这一行就是 unchecked（说得出为什么没查成的，才写一行带上 why）；
    -- content 和现在的正文对不上就是 changed，不管这里写的什么。checked、updated 是查成了的；minor_kept 小改
    -- 沿用、kept_unchecked 沿用旧稿没有复核、skipped 不用查；其余几种都还要补。
    state TEXT NOT NULL,
    -- 查的时候的文字：一段的是 `ai7_digest(text)`，整章、整卷、整本的是里面各段这个数依次再算一遍。
    -- 和现在的对不上，就不能当作查过。合并两台电脑时也靠它，对方查过的是另一种写法就不算。
    content BLOB NOT NULL,
    -- 没查成是为什么，协议的 GapWhy（JSON）。
    why TEXT CHECK (why IS NULL OR json_extract(why, '$.kind') IS NOT NULL),
    task TEXT NOT NULL REFERENCES tasks,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (stage, unit_kind, unit),
    CHECK (unit_kind <> 'paragraph' OR chapter IS NOT NULL)
) STRICT, WITHOUT ROWID;
CREATE INDEX coverage_by_chapter ON coverage (chapter, stage, unit_kind, state);
-- 一个任务留下的缺口；撤回一版技能时，先找用过它的任务，再找这些任务查过哪里。
CREATE INDEX coverage_by_task ON coverage (task, state);
