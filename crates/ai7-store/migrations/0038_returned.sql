-- 书库：作者返稿。批注和修订对回了哪条标记、每章改到什么程度、和作者说好的事。都有书稿文字。
-- 前三张跟着稿次走，导错的稿次删掉时一起删。

-- 返稿里作者的一条批注或修订。
CREATE TABLE returned_notes (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    round TEXT NOT NULL REFERENCES rounds ON DELETE CASCADE,
    -- 协议的 ReturnedNoteKind。
    kind TEXT NOT NULL,
    author TEXT,
    text TEXT NOT NULL,
    -- 在新的一稿的哪里，协议的 Place（JSON）。说不出的空着。
    place TEXT,
    -- 照哪一次导出对上的，对回了哪条标记，凭什么（协议的 MatchedBy）。没有对上的空着。
    export TEXT REFERENCES exports (id),
    mark TEXT,
    how TEXT,
    -- 看着像是接受还是拒绝，协议的 AuthorSaid。只作提示，不改标记。
    hint TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((mark IS NULL) = (how IS NULL))
) STRICT;
CREATE INDEX returned_notes_of ON returned_notes (round, seq);
CREATE INDEX returned_notes_unplaced ON returned_notes (round, seq) WHERE mark IS NULL;
CREATE INDEX returned_notes_by_mark ON returned_notes (mark) WHERE mark IS NOT NULL;

CREATE TRIGGER returned_notes_keep BEFORE UPDATE ON returned_notes
BEGIN SELECT RAISE(ABORT, 'returned_notes is append-only'); END;

-- 没有对上的，编辑怎么办，用 at 最晚的一行，同一刻看 seq。
CREATE TABLE returned_note_fates (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL REFERENCES returned_notes (id) ON DELETE CASCADE,
    -- 协议的 NoteFate。
    fate TEXT NOT NULL,
    -- 编辑指认的那条标记。
    mark TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((fate = 'assigned') = (mark IS NOT NULL))
) STRICT;
CREATE INDEX returned_note_fates_latest ON returned_note_fates (note, at, seq);

CREATE TRIGGER returned_note_fates_keep BEFORE UPDATE ON returned_note_fates
BEGIN SELECT RAISE(ABORT, 'returned_note_fates is append-only'); END;

-- 这一稿和上一稿比，每章改到什么程度。
CREATE TABLE round_changes (
    round TEXT NOT NULL REFERENCES rounds ON DELETE CASCADE,
    -- 新的一稿的哪一章；删掉的写原来的号。
    chapter TEXT NOT NULL,
    -- 协议的 ChapterGrade。
    grade TEXT NOT NULL,
    -- 从哪里挪来的、分不清是哪一段的几处（JSON）。
    body TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (round, chapter)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER round_changes_keep BEFORE UPDATE ON round_changes
BEGIN SELECT RAISE(ABORT, 'round_changes is append-only'); END;

-- 和作者说好的一件事。
CREATE TABLE agreements (
    id TEXT PRIMARY KEY,
    -- 哪一稿时说好的，rounds 的号。稿次可能已经删掉，所以不设外键。
    round TEXT,
    text TEXT NOT NULL,
    -- 凭什么（JSON）：哪条标记、哪条批注、提纲的哪一条，或者编辑记下的几句话。
    basis TEXT NOT NULL DEFAULT '{}',
    -- 协议的 AgreementState。
    state TEXT NOT NULL,
    -- 上次对照的是哪一稿。还没对照过的空着。
    checked_round TEXT,
    -- 记下的时刻，不算内容。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX agreements_by_state ON agreements (state, at, id);

CREATE TRIGGER agreements_added AFTER INSERT ON agreements BEGIN
    UPDATE agreements SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.round, NEW.text, NEW.basis, NEW.state, NEW.checked_round
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'agreement', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM agreements WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER agreements_changed AFTER UPDATE OF
    round, text, basis, state, checked_round
ON agreements
WHEN (OLD.round, OLD.text, OLD.basis, OLD.state, OLD.checked_round)
    IS NOT (NEW.round, NEW.text, NEW.basis, NEW.state, NEW.checked_round)
BEGIN
    UPDATE agreements SET rev = ai7_digest(
        OLD.rev,
        NEW.round, NEW.text, NEW.basis, NEW.state, NEW.checked_round
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'agreement', rev, OLD.rev
    FROM agreements WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER agreements_removed AFTER DELETE ON agreements BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'agreement', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'agreement', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;
