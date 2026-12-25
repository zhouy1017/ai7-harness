-- 书库：现在的稿件。章、段、停用的段、接缝、本书简报。

CREATE TABLE manuscripts (
    id TEXT PRIMARY KEY,
    book TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

-- 正文和脚注都是段，都有段号，标记可以挂在任何一段上。
-- place 只管先后，不是第几段：隔着 2^32 排，中间加段不用动别的段。并列时按 id。
CREATE TABLE paragraphs (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    part TEXT NOT NULL DEFAULT 'body' CHECK (part IN ('body', 'footnote', 'endnote')),
    place INTEGER NOT NULL,
    -- 标题层级，0 是普通段落。
    level INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    -- 样式、行内格式，以及脚注、图片、域在段里的位置。
    attrs TEXT NOT NULL DEFAULT '{}',
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX paragraphs_in_order ON paragraphs (manuscript, part, place, id);

-- 停用的段，删掉那一刻的样子。撤销时用原来的号加回 paragraphs，这里就自动拿掉。
CREATE TABLE retired_paragraphs (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL,
    part TEXT NOT NULL,
    place INTEGER NOT NULL,
    level INTEGER NOT NULL,
    text TEXT NOT NULL,
    attrs TEXT NOT NULL,
    format INTEGER NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TRIGGER paragraphs_added AFTER INSERT ON paragraphs BEGIN
    UPDATE paragraphs SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.manuscript, NEW.part, NEW.place,
        NEW.level, NEW.text, NEW.attrs
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'paragraph', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM paragraphs WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
    DELETE FROM retired_paragraphs WHERE id = NEW.id;
END;

CREATE TRIGGER paragraphs_changed AFTER UPDATE OF
    manuscript, part, place, level, text, attrs
ON paragraphs
WHEN (OLD.manuscript, OLD.part, OLD.place, OLD.level, OLD.text, OLD.attrs)
    IS NOT (NEW.manuscript, NEW.part, NEW.place, NEW.level, NEW.text, NEW.attrs) BEGIN
    UPDATE paragraphs SET rev = ai7_digest(
        OLD.rev, NEW.manuscript, NEW.part, NEW.place, NEW.level, NEW.text, NEW.attrs
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'paragraph', rev, OLD.rev
    FROM paragraphs WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER paragraphs_removed AFTER DELETE ON paragraphs BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'paragraph', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'paragraph', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
    INSERT OR REPLACE INTO retired_paragraphs
        (id, manuscript, part, place, level, text, attrs, format)
    VALUES (OLD.id, OLD.manuscript, OLD.part, OLD.place, OLD.level, OLD.text, OLD.attrs, OLD.format);
END;

-- 一章从哪一段开始，到下一章开始为止。先后跟着那一段走。title 为空就用那一段的文字。
CREATE TABLE chapters (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    opens TEXT NOT NULL UNIQUE REFERENCES paragraphs,
    title TEXT,
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX chapters_by_manuscript ON chapters (manuscript);

CREATE TRIGGER chapters_added AFTER INSERT ON chapters BEGIN
    UPDATE chapters SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.manuscript, NEW.opens, NEW.title
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'chapter', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM chapters WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER chapters_changed AFTER UPDATE OF
    manuscript, opens, title
ON chapters
WHEN (OLD.manuscript, OLD.opens, OLD.title)
    IS NOT (NEW.manuscript, NEW.opens, NEW.title) BEGIN
    UPDATE chapters SET rev = ai7_digest(OLD.rev, NEW.manuscript, NEW.opens, NEW.title) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'chapter', rev, OLD.rev
    FROM chapters WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER chapters_removed AFTER DELETE ON chapters BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'chapter', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'chapter', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 接缝：一段在 seam_at 处拆成两段，或者两段在这里并成一段。和 ai7_text::Seam 对应，撤销时原样反着用。
-- 旧库只记了哪段和哪段拆过、并过，没记位置。这种不能撤销，也不能猜一个位置。
CREATE TABLE seams (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    kind TEXT NOT NULL CHECK (kind IN ('split', 'merge')),
    source TEXT NOT NULL DEFAULT 'edit' CHECK (source IN ('edit', 'legacy')),
    seam_at INTEGER,
    kept TEXT CHECK (kept IN ('front', 'rear')),
    -- 整段用的号，和拆时新发、并时停用的号。
    kept_paragraph TEXT NOT NULL,
    other_paragraph TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    undone_at INTEGER,
    CONSTRAINT only_legacy_seams_lack_a_position
        CHECK (source = 'legacy' OR (seam_at IS NOT NULL AND kept IS NOT NULL)),
    CONSTRAINT a_seam_without_a_position_cannot_be_undone
        CHECK (undone_at IS NULL OR (seam_at IS NOT NULL AND kept IS NOT NULL))
) STRICT;
CREATE INDEX seams_by_other ON seams (other_paragraph);

CREATE TABLE briefs (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL UNIQUE REFERENCES manuscripts,
    content TEXT NOT NULL,
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER briefs_added AFTER INSERT ON briefs BEGIN
    UPDATE briefs SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.content
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'brief', rev, (SELECT rev FROM tombstones WHERE record = NEW.id),
        json_object('content', NEW.content)
    FROM briefs WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER briefs_changed AFTER UPDATE OF
    content
ON briefs
WHEN OLD.content IS NOT NEW.content BEGIN
    UPDATE briefs SET rev = ai7_digest(OLD.rev, NEW.content) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'brief', rev, OLD.rev,
        json_object('content', NEW.content)
    FROM briefs WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER briefs_removed AFTER DELETE ON briefs BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'brief', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'brief', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;
