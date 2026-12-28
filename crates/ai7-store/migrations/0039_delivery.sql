-- 书库：发稿、交付包和出版以后的维护记录。有书稿文字。

-- 发的是哪些内容，凭什么定的，编辑自己写的两句话。以前没有写过的空着。
ALTER TABLE final_versions ADD COLUMN scope TEXT;
ALTER TABLE final_versions ADD COLUMN basis TEXT;

-- 一个交付包，备好就不改。再备一次是新的一个。
CREATE TABLE delivery_packages (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    -- 对着哪次发稿，和那一次的稿件版本。
    final TEXT NOT NULL REFERENCES final_versions (id),
    version TEXT NOT NULL,
    note TEXT,
    -- 做没做过审阅，协议的 Reviewed。
    reviewed TEXT NOT NULL,
    -- 清单的摘要。
    digest BLOB NOT NULL,
    -- 代替的是以前哪一个包。
    replaces TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX delivery_packages_in_order ON delivery_packages (at, seq);

CREATE TRIGGER delivery_packages_keep BEFORE UPDATE ON delivery_packages
BEGIN SELECT RAISE(ABORT, 'delivery_packages is append-only'); END;
CREATE TRIGGER delivery_packages_stay BEFORE DELETE ON delivery_packages
BEGIN SELECT RAISE(ABORT, 'delivery_packages is append-only'); END;

-- 包里的一项，和没有放进去的。
CREATE TABLE delivery_items (
    package TEXT NOT NULL REFERENCES delivery_packages (id),
    place INTEGER NOT NULL CHECK (place >= 0),
    -- 协议的 DeliveryPart。
    kind TEXT NOT NULL,
    -- 哪一样：稿件写稿件版本的号，报告和文章写那一版文档的号（document_versions 的 id）。还没有写的空着。
    ref TEXT,
    digest BLOB,
    included INTEGER NOT NULL CHECK (included IN (0, 1)),
    -- 没有放进去的是为什么，协议的 LeftOutReason。
    reason TEXT,
    -- 放进去以前引文、事实、剧透各重查了什么（JSON）。
    checks TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (package, place),
    CHECK ((included = 0) = (reason IS NOT NULL)),
    CHECK (included = 0 OR (ref IS NOT NULL AND digest IS NOT NULL))
) STRICT, WITHOUT ROWID;
CREATE INDEX delivery_items_used ON delivery_items (ref) WHERE included = 1;

CREATE TRIGGER delivery_items_keep BEFORE UPDATE ON delivery_items
BEGIN SELECT RAISE(ABORT, 'delivery_items is append-only'); END;
CREATE TRIGGER delivery_items_stay BEFORE DELETE ON delivery_items
BEGIN SELECT RAISE(ABORT, 'delivery_items is append-only'); END;

-- 进过交付包的文档只能归档，不能删。
CREATE TRIGGER document_shelves_delivered BEFORE INSERT ON document_shelves
WHEN NEW.shelf = 'deleted' AND EXISTS (
    SELECT 1 FROM document_versions AS version JOIN delivery_items AS item ON item.ref = version.id
    WHERE version.document = NEW.document AND item.included = 1)
BEGIN SELECT RAISE(ABORT, 'this document was delivered'); END;

-- 出版以后的更正、勘误、再版、撤回。一件事改一次写一行，用 at 最晚的一行，同一刻看 seq；作废也是一行。
CREATE TABLE maintenance_records (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    -- 是哪一件事，协议的 MaintenanceId。
    matter TEXT NOT NULL,
    -- 协议的 MaintenanceKind。
    kind TEXT NOT NULL,
    -- 说的是哪次发稿；再版的，还有新的那一次。
    from_final TEXT NOT NULL REFERENCES final_versions (id),
    to_final TEXT REFERENCES final_versions (id),
    -- 勘误在哪条批注上，位置跟着批注走。
    mark TEXT,
    -- 改前、改后和说明（JSON）。
    body TEXT NOT NULL,
    -- 协议的 RecordState。
    state TEXT NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX maintenance_records_latest ON maintenance_records (matter, at, seq);

CREATE TRIGGER maintenance_records_keep BEFORE UPDATE ON maintenance_records
BEGIN SELECT RAISE(ABORT, 'maintenance_records is append-only'); END;
CREATE TRIGGER maintenance_records_stay BEFORE DELETE ON maintenance_records
BEGIN SELECT RAISE(ABORT, 'maintenance_records is append-only'); END;
