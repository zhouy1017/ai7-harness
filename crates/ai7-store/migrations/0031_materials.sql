-- 两种库都有：规范文件、资料和资料的译文，连同它们的全文索引。本社和书系的在本社库，一本书自己的在书库，
-- 表是同一个样子。这里存的都是外面来的文字，拿去给模型看以前要当作不可信的来料。

-- 一份规范文件。它的文字在下面的条款里，编辑确认过的条款另成一条 rules，source 写明是哪一版的第几条。
CREATE TABLE standards (
    id TEXT PRIMARY KEY,
    -- 协议的 RuleLayer。
    layer TEXT NOT NULL CHECK (layer IN ('house', 'series', 'book')),
    series TEXT,
    title TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    -- 收进来的时刻，不算内容。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    CHECK ((layer = 'series') = (series IS NOT NULL))
) STRICT;
CREATE INDEX standards_by_layer ON standards (layer, series, id);

CREATE TRIGGER standards_added AFTER INSERT ON standards BEGIN
    UPDATE standards SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.layer, NEW.series, NEW.title, NEW.enabled
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'standard', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM standards WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER standards_changed AFTER UPDATE OF
    layer, series, title, enabled
ON standards
WHEN (OLD.layer, OLD.series, OLD.title, OLD.enabled)
    IS NOT (NEW.layer, NEW.series, NEW.title, NEW.enabled)
BEGIN
    UPDATE standards SET rev = ai7_digest(
        OLD.rev,
        NEW.layer, NEW.series, NEW.title, NEW.enabled
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'standard', rev, OLD.rev
    FROM standards WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER standards_removed AFTER DELETE ON standards BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'standard', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'standard', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 规范文件的一版，用 at 最晚的一行，同一刻看 seq；写的时候 at 不能比已有的小。
CREATE TABLE standard_versions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    standard TEXT NOT NULL REFERENCES standards ON DELETE CASCADE,
    -- 原件的 SHA-256，文件在 originals 里，先在 original_uses 里登记，本社的记在 BookId::HOUSE 名下。粘贴来的、
    -- 从旧版带来只有文字的没有。
    original BLOB,
    -- 当时的文件名，不含所在目录。
    file_name TEXT,
    -- 没提取出来的部分，一处一条（JSON），为什么是协议的 FileLoss。
    missed TEXT NOT NULL DEFAULT '[]',
    -- 怎么来的（JSON）。
    origin TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX standard_versions_latest ON standard_versions (standard, at, seq);
CREATE INDEX standard_versions_by_original ON standard_versions (original) WHERE original IS NOT NULL;

CREATE TRIGGER standard_versions_keep BEFORE UPDATE ON standard_versions
BEGIN SELECT RAISE(ABORT, 'standard_versions is append-only'); END;

-- 切出来的条款，和没有归类的文字。照 place 接起来就是原文，一字不漏。
CREATE TABLE standard_clauses (
    version TEXT NOT NULL REFERENCES standard_versions (id) ON DELETE CASCADE,
    place INTEGER NOT NULL CHECK (place >= 0),
    -- 条号，照原文。没有归类的空着。
    number TEXT,
    heading TEXT,
    text TEXT NOT NULL,
    -- 断号、重号这些，协议的 ClauseDoubt。没有疑问的空着。
    doubt TEXT,
    PRIMARY KEY (version, place)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER standard_clauses_keep BEFORE UPDATE ON standard_clauses
BEGIN SELECT RAISE(ABORT, 'standard_clauses is append-only'); END;

-- 一份资料。use_state 是 in_use 的才给任务用。
CREATE TABLE materials (
    id TEXT PRIMARY KEY,
    -- 协议的 RuleLayer。还没有定归哪一层的空着，定了才能用。
    layer TEXT CHECK (layer IN ('house', 'series', 'book')),
    series TEXT,
    -- 协议的 MaterialUse。
    use_state TEXT NOT NULL,
    title TEXT NOT NULL,
    -- 从什么来的，协议的 MaterialKind。
    kind TEXT NOT NULL,
    -- 原文是什么语种。认不出的空着。
    language TEXT,
    -- 出处和许可（JSON），编辑填的。
    source TEXT NOT NULL DEFAULT '{}',
    -- 1 是编辑说了别的书也可以用。
    cross_book INTEGER NOT NULL DEFAULT 0 CHECK (cross_book IN (0, 1)),
    -- 原件的 SHA-256，和 standard_versions 的一样。粘贴来的没有。
    original BLOB,
    file_name TEXT,
    -- 没读出来的部分，一处一条（JSON），为什么是协议的 FileLoss。
    missed TEXT NOT NULL DEFAULT '[]',
    -- 收进来的时刻，不算内容。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    CHECK ((layer IS 'series') = (series IS NOT NULL)),
    CHECK (use_state <> 'in_use' OR layer IS NOT NULL)
) STRICT;
CREATE INDEX materials_by_layer ON materials (layer, series, id);
CREATE INDEX materials_by_original ON materials (original) WHERE original IS NOT NULL;

CREATE TRIGGER materials_added AFTER INSERT ON materials BEGIN
    UPDATE materials SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id),
        NEW.layer, NEW.series, NEW.use_state, NEW.title, NEW.kind, NEW.language, NEW.source,
        NEW.cross_book, NEW.original, NEW.file_name, NEW.missed
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'material', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM materials WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;
CREATE TRIGGER materials_changed AFTER UPDATE OF
    layer, series, use_state, title, kind, language, source, cross_book, original, file_name,
    missed
ON materials
WHEN (OLD.layer, OLD.series, OLD.use_state, OLD.title, OLD.kind, OLD.language, OLD.source,
    OLD.cross_book, OLD.original, OLD.file_name, OLD.missed)
    IS NOT (NEW.layer, NEW.series, NEW.use_state, NEW.title, NEW.kind, NEW.language, NEW.source,
    NEW.cross_book, NEW.original, NEW.file_name, NEW.missed)
BEGIN
    UPDATE materials SET rev = ai7_digest(
        OLD.rev,
        NEW.layer, NEW.series, NEW.use_state, NEW.title, NEW.kind, NEW.language, NEW.source,
        NEW.cross_book, NEW.original, NEW.file_name, NEW.missed
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'material', rev, OLD.rev
    FROM materials WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER materials_removed AFTER DELETE ON materials BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'material', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'material', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 资料切好的一块。写进来就不改；重新切的，旧的删掉，新的另写。
CREATE TABLE material_chunks (
    -- 索引按它认行。
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    material TEXT NOT NULL REFERENCES materials ON DELETE CASCADE,
    place INTEGER NOT NULL CHECK (place >= 0),
    -- 在哪个标题下面。
    heading TEXT,
    -- 第几页、第几节（JSON）。
    locator TEXT NOT NULL DEFAULT '{}',
    text TEXT NOT NULL,
    -- 同一段文字，只给索引用：汉字一个一个用空格隔开，标点和别的文字照旧。搜一个词就搜这几个字挨着的短语。标点
    -- 不进索引，“王，冕”也会被“王冕”搜到，所以搜到以后要回 text 核对。
    words TEXT NOT NULL,
    -- text 的摘要。
    digest BLOB NOT NULL,
    UNIQUE (material, place)
) STRICT;

CREATE TRIGGER material_chunks_keep BEFORE UPDATE ON material_chunks
BEGIN SELECT RAISE(ABORT, 'material_chunks is append-only'); END;

-- 资料的全文索引，照上面的 words 建，不另存文字。由触发器跟着增删，别处不直接写它。
CREATE VIRTUAL TABLE material_index USING fts5(
    words, content = 'material_chunks', content_rowid = 'seq', tokenize = 'unicode61'
);
CREATE TRIGGER material_chunks_indexed AFTER INSERT ON material_chunks BEGIN
    INSERT INTO material_index (rowid, words) VALUES (NEW.seq, NEW.words);
END;
CREATE TRIGGER material_chunks_unindexed AFTER DELETE ON material_chunks BEGIN
    INSERT INTO material_index (material_index, rowid, words) VALUES ('delete', OLD.seq, OLD.words);
END;

-- 一块资料的机器译文。译过几次的用 at 最晚的一行，同一刻看 seq；写的时候 at 不能比已有的小。
CREATE TABLE material_translations (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    chunk TEXT NOT NULL REFERENCES material_chunks (id) ON DELETE CASCADE,
    -- 译成什么语种。
    language TEXT NOT NULL,
    -- 哪个任务、哪个模型译的。本社资料的任务在本社那一本的书库里，所以不设外键。
    task TEXT NOT NULL,
    model TEXT NOT NULL,
    text TEXT NOT NULL,
    -- 和 material_chunks 的 words 一样。
    words TEXT NOT NULL,
    -- 漏段、数字和专名对不上的，协议的 TranslationDoubt（JSON）。
    doubts TEXT NOT NULL DEFAULT '[]',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX material_translations_latest ON material_translations (chunk, at, seq);

CREATE TRIGGER material_translations_keep BEFORE UPDATE ON material_translations
BEGIN SELECT RAISE(ABORT, 'material_translations is append-only'); END;

-- 译文的全文索引，用中文问外文资料靠它。旧的译文也在里面，搜到以后要看是不是最晚的一行。
CREATE VIRTUAL TABLE translation_index USING fts5(
    words, content = 'material_translations', content_rowid = 'seq', tokenize = 'unicode61'
);
CREATE TRIGGER material_translations_indexed AFTER INSERT ON material_translations BEGIN
    INSERT INTO translation_index (rowid, words) VALUES (NEW.seq, NEW.words);
END;
CREATE TRIGGER material_translations_unindexed AFTER DELETE ON material_translations BEGIN
    INSERT INTO translation_index (translation_index, rowid, words)
        VALUES ('delete', OLD.seq, OLD.words);
END;
