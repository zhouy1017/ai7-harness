-- 书库：档案更正记录（FR-REV-125）。编辑否定跨章发现并写明理由时记一行，之后读章与跨章核对
-- 请求都带上，和档案冲突时以更正为准。属于“是不是同一个人”的另记归并决定（person_links）。
-- 只追加：撤回先前更正也是另写一行（revokes 指原更正的 id，三处来源照原更正写），
-- 读有效更正时过滤 revokes IS NULL 且未被后续行撤回的，按 at、seq 排。
-- 理由常含书里的人物称呼和情节，按书稿文字对待。

CREATE TABLE archive_corrections (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    -- 标记可以删除，保留当时的编号，不随标记改删。
    mark TEXT CHECK (mark IS NULL OR length(trim(mark)) > 0),
    finding TEXT REFERENCES findings (id) CHECK (finding IS NULL OR length(trim(finding)) > 0),
    -- 否定的是哪条对账冲突。不是由对账算出来的发现空着。
    conflict TEXT REFERENCES conflicts (key) CHECK (conflict IS NULL OR length(trim(conflict)) > 0),
    -- ReasonOnly 空着。人物决定及其撤回各指向同一事务写下的那一条 person_links。
    person_link TEXT UNIQUE REFERENCES person_links (id),
    -- 编辑写明的理由。撤掉先前更正的那一行可留空或写撤销说明。
    reason TEXT NOT NULL,
    -- 只追加撤销：撤的是哪一条更正的 id。普通更正空着。
    revokes TEXT REFERENCES archive_corrections (id),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (mark IS NOT NULL OR finding IS NOT NULL OR conflict IS NOT NULL),
    CHECK (revokes IS NULL OR revokes <> id)
) STRICT;
CREATE INDEX archive_corrections_in_order ON archive_corrections (at, seq);
CREATE INDEX archive_corrections_by_mark ON archive_corrections (mark, at, seq) WHERE mark IS NOT NULL;
CREATE INDEX archive_corrections_by_finding ON archive_corrections (finding, at, seq) WHERE finding IS NOT NULL;
CREATE INDEX archive_corrections_by_conflict ON archive_corrections (conflict, at, seq) WHERE conflict IS NOT NULL;
CREATE INDEX archive_corrections_revoked ON archive_corrections (revokes) WHERE revokes IS NOT NULL;

-- 人物判断从关联行还原，不从理由猜。撤销只能指向原决定，不能连带撤掉另一条归并。
CREATE TRIGGER archive_corrections_person BEFORE INSERT ON archive_corrections
WHEN NEW.person_link IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM person_links
    WHERE id = NEW.person_link AND decided_by = 'editor'
      AND (NEW.revokes IS NOT NULL OR verdict IN ('same', 'different'))
)
BEGIN SELECT RAISE(ABORT, 'invalid archive person decision'); END;

CREATE TRIGGER archive_corrections_undo BEFORE INSERT ON archive_corrections
WHEN NEW.revokes IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM archive_corrections AS original
    WHERE original.id = NEW.revokes AND original.revokes IS NULL
      AND original.mark IS NEW.mark AND original.finding IS NEW.finding AND original.conflict IS NEW.conflict
      AND ((original.person_link IS NULL AND NEW.person_link IS NULL) OR EXISTS (
          SELECT 1 FROM person_links AS undo JOIN person_links AS prior ON prior.id = original.person_link
          WHERE undo.id = NEW.person_link AND undo.revokes = prior.id
            AND undo.first = prior.first AND undo.second = prior.second
      ))
)
BEGIN SELECT RAISE(ABORT, 'invalid archive correction undo'); END;

-- 即使连接没打开递归触发器，INSERT OR REPLACE 也不能绕过防删。
CREATE TRIGGER archive_corrections_no_replace BEFORE INSERT ON archive_corrections
WHEN EXISTS (SELECT 1 FROM archive_corrections
             WHERE id = NEW.id OR seq = NEW.seq OR person_link = NEW.person_link)
BEGIN SELECT RAISE(ABORT, 'archive_corrections is append-only'); END;

CREATE TRIGGER archive_corrections_keep BEFORE UPDATE ON archive_corrections
BEGIN SELECT RAISE(ABORT, 'archive_corrections is append-only'); END;
CREATE TRIGGER archive_corrections_stay BEFORE DELETE ON archive_corrections
BEGIN SELECT RAISE(ABORT, 'archive_corrections is append-only'); END;
