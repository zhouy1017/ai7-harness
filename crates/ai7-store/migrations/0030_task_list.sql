-- 本社库：全部书的任务，一个任务一行。任务页靠它，不用逐本打开书库。
-- 从书库抄来（经 outbox），对不上以书库为准，可以整个重算。每一格从哪里来，照
-- tests/fast/store/listing.rs 的 FROM_BOOK。
CREATE TABLE task_list (
    task TEXT PRIMARY KEY,
    book TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    -- 不写书稿文字。
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN
        ('waiting', 'running', 'done', 'done_with_gaps', 'interrupted', 'cancelled', 'failed')),
    -- 协议的 GapWhy（JSON）。
    why TEXT CHECK (why IS NULL OR json_extract(why, '$.kind') IS NOT NULL),
    page TEXT NOT NULL CHECK (page IN ('running', 'needs_editor', 'finished')),
    -- 走到第几步，一共几步。计划还没有排完的，说不出一共几步，空着。
    done_steps INTEGER NOT NULL DEFAULT 0,
    all_steps INTEGER,
    -- 还排着的，什么时候自动继续：启动时靠它知道该打开哪几本书，也照它数有几个在等额度。
    -- 取消了的、没能继续的空着，原来几点看 detail。
    continue_at INTEGER,
    -- 什么时候开始的，和最近一次变化：最晚的一条 task_events，一条也没有的就是开始的时刻。
    started_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL,
    format INTEGER NOT NULL DEFAULT 1,
    -- 任务页还要显示的（JSON）。只有编号、章号、数目和时间，不写书稿文字。没有的那一项不写：
    --   now      正在做的那一步：work 哪种工作、chapter 哪一章、number 第几章
    --   plan     最近一条恢复计划，取消了的、没能继续的也在：plan 计划号、state、why（协议的 PlanStopped）、
    --            window、resets_at、continue_at、rescheduled，就是协议的 RecoveryPlan
    --   gaps     几处缺口
    --   unknown  几次外发结果不明、还没有处理
    detail TEXT NOT NULL DEFAULT '{}',
    CHECK ((page = 'running') = (state IN ('waiting', 'running'))),
    CHECK (continue_at IS CASE WHEN json_extract(detail, '$.plan.state') IN ('scheduled', 'triggering')
        THEN json_extract(detail, '$.plan.continue_at') END)
) STRICT;
CREATE INDEX task_list_by_page ON task_list (page, changed_at, task);
CREATE INDEX task_list_by_book ON task_list (book, page, changed_at, task);
CREATE INDEX task_list_to_continue ON task_list (continue_at) WHERE continue_at IS NOT NULL;
