-- 书库：全书档案。条目只追加，重读、更新各写新的一条，用哪一条看 at 最晚的，同一刻看 seq；写的时候 at 不能比
-- 已有的小。
-- 事实、事件、未决线索、泄底各有自己的表，跟着条目走，写进来就不改。位置（JSON）只有章号、段号、
-- 起止和内容指纹，没有引文；说法本身多是照抄的，一律按书稿文字对待。

CREATE TABLE archive_entries (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    -- chapter 章条目、notes 评估笔记，这两种一定说得出是哪一章；book 全书层、judgment 全书的判断这些不对着
    -- 一章。各种都有自己的 version 和 read_version，全书层和全书的判断起点不同，分两条记。
    kind TEXT NOT NULL,
    -- 不对着一章的空着。
    chapter TEXT,
    -- 上次更新和上次整章读过，各依据哪个稿件版本。
    version TEXT NOT NULL,
    read_version TEXT NOT NULL,
    model TEXT NOT NULL,
    -- 用了哪几个技能的哪一版（JSON）。
    skills TEXT NOT NULL,
    task TEXT NOT NULL REFERENCES tasks,
    -- 结构化部分的摘要。重算出来一样，就不往下传。
    digest BLOB NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    -- 全文（JSON）：章节概要、口语豁免、笔记这些，或者全书层。下面几张表里的不重复写。
    body TEXT NOT NULL,
    CHECK (kind NOT IN ('chapter', 'notes') OR chapter IS NOT NULL)
) STRICT;
CREATE INDEX archive_entries_latest ON archive_entries (kind, chapter, at, seq);

CREATE TRIGGER archive_entries_keep BEFORE UPDATE ON archive_entries
BEGIN SELECT RAISE(ABORT, 'archive_entries is append-only'); END;
CREATE TRIGGER archive_entries_stay BEFORE DELETE ON archive_entries
BEGIN SELECT RAISE(ABORT, 'archive_entries is append-only'); END;

-- 条目里提到的人。person 是这一章里这个人的号：同一章重读以后还是同一个人的，沿用原来的号，
-- 编辑定过的归并才接得上。
CREATE TABLE archive_people (
    entry TEXT NOT NULL REFERENCES archive_entries (id),
    number INTEGER NOT NULL,
    person TEXT NOT NULL,
    -- 这一章里用过的称呼（JSON）。
    names TEXT NOT NULL,
    PRIMARY KEY (entry, number),
    UNIQUE (entry, person)
) STRICT, WITHOUT ROWID;
CREATE INDEX archive_people_by_person ON archive_people (person);

CREATE TRIGGER archive_people_keep BEFORE UPDATE ON archive_people
BEGIN SELECT RAISE(ABORT, 'archive_people does not change'); END;

-- 谁、哪类属性、什么值、书中什么时候、谁说的，协议的 Fact。归并不改它。
CREATE TABLE facts (
    entry TEXT NOT NULL REFERENCES archive_entries (id),
    number INTEGER NOT NULL,
    -- 说的是哪个人，对 archive_people 的 person。说的不是人的空着。
    person TEXT,
    subject TEXT NOT NULL,
    -- 协议的 Attribute。
    attribute TEXT NOT NULL,
    -- 原话的值，和换算成的规范值。
    value TEXT NOT NULL,
    normalized TEXT,
    -- 书中时间：原话和起止区间。换算不出来的，起止空着。
    time TEXT,
    time_from TEXT,
    time_to TEXT,
    said_by TEXT,
    -- 叙述、对白、回忆、梦或假设、不明，协议的 Layer。
    layer TEXT NOT NULL,
    -- 周岁、虚岁、不明，协议的 AgeBasis。
    age_basis TEXT NOT NULL,
    -- 原文在哪里，协议的 Place（JSON）。
    place TEXT,
    PRIMARY KEY (entry, number)
) STRICT, WITHOUT ROWID;
-- 按组对账：同一个人、同一类属性。
CREATE INDEX facts_by_person ON facts (person, attribute) WHERE person IS NOT NULL;
CREATE INDEX facts_by_subject ON facts (subject, attribute);

CREATE TRIGGER facts_keep BEFORE UPDATE ON facts
BEGIN SELECT RAISE(ABORT, 'facts do not change'); END;

CREATE TABLE events (
    entry TEXT NOT NULL REFERENCES archive_entries (id),
    number INTEGER NOT NULL,
    gist TEXT NOT NULL,
    -- 谁在场（JSON，archive_people 的 person），在书中什么地方、什么时候。原文在哪里另写在 place 里。
    who TEXT NOT NULL,
    setting TEXT,
    time TEXT,
    time_from TEXT,
    time_to TEXT,
    place TEXT,
    PRIMARY KEY (entry, number)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER events_keep BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events do not change'); END;

-- 未决线索：在哪里提起，在哪里收住。还没收住的 closed 空着。
CREATE TABLE threads (
    entry TEXT NOT NULL REFERENCES archive_entries (id),
    number INTEGER NOT NULL,
    gist TEXT NOT NULL,
    opened TEXT,
    closed TEXT,
    PRIMARY KEY (entry, number)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER threads_keep BEFORE UPDATE ON threads
BEGIN SELECT RAISE(ABORT, 'threads do not change'); END;

-- 泄底：关键谜底，和揭开它的章。
CREATE TABLE reveals (
    entry TEXT NOT NULL REFERENCES archive_entries (id),
    number INTEGER NOT NULL,
    secret TEXT NOT NULL,
    chapter TEXT NOT NULL,
    place TEXT,
    PRIMARY KEY (entry, number)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER reveals_keep BEFORE UPDATE ON reveals
BEGIN SELECT RAISE(ABORT, 'reveals do not change'); END;

-- 归并决定：两处写的是不是同一个人。编辑定的优先，撤掉也是一行。人物表由它重算，事实不动。
CREATE TABLE person_links (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    first TEXT NOT NULL,
    second TEXT NOT NULL,
    -- 协议的 Verdict。same_from 是身份揭示：先当两个人写，从某一处起才说破是同一个（化名、隐瞒身份）。照两个人
    -- 分开记，揭示前后的事实都留着，不当成前后矛盾。撤掉别的一条的那一行空着。
    verdict TEXT CHECK (verdict IN ('same', 'different', 'unsure', 'same_from')),
    -- 从哪里起说破，协议的 Place（JSON）。same_from 一定有，别的没有。
    revealed TEXT CHECK (revealed IS NULL OR json_type(revealed) = 'object'),
    decided_by TEXT NOT NULL CHECK (decided_by IN ('program', 'model', 'editor')),
    -- 凭什么，说成一句话，里面常有书里的称呼，按书稿文字对待。模型指出的依据位置不写在这里：程序核对过，依据的
    -- 那几段记进 result_inputs（result 写这一条的 id，result_kind 写 archive），段落改了才知道要重判。
    basis TEXT NOT NULL,
    -- 撤的是哪一条。
    revokes TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((verdict IS NULL) = (revokes IS NOT NULL)),
    CHECK ((verdict IS 'same_from') = (revealed IS NOT NULL))
) STRICT;
CREATE INDEX person_links_first ON person_links (first);
CREATE INDEX person_links_second ON person_links (second);
CREATE INDEX person_links_revoked ON person_links (revokes) WHERE revokes IS NOT NULL;

CREATE TRIGGER person_links_keep BEFORE UPDATE ON person_links
BEGIN SELECT RAISE(ABORT, 'person_links is append-only'); END;
CREATE TRIGGER person_links_stay BEFORE DELETE ON person_links
BEGIN SELECT RAISE(ABORT, 'person_links is append-only'); END;

-- 对账算出来的可能冲突，同一处不会记两遍。key 由规则和头一次出来时两边的事实算出，以后一直用它：参照的那一头
-- 换了、又添了新位置，还是这一条，只把 sides 换成现在的。两台电脑合并时留这边的，下次对账再换。
CREATE TABLE conflicts (
    key TEXT PRIMARY KEY,
    -- 哪一条对账规则。
    rule TEXT NOT NULL,
    -- 两边现在各是什么说法、在哪里（JSON）。对账拿它比出变了没有，变了的要重看，所以和重看的结论在同一个事务里
    -- 换：先换了，断在中间，就没有谁知道还没重看。
    sides TEXT NOT NULL,
    -- 头一次出来的时刻。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TRIGGER conflicts_keep BEFORE UPDATE ON conflicts
WHEN (OLD.key, OLD.rule, OLD.at, OLD.format) IS NOT (NEW.key, NEW.rule, NEW.at, NEW.format)
BEGIN SELECT RAISE(ABORT, 'only the sides of a conflict change'); END;
CREATE TRIGGER conflicts_stay BEFORE DELETE ON conflicts
BEGIN SELECT RAISE(ABORT, 'conflicts stay'); END;

-- 读过两边原文以后怎么说，用 at 最晚的一行，同一刻看 seq。没有行的还没核过。
CREATE TABLE conflict_verdicts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conflict TEXT NOT NULL REFERENCES conflicts (key),
    -- contradiction 是矛盾、consistent 不矛盾、misrecorded 档案抄错、undecided 说不准。
    verdict TEXT NOT NULL,
    -- 前两样必须说出凭什么。
    reason TEXT NOT NULL,
    -- 是矛盾的，记成了哪条发现。
    finding TEXT REFERENCES findings (id),
    step TEXT NOT NULL,
    model TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX conflict_verdicts_latest ON conflict_verdicts (conflict, at, seq);

CREATE TRIGGER conflict_verdicts_keep BEFORE UPDATE ON conflict_verdicts
BEGIN SELECT RAISE(ABORT, 'conflict_verdicts is append-only'); END;
CREATE TRIGGER conflict_verdicts_stay BEFORE DELETE ON conflict_verdicts
BEGIN SELECT RAISE(ABORT, 'conflict_verdicts is append-only'); END;
