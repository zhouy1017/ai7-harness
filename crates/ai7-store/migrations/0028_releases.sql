-- 本社库：技能、配方和整包的版本，各用途生效的是哪个包，撤回和它要逐本修的书，积累经验的事件和快照。
-- 这里的每一样都不写书稿文字，原因里也不写书名和引文。

-- 技能的一版，按内容的摘要认。内容是和安装包同样的打包格式。
CREATE TABLE skill_versions (
    -- 技能的名字。
    skill TEXT NOT NULL,
    version TEXT NOT NULL,
    -- 这个技能的第几版，给人看的。
    number INTEGER NOT NULL CHECK (number > 0),
    body BLOB NOT NULL,
    -- 怎么来的（JSON）：随软件带的、从旧版导入的、撰稿页新建的。
    origin TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (skill, version),
    UNIQUE (skill, number)
) STRICT;

CREATE TRIGGER skill_versions_keep BEFORE UPDATE ON skill_versions
BEGIN SELECT RAISE(ABORT, 'skill_versions is append-only'); END;
CREATE TRIGGER skill_versions_stay BEFORE DELETE ON skill_versions
BEGIN SELECT RAISE(ABORT, 'skill_versions is append-only'); END;

-- 配方：用哪些技能、怎么读、三档各走哪条线路。编辑能选的审阅方案（协议的 Scheme）也是配方，recipe 就是方案的号。
-- 本社和各本书选了哪个方案，在 settings 里。
CREATE TABLE recipe_versions (
    recipe TEXT NOT NULL,
    version TEXT NOT NULL,
    number INTEGER NOT NULL CHECK (number > 0),
    body TEXT NOT NULL,
    origin TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (recipe, version),
    UNIQUE (recipe, number)
) STRICT;

CREATE TRIGGER recipe_versions_keep BEFORE UPDATE ON recipe_versions
BEGIN SELECT RAISE(ABORT, 'recipe_versions is append-only'); END;
CREATE TRIGGER recipe_versions_stay BEFORE DELETE ON recipe_versions
BEGIN SELECT RAISE(ABORT, 'recipe_versions is append-only'); END;

-- 整包：一个用途实际用的一整套东西，编号就是内容的摘要。换掉里面任何一样都是另一个包。
CREATE TABLE bundle_versions (
    bundle TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    -- 用的哪份经验快照。没有用经验的空着。
    snapshot TEXT REFERENCES experience_snapshots (id),
    -- 清单（JSON）：输出格式、技能、配方、模型绑定、核对程序、经验快照、标准，各是哪一版。
    body TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX bundle_versions_by_purpose ON bundle_versions (purpose, at);
CREATE INDEX bundle_versions_by_snapshot ON bundle_versions (snapshot) WHERE snapshot IS NOT NULL;

CREATE TRIGGER bundle_versions_keep BEFORE UPDATE ON bundle_versions
BEGIN SELECT RAISE(ABORT, 'bundle_versions is append-only'); END;
CREATE TRIGGER bundle_versions_stay BEFORE DELETE ON bundle_versions
BEGIN SELECT RAISE(ABORT, 'bundle_versions is append-only'); END;

-- 包里有哪些技能、哪些配方。撤回其中一版时，靠它们找到用了它的包。
CREATE TABLE bundle_skills (
    bundle TEXT NOT NULL REFERENCES bundle_versions (bundle),
    skill TEXT NOT NULL,
    version TEXT NOT NULL,
    PRIMARY KEY (bundle, skill),
    FOREIGN KEY (skill, version) REFERENCES skill_versions (skill, version)
) STRICT, WITHOUT ROWID;
CREATE INDEX bundle_skills_used ON bundle_skills (version);

CREATE TRIGGER bundle_skills_keep BEFORE UPDATE ON bundle_skills
BEGIN SELECT RAISE(ABORT, 'bundle_skills does not change'); END;

CREATE TABLE bundle_recipes (
    bundle TEXT NOT NULL REFERENCES bundle_versions (bundle),
    recipe TEXT NOT NULL,
    version TEXT NOT NULL,
    PRIMARY KEY (bundle, recipe),
    FOREIGN KEY (recipe, version) REFERENCES recipe_versions (recipe, version)
) STRICT, WITHOUT ROWID;
CREATE INDEX bundle_recipes_used ON bundle_recipes (version);

CREATE TRIGGER bundle_recipes_keep BEFORE UPDATE ON bundle_recipes
BEGIN SELECT RAISE(ABORT, 'bundle_recipes does not change'); END;

-- 一个用途现在用哪个包，只管新开的任务。切换前带着看到的 epoch 来写，对不上就是别人先改了。
CREATE TABLE recipe_pointers (
    purpose TEXT PRIMARY KEY,
    -- 空的是停用。
    bundle TEXT REFERENCES bundle_versions (bundle),
    epoch INTEGER NOT NULL DEFAULT 1,
    at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TRIGGER recipe_pointers_step BEFORE UPDATE ON recipe_pointers
WHEN NEW.purpose <> OLD.purpose OR NEW.epoch <> OLD.epoch + 1
BEGIN SELECT RAISE(ABORT, 'every switch adds one to the epoch'); END;
CREATE TRIGGER recipe_pointers_stay BEFORE DELETE ON recipe_pointers
BEGIN SELECT RAISE(ABORT, 'recipe_pointers stay'); END;

-- 每次切换一行，和指针在同一个事务里写。退回上一版靠它找。
CREATE TABLE switch_events (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL,
    from_bundle TEXT,
    to_bundle TEXT,
    -- 切换以后是第几代。
    epoch INTEGER NOT NULL,
    -- 为什么换，给人看的一句话。
    reason TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    UNIQUE (purpose, epoch)
) STRICT;

CREATE TRIGGER switch_events_keep BEFORE UPDATE ON switch_events
BEGIN SELECT RAISE(ABORT, 'switch_events is append-only'); END;
CREATE TRIGGER switch_events_stay BEFORE DELETE ON switch_events
BEGIN SELECT RAISE(ABORT, 'switch_events is append-only'); END;

-- 撤回：哪一样不再可信。seq 就是撤销代，只增不减。撤回了就一直算撤回，恢复到旧备份也一样。
CREATE TABLE revocations (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    -- bundle 整包、recipe 配方、skill 技能、experience 经验、source 来源、grant 授权。
    kind TEXT NOT NULL,
    -- 前三种写那一版的摘要，经验写事件的 id，来源写它的号，授权写任务号。
    target TEXT NOT NULL,
    reason TEXT NOT NULL,
    -- 正在做、断了就从它接着做的那一步，协议的 RollbackStep。只能往前走。
    step TEXT NOT NULL DEFAULT 'close_gate'
        CHECK (step IN ('close_gate', 'stop_in_flight', 'find_affected', 'mark_gaps', 'finish')),
    -- 五步都做完的时刻。没做完的空着。
    finished_at INTEGER,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (finished_at IS NULL OR step = 'finish')
) STRICT;
CREATE INDEX revocations_of ON revocations (kind, target);
CREATE INDEX revocations_open ON revocations (seq) WHERE finished_at IS NULL;

CREATE TRIGGER revocations_forward BEFORE UPDATE ON revocations
WHEN (OLD.seq, OLD.id, OLD.kind, OLD.target, OLD.reason, OLD.at)
        IS NOT (NEW.seq, NEW.id, NEW.kind, NEW.target, NEW.reason, NEW.at)
    OR instr('close_gate stop_in_flight find_affected mark_gaps finish', NEW.step)
        < instr('close_gate stop_in_flight find_affected mark_gaps finish', OLD.step)
    OR (OLD.finished_at IS NOT NULL AND NEW.finished_at IS NOT OLD.finished_at)
BEGIN SELECT RAISE(ABORT, 'a revocation only moves forward'); END;
CREATE TRIGGER revocations_stay BEFORE DELETE ON revocations
BEGIN SELECT RAISE(ABORT, 'revocations stay'); END;

-- 哪些包不能再用：包自己撤回了，或者里面的技能、配方、经验有一样撤回了。
CREATE VIEW revoked_bundles AS
    SELECT target AS bundle, id AS revocation FROM revocations WHERE kind = 'bundle'
    UNION SELECT used.bundle, one.id FROM revocations AS one
        JOIN bundle_skills AS used ON used.version = one.target WHERE one.kind = 'skill'
    UNION SELECT used.bundle, one.id FROM revocations AS one
        JOIN bundle_recipes AS used ON used.version = one.target WHERE one.kind = 'recipe'
    UNION SELECT used.bundle, one.id FROM revocations AS one
        JOIN snapshot_members AS member ON member.event = one.target
        JOIN bundle_versions AS used ON used.snapshot = member.snapshot WHERE one.kind = 'experience';

-- 指针不许换到这样的包上。正指着的那个撤回了，这里不会自己换，由退版的第一步来换。
CREATE TRIGGER recipe_pointers_first BEFORE INSERT ON recipe_pointers
WHEN NEW.bundle IN (SELECT bundle FROM revoked_bundles)
BEGIN SELECT RAISE(ABORT, 'this bundle was revoked'); END;
CREATE TRIGGER recipe_pointers_safe BEFORE UPDATE ON recipe_pointers
WHEN NEW.bundle IN (SELECT bundle FROM revoked_bundles)
BEGIN SELECT RAISE(ABORT, 'this bundle was revoked'); END;

-- 每次撤回要去看哪几本书。打不开的书先排着，打开时先修再用。
CREATE TABLE repair_queue (
    revocation TEXT NOT NULL REFERENCES revocations (id),
    book TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
    state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'done')),
    -- 修了什么、留下什么没修（JSON），只有编号和数目。
    body TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (revocation, book)
) STRICT, WITHOUT ROWID;
CREATE INDEX repair_queue_waiting ON repair_queue (book) WHERE state = 'waiting';

-- 积累经验的事件：编辑怎么处置、改了什么、哪条要撤。只有类别、版本、编号和内容的摘要。
CREATE TABLE experience_events (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    -- 哪本书上的，只有编号。那本书删了，事件还在。
    book TEXT,
    -- 用的哪个整包。
    bundle TEXT,
    body TEXT NOT NULL,
    -- 撤的是哪一条。
    revokes TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX experience_events_by_kind ON experience_events (kind, seq);
CREATE INDEX experience_events_revoked ON experience_events (revokes) WHERE revokes IS NOT NULL;

CREATE TRIGGER experience_events_keep BEFORE UPDATE ON experience_events
BEGIN SELECT RAISE(ABORT, 'experience_events is append-only'); END;
CREATE TRIGGER experience_events_stay BEFORE DELETE ON experience_events
BEGIN SELECT RAISE(ABORT, 'experience_events is append-only'); END;

-- 经验快照：一次任务能用的那几条，开工时就定下，做到一半不换。
CREATE TABLE experience_snapshots (
    id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX experience_snapshots_by_purpose ON experience_snapshots (purpose, at);

CREATE TRIGGER experience_snapshots_keep BEFORE UPDATE ON experience_snapshots
BEGIN SELECT RAISE(ABORT, 'experience_snapshots do not change'); END;

CREATE TABLE snapshot_members (
    snapshot TEXT NOT NULL REFERENCES experience_snapshots (id),
    event TEXT NOT NULL REFERENCES experience_events (id),
    PRIMARY KEY (snapshot, event)
) STRICT, WITHOUT ROWID;
-- 撤回一条经验时，找用过它的快照。
CREATE INDEX snapshot_members_used ON snapshot_members (event);

CREATE TRIGGER snapshot_members_keep BEFORE UPDATE ON snapshot_members
BEGIN SELECT RAISE(ABORT, 'snapshot_members do not change'); END;
