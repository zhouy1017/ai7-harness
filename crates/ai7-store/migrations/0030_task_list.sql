-- 本社库：全部书的任务，一个任务一行。任务页靠它，不用逐本打开书库。
-- 从书库的 tasks 和恢复计划抄来（经 outbox），对不上以书库为准，可以整个重建。
CREATE TABLE task_list (
    task TEXT PRIMARY KEY,
    book TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    -- 不写书稿文字。
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN
        ('waiting', 'running', 'done', 'done_with_gaps', 'interrupted', 'cancelled', 'failed')),
    why TEXT,
    page TEXT NOT NULL CHECK (page IN ('running', 'needs_editor', 'finished')),
    -- 走到第几步，一共几步。
    done_steps INTEGER NOT NULL DEFAULT 0,
    all_steps INTEGER NOT NULL DEFAULT 0,
    -- 等额度重置的，什么时候自动继续。启动时靠它知道该打开哪几本书。
    continue_at INTEGER,
    -- 哪天开始的，和最近一次变化。
    started_at INTEGER NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK ((page = 'running') = (state IN ('waiting', 'running')))
) STRICT;
CREATE INDEX task_list_by_page ON task_list (page, at, task);
CREATE INDEX task_list_by_book ON task_list (book, at, task);
CREATE INDEX task_list_to_continue ON task_list (continue_at) WHERE continue_at IS NOT NULL;
