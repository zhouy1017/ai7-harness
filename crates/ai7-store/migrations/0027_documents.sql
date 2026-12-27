-- 书库：审稿报告、简介这些文档。版本只追加；编辑没有存成版本的改动在草稿里；打分另记。

CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    -- 审稿报告、撰稿审稿稿、总结、文案、审读报告、改写、编校说明、投稿模板。
    kind TEXT NOT NULL,
    -- 营销文案给哪个渠道用。别的没有。
    channel TEXT,
    -- 来源（JSON）：哪次任务写的，或者从哪个文件导入。
    source TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX documents_by_kind ON documents (kind, at);

CREATE TRIGGER documents_keep BEFORE UPDATE ON documents
BEGIN SELECT RAISE(ABORT, 'documents do not change'); END;
CREATE TRIGGER documents_stay BEFORE DELETE ON documents
BEGIN SELECT RAISE(ABORT, 'documents stay'); END;

-- 用哪一版看 at 最晚的，merge 的不算；写的时候 at 不能比已有的小。第几版按先后现数，不存：两台电脑会各写
-- 一个“第 3 版”。
CREATE TABLE document_versions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    document TEXT NOT NULL REFERENCES documents (id),
    -- 从哪一版改来。
    from_version TEXT,
    -- model 模型写的、editor 编辑改的、import 导入的、update 按改动更新的、merge 两台电脑都改过草稿，
    -- 合并时把另一台的那份留在这里。
    made_by TEXT NOT NULL,
    title TEXT NOT NULL,
    -- 依据哪个稿件版本，属于哪个稿次。
    version TEXT,
    round TEXT,
    -- 评级、依据了什么、用了哪些功能（JSON）。
    basis TEXT NOT NULL DEFAULT '{}',
    task TEXT REFERENCES tasks,
    model TEXT,
    -- content 的摘要，验讫章和打分按它认。
    digest BLOB NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    -- 全文（JSON），有书稿文字。
    content TEXT NOT NULL
) STRICT;
CREATE INDEX document_versions_latest ON document_versions (document, at, seq);

CREATE TRIGGER document_versions_keep BEFORE UPDATE ON document_versions
BEGIN SELECT RAISE(ABORT, 'document_versions is append-only'); END;
CREATE TRIGGER document_versions_stay BEFORE DELETE ON document_versions
BEGIN SELECT RAISE(ABORT, 'document_versions is append-only'); END;

-- 编辑正在改、还没有存成一版的。一份文档只有一份草稿，编号就是文档的号。存成一版就删掉。
CREATE TABLE document_drafts (
    id TEXT PRIMARY KEY REFERENCES documents (id),
    from_version TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    -- 最近一次改动，不算内容。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER document_drafts_added AFTER INSERT ON document_drafts BEGIN
    UPDATE document_drafts SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.from_version, NEW.title, NEW.content
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'document_draft', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM document_drafts WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER document_drafts_changed AFTER UPDATE OF
    from_version, title, content
ON document_drafts
WHEN (OLD.from_version, OLD.title, OLD.content) IS NOT (NEW.from_version, NEW.title, NEW.content)
BEGIN
    UPDATE document_drafts SET rev = ai7_digest(
        OLD.rev, NEW.from_version, NEW.title, NEW.content
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'document_draft', rev, OLD.rev
    FROM document_drafts WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER document_drafts_removed AFTER DELETE ON document_drafts BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'document_draft', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'document_draft', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 打分：用什么方法、内容是第几种格式、内容本身。换打分方法只加行，不改表。
CREATE TABLE scores (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    document TEXT NOT NULL REFERENCES documents (id),
    -- 对着文档的哪一版打的。
    version TEXT NOT NULL REFERENCES document_versions (id),
    -- program 程序算的、editor 编辑改的、import 导入文件里原有的。
    made_by TEXT NOT NULL,
    method TEXT NOT NULL,
    format INTEGER NOT NULL,
    -- 各维的分、理由和总分（JSON），有书稿文字。
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX scores_latest ON scores (version, at, seq);

CREATE TRIGGER scores_keep BEFORE UPDATE ON scores
BEGIN SELECT RAISE(ABORT, 'scores is append-only'); END;
CREATE TRIGGER scores_stay BEFORE DELETE ON scores
BEGIN SELECT RAISE(ABORT, 'scores is append-only'); END;
