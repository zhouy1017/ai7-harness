-- 书库：编辑操作日志，供撤销。只追加；导入返稿时整个清空。

CREATE TABLE edits (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    manuscript TEXT NOT NULL REFERENCES manuscripts,
    -- 这一次撤销的是哪一次。撤销自己也是一次编辑，再撤销它就是重做。
    undoes TEXT,
    -- 改完以后“正文与结构”分区的版本号。
    text_version INTEGER NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX edits_by_undone ON edits (undoes) WHERE undoes IS NOT NULL;

CREATE TRIGGER edits_keep BEFORE UPDATE ON edits
BEGIN SELECT RAISE(ABORT, 'edits is append-only'); END;

-- 一次编辑里依次做的事，前后两边都留着，正着反着都能做。
CREATE TABLE edit_steps (
    edit INTEGER NOT NULL REFERENCES edits ON DELETE CASCADE,
    step INTEGER NOT NULL,
    -- text 改字、split 拆、merge 并、add 加段、remove 删段、move 挪段、attrs 改样式、chapter 改分章。
    kind TEXT NOT NULL,
    paragraph TEXT NOT NULL,
    -- 改字：从哪里起，去掉什么，换上什么。
    range_start INTEGER,
    removed TEXT,
    inserted TEXT,
    -- 拆并用的接缝。
    seam TEXT,
    -- 其余几种的前后两边。
    before TEXT,
    after TEXT,
    PRIMARY KEY (edit, step)
) STRICT, WITHOUT ROWID;
-- 撤销前看这一段后来还有没有人动过。
CREATE INDEX edit_steps_by_paragraph ON edit_steps (paragraph, edit);

CREATE TRIGGER edit_steps_keep BEFORE UPDATE ON edit_steps
BEGIN SELECT RAISE(ABORT, 'edit_steps is append-only'); END;
