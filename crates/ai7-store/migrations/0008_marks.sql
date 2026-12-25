-- 书库：稿面上的标记，编辑对它们的决定，和下面的回复。

CREATE TABLE marks (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    kind TEXT NOT NULL CHECK (kind IN ('suggestion', 'comment', 'note', 'highlight')),
    -- 段号可能已经停用，所以不设外键。placed 为 0 是待重定位，这时位置和原文是最后一次认得时的。
    paragraph TEXT NOT NULL,
    range_start INTEGER NOT NULL,
    range_end INTEGER NOT NULL,
    placed INTEGER NOT NULL DEFAULT 1,
    quote TEXT NOT NULL,
    replacement TEXT,
    body TEXT,
    -- 最近一次决定的结果，和 mark_decisions 在同一次写入里改。
    state TEXT NOT NULL DEFAULT 'open',
    -- 从哪条原始发现来的。写下就不改。
    finding TEXT,
    round TEXT REFERENCES rounds,
    source TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    CHECK (0 <= range_start AND range_start <= range_end)
) STRICT;
CREATE INDEX marks_by_place ON marks (paragraph, range_start, id);
CREATE INDEX marks_by_state ON marks (manuscript, state, kind, id);
CREATE INDEX marks_unplaced ON marks (manuscript, id) WHERE placed = 0;
CREATE INDEX marks_by_finding ON marks (finding) WHERE finding IS NOT NULL;

CREATE TRIGGER marks_added AFTER INSERT ON marks BEGIN
    UPDATE marks SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.kind, NEW.paragraph,
        NEW.range_start, NEW.range_end, NEW.placed, NEW.quote, NEW.replacement, NEW.body,
        NEW.state, NEW.finding, NEW.round, NEW.source
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'mark', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM marks WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER marks_changed AFTER UPDATE OF
    kind, paragraph, range_start, range_end, placed, quote, replacement, body, state, finding,
    round, source
ON marks
WHEN (OLD.kind, OLD.paragraph, OLD.range_start, OLD.range_end, OLD.placed, OLD.quote,
    OLD.replacement, OLD.body, OLD.state, OLD.finding, OLD.round, OLD.source)
    IS NOT (NEW.kind, NEW.paragraph, NEW.range_start, NEW.range_end, NEW.placed, NEW.quote,
    NEW.replacement, NEW.body, NEW.state, NEW.finding, NEW.round, NEW.source) BEGIN
    UPDATE marks SET rev = ai7_digest(
        OLD.rev, NEW.kind, NEW.paragraph, NEW.range_start, NEW.range_end, NEW.placed, NEW.quote,
        NEW.replacement, NEW.body, NEW.state, NEW.finding, NEW.round, NEW.source
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'mark', rev, OLD.rev
    FROM marks WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER marks_removed AFTER DELETE ON marks BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'mark', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'mark', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

CREATE TABLE mark_decisions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    mark TEXT NOT NULL,
    decision TEXT NOT NULL,
    reason TEXT,
    -- 改过再采纳时，实际写进稿件的文字。
    applied TEXT,
    -- 其余的，如理由是选的还是写的、补充反馈、当时的版本。
    detail TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX mark_decisions_in_order ON mark_decisions (mark, seq);

CREATE TRIGGER mark_decisions_keep BEFORE UPDATE ON mark_decisions
BEGIN SELECT RAISE(ABORT, 'mark_decisions is append-only'); END;
CREATE TRIGGER mark_decisions_stay BEFORE DELETE ON mark_decisions
BEGIN SELECT RAISE(ABORT, 'mark_decisions is append-only'); END;

CREATE TABLE mark_replies (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    mark TEXT NOT NULL,
    -- 署名。
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX mark_replies_in_order ON mark_replies (mark, seq);

CREATE TRIGGER mark_replies_keep BEFORE UPDATE ON mark_replies
BEGIN SELECT RAISE(ABORT, 'mark_replies is append-only'); END;
CREATE TRIGGER mark_replies_stay BEFORE DELETE ON mark_replies
BEGIN SELECT RAISE(ABORT, 'mark_replies is append-only'); END;
