-- 旧号对新号。本社的对象记在本社库，书里的对象随书库走。

CREATE TABLE legacy_objects (
    source TEXT NOT NULL,
    domain TEXT NOT NULL,
    old_id TEXT NOT NULL,
    record TEXT NOT NULL,
    -- 刚导进来时的版次。和记录现在的 rev 相同，就是导入以后没有人改过。
    imported_rev BLOB,
    PRIMARY KEY (source, domain, old_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX legacy_objects_by_record ON legacy_objects (record);

-- 哪一类已经导完，重来或换机补导时跳过。
CREATE TABLE legacy_domains (
    source TEXT NOT NULL,
    domain TEXT NOT NULL,
    report TEXT NOT NULL DEFAULT '{}',
    finished_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (source, domain)
) STRICT, WITHOUT ROWID;
