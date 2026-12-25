-- 每个服务进程一行，记它怎么结束的。只留在这台电脑，不进备份。
CREATE TABLE service_runs (
    epoch TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL DEFAULT (unixepoch()),
    ending TEXT,
    code INTEGER
) STRICT;
