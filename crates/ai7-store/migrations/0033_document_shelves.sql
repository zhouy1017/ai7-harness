-- 书库：一篇文档收在哪里，从哪次对话来的，和稿件一条一条核对的结果。

-- 从工作区的哪次对话来的，conversations 的号。别处写的空着。
ALTER TABLE documents ADD COLUMN conversation TEXT;

-- 归档、删除、找回，一次一行，用 at 最晚的一行，同一刻看 seq；写的时候 at 不能比已有的小。一行也没有的照常列着。
-- 不在 documents 上改，两台电脑各归档一次、各找回一次也合得起来。
CREATE TABLE document_shelves (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    document TEXT NOT NULL REFERENCES documents (id),
    -- 协议的 DocumentShelf。
    shelf TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX document_shelves_latest ON document_shelves (document, at, seq);

CREATE TRIGGER document_shelves_keep BEFORE UPDATE ON document_shelves
BEGIN SELECT RAISE(ABORT, 'document_shelves is append-only'); END;
CREATE TRIGGER document_shelves_stay BEFORE DELETE ON document_shelves
BEGIN SELECT RAISE(ABORT, 'document_shelves is append-only'); END;

-- 文档的一条和稿件核对过。重核是另写一行，用 at 最晚的，同一刻看 seq。
CREATE TABLE document_checks (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    document TEXT NOT NULL REFERENCES documents (id),
    -- 核的是文档的哪一版、哪一条（协议 Section 的 key）。
    version TEXT NOT NULL REFERENCES document_versions (id),
    entry TEXT NOT NULL,
    task TEXT NOT NULL REFERENCES tasks,
    -- 协议的 CheckVerdict。
    verdict TEXT NOT NULL,
    reason TEXT,
    -- 稿件里说到这一条的几处，和原文（JSON，有书稿文字）。
    places TEXT NOT NULL DEFAULT '[]',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX document_checks_latest ON document_checks (version, entry, at, seq);

CREATE TRIGGER document_checks_keep BEFORE UPDATE ON document_checks
BEGIN SELECT RAISE(ABORT, 'document_checks is append-only'); END;
CREATE TRIGGER document_checks_stay BEFORE DELETE ON document_checks
BEGIN SELECT RAISE(ABORT, 'document_checks is append-only'); END;
