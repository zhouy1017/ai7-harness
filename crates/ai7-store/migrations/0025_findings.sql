-- 书库：原始发现和它们的去向，待核的说法，改这段和提问的记录。

-- 找到就写下，以后不改；去向另记在 finding_fates。要落稿的才变成标记，标记的 finding 指回这里。
CREATE TABLE findings (
    id TEXT PRIMARY KEY,
    task TEXT NOT NULL REFERENCES tasks,
    step TEXT NOT NULL,
    -- 哪一种工作找到的（协议的 WorkKind），用的哪个模型。本地规则找到的没有模型。
    work TEXT NOT NULL,
    model TEXT,
    -- 协议的 FindingCategory。
    category TEXT NOT NULL,
    -- 依据哪个稿件版本。
    version TEXT NOT NULL,
    -- 空着有两种，看 paragraph：有段号的，在第一章以前；段号也空着的，没能定位，说不出是哪一章。
    chapter TEXT,
    -- 有 quote 的，这几样是程序回稿件核对过的位置和原文。没有 quote 就是没能定位：起止也空着，段号写的是大概在
    -- 哪一段，说不出的也空着。模型抄的原文不冒充，写在 reason 里。
    paragraph TEXT,
    range_start INTEGER,
    range_end INTEGER,
    -- 书稿文字。
    quote TEXT,
    -- 矛盾的另一头这些，也是核对过的位置和原文，一列协议的 Quoted（JSON，有书稿文字）。
    related TEXT NOT NULL DEFAULT '[]',
    reason TEXT NOT NULL,
    -- 建议改成什么。只指出问题的没有。
    fix TEXT,
    -- 依据哪条规则、哪个来源。空的是没有来源，要标“未核实”。
    basis TEXT,
    -- 依据哪一档审阅标准，协议的 Level。和用字、标点无关的没有。
    standard TEXT,
    -- 模型按书面判据选的一档，协议的 Sureness。没有 0–100 的分。
    sureness TEXT NOT NULL CHECK (sureness IN ('certain', 'likely', 'doubt')),
    -- 程序定的“低把握”，不听模型一句话。只影响排序和筛选。
    low INTEGER NOT NULL CHECK (low IN (0, 1)),
    -- 1 是机械类，0 是判断类，要和作者谈的。
    mechanical INTEGER NOT NULL CHECK (mechanical IN (0, 1)),
    -- 1 是引文和稿件差几个空格、标点，宽松对上的。机械类又不是宽松对上的，才能成批处理。
    loose INTEGER NOT NULL DEFAULT 0 CHECK (loose IN (0, 1)),
    -- 稿件改动以后更新出来的，取代的是哪一条。
    replaces TEXT,
    -- 现在的去向，协议的 FindingFate，由 finding_fates 的触发器写。刚找到的是 open。
    fate TEXT NOT NULL DEFAULT 'open',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((quote IS NULL) = (range_start IS NULL) AND (quote IS NULL) = (range_end IS NULL)),
    CHECK (quote IS NULL OR paragraph IS NOT NULL),
    CHECK (loose = 0 OR quote IS NOT NULL),
    CHECK (0 <= range_start AND range_start <= range_end)
) STRICT;
CREATE INDEX findings_by_chapter ON findings (chapter, fate, category);
CREATE INDEX findings_by_fate ON findings (fate, category, chapter);
CREATE INDEX findings_by_task ON findings (task, fate);

CREATE TRIGGER findings_keep BEFORE UPDATE OF
    id, task, step, work, model, category, version, chapter, paragraph, range_start, range_end,
    quote, related, reason, fix, basis, standard, sureness, low, mechanical, loose, replaces, at, format
ON findings
BEGIN SELECT RAISE(ABORT, 'findings do not change'); END;
CREATE TRIGGER findings_stay BEFORE DELETE ON findings
BEGIN SELECT RAISE(ABORT, 'findings stay'); END;

-- 模型复审、回读核对的答复（协议的 Recheck）：改、不改、拿不准都记，漏答的记拿不准。
-- 答过几次的用 at 最晚的一行，同一刻看 seq；写的时候 at 不能比已有的小。
CREATE TABLE finding_checks (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    finding TEXT NOT NULL REFERENCES findings,
    verdict TEXT NOT NULL CHECK (verdict IN ('change', 'keep', 'unsure')),
    reason TEXT,
    step TEXT NOT NULL,
    model TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX finding_checks_latest ON finding_checks (finding, at, seq);

CREATE TRIGGER finding_checks_keep BEFORE UPDATE ON finding_checks
BEGIN SELECT RAISE(ABORT, 'finding_checks is append-only'); END;
CREATE TRIGGER finding_checks_stay BEFORE DELETE ON finding_checks
BEGIN SELECT RAISE(ABORT, 'finding_checks is append-only'); END;

-- 每条发现去了哪里，一次一行，用 at 最晚的那一行，同一刻看 seq；写的时候 at 不能比已有的小。
CREATE TABLE finding_fates (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    finding TEXT NOT NULL REFERENCES findings,
    -- landed 转成标记、merged 并进别的发现、dropped 舍弃、listed 只列在报告里、collate 待对底本、
    -- withdrawn 稿件改动以后撤销。没有落稿的不算编辑不采纳。
    fate TEXT NOT NULL,
    -- landed 的是成了哪条标记，merged 的是并进了哪条发现，写它的号。别的空着。
    went TEXT,
    reason TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (fate NOT IN ('landed', 'merged') OR went IS NOT NULL),
    CHECK (fate <> 'dropped' OR reason IS NOT NULL)
) STRICT;
CREATE INDEX finding_fates_latest ON finding_fates (finding, at, seq);

CREATE TRIGGER finding_fates_set AFTER INSERT ON finding_fates BEGIN
    UPDATE findings SET fate = (
        SELECT fate FROM finding_fates WHERE finding = NEW.finding ORDER BY at DESC, seq DESC LIMIT 1
    ) WHERE id = NEW.finding;
END;
CREATE TRIGGER finding_fates_keep BEFORE UPDATE ON finding_fates
BEGIN SELECT RAISE(ABORT, 'finding_fates is append-only'); END;
CREATE TRIGGER finding_fates_stay BEFORE DELETE ON finding_fates
BEGIN SELECT RAISE(ABORT, 'finding_fates is append-only'); END;

-- 书里说到的、可以拿去核查的事实。每本都抽，不联网时先排着；查出来的结论由联网核查另记，按 key 对。
CREATE TABLE claims (
    id TEXT PRIMARY KEY,
    task TEXT NOT NULL REFERENCES tasks,
    -- 通读抽的，跟着这一章的条目；这一章重读以后，旧条目的不再算。临时专项抽的没有。
    entry TEXT REFERENCES archive_entries (id),
    -- 说的是同一件事，键就相同。
    key TEXT NOT NULL,
    -- 原文在哪里（JSON），和原文。书稿文字。
    place TEXT NOT NULL,
    quote TEXT NOT NULL,
    claim TEXT NOT NULL,
    -- 模型选的四项分类和理由（JSON），和程序查表加出来的必要度。
    ratings TEXT NOT NULL,
    need INTEGER NOT NULL CHECK (need BETWEEN 0 AND 100),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX claims_by_key ON claims (key);
CREATE INDEX claims_by_entry ON claims (entry) WHERE entry IS NOT NULL;
CREATE INDEX claims_by_need ON claims (need);

CREATE TRIGGER claims_keep BEFORE UPDATE ON claims
BEGIN SELECT RAISE(ABORT, 'claims do not change'); END;

-- 改这段和提问，收到回答就记一行。没有采用的也留着，不算待处置的标记，跟着自己那一段。
-- 有版次和来历：两台电脑都改过的认得出来，两份都留，见 restore/merge.rs。
CREATE TABLE asides (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('rewrite', 'ask')),
    task TEXT NOT NULL REFERENCES tasks,
    -- 选中的哪一段文字，或者哪条标记。问整本书的都空着。
    paragraph TEXT,
    range_start INTEGER,
    range_end INTEGER,
    mark TEXT,
    -- 选中的原文，书稿文字。
    quote TEXT,
    -- 编辑的要求或问题，原话。改写没有另外说要求的空着。
    asked TEXT,
    -- 改写后的文字和理由，或者回答和引到的原文（JSON）。有书稿文字。
    answer TEXT NOT NULL,
    -- 编辑在改稿上动过笔、还没有采用的（JSON）：text 改稿、asked 改过还没有再发的要求，和下面的 edits 合起来
    -- 就是协议的 EditedRewrite。有书稿文字。没动过的空着。
    edited TEXT,
    -- 上面那份存过几次，每存一次加一。存的时候带着看到的次数来，对不上就是别处先存了，不盖掉。不算内容。
    edits INTEGER NOT NULL DEFAULT 0,
    -- 采用后成了哪条标记，或者什么时候丢弃的，只能有一样。丢弃的不再列出来，也不能再改。采用的不能换成另一条
    -- 标记；编辑撤销了采用，adopted 改回空，这一份照旧能改、能采用、能丢弃。
    adopted TEXT,
    discarded_at INTEGER,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    CHECK ((paragraph IS NULL) = (range_start IS NULL) AND (paragraph IS NULL) = (range_end IS NULL)),
    CHECK (kind = 'ask' OR paragraph IS NOT NULL),
    CHECK (kind = 'rewrite' OR (edited IS NULL AND asked IS NOT NULL)),
    CHECK (edits >= 0 AND (edits = 0) = (edited IS NULL)),
    CHECK (adopted IS NULL OR discarded_at IS NULL)
) STRICT;
CREATE INDEX asides_by_place ON asides (paragraph, at) WHERE paragraph IS NOT NULL;
CREATE INDEX asides_in_order ON asides (at, id);

CREATE TRIGGER asides_keep BEFORE UPDATE OF
    id, kind, task, paragraph, range_start, range_end, mark, quote, asked, answer, edited, adopted,
    discarded_at
ON asides
WHEN (OLD.id, OLD.kind, OLD.task, OLD.paragraph, OLD.range_start, OLD.range_end, OLD.mark, OLD.quote,
        OLD.asked, OLD.answer)
    IS NOT (NEW.id, NEW.kind, NEW.task, NEW.paragraph, NEW.range_start, NEW.range_end, NEW.mark,
        NEW.quote, NEW.asked, NEW.answer)
    OR ((OLD.adopted IS NOT NULL OR OLD.discarded_at IS NOT NULL)
        AND (OLD.edited, OLD.adopted, OLD.discarded_at)
            IS NOT (NEW.edited, NEW.adopted, NEW.discarded_at)
        -- 撤销采用：只把 adopted 改回空，别的都不动。
        AND (OLD.adopted IS NULL
            OR (OLD.edited, NULL, OLD.discarded_at) IS NOT (NEW.edited, NEW.adopted, NEW.discarded_at)))
BEGIN SELECT RAISE(ABORT, 'a draft is edited until it is adopted or discarded'); END;
CREATE TRIGGER asides_stay BEFORE DELETE ON asides
BEGIN SELECT RAISE(ABORT, 'asides stay'); END;

CREATE TRIGGER asides_added AFTER INSERT ON asides BEGIN
    UPDATE asides SET rev = ai7_digest(NEW.id, NEW.edited, NEW.adopted, NEW.discarded_at)
        WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev)
    SELECT NEW.id, 'aside', rev FROM asides WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER asides_changed AFTER UPDATE OF edited, adopted, discarded_at ON asides
WHEN (OLD.edited, OLD.adopted, OLD.discarded_at) IS NOT (NEW.edited, NEW.adopted, NEW.discarded_at)
BEGIN
    UPDATE asides SET rev = ai7_digest(OLD.rev, NEW.edited, NEW.adopted, NEW.discarded_at)
        WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'aside', rev, OLD.rev FROM asides WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
