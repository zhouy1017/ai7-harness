-- 书库：工作区的对话、做过的每一步、换场快照、工作文件、等编辑同意的修改建议、联网前确认过的问题。
-- 都有书稿文字。tainted 是 1 的读过外来的文字，照着它再往外发以前要编辑确认。

CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    -- 收起来的时刻。开着的空着。
    closed_at INTEGER,
    -- 开始的时刻，不算内容。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX conversations_in_order ON conversations (at, id);

CREATE TRIGGER conversations_added AFTER INSERT ON conversations BEGIN
    UPDATE conversations SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.title, NEW.closed_at
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'conversation', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM conversations WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER conversations_changed AFTER UPDATE OF
    title, closed_at
ON conversations
WHEN (OLD.title, OLD.closed_at)
    IS NOT (NEW.title, NEW.closed_at)
BEGIN
    UPDATE conversations SET rev = ai7_digest(
        OLD.rev,
        NEW.title, NEW.closed_at
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'conversation', rev, OLD.rev
    FROM conversations WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER conversations_stay BEFORE DELETE ON conversations
BEGIN SELECT RAISE(ABORT, 'conversations stay'); END;

-- 编辑的原话和 AI7 的话，按 at 再按 seq 排。写的时候 at 不能比已有的小。
CREATE TABLE messages (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversation TEXT NOT NULL REFERENCES conversations,
    -- 协议的 Speaker。
    role TEXT NOT NULL,
    -- 协议的 TurnBody（JSON）。
    body TEXT NOT NULL,
    -- 这句话交给了哪个任务，或者是哪个任务说的。
    task TEXT REFERENCES tasks,
    tainted INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX messages_in_order ON messages (conversation, at, seq);

CREATE TRIGGER messages_keep BEFORE UPDATE ON messages
BEGIN SELECT RAISE(ABORT, 'messages is append-only'); END;
CREATE TRIGGER messages_stay BEFORE DELETE ON messages
BEGIN SELECT RAISE(ABORT, 'messages is append-only'); END;

-- 为一句话做的一步。存成技能时照它写步骤，不听模型自己说做过什么。
CREATE TABLE conversation_steps (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversation TEXT NOT NULL REFERENCES conversations,
    message TEXT NOT NULL REFERENCES messages (id),
    -- 协议的 StepTool。
    tool TEXT NOT NULL,
    task TEXT REFERENCES tasks,
    order_key TEXT,
    -- 规划的单、数目和缺口（JSON），协议的 TurnBody。
    body TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX conversation_steps_in_order ON conversation_steps (conversation, at, seq);

CREATE TRIGGER conversation_steps_keep BEFORE UPDATE ON conversation_steps
BEGIN SELECT RAISE(ABORT, 'conversation_steps is append-only'); END;
CREATE TRIGGER conversation_steps_stay BEFORE DELETE ON conversation_steps
BEGIN SELECT RAISE(ABORT, 'conversation_steps is append-only'); END;

-- 换场时的快照：到哪句话为止，现在说到哪里了。用 at 最晚的一行，同一刻看 seq。
CREATE TABLE scenes (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversation TEXT NOT NULL REFERENCES conversations,
    upto TEXT NOT NULL REFERENCES messages (id),
    body TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX scenes_latest ON scenes (conversation, at, seq);

CREATE TRIGGER scenes_keep BEFORE UPDATE ON scenes
BEGIN SELECT RAISE(ABORT, 'scenes is append-only'); END;
CREATE TRIGGER scenes_stay BEFORE DELETE ON scenes
BEGIN SELECT RAISE(ABORT, 'scenes is append-only'); END;

-- 一次对话里的一份工作文件，只在库里，不是磁盘上的文件。
CREATE TABLE work_files (
    -- 由对话和名字拼成：同一次对话里一个名字只有一份。
    id TEXT PRIMARY KEY CHECK (id = conversation || '/' || path),
    conversation TEXT NOT NULL REFERENCES conversations,
    path TEXT NOT NULL CHECK (path <> ''),
    content TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
    -- 最近一次改动，不算内容。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX work_files_in ON work_files (conversation, path);

CREATE TRIGGER work_files_added AFTER INSERT ON work_files BEGIN
    UPDATE work_files SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.conversation, NEW.path, NEW.content, NEW.tainted
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'work_file', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM work_files WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER work_files_changed AFTER UPDATE OF
    conversation, path, content, tainted
ON work_files
WHEN (OLD.conversation, OLD.path, OLD.content, OLD.tainted)
    IS NOT (NEW.conversation, NEW.path, NEW.content, NEW.tainted)
BEGIN
    UPDATE work_files SET rev = ai7_digest(
        OLD.rev,
        NEW.conversation, NEW.path, NEW.content, NEW.tainted
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'work_file', rev, OLD.rev
    FROM work_files WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER work_files_removed AFTER DELETE ON work_files BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'work_file', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'work_file', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 等编辑同意的一条修改建议。一起提的是一组。同意了才成为标记。
CREATE TABLE proposals (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversation TEXT NOT NULL REFERENCES conversations,
    batch TEXT NOT NULL,
    -- 协议的 Place（JSON），和那里的原文。
    place TEXT NOT NULL,
    quote TEXT NOT NULL,
    becomes TEXT NOT NULL,
    reason TEXT,
    -- 从哪条发现来的。
    finding TEXT REFERENCES findings (id),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX proposals_in_batch ON proposals (batch, seq);
CREATE INDEX proposals_of ON proposals (conversation, at, seq);

CREATE TRIGGER proposals_keep BEFORE UPDATE ON proposals
BEGIN SELECT RAISE(ABORT, 'proposals is append-only'); END;
CREATE TRIGGER proposals_stay BEFORE DELETE ON proposals
BEGIN SELECT RAISE(ABORT, 'proposals is append-only'); END;

-- 一条建议编辑怎么办了，用 at 最晚的一行，同一刻看 seq。没有行的还等着；原文变了的现看，不写在这里。
CREATE TABLE proposal_fates (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    proposal TEXT NOT NULL REFERENCES proposals (id),
    -- 协议的 ProposalFate。
    fate TEXT NOT NULL,
    -- 同意以后成了哪条标记。
    mark TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((fate = 'agreed') = (mark IS NOT NULL))
) STRICT;
CREATE INDEX proposal_fates_latest ON proposal_fates (proposal, at, seq);

CREATE TRIGGER proposal_fates_keep BEFORE UPDATE ON proposal_fates
BEGIN SELECT RAISE(ABORT, 'proposal_fates is append-only'); END;
CREATE TRIGGER proposal_fates_stay BEFORE DELETE ON proposal_fates
BEGIN SELECT RAISE(ABORT, 'proposal_fates is append-only'); END;

-- 联网以前请编辑确认过的一个问题。同一次对话里确认过的，原样再问就不用再确认。
CREATE TABLE asked_questions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversation TEXT NOT NULL REFERENCES conversations,
    question TEXT NOT NULL,
    digest BLOB NOT NULL,
    -- 1 编辑同意发出去，0 不同意。用 at 最晚的一行，同一刻看 seq。
    allowed INTEGER NOT NULL CHECK (allowed IN (0, 1)),
    -- 1 是读了外来的文字以后才冒出来的。
    tainted INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX asked_questions_latest ON asked_questions (conversation, digest, at, seq);

CREATE TRIGGER asked_questions_keep BEFORE UPDATE ON asked_questions
BEGIN SELECT RAISE(ABORT, 'asked_questions is append-only'); END;
CREATE TRIGGER asked_questions_stay BEFORE DELETE ON asked_questions
BEGIN SELECT RAISE(ABORT, 'asked_questions is append-only'); END;
