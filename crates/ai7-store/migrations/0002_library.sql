-- 本社库：书目、书系、人物、原件的用处、旧库来源、字表、设置。

CREATE TABLE series (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER series_added AFTER INSERT ON series BEGIN
    UPDATE series SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.name, NEW.note
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'series', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM series WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER series_changed AFTER UPDATE OF
    name, note
ON series
WHEN (OLD.name, OLD.note)
    IS NOT (NEW.name, NEW.note) BEGIN
    UPDATE series SET rev = ai7_digest(OLD.rev, NEW.name, NEW.note) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'series', rev, OLD.rev
    FROM series WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER series_removed AFTER DELETE ON series BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'series', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'series', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

CREATE TABLE books (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL UNIQUE,
    -- 出版社自己编的书号，不是 ISBN。
    number TEXT,
    title TEXT NOT NULL,
    -- preparing：正在建，书目里不列；ready：建好了；removed：编辑删掉了，还能恢复。
    state TEXT NOT NULL DEFAULT 'preparing',
    series TEXT REFERENCES series,
    volume INTEGER,
    -- 在编还是已出版。
    stage TEXT,
    -- 算好存下的数，和算的时候正文是哪一版。空的是还没数过。
    characters INTEGER,
    paragraphs INTEGER,
    counted_at INTEGER,
    -- 最近处理时间，只用来排书目。不算改动，所以不进版次。
    touched_at INTEGER NOT NULL DEFAULT (unixepoch()),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX books_in_series ON books (series, volume, id) WHERE series IS NOT NULL;
CREATE INDEX books_by_time ON books (state, touched_at, id);
CREATE INDEX books_by_title ON books (state, title, id);

CREATE TRIGGER books_added AFTER INSERT ON books WHEN NEW.state = 'ready' BEGIN
    UPDATE books SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.manuscript, NEW.number,
        NEW.title, NEW.series, NEW.volume, NEW.stage
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'book', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM books WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER books_changed AFTER UPDATE OF
    manuscript, number, title, series, volume, stage, state
ON books
WHEN NEW.state = 'ready' AND (NOT OLD.state = 'ready'
    OR (OLD.manuscript, OLD.number, OLD.title, OLD.series, OLD.volume, OLD.stage)
    IS NOT (NEW.manuscript, NEW.number, NEW.title, NEW.series, NEW.volume, NEW.stage)) BEGIN
    UPDATE books SET rev = ai7_digest(
        coalesce(OLD.rev, (SELECT rev FROM tombstones WHERE record = NEW.id)), NEW.manuscript,
        NEW.number, NEW.title, NEW.series, NEW.volume, NEW.stage
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'book', rev,
        coalesce(OLD.rev, (SELECT rev FROM tombstones WHERE record = NEW.id))
    FROM books WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER books_left AFTER UPDATE OF state ON books
WHEN OLD.state = 'ready' AND NOT NEW.state = 'ready' BEGIN
    UPDATE books SET rev = ai7_digest(OLD.rev, 'gone') WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'book', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'book', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

CREATE TRIGGER books_removed AFTER DELETE ON books WHEN OLD.state = 'ready' BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'book', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'book', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 书系成员的变化，从旧库带来的也放这里。现在的成员看 books。
CREATE TABLE series_changes (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    series TEXT NOT NULL,
    book TEXT NOT NULL,
    change TEXT NOT NULL,
    volume INTEGER,
    note TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX series_changes_in_order ON series_changes (series, seq);

CREATE TRIGGER series_changes_keep BEFORE UPDATE ON series_changes
BEGIN SELECT RAISE(ABORT, 'series_changes is append-only'); END;
CREATE TRIGGER series_changes_stay BEFORE DELETE ON series_changes
BEGIN SELECT RAISE(ABORT, 'series_changes is append-only'); END;

CREATE TABLE people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER people_added AFTER INSERT ON people BEGIN
    UPDATE people SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.name, NEW.note
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'person', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM people WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER people_changed AFTER UPDATE OF
    name, note
ON people
WHEN (OLD.name, OLD.note)
    IS NOT (NEW.name, NEW.note) BEGIN
    UPDATE people SET rev = ai7_digest(OLD.rev, NEW.name, NEW.note) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'person', rev, OLD.rev
    FROM people WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER people_removed AFTER DELETE ON people BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'person', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'person', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 谁是这本书的作者、译者、责编。
CREATE TABLE book_people (
    id TEXT PRIMARY KEY,
    book TEXT NOT NULL REFERENCES books ON DELETE CASCADE,
    person TEXT NOT NULL REFERENCES people,
    role TEXT NOT NULL,
    place INTEGER NOT NULL DEFAULT 0,
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB,
    UNIQUE (book, person, role)
) STRICT;
CREATE INDEX book_people_by_person ON book_people (person);

CREATE TRIGGER book_people_added AFTER INSERT ON book_people BEGIN
    UPDATE book_people SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.book, NEW.person, NEW.role,
        NEW.place
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'book_person', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM book_people WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER book_people_changed AFTER UPDATE OF
    book, person, role, place
ON book_people
WHEN (OLD.book, OLD.person, OLD.role, OLD.place)
    IS NOT (NEW.book, NEW.person, NEW.role, NEW.place) BEGIN
    UPDATE book_people SET rev = ai7_digest(
        OLD.rev, NEW.book, NEW.person, NEW.role, NEW.place
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'book_person', rev, OLD.rev
    FROM book_people WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER book_people_removed AFTER DELETE ON book_people BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'book_person', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'book_person', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 从旧库带来的作者和责编：那里只有一段文字，不推断是谁。拆成人以后记进 book_people。
CREATE TABLE book_credits (
    id TEXT PRIMARY KEY,
    book TEXT NOT NULL UNIQUE REFERENCES books ON DELETE CASCADE,
    authors TEXT NOT NULL,
    editors TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER book_credits_added AFTER INSERT ON book_credits BEGIN
    UPDATE book_credits SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.book, NEW.authors, NEW.editors,
        NEW.detail
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'book_credit', rev, (SELECT rev FROM tombstones WHERE record = NEW.id),
        json_object('book', NEW.book, 'authors', NEW.authors, 'editors', NEW.editors,
            'detail', NEW.detail)
    FROM book_credits WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER book_credits_changed AFTER UPDATE OF
    book, authors, editors, detail
ON book_credits
WHEN (OLD.book, OLD.authors, OLD.editors, OLD.detail)
    IS NOT (NEW.book, NEW.authors, NEW.editors, NEW.detail) BEGIN
    UPDATE book_credits SET rev = ai7_digest(
        OLD.rev, NEW.book, NEW.authors, NEW.editors, NEW.detail
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'book_credit', rev, OLD.rev,
        json_object('book', NEW.book, 'authors', NEW.authors, 'editors', NEW.editors,
            'detail', NEW.detail)
    FROM book_credits WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER book_credits_removed AFTER DELETE ON book_credits BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'book_credit', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'book_credit', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

-- 哪本书用着哪份 Word 原件。先记在这里，再放文件；没有人用了才可以删文件。
CREATE TABLE original_uses (
    original BLOB NOT NULL,
    book TEXT NOT NULL REFERENCES books ON DELETE CASCADE,
    PRIMARY KEY (original, book)
) STRICT, WITHOUT ROWID;
CREATE INDEX original_uses_by_book ON original_uses (book);

-- 导入过的旧库。id 由旧库自己的内容定，换一台电脑再导也认得是同一个。
CREATE TABLE legacy_sources (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    imported_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

-- 字表和本社词表。内容按版存，current 指着在用的那一版。
CREATE TABLE word_lists (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    -- 改的是哪一张自带的字表。空的是本社自己的。
    builtin TEXT UNIQUE,
    enabled INTEGER NOT NULL DEFAULT 1,
    -- 空的是没有自己的内容，用自带的。
    current TEXT,
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER word_lists_added AFTER INSERT ON word_lists BEGIN
    UPDATE word_lists SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.kind, NEW.name, NEW.builtin,
        NEW.enabled, NEW.current
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'word_list', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM word_lists WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER word_lists_changed AFTER UPDATE OF
    kind, name, builtin, enabled, current
ON word_lists
WHEN (OLD.kind, OLD.name, OLD.builtin, OLD.enabled, OLD.current)
    IS NOT (NEW.kind, NEW.name, NEW.builtin, NEW.enabled, NEW.current) BEGIN
    UPDATE word_lists SET rev = ai7_digest(
        OLD.rev, NEW.kind, NEW.name, NEW.builtin, NEW.enabled, NEW.current
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'word_list', rev, OLD.rev
    FROM word_lists WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER word_lists_removed AFTER DELETE ON word_lists BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'word_list', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'word_list', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

CREATE TABLE word_list_versions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    list TEXT NOT NULL REFERENCES word_lists ON DELETE CASCADE,
    name TEXT NOT NULL,
    entries INTEGER NOT NULL,
    -- 从哪来的、转换时哪些没认出来。
    source TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX word_list_versions_in_order ON word_list_versions (list, seq);

CREATE TABLE word_list_entries (
    version TEXT NOT NULL REFERENCES word_list_versions (id) ON DELETE CASCADE,
    place INTEGER NOT NULL,
    preferred TEXT NOT NULL,
    -- 不用的写法，JSON 数组。
    variants TEXT NOT NULL DEFAULT '[]',
    -- 依据、条件、等级、要不要编辑确认。
    detail TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (version, place)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER word_list_versions_keep BEFORE UPDATE ON word_list_versions
BEGIN SELECT RAISE(ABORT, 'word_list_versions is append-only'); END;

CREATE TRIGGER word_list_entries_keep BEFORE UPDATE ON word_list_entries
BEGIN SELECT RAISE(ABORT, 'word_list_entries is append-only'); END;

-- 设置。一项一行：模型连接、各档用哪个模型、搜索连接、偏好、界面记忆。
-- 密钥不进库，value 里只有本机保险箱里的条目名。
CREATE TABLE settings (
    -- 键。
    id TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    -- 1 是只留在这台电脑：不进备份，不参加合并，也没有来历。
    local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0, 1)),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER settings_added AFTER INSERT ON settings WHEN NEW.local = 0 BEGIN
    UPDATE settings SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.value
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'setting', rev, (SELECT rev FROM tombstones WHERE record = NEW.id)
    FROM settings WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER settings_changed AFTER UPDATE OF
    value, local
ON settings
WHEN NEW.local = 0 AND (NOT OLD.local = 0
    OR OLD.value IS NOT NEW.value) BEGIN
    UPDATE settings SET rev = ai7_digest(
        coalesce(OLD.rev, (SELECT rev FROM tombstones WHERE record = NEW.id)), NEW.value
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'setting', rev,
        coalesce(OLD.rev, (SELECT rev FROM tombstones WHERE record = NEW.id))
    FROM settings WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER settings_left AFTER UPDATE OF local ON settings
WHEN OLD.local = 0 AND NOT NEW.local = 0 BEGIN
    UPDATE settings SET rev = ai7_digest(OLD.rev, 'gone') WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'setting', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'setting', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;

CREATE TRIGGER settings_removed AFTER DELETE ON settings WHEN OLD.local = 0 BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'setting', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'setting', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;
