-- 书库：任务、工单、步骤和存盘点。
-- 各表的名字、取值照协议（crates/ai7-protocol），哪一样取值在哪一列见 tests/fast/store/values.rs。
-- 凡是叫 why 的列，存的都是协议里那个类型的 JSON，不只写名字：有几种后面带着内容。
-- 一个书库同时只有一个服务进程在写，所以刚打开时还写着 running 的，都是上次没做完的。
-- 装进备份包时，在做的都改成停下，见 backup/staging.rs。
-- 没有写 CHECK 的取值随做随加，现在有哪些见 tests/fast/store/values.rs。

CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    -- 哪一种，协议的 TaskKind。
    kind TEXT NOT NULL,
    -- 任务页上的名字。会抄到本社库，不写书稿文字。
    title TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN
        ('waiting', 'running', 'done', 'done_with_gaps', 'interrupted', 'cancelled', 'failed')),
    -- 为什么停着、没做成：协议的 GapWhy（JSON）。在做的和做完的空着。
    why TEXT CHECK (why IS NULL OR json_extract(why, '$.kind') IS NOT NULL),
    -- 在任务页的哪一组，协议的 TaskGroup。要编辑处理的，处理过就归到 finished。
    page TEXT NOT NULL DEFAULT 'running' CHECK (page IN ('running', 'needs_editor', 'finished')),
    -- 现在的授权代。编辑取消、改授权或撤权就加一，和工单里冻结的对不上就停。
    grant_epoch INTEGER NOT NULL DEFAULT 1,
    -- 用的哪个整包，退版时靠它找受影响的。没有用整包的空着。
    bundle TEXT,
    -- 开工时一次定下的（JSON），以后不改：request 编辑要做什么（协议的 TaskRequest，有编辑的原话）、
    -- round 哪个稿次、version 稿件的哪一版、missing 缺的能力、resend 同意重发的那几次、scope 授权范围、
    -- revocation 撤销代、rules 简报和规则的版本、experience 经验快照。
    frozen TEXT NOT NULL,
    -- 现在哪一档走哪条线路：一列协议的 TierRoute（JSON）。换线路就改它，换以前的在 task_events 里。
    routes TEXT NOT NULL DEFAULT '[]',
    -- 开始的时刻，以后不改。最近一次变化不记在这里：看 task_events 里它最晚的一条，一条也没有的就是开始的
    -- 时刻。所以改这一行时，要在同一个事务里往 task_events 记一条。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((page = 'running') = (state IN ('waiting', 'running')))
) STRICT;
CREATE INDEX tasks_open ON tasks (state, id) WHERE state IN ('waiting', 'running');
CREATE INDEX tasks_by_bundle ON tasks (bundle) WHERE bundle IS NOT NULL;

CREATE TRIGGER tasks_keep BEFORE UPDATE ON tasks
WHEN (OLD.id, OLD.kind, OLD.bundle, OLD.frozen, OLD.at)
    IS NOT (NEW.id, NEW.kind, NEW.bundle, NEW.frozen, NEW.at)
BEGIN SELECT RAISE(ABORT, 'what a task froze stays'); END;
CREATE TRIGGER tasks_stay BEFORE DELETE ON tasks
BEGIN SELECT RAISE(ABORT, 'tasks stay'); END;

-- 任务里发生过什么：state 状态变了、asked 编辑提的要求、routes 换过线路、resend 同意重发、replanned 重排过
-- 计划、stalled 提醒过停滞。先后看 at，同一刻看 seq。总管换场以后照它接着做，两台电脑合并时也靠它认出哪边没见过。
CREATE TABLE task_events (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    task TEXT NOT NULL REFERENCES tasks,
    kind TEXT NOT NULL,
    -- 编辑的原话，逐字。别的种类空着。可能有书稿文字。
    said TEXT,
    -- 换以前的线路、同意重发的那几次、为什么重排（协议的 ReplanWhy，写在 why 里）这些（JSON）。
    detail TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX task_events_in_order ON task_events (task, at, seq);

CREATE TRIGGER task_events_keep BEFORE UPDATE ON task_events
BEGIN SELECT RAISE(ABORT, 'task_events is append-only'); END;
CREATE TRIGGER task_events_stay BEFORE DELETE ON task_events
BEGIN SELECT RAISE(ABORT, 'task_events is append-only'); END;

CREATE TABLE work_orders (
    task TEXT NOT NULL REFERENCES tasks,
    -- 任务里的哪一张，如 check-3。
    key TEXT NOT NULL,
    -- 在计划里排第几，从 0 数。读工单照它排（ORDER BY place, key）：只按 key 排，check-10 会到 check-3 前面；
    -- 行号合并以后会乱。重排计划时，还没做完的跟着改。两台电脑各自加过单的，合并以后会有并列的。
    place INTEGER NOT NULL CHECK (place >= 0),
    -- 哪种工作，协议的 WorkKind。
    kind TEXT NOT NULL,
    -- 对着哪本稿件、哪一章、哪条标记、哪份文档做，写它的号；是哪一样看 body 里的 target。
    -- 写文档以前靠它看有没有别的单在写同一篇。
    target TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN
        ('waiting', 'running', 'done', 'done_with_gaps', 'interrupted', 'cancelled', 'failed')),
    -- 协议的 GapWhy（JSON）。
    why TEXT CHECK (why IS NULL OR json_extract(why, '$.kind') IS NOT NULL),
    -- 连着几次没有进展，和上次量到的进展（JSON）。程序量，重启不清零。
    stalled INTEGER NOT NULL DEFAULT 0 CHECK (stalled >= 0),
    progress TEXT,
    -- 最近一次变动。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    -- 工单和回执的全文，协议的 WorkOrder 和 Receipt（JSON），单看这一行就读得懂。里面有编辑的原话。
    body TEXT NOT NULL,
    receipt TEXT,
    PRIMARY KEY (task, key),
    CHECK (state NOT IN ('done', 'done_with_gaps') OR receipt IS NOT NULL)
) STRICT;
CREATE INDEX work_orders_open ON work_orders (target) WHERE state IN ('waiting', 'running');

-- 做完的单不再动。有缺口的补齐以后可以改成做完。
CREATE TRIGGER work_orders_keep BEFORE UPDATE ON work_orders
WHEN OLD.state = 'done'
BEGIN SELECT RAISE(ABORT, 'a finished order stays'); END;
CREATE TRIGGER work_orders_stay BEFORE DELETE ON work_orders
BEGIN SELECT RAISE(ABORT, 'work_orders stay'); END;

-- 一张单里实际要做的每一步。分窗口做的，一个窗口一行。做完的一行就是一个断点。
CREATE TABLE run_steps (
    -- 由下面四样拼成，两台电脑各自展开同一张单，号也一样。
    id TEXT PRIMARY KEY
        CHECK (id = task || '/' || order_key || '/' || step || '/' || place),
    task TEXT NOT NULL,
    order_key TEXT NOT NULL,
    -- 工单里那一步的名字。
    step TEXT NOT NULL,
    -- 第几个窗口，从 0 数。不分窗口的只有 0。
    place INTEGER NOT NULL,
    -- 哪个算子，协议的 Operator。
    op TEXT NOT NULL,
    -- 这一窗读稿件的哪几处，一列协议的 Span（JSON）。
    spans TEXT NOT NULL DEFAULT '[]',
    -- blocked 等别的步骤；ready 可以做；running 在做；held 到 not_before 再做；unknown 结果不明，
    -- 要编辑看过；parked 停放，不会自己再做。
    state TEXT NOT NULL CHECK (state IN
        ('blocked', 'ready', 'running', 'held', 'done', 'unknown', 'parked', 'cancelled')),
    -- 协议的 GapWhy（JSON）。
    why TEXT CHECK (why IS NULL OR json_extract(why, '$.kind') IS NOT NULL),
    not_before INTEGER,
    -- 交出来的材料。复用的，是别的步骤交的那一份。
    result TEXT REFERENCES artifacts (id),
    -- 最近一次变动。
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    UNIQUE (task, order_key, step, place),
    FOREIGN KEY (task, order_key) REFERENCES work_orders (task, key),
    CHECK ((state = 'held') = (not_before IS NOT NULL))
) STRICT;
CREATE INDEX run_steps_by_state ON run_steps (task, state);
CREATE INDEX run_steps_open ON run_steps (state, not_before)
    WHERE state IN ('ready', 'running', 'held');

CREATE TRIGGER run_steps_keep BEFORE UPDATE ON run_steps
WHEN OLD.state = 'done'
BEGIN SELECT RAISE(ABORT, 'a finished step stays'); END;
CREATE TRIGGER run_steps_stay BEFORE DELETE ON run_steps
BEGIN SELECT RAISE(ABORT, 'run_steps stay'); END;

-- 哪一步要等哪一步。可以跨工单，如这几章的细查等深读交出它们的底账。
CREATE TABLE step_needs (
    step TEXT NOT NULL REFERENCES run_steps (id),
    needs TEXT NOT NULL REFERENCES run_steps (id),
    -- 0 是那一步没做成也可以开始，要把它记成缺口。
    required INTEGER NOT NULL DEFAULT 1 CHECK (required IN (0, 1)),
    PRIMARY KEY (step, needs)
) STRICT, WITHOUT ROWID;
CREATE INDEX step_needs_waiting ON step_needs (needs);

-- 存盘点：relay 深读接力带到下一窗的未决问题，plan 总管换场时的进度和未决项（没定下来的几件事写在 open 里）。
-- 同一种的用 at 最晚的一个，同一刻看 seq；写的时候 at 不能比已有的小。
CREATE TABLE checkpoints (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    task TEXT NOT NULL REFERENCES tasks,
    -- 总管自己的空着。
    order_key TEXT,
    kind TEXT NOT NULL,
    -- 可能有书稿文字。
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX checkpoints_latest ON checkpoints (task, order_key, kind, at, seq);

CREATE TRIGGER checkpoints_keep BEFORE UPDATE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints is append-only'); END;
CREATE TRIGGER checkpoints_stay BEFORE DELETE ON checkpoints
BEGIN SELECT RAISE(ABORT, 'checkpoints is append-only'); END;
