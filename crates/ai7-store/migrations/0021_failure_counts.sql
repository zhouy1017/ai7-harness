-- 两种库都有：同一种错连着出了几次。重启不清零，成功一次或者编辑点了“继续试”才清。
CREATE TABLE failure_counts (
    -- 本社库里是哪一道（服务商、站点、额度池或登录、模型），断路器用，只留在这台电脑；书库里是哪个任务。
    scope TEXT NOT NULL,
    -- 哪一种错、在做哪一类事。只写类别和代码：服务商的原话里可能夹着书稿文字。
    what TEXT NOT NULL,
    times INTEGER NOT NULL CHECK (times > 0),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (scope, what)
) STRICT, WITHOUT ROWID;
