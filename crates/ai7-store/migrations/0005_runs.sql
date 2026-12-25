-- 每个服务进程一行，记它怎么结束的。只留在这台电脑，不进备份。
CREATE TABLE service_runs (
    epoch TEXT PRIMARY KEY,
    -- 空的是它还没来得及记下自己开始过就没了。
    started_at INTEGER DEFAULT (unixepoch()),
    -- 空的是不知道。运行了多久由这两个时间算。
    ended_at INTEGER,
    ending TEXT,
    code INTEGER,
    -- 最后在做的操作、没做完的请求各是什么操作、多久没有心跳。只有操作名，没有稿件文字。
    detail TEXT NOT NULL DEFAULT '{}'
) STRICT;
