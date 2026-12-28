-- 本社库：书系档案。各卷并进来的事实、两卷之间的归并和冲突、旧卷更正、哪一卷不参与、逐卷授权。
-- 有书稿文字。各卷和事实可以由各本书的档案重算，移出一卷就把它的删掉；其余只追加，里面的书系和书只有编号，
-- 那本书、那个书系删了，这些行还在。

-- 一卷已经并进来的是什么。没有行的还没有并。
CREATE TABLE series_volumes (
    series TEXT NOT NULL REFERENCES series ON DELETE CASCADE,
    book TEXT NOT NULL REFERENCES books ON DELETE CASCADE,
    -- 并的时候这本书各章条目的摘要（JSON）。和书里现在的对不上，就要重并。
    entries TEXT NOT NULL,
    -- 1 是定论：发稿了。0 是暂定，稿子还会改。
    settled INTEGER NOT NULL DEFAULT 0 CHECK (settled IN (0, 1)),
    -- 1 是略旧，用以前要重并。
    stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (series, book)
) STRICT, WITHOUT ROWID;
CREATE INDEX series_volumes_by_book ON series_volumes (book);

-- 一卷里的一条，跟着那一卷走，重并时整卷换。和书库 facts 同名的列是同一个意思。
CREATE TABLE series_facts (
    series TEXT NOT NULL,
    book TEXT NOT NULL,
    number INTEGER NOT NULL,
    -- 六类里的哪一类。
    kind TEXT NOT NULL,
    person TEXT,
    subject TEXT NOT NULL,
    -- 协议的 Attribute。说的不是哪一项属性的空着。
    attribute TEXT,
    value TEXT NOT NULL,
    normalized TEXT,
    time TEXT,
    time_from TEXT,
    time_to TEXT,
    -- 原文在这本书的哪里，协议的 Place（JSON）。
    place TEXT,
    -- 从第几卷起、到第几卷止是这样。一直这样的空着。
    from_volume INTEGER,
    to_volume INTEGER,
    PRIMARY KEY (series, book, number),
    FOREIGN KEY (series, book) REFERENCES series_volumes ON DELETE CASCADE
) STRICT;
CREATE INDEX series_facts_by_subject ON series_facts (series, subject, attribute);
CREATE INDEX series_facts_by_person ON series_facts (series, person) WHERE person IS NOT NULL;

CREATE TRIGGER series_facts_keep BEFORE UPDATE ON series_facts
BEGIN SELECT RAISE(ABORT, 'series_facts is append-only'); END;

-- 两卷里写的是不是同一个人，和书库的 person_links 一样：编辑定的优先，撤掉也是一行。
CREATE TABLE series_links (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    series TEXT NOT NULL,
    first TEXT NOT NULL,
    second TEXT NOT NULL,
    -- 协议的 Verdict。撤掉别的一条的那一行空着。
    verdict TEXT,
    -- 从哪里起说破，协议的 Place（JSON）。same_from 一定有，别的没有。
    revealed TEXT CHECK (revealed IS NULL OR json_type(revealed) = 'object'),
    -- 协议的 DecidedBy。
    decided_by TEXT NOT NULL,
    -- 凭什么，说成一句话。
    basis TEXT NOT NULL,
    revokes TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((verdict IS NULL) = (revokes IS NOT NULL)),
    CHECK ((verdict IS 'same_from') = (revealed IS NOT NULL))
) STRICT;
CREATE INDEX series_links_first ON series_links (first);
CREATE INDEX series_links_second ON series_links (second);
CREATE INDEX series_links_revoked ON series_links (revokes) WHERE revokes IS NOT NULL;

CREATE TRIGGER series_links_keep BEFORE UPDATE ON series_links
BEGIN SELECT RAISE(ABORT, 'series_links is append-only'); END;
CREATE TRIGGER series_links_stay BEFORE DELETE ON series_links
BEGIN SELECT RAISE(ABORT, 'series_links is append-only'); END;

-- 两卷对不上的一处，和书库的 conflicts 一样：键由对账程序给，以后只换 sides。
CREATE TABLE series_conflicts (
    key TEXT PRIMARY KEY,
    series TEXT NOT NULL,
    rule TEXT NOT NULL,
    -- 两边现在各是哪一卷、什么说法、在哪里（JSON）。
    sides TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX series_conflicts_in_order ON series_conflicts (series, at, key);

CREATE TRIGGER series_conflicts_keep BEFORE UPDATE ON series_conflicts
WHEN (OLD.key, OLD.series, OLD.rule, OLD.at, OLD.format)
    IS NOT (NEW.key, NEW.series, NEW.rule, NEW.at, NEW.format)
BEGIN SELECT RAISE(ABORT, 'only the sides of a conflict change'); END;
CREATE TRIGGER series_conflicts_stay BEFORE DELETE ON series_conflicts
BEGIN SELECT RAISE(ABORT, 'series_conflicts stay'); END;

-- 对照两处原文以后怎么说，和编辑怎么处置。用 at 最晚的一行，同一刻看 seq。没有行的还没核过。
CREATE TABLE series_verdicts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conflict TEXT NOT NULL REFERENCES series_conflicts (key),
    -- 协议的 SeriesVerdict。
    verdict TEXT NOT NULL,
    -- 编辑处置过的，协议的 SeriesSettled。模型核的空着。
    settled TEXT,
    -- 作者有意改的，从第几卷起算。
    from_volume INTEGER,
    reason TEXT,
    -- 是矛盾的，记成了哪本书里的哪条发现。
    book TEXT,
    finding TEXT,
    -- 哪一步、哪个模型核的。编辑定的、没有问模型的没有。
    step TEXT,
    model TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (settled IS NULL OR model IS NULL),
    CHECK ((book IS NULL) = (finding IS NULL))
) STRICT;
CREATE INDEX series_verdicts_latest ON series_verdicts (conflict, at, seq);

CREATE TRIGGER series_verdicts_keep BEFORE UPDATE ON series_verdicts
BEGIN SELECT RAISE(ABORT, 'series_verdicts is append-only'); END;
CREATE TRIGGER series_verdicts_stay BEFORE DELETE ON series_verdicts
BEGIN SELECT RAISE(ABORT, 'series_verdicts is append-only'); END;

-- 出版了的旧卷哪里写错了，后面哪几卷跟着受影响。
CREATE TABLE series_corrections (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    series TEXT NOT NULL,
    book TEXT NOT NULL,
    -- 在这一卷的哪里，协议的 Place（JSON）。说不出的空着。
    place TEXT,
    was TEXT NOT NULL,
    becomes TEXT NOT NULL,
    -- 受影响的各卷和怎么受影响（JSON）。
    affected TEXT NOT NULL DEFAULT '[]',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX series_corrections_in_order ON series_corrections (series, at, seq);

CREATE TRIGGER series_corrections_keep BEFORE UPDATE ON series_corrections
BEGIN SELECT RAISE(ABORT, 'series_corrections is append-only'); END;
CREATE TRIGGER series_corrections_stay BEFORE DELETE ON series_corrections
BEGIN SELECT RAISE(ABORT, 'series_corrections is append-only'); END;

-- 哪一卷、哪一条不参与书系，用 at 最晚的一行，同一刻看 seq。
CREATE TABLE series_exclusions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    series TEXT NOT NULL,
    book TEXT NOT NULL,
    -- 只排除这一条。空的是整卷。
    target TEXT,
    -- 1 从这时起不参与，0 从这时起又参与。
    is_on INTEGER NOT NULL CHECK (is_on IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX series_exclusions_latest ON series_exclusions (series, book, target, at, seq);

CREATE TRIGGER series_exclusions_keep BEFORE UPDATE ON series_exclusions
BEGIN SELECT RAISE(ABORT, 'series_exclusions is append-only'); END;
CREATE TRIGGER series_exclusions_stay BEFORE DELETE ON series_exclusions
BEGIN SELECT RAISE(ABORT, 'series_exclusions is append-only'); END;

-- 一卷的什么可以给另一卷用，用 at 最晚的一行，同一刻看 seq。没有行的不可以。
CREATE TABLE reuse_grants (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    series TEXT NOT NULL,
    from_book TEXT NOT NULL,
    to_book TEXT NOT NULL,
    -- 协议的 Reusable。
    what TEXT NOT NULL,
    -- 1 从这时起可以，0 从这时起收回。
    is_on INTEGER NOT NULL CHECK (is_on IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX reuse_grants_latest ON reuse_grants (to_book, what, from_book, at, seq);
CREATE INDEX reuse_grants_in_series ON reuse_grants (series, at, seq);

CREATE TRIGGER reuse_grants_keep BEFORE UPDATE ON reuse_grants
BEGIN SELECT RAISE(ABORT, 'reuse_grants is append-only'); END;
CREATE TRIGGER reuse_grants_stay BEFORE DELETE ON reuse_grants
BEGIN SELECT RAISE(ABORT, 'reuse_grants is append-only'); END;
