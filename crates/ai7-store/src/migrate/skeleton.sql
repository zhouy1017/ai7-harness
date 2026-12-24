-- 骨架用的最少几张表。正式的表由 T-100 的首迁移建，这份届时删掉，库文件也不沿用。
CREATE TABLE books (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL
) STRICT;

CREATE TABLE manuscripts (
    id TEXT PRIMARY KEY,
    book TEXT NOT NULL REFERENCES books
) STRICT;

CREATE TABLE paragraphs (
    id TEXT PRIMARY KEY,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    place INTEGER NOT NULL,
    text TEXT NOT NULL,
    UNIQUE (manuscript, place)
) STRICT;

CREATE TABLE partition_versions (
    book TEXT NOT NULL REFERENCES books,
    area TEXT NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY (book, area)
) STRICT;

-- 写过什么、回了什么。同一个写入标识再来，靠它认出来。
CREATE TABLE writes (
    id TEXT PRIMARY KEY,
    op TEXT NOT NULL,
    receipt TEXT NOT NULL
) STRICT;

-- 每个服务进程一行，记它怎么结束的。
CREATE TABLE service_runs (
    epoch TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL DEFAULT (unixepoch()),
    ending TEXT,
    code INTEGER
) STRICT;
