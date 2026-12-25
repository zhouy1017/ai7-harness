-- 本社库：按拼音排书名，和人物改名以前叫什么。

-- 排书名用的键，由书名算出来，规则见 ai7-store 的 title.rs。它不是内容，不进版次；触发器随书名改，业务代码不用管。
ALTER TABLE books ADD COLUMN title_key TEXT NOT NULL DEFAULT '';
UPDATE books SET title_key = ai7_title_key(title);

-- 键相同的（同音、写法不同）按书名原来的文字编码排，再按编号。
DROP INDEX books_by_title;
CREATE INDEX books_by_title ON books (state, title_key, title, id);

CREATE TRIGGER books_title_key_added AFTER INSERT ON books BEGIN
    UPDATE books SET title_key = ai7_title_key(NEW.title) WHERE id = NEW.id;
END;
CREATE TRIGGER books_title_key_changed AFTER UPDATE OF title ON books
WHEN OLD.title IS NOT NEW.title BEGIN
    UPDATE books SET title_key = ai7_title_key(NEW.title) WHERE id = NEW.id;
END;

-- 人物以前用过的名字。改名时由触发器记下，搜旧名字也找得到人。
-- 不放在 people 的内容里：两台电脑各改过一次名，合并时两边的旧名字都要留下，不算冲突。
CREATE TABLE person_former_names (
    person TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
    name TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (person, name)
) STRICT, WITHOUT ROWID;
CREATE INDEX person_former_names_by_name ON person_former_names (name);
CREATE INDEX people_by_name ON people (name, id);

CREATE TRIGGER people_renamed AFTER UPDATE OF name ON people
WHEN OLD.name IS NOT NEW.name BEGIN
    INSERT INTO person_former_names (person, name) VALUES (OLD.id, OLD.name)
    ON CONFLICT DO NOTHING;
END;
