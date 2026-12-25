-- 两种库都有的：我是谁、写号回执、分区版本、来历、删除记号、留副本的时刻、跨库事件、丢掉的低优先写。
-- 各表谁写谁读，见 docs/0.9/srs/interfaces-and-data.md 第 3.5 节。

-- 只有一行。书库的号就是书号；本社库的号换了电脑也不变。
CREATE TABLE store_identity (
    only INTEGER PRIMARY KEY CHECK (only = 1),
    id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('library', 'book')),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- 写过什么、回了什么。同一个写号再来，靠它认出来。参数只留摘要，里面有稿件文字。
CREATE TABLE writes (
    id TEXT PRIMARY KEY,
    op BLOB NOT NULL,
    receipt TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX writes_by_age ON writes (at);

CREATE TABLE partition_versions (
    area TEXT PRIMARY KEY,
    version INTEGER NOT NULL
) STRICT;

-- 来历。会改的记录每加、改、删一次就多一行，由各表的触发器写，业务代码不用管。
-- rev 由上一版和这一版的内容一起算出，所以两台电脑上 rev 相同，就是同一条路走过来的。
-- 这边的 rev 在那边的来历里找得到，就是那边新；互相都找不到，就是两边都改过。
CREATE TABLE record_history (
    seq INTEGER PRIMARY KEY,
    record TEXT NOT NULL,
    kind TEXT NOT NULL,
    rev BLOB NOT NULL,
    prev BLOB,
    gone INTEGER NOT NULL DEFAULT 0,
    -- 1 是合并时从别的副本抄来的，不是在这里改出来的。
    borrowed INTEGER NOT NULL DEFAULT 0,
    -- 只有要留住每一版内容的（规则、简报）才存。
    content TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (record, rev)
) STRICT;

CREATE TRIGGER record_history_keep BEFORE UPDATE ON record_history
BEGIN SELECT RAISE(ABORT, 'record_history is append-only'); END;
CREATE TRIGGER record_history_stay BEFORE DELETE ON record_history
BEGIN SELECT RAISE(ABORT, 'record_history is append-only'); END;

-- 现在处于删除状态的记录。同一个号又加回来，就从这里拿掉，来历里仍有删过的那一行。
CREATE TABLE tombstones (
    record TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    rev BLOB NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- 每次有一份内容离开这里（备份、留副本、交换包），记下那一刻 record_history 写到了哪一行。
-- 以后清理来历时，靠它知道哪些版次别处可能见过。
CREATE TABLE copy_points (
    last_seq INTEGER PRIMARY KEY,
    at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- 要送到另一个库的事，和业务数据写在同一个事务里。
CREATE TABLE outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    -- 送到哪里：'library' 或者书号。
    target TEXT NOT NULL,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    delivered_at INTEGER,
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX outbox_waiting ON outbox (target, seq) WHERE delivered_at IS NULL;

-- 别的库送来、已经做过的。来源是对方 store_identity 里的号。一直留着，对方可能从很旧的备份恢复。
CREATE TABLE applied_events (
    source TEXT NOT NULL,
    event TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (source, event)
) STRICT, WITHOUT ROWID;

-- 低优先的写丢了多少。有数就说明那一类记录不全，要显示“未知”。
CREATE TABLE dropped_writes (
    kind TEXT PRIMARY KEY,
    lost INTEGER NOT NULL,
    last_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
