-- 本社库：没有存成版本的技能，学到的习惯，学习的开关，新旧对照和升级卡。

-- 编辑还没有存成一版的技能，任务用不到它。存成一版就删掉。
CREATE TABLE skill_drafts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    text TEXT NOT NULL,
    -- 改的是哪一项技能。新建的空着。
    skill TEXT,
    -- 怎么来的：包名、摘要、许可（JSON），种类是协议的 SkillOrigin。不写本机的文件夹。
    origin TEXT NOT NULL DEFAULT '{}',
    -- 转成的每一段对着原来的哪几句（JSON）。
    sources TEXT NOT NULL DEFAULT '[]',
    -- 查出来要编辑看的几处（JSON），种类是协议的 SkillFlag。
    checks TEXT NOT NULL DEFAULT '[]',
    -- 没转成的和原因（JSON）。
    missing TEXT NOT NULL DEFAULT '[]',
    -- 转成了几分，协议的 Conversion。
    result TEXT NOT NULL,
    -- 等编辑回答了才能接着转的那个问题。
    question TEXT,
    -- 编辑看过 checks 里的哪几处（JSON）。没有看全的不能存成一版。
    seen TEXT NOT NULL DEFAULT '[]',
    -- 哪个任务转的，在本社那一本的书库里。自己写的没有。
    task TEXT,
    -- 开始的时刻，不算内容。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX skill_drafts_in_order ON skill_drafts (at, id);

CREATE TRIGGER skill_drafts_added AFTER INSERT ON skill_drafts BEGIN
    UPDATE skill_drafts SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.name, NEW.text, NEW.skill, NEW.origin, NEW.sources, NEW.checks, NEW.missing,
        NEW.result, NEW.question, NEW.seen, NEW.task
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'skill_draft', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM skill_drafts WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER skill_drafts_changed AFTER UPDATE OF
    name, text, skill, origin, sources, checks, missing, result, question, seen, task
ON skill_drafts
WHEN (OLD.name, OLD.text, OLD.skill, OLD.origin, OLD.sources, OLD.checks, OLD.missing, OLD.result,
    OLD.question, OLD.seen, OLD.task)
    IS NOT (NEW.name, NEW.text, NEW.skill, NEW.origin, NEW.sources, NEW.checks, NEW.missing, NEW.result,
    NEW.question, NEW.seen, NEW.task)
BEGIN
    UPDATE skill_drafts SET rev = ai7_digest(
        OLD.rev,
        NEW.name, NEW.text, NEW.skill, NEW.origin, NEW.sources, NEW.checks, NEW.missing,
        NEW.result, NEW.question, NEW.seen, NEW.task
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'skill_draft', rev, OLD.rev
    FROM skill_drafts WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER skill_drafts_removed AFTER DELETE ON skill_drafts BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'skill_draft', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'skill_draft', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 学到的一条习惯。改过的每一版都留在来历里，说得出一份草稿当时受的是哪一版影响。
CREATE TABLE habits (
    id TEXT PRIMARY KEY,
    -- 协议的 FindingCategory。
    category TEXT NOT NULL,
    text TEXT NOT NULL,
    -- 学到它的时候，不采纳过几次、接受过几次，凭的是哪几件处置（JSON，experience_events 的号）。
    rejected INTEGER NOT NULL CHECK (rejected >= 0),
    accepted INTEGER NOT NULL CHECK (accepted >= 0),
    evidence TEXT NOT NULL,
    -- 协议的 HabitState：off 是编辑停的，stopped 是自动停的。
    state TEXT NOT NULL,
    -- 自动停的说明为什么，给编辑看的一句话：受它影响的几条里有几条又被改掉了。
    retired TEXT,
    overturned INTEGER NOT NULL DEFAULT 0 CHECK (overturned >= 0),
    total INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
    -- 重新启用要换一个号，从头数。这是原来的那一条。
    replaces TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    CHECK (state <> 'stopped' OR retired IS NOT NULL)
) STRICT;
CREATE INDEX habits_by_state ON habits (state, category, id);

CREATE TRIGGER habits_added AFTER INSERT ON habits BEGIN
    UPDATE habits SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.category, NEW.text, NEW.rejected, NEW.accepted, NEW.evidence, NEW.state, NEW.retired,
        NEW.overturned, NEW.total, NEW.replaces
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'habit', rev, (SELECT rev FROM tombstones WHERE record = NEW.id),
        json_object('category', NEW.category, 'text', NEW.text, 'rejected', NEW.rejected,
            'accepted', NEW.accepted, 'evidence', NEW.evidence, 'state', NEW.state,
            'retired', NEW.retired, 'overturned', NEW.overturned, 'total', NEW.total,
            'replaces', NEW.replaces)
    FROM habits WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER habits_changed AFTER UPDATE OF
    category, text, rejected, accepted, evidence, state, retired, overturned, total, replaces
ON habits
WHEN (OLD.category, OLD.text, OLD.rejected, OLD.accepted, OLD.evidence, OLD.state, OLD.retired,
    OLD.overturned, OLD.total, OLD.replaces)
    IS NOT (NEW.category, NEW.text, NEW.rejected, NEW.accepted, NEW.evidence, NEW.state, NEW.retired,
    NEW.overturned, NEW.total, NEW.replaces)
BEGIN
    UPDATE habits SET rev = ai7_digest(
        OLD.rev,
        NEW.category, NEW.text, NEW.rejected, NEW.accepted, NEW.evidence, NEW.state, NEW.retired,
        NEW.overturned, NEW.total, NEW.replaces
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'habit', rev, OLD.rev,
        json_object('category', NEW.category, 'text', NEW.text, 'rejected', NEW.rejected,
            'accepted', NEW.accepted, 'evidence', NEW.evidence, 'state', NEW.state,
            'retired', NEW.retired, 'overturned', NEW.overturned, 'total', NEW.total,
            'replaces', NEW.replaces)
    FROM habits WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER habits_removed AFTER DELETE ON habits BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'habit', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'habit', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 学习开了、关了，一次一行。拼起来就是关着的几段时间。
CREATE TABLE learning_switches (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    -- 只说这一本，只有编号。空的是总开关。
    book TEXT,
    -- 1 从这时起学，0 从这时起不学。
    is_on INTEGER NOT NULL CHECK (is_on IN (0, 1)),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX learning_switches_in_order ON learning_switches (book, at, seq);

CREATE TRIGGER learning_switches_keep BEFORE UPDATE ON learning_switches
BEGIN SELECT RAISE(ABORT, 'learning_switches is append-only'); END;
CREATE TRIGGER learning_switches_stay BEFORE DELETE ON learning_switches
BEGIN SELECT RAISE(ABORT, 'learning_switches is append-only'); END;

-- 一次新旧对照的结果。
CREATE TABLE comparisons (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL,
    -- 比的两个整包：新的和现在用着的，bundle_versions 的号。
    candidate TEXT NOT NULL REFERENCES bundle_versions (bundle),
    incumbent TEXT NOT NULL REFERENCES bundle_versions (bundle),
    -- 用哪本书比的，只有编号。
    book TEXT NOT NULL,
    -- 两路各是哪个任务（JSON）。
    tasks TEXT NOT NULL,
    -- 这个用途一共试过几个新的，留出来只看一次的那几章看过几次。
    tried INTEGER NOT NULL CHECK (tried > 0),
    looks INTEGER NOT NULL CHECK (looks >= 0),
    -- 逐处成对的计数和结论（JSON），只有编号和数目，没有书稿文字。
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX comparisons_by_purpose ON comparisons (purpose, at, seq);

CREATE TRIGGER comparisons_keep BEFORE UPDATE ON comparisons
BEGIN SELECT RAISE(ABORT, 'comparisons is append-only'); END;
CREATE TRIGGER comparisons_stay BEFORE DELETE ON comparisons
BEGIN SELECT RAISE(ABORT, 'comparisons is append-only'); END;

-- 升级卡：请编辑决定换不换。
CREATE TABLE release_cards (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    bundle TEXT NOT NULL REFERENCES bundle_versions (bundle),
    purpose TEXT NOT NULL,
    -- 出卡时看到的指针是第几代。和 recipe_pointers 现在的对不上，这张卡就不能批准。别的电脑上带来的是 0，
    -- 说的是那边的指针，在这边一律不能批准。
    seen_epoch INTEGER NOT NULL CHECK (seen_epoch >= 0),
    comparison TEXT REFERENCES comparisons (id),
    -- 改了什么、好处、风险、另外要的授权（JSON）。
    body TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX release_cards_by_purpose ON release_cards (purpose, expires_at);

CREATE TRIGGER release_cards_keep BEFORE UPDATE ON release_cards
BEGIN SELECT RAISE(ABORT, 'release_cards is append-only'); END;
CREATE TRIGGER release_cards_stay BEFORE DELETE ON release_cards
BEGIN SELECT RAISE(ABORT, 'release_cards is append-only'); END;

-- 编辑对一张卡的决定，用 at 最晚的一行，同一刻看 seq。
CREATE TABLE release_decisions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    card TEXT NOT NULL REFERENCES release_cards (id),
    -- 协议的 CardDecision。
    decision TEXT NOT NULL,
    -- 批准以后是哪一次切换，switch_events 的号。
    event TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((decision = 'approved') = (event IS NOT NULL))
) STRICT;
CREATE INDEX release_decisions_latest ON release_decisions (card, at, seq);

CREATE TRIGGER release_decisions_keep BEFORE UPDATE ON release_decisions
BEGIN SELECT RAISE(ABORT, 'release_decisions is append-only'); END;
CREATE TRIGGER release_decisions_stay BEFORE DELETE ON release_decisions
BEGIN SELECT RAISE(ABORT, 'release_decisions is append-only'); END;
