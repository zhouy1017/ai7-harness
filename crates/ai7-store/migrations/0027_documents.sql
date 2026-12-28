-- 书库：审稿报告、简介这些文档。版本只追加；编辑没有存成版本的手改在草稿里；打分另记。

CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    -- 协议的 DocumentKind。
    kind TEXT NOT NULL,
    -- 交给谁看，能放什么材料由它定，协议的 Channel。
    channel TEXT NOT NULL,
    -- 给谁看，编辑填的。没有说的空着，按对外写。
    audience TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX documents_by_kind ON documents (kind, at);

CREATE TRIGGER documents_keep BEFORE UPDATE ON documents
BEGIN SELECT RAISE(ABORT, 'documents do not change'); END;
CREATE TRIGGER documents_stay BEFORE DELETE ON documents
BEGIN SELECT RAISE(ABORT, 'documents stay'); END;

-- 用哪一版看 at 最晚的，同一刻看 seq，beside 是 1 的不算；写的时候 at 不能比已有的小。第几版按先后现数，不存：
-- 两台电脑会各写一个“第 3 版”。
CREATE TABLE document_versions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    document TEXT NOT NULL REFERENCES documents (id),
    -- 照哪一版来的：改的、更新的是上一版，恢复的是恢复的那一版。头一版没有。
    from_version TEXT,
    -- 怎么来的，协议的 DocumentSource：AI 写的、更新的都是 ai7。
    made_by TEXT NOT NULL,
    -- 1 是只留在旁边的：只在版本清单里，不拿来当最新的。有两种：合并两台电脑时，那边没有存成版的手改；AI 写着的
    -- 时候这一篇又有了别的改动，和它对不上的那一份草稿。
    beside INTEGER NOT NULL DEFAULT 0 CHECK (beside IN (0, 1)),
    -- 编辑给这一版起的名字。没有起的空着。
    name TEXT,
    -- 文档的标题。
    title TEXT NOT NULL,
    -- 依据哪个稿件版本，属于哪个稿次。恢复、手改存版、接着改，都沿用来的那一版的。旧版带来的没有。
    version TEXT,
    round TEXT,
    -- 哪个任务写的，用了哪些技能（一列协议的 UsedSkill，JSON），哪个模型。编辑写的没有。
    task TEXT REFERENCES tasks,
    skills TEXT NOT NULL DEFAULT '[]',
    model TEXT,
    -- content 的摘要，验讫章和打分按它认。
    digest BLOB NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    -- 全文，协议的 DocumentBody（JSON），有书稿文字。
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
    -- 这一版以后手改存过几次，就是协议 DocumentAt 的 edits，每存一次加一。没有草稿就是 0 次。不算内容。
    edits INTEGER NOT NULL DEFAULT 1 CHECK (edits > 0),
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

-- 打分，协议的 ScoreSheet：用什么方法、内容是第几种格式、内容本身。换打分方法只加行，不改表。
-- 一版文档用 at 最晚的一行，同一刻看 seq；写的时候 at 不能比已有的小。
CREATE TABLE scores (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    document TEXT NOT NULL REFERENCES documents (id),
    -- 对着文档的哪一版打的。
    version TEXT NOT NULL REFERENCES document_versions (id),
    -- 协议的 DocumentSource：ai7 程序照刻度算的、editor 编辑改过的、restored 跟着旧版恢复来的、legacy 从旧版带来的。
    made_by TEXT NOT NULL,
    method TEXT NOT NULL,
    format INTEGER NOT NULL,
    -- 各项的分、依据、风险、总分和结论（JSON），有书稿文字。
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX scores_latest ON scores (version, at, seq);

CREATE TRIGGER scores_keep BEFORE UPDATE ON scores
BEGIN SELECT RAISE(ABORT, 'scores is append-only'); END;
CREATE TRIGGER scores_stay BEFORE DELETE ON scores
BEGIN SELECT RAISE(ABORT, 'scores is append-only'); END;
