-- 书库：导出账。每次导出 Word 一行，里面每条标记一行，作者返稿时据此对回。

CREATE TABLE exports (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    -- 导错的稿次可以删，账要留着，所以不设外键。
    round TEXT,
    -- 导出那一刻的稿件。
    version TEXT REFERENCES versions (id),
    options TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX exports_in_order ON exports (manuscript, at, id);

CREATE TABLE export_entries (
    export TEXT NOT NULL REFERENCES exports,
    place INTEGER NOT NULL,
    mark TEXT NOT NULL,
    paragraph TEXT NOT NULL,
    -- Word 里的批注编号，和批注末尾看得见的短号。
    comment_number INTEGER,
    short_code TEXT,
    signed_by TEXT,
    signed_at INTEGER,
    comment_hash BLOB,
    quote TEXT NOT NULL,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    removed TEXT,
    inserted TEXT,
    PRIMARY KEY (export, place)
) STRICT, WITHOUT ROWID;
CREATE INDEX export_entries_by_code ON export_entries (short_code) WHERE short_code IS NOT NULL;
CREATE INDEX export_entries_by_mark ON export_entries (mark);

CREATE TRIGGER exports_keep BEFORE UPDATE ON exports
BEGIN SELECT RAISE(ABORT, 'exports is append-only'); END;
CREATE TRIGGER exports_stay BEFORE DELETE ON exports
BEGIN SELECT RAISE(ABORT, 'exports is append-only'); END;

CREATE TRIGGER export_entries_keep BEFORE UPDATE ON export_entries
BEGIN SELECT RAISE(ABORT, 'export_entries is append-only'); END;
CREATE TRIGGER export_entries_stay BEFORE DELETE ON export_entries
BEGIN SELECT RAISE(ABORT, 'export_entries is append-only'); END;
