-- 书库：编辑操作日志认得“一步”，也记得下标记。

-- 编辑按一次撤销，退的是一步。一步可以有几次提交：连着打的字分几次存、大范围替换分几批写。
-- 同一步的写同一个 intent；空的自己就是一步，这时 id 就是它的号。
-- undoes 里写的是被撤销的那一步的号，不是某一次提交的号。
ALTER TABLE edits ADD COLUMN intent TEXT;
CREATE INDEX edits_by_intent ON edits (intent) WHERE intent IS NOT NULL;
-- 做的是什么，撤销按钮上要写：type、replace_all、decide、undo 等。
ALTER TABLE edits ADD COLUMN kind TEXT NOT NULL DEFAULT 'type';
-- 改完以后“标记与处置”分区的版本号。没有动标记的是空的。
ALTER TABLE edits ADD COLUMN marks_version INTEGER;
CREATE INDEX edits_in_order ON edits (manuscript, seq);

-- edit_steps.kind 另有 mark：动了哪条标记写在 mark，before、after 是它前后的样子（JSON，没有就是空的，
-- 即加上或删掉），paragraph 是它挂着的段。撤销靠它把位置、处置和内容一起放回去。
-- chapter：before、after 是这一段前后开着哪一章（JSON），paragraph 是那一段。
ALTER TABLE edit_steps ADD COLUMN mark TEXT;
CREATE INDEX edit_steps_by_mark ON edit_steps (mark, edit) WHERE mark IS NOT NULL;
