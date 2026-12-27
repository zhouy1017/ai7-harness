-- 本社库：模型连接的说明和额度快照。密钥、令牌、登录凭据不进库，只在系统的凭据库里。

-- 一条连接。编号也是凭据库里那一项的名字。
CREATE TABLE model_accounts (
    id TEXT PRIMARY KEY,
    -- 编辑起的名字，如“中转站”。
    label TEXT NOT NULL,
    provider TEXT NOT NULL,
    site TEXT NOT NULL,
    -- 共用一份额度的是一个池。
    pool TEXT NOT NULL,
    -- 编辑确认过的精确地址的摘要。对不上就不发，要重新确认。
    address BLOB NOT NULL,
    -- 凭据第几代。换过密钥就加一，排队等着的发送靠它认出来。
    epoch INTEGER NOT NULL DEFAULT 1,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

-- 最近看到的额度，一个窗口一行。只给人看，自动做的决定不读它。
-- 没有外键，也没有别的表指着它，清空了不碍事。
CREATE TABLE quota_snapshots (
    account TEXT NOT NULL,
    bucket TEXT NOT NULL,
    -- 用了多少、什么时候重置（JSON）。没读到过的空着，不当成 0。
    body TEXT,
    -- 最近一次没读到是为什么。读到的空着。
    failure TEXT,
    -- body 是什么时候的。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (account, bucket)
) STRICT, WITHOUT ROWID;
