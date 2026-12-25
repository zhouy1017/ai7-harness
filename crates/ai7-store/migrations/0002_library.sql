-- 本社库：书目、书系、人物、原件的用处、旧库来源。

CREATE TABLE series (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;

CREATE TRIGGER series_added AFTER INSERT ON series BEGIN
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'series', ai7_digest(last.rev, NEW.name, NEW.note), last.rev
    FROM (SELECT 1) LEFT JOIN (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) AS last;
    UPDATE series SET rev = (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) WHERE id = NEW.id;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER series_changed AFTER UPDATE OF
    name, note
ON series
WHEN (OLD.name, OLD.note)
    IS NOT (NEW.name, NEW.note) BEGIN
    UPDATE series SET rev = ai7_digest(OLD.rev, NEW.name, NEW.note) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    VALUES (NEW.id, 'series', (SELECT rev FROM series WHERE id = NEW.id), OLD.rev);
END;

CREATE TRIGGER series_removed AFTER DELETE ON series BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'series', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1);
    INSERT OR REPLACE INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'series', ai7_digest(OLD.rev, 'gone'));
END;

CREATE TABLE books (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    -- preparing：正在建，书目里不列；ready：建好了。
    state TEXT NOT NULL DEFAULT 'preparing',
    series TEXT REFERENCES series,
    volume INTEGER,
    -- 在编还是已出版。
    stage TEXT,
    -- 算好存下的数，和算的时候正文是哪一版。空的是还没数过。
    characters INTEGER,
    paragraphs INTEGER,
    counted_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX books_in_series ON books (series, volume, id) WHERE series IS NOT NULL;
CREATE INDEX books_preparing ON books (id) WHERE state = 'preparing';

CREATE TRIGGER books_added AFTER INSERT ON books WHEN NEW.state = 'ready' BEGIN
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'book', ai7_digest(
        last.rev, NEW.manuscript, NEW.title, NEW.series, NEW.volume, NEW.stage
    ), last.rev
    FROM (SELECT 1) LEFT JOIN (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) AS last;
    UPDATE books SET rev = (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) WHERE id = NEW.id;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER books_changed AFTER UPDATE OF
    manuscript, title, series, volume, stage, state
ON books
WHEN NEW.state = 'ready' AND (NOT OLD.state = 'ready' OR (OLD.manuscript, OLD.title, OLD.series, OLD.volume, OLD.stage)
    IS NOT (NEW.manuscript, NEW.title, NEW.series, NEW.volume, NEW.stage)) BEGIN
    UPDATE books SET rev = ai7_digest(
        OLD.rev, NEW.manuscript, NEW.title, NEW.series, NEW.volume, NEW.stage
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    VALUES (NEW.id, 'book', (SELECT rev FROM books WHERE id = NEW.id), OLD.rev);
END;

CREATE TRIGGER books_removed AFTER DELETE ON books WHEN OLD.state = 'ready' BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'book', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1);
    INSERT OR REPLACE INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'book', ai7_digest(OLD.rev, 'gone'));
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
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'person', ai7_digest(last.rev, NEW.name, NEW.note), last.rev
    FROM (SELECT 1) LEFT JOIN (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) AS last;
    UPDATE people SET rev = (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) WHERE id = NEW.id;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER people_changed AFTER UPDATE OF
    name, note
ON people
WHEN (OLD.name, OLD.note)
    IS NOT (NEW.name, NEW.note) BEGIN
    UPDATE people SET rev = ai7_digest(OLD.rev, NEW.name, NEW.note) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev)
    VALUES (NEW.id, 'person', (SELECT rev FROM people WHERE id = NEW.id), OLD.rev);
END;

CREATE TRIGGER people_removed AFTER DELETE ON people BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'person', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1);
    INSERT OR REPLACE INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'person', ai7_digest(OLD.rev, 'gone'));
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
    INSERT INTO record_history (record, kind, rev, prev)
    SELECT NEW.id, 'book_person', ai7_digest(
        last.rev, NEW.book, NEW.person, NEW.role, NEW.place
    ), last.rev
    FROM (SELECT 1) LEFT JOIN (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) AS last;
    UPDATE book_people SET rev = (
        SELECT rev FROM record_history WHERE record = NEW.id ORDER BY seq DESC LIMIT 1
    ) WHERE id = NEW.id;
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
    VALUES (NEW.id, 'book_person', (SELECT rev FROM book_people WHERE id = NEW.id), OLD.rev);
END;

CREATE TRIGGER book_people_removed AFTER DELETE ON book_people BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'book_person', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1);
    INSERT OR REPLACE INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'book_person', ai7_digest(OLD.rev, 'gone'));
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
