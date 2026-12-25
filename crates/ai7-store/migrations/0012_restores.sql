-- 书库：恢复与返回的账、原件是哪一版程序读的、哪一版算发稿。

-- 每次恢复或返回一行。恢复以前自动留的那一版在 kept；没有差别、没有另存的，指着内容相同的那一版。
-- 还能返回的，是没有别的行 returns 指着它的恢复；嵌套恢复时从最后一次往回退。
CREATE TABLE restores (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    kind TEXT NOT NULL CHECK (kind IN ('restore', 'return')),
    -- 恢复到哪一版；返回的，是返回到的那一版，也就是那次恢复的 kept。
    target TEXT NOT NULL,
    kept TEXT NOT NULL,
    -- 返回的是哪一次恢复。
    returns TEXT REFERENCES restores (id),
    -- 做完以后两个分区的版本，和这时最后一条决定的 seq。以后的决定都比它大，返回时据此认出“之后改判过”。
    text_version INTEGER NOT NULL,
    marks_version INTEGER NOT NULL,
    last_decision INTEGER NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((kind = 'return') = (returns IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX restores_returned ON restores (returns) WHERE returns IS NOT NULL;
CREATE INDEX restores_in_order ON restores (manuscript, seq);

-- 那一次动了哪些标记，动之前和动之后的样子（JSON）。没有动的不写。
CREATE TABLE restore_marks (
    restore TEXT NOT NULL REFERENCES restores (id),
    mark TEXT NOT NULL,
    -- reopened：接受过，文字退回了，转回待处置；edited：手改被退掉，转回待处置；
    -- unplaced：找不到原文，位置待确认；moved：只挪了位置；back：返回时还原。
    effect TEXT NOT NULL,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    PRIMARY KEY (restore, mark)
) STRICT, WITHOUT ROWID;
CREATE INDEX restore_marks_by_mark ON restore_marks (mark);

CREATE TRIGGER restores_keep BEFORE UPDATE ON restores
BEGIN SELECT RAISE(ABORT, 'restores is append-only'); END;
CREATE TRIGGER restores_stay BEFORE DELETE ON restores
BEGIN SELECT RAISE(ABORT, 'restores is append-only'); END;
CREATE TRIGGER restore_marks_keep BEFORE UPDATE ON restore_marks
BEGIN SELECT RAISE(ABORT, 'restore_marks is append-only'); END;
CREATE TRIGGER restore_marks_stay BEFORE DELETE ON restore_marks
BEGIN SELECT RAISE(ABORT, 'restore_marks is append-only'); END;

-- 哪一版读文件的程序读出来的。读法改了以后，靠它知道哪些原件要重读。旧库带来的没有。
ALTER TABLE sources ADD COLUMN parser INTEGER;

DROP TRIGGER sources_added;
CREATE TRIGGER sources_added AFTER INSERT ON sources BEGIN
    UPDATE sources SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.original, NEW.converted,
        NEW.name, NEW.detail, NEW.parser
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'source', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM sources WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

DROP TRIGGER sources_changed;
CREATE TRIGGER sources_changed AFTER UPDATE OF
    original, converted, name, detail, parser
ON sources
WHEN (OLD.original, OLD.converted, OLD.name, OLD.detail, OLD.parser)
    IS NOT (NEW.original, NEW.converted, NEW.name, NEW.detail, NEW.parser) BEGIN
    UPDATE sources SET rev = ai7_digest(
        OLD.rev, NEW.original, NEW.converted, NEW.name, NEW.detail, NEW.parser
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'source', rev, OLD.rev
    FROM sources WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

-- 哪一版算发稿：没有被别的行 replaces 指着的那一行，不看哪一行在最后。
-- 合并会把另一台电脑更早定的补在后面，只看最后一行会认错。两台各定了一版，会剩下两行，
-- 用后定的（at 大的，再按 id）。所以定新的一版时，replaces 写现在算数的那一行，at 要比已有的都大：
-- 两台电脑的钟不一样准，光写现在的时间，可能定了不算数。
ALTER TABLE final_versions ADD COLUMN replaces TEXT;
DROP TRIGGER final_versions_keep;
UPDATE final_versions SET replaces = (
    SELECT earlier.id FROM final_versions AS earlier
    WHERE earlier.seq < final_versions.seq ORDER BY earlier.seq DESC LIMIT 1
);
CREATE TRIGGER final_versions_keep BEFORE UPDATE ON final_versions
BEGIN SELECT RAISE(ABORT, 'final_versions is append-only'); END;
CREATE INDEX final_versions_replaced ON final_versions (replaces) WHERE replaces IS NOT NULL;
