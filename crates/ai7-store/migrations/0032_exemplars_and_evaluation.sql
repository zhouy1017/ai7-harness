-- 本社库：写文档参考的范例，评估方案的各版，出版以后的实际结果。

-- 过往的一篇文档。写同类文档时拿来参考，里面有别的书的文字。
CREATE TABLE exemplars (
    id TEXT PRIMARY KEY,
    -- 协议的 DocumentKind。
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    -- 哪本书的，照当时的写法。说不出的空着。
    book_title TEXT,
    author TEXT,
    -- 0 是编辑说了不再拿来参考。
    usable INTEGER NOT NULL DEFAULT 1 CHECK (usable IN (0, 1)),
    -- 从这里的哪本书来的，只有编号，那本书删了它还在。文件里收来的、旧版带来的没有。
    book TEXT,
    content TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX exemplars_by_kind ON exemplars (kind, usable, id);

CREATE TRIGGER exemplars_added AFTER INSERT ON exemplars BEGIN
    UPDATE exemplars SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.kind, NEW.title, NEW.book_title, NEW.author, NEW.usable, NEW.book, NEW.content
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'exemplar', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM exemplars WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER exemplars_changed AFTER UPDATE OF
    kind, title, book_title, author, usable, book, content
ON exemplars
WHEN (OLD.kind, OLD.title, OLD.book_title, OLD.author, OLD.usable, OLD.book, OLD.content)
    IS NOT (NEW.kind, NEW.title, NEW.book_title, NEW.author, NEW.usable, NEW.book, NEW.content)
BEGIN
    UPDATE exemplars SET rev = ai7_digest(
        OLD.rev,
        NEW.kind, NEW.title, NEW.book_title, NEW.author, NEW.usable, NEW.book, NEW.content
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'exemplar', rev, OLD.rev
    FROM exemplars WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER exemplars_removed AFTER DELETE ON exemplars BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'exemplar', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'exemplar', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 评估方案的一版，按内容的摘要认。在用哪一版写在 settings 里。
CREATE TABLE evaluation_versions (
    -- 协议的 EvaluationId。
    scheme TEXT NOT NULL,
    version TEXT NOT NULL,
    -- 这个方案的第几版，给人看的。
    number INTEGER NOT NULL CHECK (number > 0),
    -- 名字，一项一项协议的 EvaluationItem，刻度，照实际结果算出来的偏移（JSON）。分数是十分之一分的整数。
    body TEXT NOT NULL,
    -- 怎么来的（JSON）：随软件带的、编辑存的、旧版带来的。
    origin TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (scheme, version),
    UNIQUE (scheme, number)
) STRICT;

CREATE TRIGGER evaluation_versions_keep BEFORE UPDATE ON evaluation_versions
BEGIN SELECT RAISE(ABORT, 'evaluation_versions is append-only'); END;
CREATE TRIGGER evaluation_versions_stay BEFORE DELETE ON evaluation_versions
BEGIN SELECT RAISE(ABORT, 'evaluation_versions is append-only'); END;

-- 一本书出版以后的实际结果，编辑录的，校准评估用。改正是另写一行，用 at 最晚的，同一刻看 seq。
CREATE TABLE outcomes (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    -- 只有编号。那本书删了，这一行还在。
    book TEXT NOT NULL,
    -- 定价、首印数这些，协议的 OutcomeKind。
    kind TEXT NOT NULL,
    -- 编辑填的原样。
    value TEXT NOT NULL,
    -- 改正的是哪一行。
    replaces TEXT,
    note TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX outcomes_latest ON outcomes (book, kind, at, seq);

CREATE TRIGGER outcomes_keep BEFORE UPDATE ON outcomes
BEGIN SELECT RAISE(ABORT, 'outcomes is append-only'); END;
CREATE TRIGGER outcomes_stay BEFORE DELETE ON outcomes
BEGIN SELECT RAISE(ABORT, 'outcomes is append-only'); END;
