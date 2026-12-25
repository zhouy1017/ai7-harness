-- 书库：标记说得出和哪一条冲突；腾位置不算改了那一段。

-- 冲突：两条建议改同一处，接受了一条，另一条在这里写着接受的是哪一条。和 bundle 一样由 source 算出来，
-- 所以算进版次，撤销时跟着整条放回去。
ALTER TABLE marks ADD COLUMN conflict TEXT AS (
    CASE WHEN json_valid(source) THEN json_extract(source, '$.conflict') END
) VIRTUAL;
CREATE INDEX marks_conflicting ON marks (manuscript, id) WHERE conflict IS NOT NULL;

-- 数数只走这一个索引，冲突的也在这一遍里数出来。
DROP INDEX marks_by_count;
CREATE INDEX marks_by_count
    ON marks (manuscript, state, kind, origin, unreviewed, placed, conflict, id);

-- 被挪过几次来腾位置。两段之间挤满了，要把后面没改过的段往后让：这时 place 和它一起改，它加一。
-- 这不是编辑做的，不算改动：不然另一台电脑改过的段，合并时会当成两边都改过。
-- 编辑自己挪的段只改 place，仍然算。停用的段没有来历，直接改 place 就行。
ALTER TABLE paragraphs ADD COLUMN shifts INTEGER NOT NULL DEFAULT 0;

DROP TRIGGER paragraphs_changed;
CREATE TRIGGER paragraphs_changed AFTER UPDATE OF
    manuscript, part, place, level, text, attrs
ON paragraphs
WHEN (OLD.manuscript, OLD.part, OLD.place, OLD.level, OLD.text, OLD.attrs)
    IS NOT (NEW.manuscript, NEW.part,
        CASE WHEN NEW.shifts = OLD.shifts THEN NEW.place ELSE OLD.place END,
        NEW.level, NEW.text, NEW.attrs) BEGIN
    UPDATE paragraphs SET rev = ai7_digest(
        OLD.rev, NEW.manuscript, NEW.part, NEW.place, NEW.level, NEW.text, NEW.attrs
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'paragraph', rev, OLD.rev
    FROM paragraphs WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

-- 腾位置时，停用的段按原来的先后一起让。
CREATE INDEX retired_in_order ON retired_paragraphs (manuscript, part, place, id);
