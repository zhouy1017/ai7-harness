-- 两种库都有的：来历可以清了，只清别处不会用到的。规矩见 docs/0.9/srs/interfaces-and-data.md
-- 第 3.5 节“来历怎么清”，做法见 ai7-store 的 history.rs。
--
-- 四条都由触发器守着，清理的程序写错了也删不掉不该删的：
-- 不是抄来的；没有存内容；后面有在这里改出来的更新的一版；两行之间没有哪一份副本离开过。
-- 后面那一版要是在这里改出来的：编辑合并时选了自己的，抄来的行排在后面，现在用着的仍是前面这一行。
DROP TRIGGER record_history_stay;
CREATE TRIGGER record_history_stay BEFORE DELETE ON record_history
WHEN OLD.borrowed IS NOT 0 OR OLD.content IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM record_history AS later
    WHERE later.record = OLD.record AND later.seq > OLD.seq AND later.borrowed = 0
        AND NOT EXISTS (
            SELECT 1 FROM copy_points WHERE last_seq >= OLD.seq AND last_seq < later.seq
        )
)
BEGIN SELECT RAISE(ABORT, 'someone else may know this revision'); END;
