-- 两种库都有：在哪一层用哪些技能，等编辑确认的规则建议。本社和书系的在本社库，一本书自己的在书库。

-- 在一层里用一项技能。没有这一行就是没有启用。
CREATE TABLE skill_uses (
    -- 由层、书系和技能的名字拼成：两台电脑各自启用同一项技能，号也一样。
    id TEXT PRIMARY KEY
        CHECK (id = layer || '/' || coalesce(series, '') || '/' || skill),
    -- 协议的 RuleLayer。
    layer TEXT NOT NULL CHECK (layer IN ('house', 'series', 'book')),
    series TEXT,
    skill TEXT NOT NULL,
    -- 编辑确认启用的是哪一版。和现在的版本对不上就当没有启用，请编辑重新确认。
    version TEXT NOT NULL,
    -- 协议的 SkillUseMode。
    mode TEXT NOT NULL,
    -- 1 是停用了。
    retired INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    CHECK ((layer = 'series') = (series IS NOT NULL))
) STRICT;
CREATE INDEX skill_uses_by_layer ON skill_uses (layer, series, skill);

CREATE TRIGGER skill_uses_added AFTER INSERT ON skill_uses BEGIN
    UPDATE skill_uses SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.layer, NEW.series, NEW.skill, NEW.version, NEW.mode, NEW.retired
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'skill_use', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM skill_uses WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER skill_uses_changed AFTER UPDATE OF
    layer, series, skill, version, mode, retired
ON skill_uses
WHEN (OLD.layer, OLD.series, OLD.skill, OLD.version, OLD.mode, OLD.retired)
    IS NOT (NEW.layer, NEW.series, NEW.skill, NEW.version, NEW.mode, NEW.retired)
BEGIN
    UPDATE skill_uses SET rev = ai7_digest(
        OLD.rev,
        NEW.layer, NEW.series, NEW.skill, NEW.version, NEW.mode, NEW.retired
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'skill_use', rev, OLD.rev
    FROM skill_uses WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER skill_uses_removed AFTER DELETE ON skill_uses BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'skill_use', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'skill_use', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 一条规则建议。编辑排除过的也留着，再提不提要看它当时凭的是哪几件。
CREATE TABLE rule_suggestions (
    id TEXT PRIMARY KEY,
    -- 建议放在哪一层，协议的 RuleLayer。
    layer TEXT NOT NULL CHECK (layer IN ('house', 'series', 'book')),
    series TEXT,
    -- 说的是哪种写法、哪条规则、哪一类（JSON），认重复靠它，协议的 SuggestionAbout。写法是书稿里的字。
    subject TEXT NOT NULL,
    -- 协议的 SuggestionOffer。
    offer TEXT NOT NULL,
    -- 建议的话，给编辑看的，有书稿里的字。
    words TEXT NOT NULL,
    -- 不采纳过几次、接受过几次。
    rejected INTEGER NOT NULL CHECK (rejected >= 0),
    accepted INTEGER NOT NULL CHECK (accepted >= 0),
    -- 凭的是哪几件处置，experience_events 的号（JSON）。
    evidence TEXT NOT NULL,
    -- 协议的 SuggestionFrom。
    origin TEXT NOT NULL,
    -- 协议的 SuggestionState。
    state TEXT NOT NULL,
    -- 接受以后成了哪条规则。
    rule TEXT,
    decided_at INTEGER,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    CHECK ((layer = 'series') = (series IS NOT NULL)),
    CHECK (state <> 'accepted' OR rule IS NOT NULL),
    CHECK ((state = 'waiting') = (decided_at IS NULL))
) STRICT;
CREATE INDEX rule_suggestions_by_state ON rule_suggestions (state, at, id);
CREATE INDEX rule_suggestions_about ON rule_suggestions (subject);

CREATE TRIGGER rule_suggestions_added AFTER INSERT ON rule_suggestions BEGIN
    UPDATE rule_suggestions SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.layer, NEW.series, NEW.subject, NEW.offer, NEW.words, NEW.rejected, NEW.accepted,
        NEW.evidence, NEW.origin, NEW.state, NEW.rule, NEW.decided_at
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'rule_suggestion', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM rule_suggestions WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER rule_suggestions_changed AFTER UPDATE OF
    layer, series, subject, offer, words, rejected, accepted, evidence, origin, state, rule,
    decided_at
ON rule_suggestions
WHEN (OLD.layer, OLD.series, OLD.subject, OLD.offer, OLD.words, OLD.rejected, OLD.accepted,
    OLD.evidence, OLD.origin, OLD.state, OLD.rule, OLD.decided_at)
    IS NOT (NEW.layer, NEW.series, NEW.subject, NEW.offer, NEW.words, NEW.rejected, NEW.accepted,
    NEW.evidence, NEW.origin, NEW.state, NEW.rule, NEW.decided_at)
BEGIN
    UPDATE rule_suggestions SET rev = ai7_digest(
        OLD.rev,
        NEW.layer, NEW.series, NEW.subject, NEW.offer, NEW.words, NEW.rejected, NEW.accepted,
        NEW.evidence, NEW.origin, NEW.state, NEW.rule, NEW.decided_at
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'rule_suggestion', rev, OLD.rev
    FROM rule_suggestions WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER rule_suggestions_removed AFTER DELETE ON rule_suggestions BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'rule_suggestion', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'rule_suggestion', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;
