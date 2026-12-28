-- 书库：防重键、每次外发、谁在等它、到点自动继续，和只给人看的用量。

-- 发送键。写进来就不改，同一个键只有一行。
CREATE TABLE repeat_guard_keys (
    key TEXT PRIMARY KEY,
    -- 这件事做过没有。换了服务商和模型，发送键不同，它还一样：上次结果不明的，靠它认出来。
    result_key TEXT NOT NULL,
    -- 键里的各项（JSON）。没有账号，没有任务号，稿件只有摘要。用途（问的是哪件事）、范围（稿件的哪几处）和
    -- 有效期（凭的来源管到什么时候）也在里面：减去以前核过的地方时，靠这三样找，没有另外的列。
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX repeat_guard_keys_by_result ON repeat_guard_keys (result_key);

-- 写成 INSERT OR IGNORE、OR REPLACE 也会报错，不会悄悄不写或者盖掉。
CREATE TRIGGER repeat_guard_keys_once BEFORE INSERT ON repeat_guard_keys
WHEN EXISTS (SELECT 1 FROM repeat_guard_keys WHERE key = NEW.key)
BEGIN SELECT RAISE(ABORT, 'the send key is already on record'); END;
CREATE TRIGGER repeat_guard_keys_keep BEFORE UPDATE ON repeat_guard_keys
BEGIN SELECT RAISE(ABORT, 'repeat_guard_keys is append-only'); END;
CREATE TRIGGER repeat_guard_keys_stay BEFORE DELETE ON repeat_guard_keys
BEGIN SELECT RAISE(ABORT, 'repeat_guard_keys is append-only'); END;

-- 每次外发一行。先登记，写稳了才能标“可能已出站”，再写稳了才真的发，最后写回执。
CREATE TABLE attempts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    send_key TEXT NOT NULL REFERENCES repeat_guard_keys (key),
    -- 同一个键第几次，从 1 数，重启不归零。
    number INTEGER NOT NULL CHECK (number > 0),
    -- 替哪一次重发的：那次结果不明，编辑看过说明同意再发；那次的应答格式坏，原样重问；或者那次做成了，
    -- 编辑选了全部重读，要再做一遍。登记的时候写下，不等于替成了：替成了没有，看 attempts_replaced。
    resends TEXT,
    -- 哪一步发的，和当时的进程代号。
    step TEXT NOT NULL,
    process TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('registered', 'cancelled', 'maybe_sent', 'received')),
    -- 回执是哪一种。前四种拒单是服务商明确没有受理，只有它们能用同一个键再发。
    outcome TEXT CHECK (outcome IN ('completed', 'rate_limited', 'balance_exhausted',
        'window_exhausted', 'context_too_long', 'truncated', 'unknown')),
    -- 结果不明的是怎么不明的，协议的 UnknownWhy（JSON）。
    why TEXT CHECK (why IS NULL OR json_type(why) = 'text'),
    -- 发给谁（JSON）：route 是协议的 Route；另有 site 站点、pool 额度池、epoch 凭据第几代。没有密钥。
    route TEXT NOT NULL,
    -- 发了哪几类内容、各多少字，一列协议的 SentContent（JSON）。没有内容。
    sent TEXT NOT NULL,
    -- 用到的技能和规则各是第几版，一列协议的 UsedVersion（JSON）。
    versions TEXT NOT NULL DEFAULT '[]',
    -- 1 是应答来自回放，没有真的发。
    replayed INTEGER NOT NULL DEFAULT 0 CHECK (replayed IN (0, 1)),
    -- 服务商给的状态、原因码和请求标识，协议的 ProviderNote（JSON）。认不出的报错也只留这些：
    -- 它的原话里可能夹着书稿文字。
    note TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    -- 等到结局的时刻，和 outcome 同一次写：哪一刻得知重置时间、到点以后有没有进展，都照它。空着的是还没有结局
    -- 的、取消了的，和当时没有谁在等的：重启接手、装进备份包时才算成结果不明，不替它编一个时刻。
    received_at INTEGER,
    format INTEGER NOT NULL DEFAULT 1,
    -- 回执全文（JSON），里面有模型写的字，按书稿文字对待。很长，放在最后，数数时不用读到它。
    receipt TEXT,
    UNIQUE (send_key, number),
    CHECK ((stage = 'received') = (outcome IS NOT NULL)),
    CHECK ((outcome IS NULL) = (receipt IS NULL)),
    CHECK ((outcome IS 'unknown') = (why IS NOT NULL))
) STRICT;
-- 同一个键同时只能有一次在路上。重启后也靠它找出没有收尾的。
CREATE UNIQUE INDEX attempts_in_flight ON attempts (send_key)
    WHERE stage IN ('registered', 'maybe_sent');
CREATE INDEX attempts_unknown ON attempts (send_key) WHERE outcome = 'unknown';
CREATE INDEX attempts_resent ON attempts (resends) WHERE resends IS NOT NULL;
CREATE INDEX attempts_by_step ON attempts (step, seq);

-- 已经有另一次替了的。重发的那一次取消了、服务商明确没有受理，就什么也没有替掉：原来那一次照旧，还等着处理，
-- 也还能再替。哪几次“不明、还没有处理”，能不能再替一次，都照这里算，不另写一套。
CREATE VIEW attempts_replaced AS
SELECT resends AS id FROM attempts
WHERE resends IS NOT NULL AND stage <> 'cancelled' AND coalesce(outcome, '') NOT IN
    ('rate_limited', 'balance_exhausted', 'window_exhausted', 'context_too_long');

-- 用触发器拦，不只靠唯一索引：写成 INSERT OR IGNORE、OR REPLACE 也会报错，不会悄悄不写或者盖掉。
CREATE TRIGGER attempts_once BEFORE INSERT ON attempts WHEN EXISTS (
    SELECT 1 FROM attempts WHERE id = NEW.id OR (send_key = NEW.send_key AND number = NEW.number))
BEGIN SELECT RAISE(ABORT, 'this attempt is already on record'); END;
CREATE TRIGGER attempts_start BEFORE INSERT ON attempts WHEN NEW.stage IN ('registered', 'maybe_sent')
BEGIN
    SELECT RAISE(ABORT, 'an attempt starts as registered') WHERE NEW.stage <> 'registered';
    SELECT RAISE(ABORT, 'the send key is in use') WHERE EXISTS (
        SELECT 1 FROM attempts AS last
        WHERE last.send_key = NEW.send_key AND last.stage IN ('registered', 'maybe_sent'));
    -- 同一个键有过回执的、同一件事结果不明的，再发要写明替哪一次。
    SELECT RAISE(ABORT, 'it was sent before') WHERE NEW.resends IS NULL AND EXISTS (
        SELECT 1 FROM repeat_guard_keys AS new
            JOIN repeat_guard_keys AS same ON same.result_key = new.result_key
            JOIN attempts AS last ON last.send_key = same.key
        WHERE new.key = NEW.send_key
            AND (last.outcome = 'unknown'
                OR (last.send_key = NEW.send_key AND last.outcome IN ('completed', 'truncated')))
            AND NOT EXISTS (SELECT 1 FROM attempts_replaced AS again WHERE again.id = last.id));
    -- 替的要是同一件事、有过回执或结果不明的那一次，而且只能替成一次。
    SELECT RAISE(ABORT, 'that one cannot be sent again') WHERE NEW.resends IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM attempts AS last
            JOIN repeat_guard_keys AS same ON same.key = last.send_key
            JOIN repeat_guard_keys AS new ON new.result_key = same.result_key
        WHERE last.id = NEW.resends AND new.key = NEW.send_key
            AND last.outcome IN ('completed', 'truncated', 'unknown')
            AND NOT EXISTS (SELECT 1 FROM attempts_replaced AS again WHERE again.id = last.id));
END;
-- 只能往前走。结果不明的，以后查清了可以改成收到的那一份；改不成“没有受理”，那等于放行重发。
CREATE TRIGGER attempts_forward BEFORE UPDATE ON attempts
WHEN (OLD.id, OLD.send_key, OLD.number, OLD.resends, OLD.step, OLD.process, OLD.route, OLD.sent,
        OLD.versions, OLD.replayed, OLD.at)
        IS NOT (NEW.id, NEW.send_key, NEW.number, NEW.resends, NEW.step, NEW.process, NEW.route,
            NEW.sent, NEW.versions, NEW.replayed, NEW.at)
    OR NOT ((OLD.stage = 'registered' AND NEW.stage IN ('cancelled', 'maybe_sent'))
        OR (OLD.stage = 'maybe_sent' AND NEW.stage = 'received')
        OR (coalesce(OLD.outcome, '') = 'unknown'
            AND coalesce(NEW.outcome, '') IN ('completed', 'truncated')))
BEGIN SELECT RAISE(ABORT, 'attempts only move forward'); END;
CREATE TRIGGER attempts_stay BEFORE DELETE ON attempts
BEGIN SELECT RAISE(ABORT, 'attempts stay'); END;

-- 哪一步在等哪个键的回执。几步可以等同一次外发；跟着键走，换了尝试号不用重新订。
CREATE TABLE subscriptions (
    send_key TEXT NOT NULL REFERENCES repeat_guard_keys (key),
    step TEXT NOT NULL REFERENCES run_steps (id),
    -- 已收，和这一步的结果、覆盖在同一个事务里写。撤了的，迟到的回执不会让它复活。
    delivery TEXT NOT NULL DEFAULT 'waiting'
        CHECK (delivery IN ('waiting', 'received', 'withdrawn')),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (send_key, step)
) STRICT, WITHOUT ROWID;
CREATE INDEX subscriptions_by_step ON subscriptions (step);
CREATE INDEX subscriptions_waiting ON subscriptions (send_key) WHERE delivery = 'waiting';

CREATE TRIGGER subscriptions_forward BEFORE UPDATE ON subscriptions
WHEN OLD.delivery <> 'waiting'
BEGIN SELECT RAISE(ABORT, 'a subscription is settled once'); END;

-- 额度到点自动继续。和“明确没有受理”的那次回执在同一个事务里写。
-- 哪一次外发是探路不另记，重启接手时照着找：同一个任务的步骤发的、process 和这里记着的一样、比 attempt 那一次
-- 更晚（看 seq）的最近一次。找不到，就是还没有登记过。
CREATE TABLE recovery_plans (
    id TEXT PRIMARY KEY,
    task TEXT NOT NULL REFERENCES tasks,
    -- 哪一次被拒的。重置时间只从它的回执里来，得知重置时间的时刻就是它的 received_at。又被拒、按新时间改期的，
    -- 换成新的那一次。
    attempt TEXT NOT NULL REFERENCES attempts (id),
    -- 额度池，或者官方客户端的哪个登录。
    pool TEXT NOT NULL,
    -- 用尽的是哪一种额度，协议的 QuotaWindow。服务商没有说是哪一种的写 unknown。
    window TEXT NOT NULL,
    resets_at INTEGER NOT NULL,
    continue_at INTEGER NOT NULL,
    grace_until INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'scheduled' CHECK (state IN
        ('scheduled', 'cancelled', 'triggering', 'done', 'stopped')),
    -- 抢到它的进程代号。
    process TEXT,
    -- 为什么没有继续，协议的 PlanStopped（JSON）。
    why TEXT CHECK (why IS NULL OR json_type(why) = 'text'),
    -- 改过几次期，连着几次到点没有进展。
    rescheduled INTEGER NOT NULL DEFAULT 0,
    idle INTEGER NOT NULL DEFAULT 0,
    -- 到点复查要对的（JSON）：授权代、撤销代、稿次、账号和代次、模型。
    frozen TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (resets_at <= continue_at AND continue_at <= grace_until),
    CHECK ((state = 'triggering') = (process IS NOT NULL)),
    CHECK ((state = 'stopped') = (why IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX recovery_plans_active ON recovery_plans (task)
    WHERE state IN ('scheduled', 'triggering');
CREATE INDEX recovery_plans_due ON recovery_plans (state, continue_at)
    WHERE state IN ('scheduled', 'triggering');
CREATE INDEX recovery_plans_by_task ON recovery_plans (task, at);

-- 做完的、没能继续的留着原样，再试另开一条。编辑取消过的，只有重新排上才能再触发。
CREATE TRIGGER recovery_plans_forward BEFORE UPDATE ON recovery_plans
WHEN OLD.state IN ('done', 'stopped') OR (OLD.state = 'cancelled'
    AND NEW.state NOT IN ('cancelled', 'scheduled'))
BEGIN SELECT RAISE(ABORT, 'this recovery plan is closed'); END;
CREATE TRIGGER recovery_plans_stay BEFORE DELETE ON recovery_plans
BEGIN SELECT RAISE(ABORT, 'recovery_plans stay'); END;

-- 用量，只给人看。自动做的决定都不许读它。没有外键，也没有别的表指着它：丢几条、整个清空都不碍事。
CREATE TABLE usage_journal (
    -- 真发出去的用尝试号，所以同一次只记一条。没有发的（复用、拦下）另给号。
    id TEXT PRIMARY KEY,
    -- sent 真发出去的、reused 直接用了以前的结果、blocked 拦下来的重复。
    kind TEXT NOT NULL,
    task TEXT NOT NULL,
    -- 哪种工作，协议的 WorkKind。
    work TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    -- 协议的 SendOutcome。没有发的空着。
    outcome TEXT,
    -- 下面拿不到的留空，界面写“未知”，不填 0。前八样的名字就是协议的 UsageKind。
    sent_characters INTEGER,
    received_characters INTEGER,
    thinking_characters INTEGER,
    fresh INTEGER,
    cached INTEGER,
    output INTEGER,
    searches INTEGER,
    elapsed_ms INTEGER,
    -- 等到第一段内容用了多久；里面实际请求了几次，官方客户端不肯说。
    first_byte_ms INTEGER,
    internal_requests INTEGER,
    at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX usage_journal_by_task ON usage_journal (task);
CREATE INDEX usage_journal_by_time ON usage_journal (at);
