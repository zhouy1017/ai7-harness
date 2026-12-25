-- 书库：稿面上的标记，和编辑对它们的决定。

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
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'mark', ai7_digest(
        last.rev, NEW.kind, NEW.paragraph, NEW.range_start, NEW.range_end, NEW.placed, NEW.quote,
        NEW.replacement, NEW.body, NEW.state, NEW.finding, NEW.round, NEW.source
    ), last.rev
    FROM (SELECT 1) LEFT JOIN (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) AS last;
    UPDATE marks SET rev = (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) WHERE id = NEW.id;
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
    VALUES (NEW.id, 'mark', (SELECT rev FROM marks WHERE id = NEW.id), OLD.rev);
END;

CREATE TRIGGER marks_removed AFTER DELETE ON marks BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'mark', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1);
    INSERT OR REPLACE INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'mark', ai7_digest(OLD.rev, 'gone'));
END;

CREATE TABLE mark_decisions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    mark TEXT NOT NULL,
    decision TEXT NOT NULL,
    reason TEXT,
    -- 改过再采纳时，实际写进稿件的文字。
    applied TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX mark_decisions_in_order ON mark_decisions (mark, seq);

CREATE TRIGGER mark_decisions_keep BEFORE UPDATE ON mark_decisions
BEGIN SELECT RAISE(ABORT, 'mark_decisions is append-only'); END;
CREATE TRIGGER mark_decisions_stay BEFORE DELETE ON mark_decisions
BEGIN SELECT RAISE(ABORT, 'mark_decisions is append-only'); END;
