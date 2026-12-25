-- 书库：版本和稿次。存版本时才写；段落内容和没动过的章只存一份。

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

CREATE TABLE versions (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    note TEXT,
    characters INTEGER NOT NULL,
    paragraphs INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX versions_in_order ON versions (manuscript, created_at, id);

CREATE TRIGGER versions_added AFTER INSERT ON versions BEGIN
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'version', ai7_digest(last.rev, NEW.kind, NEW.name, NEW.note), last.rev
    FROM (SELECT 1) LEFT JOIN (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) AS last;
    UPDATE versions SET rev = (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) WHERE id = NEW.id;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER versions_changed AFTER UPDATE OF
    kind, name, note
ON versions
WHEN (OLD.kind, OLD.name, OLD.note)
    IS NOT (NEW.kind, NEW.name, NEW.note) BEGIN
    UPDATE versions SET rev = ai7_digest(OLD.rev, NEW.kind, NEW.name, NEW.note) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    VALUES (NEW.id, 'version', (SELECT rev FROM versions WHERE id = NEW.id), OLD.rev);
END;

CREATE TRIGGER versions_removed AFTER DELETE ON versions BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'version', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1);
    INSERT OR REPLACE INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'version', ai7_digest(OLD.rev, 'gone'));
END;

-- 一个版本里依次有哪些章。每一段都归某一章，没有分章的稿件也有一章。
CREATE TABLE version_chapters (
    version TEXT NOT NULL REFERENCES versions ON DELETE CASCADE,
    place INTEGER NOT NULL,
    chapter TEXT NOT NULL,
    title TEXT,
    list BLOB NOT NULL REFERENCES chapter_lists,
    PRIMARY KEY (version, place)
) STRICT, WITHOUT ROWID;

-- 作者交来的每一稿。content 是收到时的样子，存成一个版本。
CREATE TABLE rounds (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    number INTEGER NOT NULL,
    name TEXT,
    -- Word 原件的 SHA-256 和当时的文件名，不含所在目录。
    original BLOB,
    original_name TEXT,
    content TEXT NOT NULL REFERENCES versions,
    -- 导入时没能保住的东西。
    report TEXT NOT NULL DEFAULT '{}',
    received_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    UNIQUE (manuscript, number)
) STRICT;

-- 原件里第几段是哪一段、当时是什么内容。导出时靠它只换改过的段。
CREATE TABLE round_paragraphs (
    round TEXT NOT NULL REFERENCES rounds ON DELETE CASCADE,
    part TEXT NOT NULL,
    number INTEGER NOT NULL,
    paragraph TEXT NOT NULL,
    content BLOB NOT NULL REFERENCES paragraph_contents,
    PRIMARY KEY (round, part, number)
) STRICT, WITHOUT ROWID;

-- 哪一版定为发稿。最后一行算数。
CREATE TABLE final_versions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL REFERENCES versions,
    note TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TRIGGER final_versions_keep BEFORE UPDATE ON final_versions
BEGIN SELECT RAISE(ABORT, 'final_versions is append-only'); END;
CREATE TRIGGER final_versions_stay BEFORE DELETE ON final_versions
BEGIN SELECT RAISE(ABORT, 'final_versions is append-only'); END;
