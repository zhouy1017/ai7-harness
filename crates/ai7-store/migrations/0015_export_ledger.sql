-- 书库：导出账补齐返稿对回要用的。

-- 导出号，由导出的内容算出来：同一稿本、同样的选项导出两次，号相同，所以不要求唯一。
ALTER TABLE exports ADD COLUMN number TEXT;
CREATE INDEX exports_by_number ON exports (number) WHERE number IS NOT NULL;

-- 重建：编辑直接改的字也导成修订，它们没有标记，mark 要能空着；批注的三种编号各占一列。
CREATE TABLE export_entries_new (
    export TEXT NOT NULL REFERENCES exports,
    place INTEGER NOT NULL,
    -- 空的是编辑直接改的字。
    mark TEXT,
    -- 这一行是标记下面的哪条回复。空的是标记自己。
    reply TEXT,
    paragraph TEXT NOT NULL,
    -- 批注在 Word 里的三种编号：w:id、paraId、durableId。各家软件存盘时留下哪几种不一定，都记。
    comment_number INTEGER,
    para_id TEXT,
    durable_id TEXT,
    -- 批注末尾看得见的短号。
    short_code TEXT,
    signed_by TEXT,
    signed_at INTEGER,
    comment_hash BLOB,
    quote TEXT NOT NULL,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    removed TEXT,
    inserted TEXT,
    PRIMARY KEY (export, place),
    CHECK (reply IS NULL OR mark IS NOT NULL),
    CHECK (mark IS NOT NULL OR removed IS NOT NULL OR inserted IS NOT NULL)
) STRICT, WITHOUT ROWID;
INSERT INTO export_entries_new (export, place, mark, paragraph, comment_number, short_code,
    signed_by, signed_at, comment_hash, quote, before, after, removed, inserted)
SELECT export, place, mark, paragraph, comment_number, short_code,
    signed_by, signed_at, comment_hash, quote, before, after, removed, inserted
FROM export_entries;
DROP TABLE export_entries;
ALTER TABLE export_entries_new RENAME TO export_entries;

CREATE INDEX export_entries_by_code ON export_entries (short_code) WHERE short_code IS NOT NULL;
CREATE INDEX export_entries_by_mark ON export_entries (mark) WHERE mark IS NOT NULL;
CREATE INDEX export_entries_by_para_id ON export_entries (para_id) WHERE para_id IS NOT NULL;
CREATE INDEX export_entries_by_durable_id ON export_entries (durable_id)
    WHERE durable_id IS NOT NULL;

CREATE TRIGGER export_entries_keep BEFORE UPDATE ON export_entries
BEGIN SELECT RAISE(ABORT, 'export_entries is append-only'); END;
CREATE TRIGGER export_entries_stay BEFORE DELETE ON export_entries
BEGIN SELECT RAISE(ABORT, 'export_entries is append-only'); END;
