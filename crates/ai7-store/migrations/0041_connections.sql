-- 本社库：搜索服务的连接，官方客户端的登录。密钥、令牌、登录凭据不进库。

-- 一条搜索服务的连接，和 model_accounts 一样。编号也是凭据库里那一项的名字。默认用哪一家、备用的先后在 settings 里。
CREATE TABLE search_services (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    -- 哪一家，搜索服务档案的号。
    provider TEXT NOT NULL,
    -- 编辑自己填、确认过的接口地址。用档案里的地址的空着。
    address TEXT CHECK (address <> ''),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    -- 凭据第几代。换过密钥就加一。
    epoch INTEGER NOT NULL DEFAULT 1,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;

-- 一个官方客户端的一份登录。说的全是这台电脑上的事：哪种备份都不带，也不合并；整库恢复时从现在的库抄过去。
CREATE TABLE login_slots (
    id TEXT PRIMARY KEY,
    -- 协议的 ClientName。
    client TEXT NOT NULL,
    -- 协议的 LoginSlot：1 是本机已有的登录，0 是 AI7 专用的。
    own INTEGER NOT NULL CHECK (own IN (0, 1)),
    name TEXT NOT NULL,
    -- 专用登录放在哪个文件夹。本机已有的没有。
    folder TEXT,
    -- 第几代。换过登录就加一。
    epoch INTEGER NOT NULL DEFAULT 1,
    -- 登录的是谁，打过码的。还没有登录、查不出的空着。
    identity TEXT,
    -- 自检时那个程序文件的指纹，变了要重做自检。
    program TEXT,
    -- 四段各走到哪里（JSON），协议的 ClientStep 对 ClientStepState。
    checks TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((own = 1) = (folder IS NULL))
) STRICT;
CREATE INDEX login_slots_by_client ON login_slots (client, id);
