-- 书库：版本、原件和稿次。存版本时才写；段落内容和没动过的章只存一份。

-- hash = ai7_digest(part, level, text, attrs)。
CREATE TABLE paragraph_contents (
    hash BLOB PRIMARY KEY,
    part TEXT NOT NULL,
    level INTEGER NOT NULL,
    text TEXT NOT NULL,
    attrs TEXT NOT NULL,
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TRIGGER paragraph_contents_keep BEFORE UPDATE ON paragraph_contents
BEGIN SELECT RAISE(ABORT, 'paragraph_contents is append-only'); END;
CREATE TRIGGER paragraph_contents_stay BEFORE DELETE ON paragraph_contents
BEGIN SELECT RAISE(ABORT, 'paragraph_contents is append-only'); END;

-- 一章里依次有哪些段。hash 由各行的段号和内容摘要依次算出。
CREATE TABLE chapter_lists (
    hash BLOB PRIMARY KEY,
    paragraphs INTEGER NOT NULL
) STRICT;
CREATE TABLE chapter_list_items (
    list BLOB NOT NULL REFERENCES chapter_lists,
    place INTEGER NOT NULL,
    paragraph TEXT NOT NULL,
    content BLOB NOT NULL REFERENCES paragraph_contents,
    PRIMARY KEY (list, place)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER chapter_lists_keep BEFORE UPDATE ON chapter_lists
BEGIN SELECT RAISE(ABORT, 'chapter_lists is append-only'); END;
CREATE TRIGGER chapter_lists_stay BEFORE DELETE ON chapter_lists
BEGIN SELECT RAISE(ABORT, 'chapter_lists is append-only'); END;

CREATE TRIGGER chapter_list_items_keep BEFORE UPDATE ON chapter_list_items
BEGIN SELECT RAISE(ABORT, 'chapter_list_items is append-only'); END;
CREATE TRIGGER chapter_list_items_stay BEFORE DELETE ON chapter_list_items
BEGIN SELECT RAISE(ABORT, 'chapter_list_items is append-only'); END;

-- 列出来按 created_at 再按 seq 排：时间只到秒，同一秒里的靠 seq。
CREATE TABLE versions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    note TEXT,
    -- 从哪一版改来的，属于哪一稿。都可能已经删掉，所以不设外键。
    previous TEXT,
    round TEXT,
    -- 其余的，如旧库里程碑上谁在什么时候签过。
    detail TEXT NOT NULL DEFAULT '{}',
    characters INTEGER NOT NULL,
    paragraphs INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX versions_in_order ON versions (manuscript, created_at, seq);

CREATE TRIGGER versions_added AFTER INSERT ON versions BEGIN
    UPDATE versions SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.kind, NEW.name, NEW.note,
        NEW.previous, NEW.round, NEW.detail
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'version', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM versions WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER versions_changed AFTER UPDATE OF
    kind, name, note, previous, round, detail
ON versions
WHEN (OLD.kind, OLD.name, OLD.note, OLD.previous, OLD.round, OLD.detail)
    IS NOT (NEW.kind, NEW.name, NEW.note, NEW.previous, NEW.round, NEW.detail) BEGIN
    UPDATE versions SET rev = ai7_digest(
        OLD.rev, NEW.kind, NEW.name, NEW.note, NEW.previous, NEW.round, NEW.detail
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'version', rev, OLD.rev
    FROM versions WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER versions_removed AFTER DELETE ON versions BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'version', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'version', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 一个版本里依次有哪些章。每一段都归某一章，没有分章的稿件也有一章。
CREATE TABLE version_chapters (
    version TEXT NOT NULL REFERENCES versions (id) ON DELETE CASCADE,
    place INTEGER NOT NULL,
    chapter TEXT NOT NULL,
    title TEXT,
    list BLOB NOT NULL REFERENCES chapter_lists,
    PRIMARY KEY (version, place)
) STRICT, WITHOUT ROWID;

-- 收到过的每一份原件，包括没有成为稿次的，如没有变化的返稿、文档的原件。
CREATE TABLE sources (
    id TEXT PRIMARY KEY,
    -- 原件的 SHA-256，文件在 originals 里。
    original BLOB NOT NULL,
    -- 原件读不了、先转换过的（如 .doc），这是转换后真正读的那一份。
    converted BLOB,
    -- 当时的文件名，不含所在目录。
    name TEXT NOT NULL,
    -- 怎么来的：什么格式、哪个程序转换的、带修订的稿件按哪种读法。
    detail TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER sources_added AFTER INSERT ON sources BEGIN
    UPDATE sources SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.original, NEW.converted,
        NEW.name, NEW.detail
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'source', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM sources WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER sources_changed AFTER UPDATE OF
    original, converted, name, detail
ON sources
WHEN (OLD.original, OLD.converted, OLD.name, OLD.detail)
    IS NOT (NEW.original, NEW.converted, NEW.name, NEW.detail) BEGIN
    UPDATE sources SET rev = ai7_digest(
        OLD.rev, NEW.original, NEW.converted, NEW.name, NEW.detail
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'source', rev, OLD.rev
    FROM sources WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER sources_removed AFTER DELETE ON sources BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'source', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'source', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 作者交来的每一稿。content 是收到时的样子，存成一个版本。
CREATE TABLE rounds (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    number INTEGER NOT NULL,
    name TEXT,
    source TEXT REFERENCES sources,
    content TEXT NOT NULL REFERENCES versions (id),
    -- 导入时没能保住的东西。
    report TEXT NOT NULL DEFAULT '{}',
    received_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    UNIQUE (manuscript, number)
) STRICT;

CREATE TRIGGER rounds_added AFTER INSERT ON rounds BEGIN
    UPDATE rounds SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.manuscript, NEW.number, NEW.name,
        NEW.source, NEW.content, NEW.report, NEW.received_at
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'round', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM rounds WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER rounds_changed AFTER UPDATE OF
    manuscript, number, name, source, content, report, received_at
ON rounds
WHEN (OLD.manuscript, OLD.number, OLD.name, OLD.source, OLD.content, OLD.report, OLD.received_at)
    IS NOT (NEW.manuscript, NEW.number, NEW.name, NEW.source, NEW.content, NEW.report, NEW.received_at) BEGIN
    UPDATE rounds SET rev = ai7_digest(
        OLD.rev, NEW.manuscript, NEW.number, NEW.name, NEW.source, NEW.content, NEW.report,
        NEW.received_at
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'round', rev, OLD.rev
    FROM rounds WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER rounds_removed AFTER DELETE ON rounds BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'round', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'round', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;


-- 原件里第几段是哪一段、当时是什么内容。导出时靠它只换改过的段。
-- 原件的一段拆成几段导入的，占几行，piece 从 1 排起，导出时按它并回一段。
-- part 是原件里的哪一块：正文、脚注、第几个文本框。
CREATE TABLE round_paragraphs (
    round TEXT NOT NULL REFERENCES rounds ON DELETE CASCADE,
    part TEXT NOT NULL,
    number INTEGER NOT NULL,
    piece INTEGER NOT NULL DEFAULT 1 CHECK (piece >= 1),
    -- 从原件那一段的第几个 UTF-16 单位起。和前一截之间空出来的，是拆在那里的软回车。
    starts_at INTEGER NOT NULL DEFAULT 0,
    paragraph TEXT NOT NULL,
    content BLOB NOT NULL REFERENCES paragraph_contents,
    PRIMARY KEY (round, part, number, piece)
) STRICT, WITHOUT ROWID;

-- 哪一版定为发稿。最后一行算数。
CREATE TABLE final_versions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL REFERENCES versions (id),
    note TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TRIGGER final_versions_keep BEFORE UPDATE ON final_versions
BEGIN SELECT RAISE(ABORT, 'final_versions is append-only'); END;
CREATE TRIGGER final_versions_stay BEFORE DELETE ON final_versions
BEGIN SELECT RAISE(ABORT, 'final_versions is append-only'); END;
