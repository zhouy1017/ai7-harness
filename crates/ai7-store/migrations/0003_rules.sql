-- 规则和词条。本社和书系的在本社库，一本书自己的在书库，表是同一个样子。

CREATE TABLE rules (
    id TEXT PRIMARY KEY,
    layer TEXT NOT NULL CHECK (layer IN ('house', 'series', 'book')),
    series TEXT CHECK ((layer = 'series') = (series IS NOT NULL)),
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    -- 主题、适用范围、触发条件。空的是没有写明，不是不限。
    topic TEXT,
    scope TEXT,
    applies_when TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    rev BLOB
) STRICT;
CREATE INDEX rules_by_layer ON rules (layer, series, kind, id);
CREATE INDEX rules_by_topic ON rules (topic, id) WHERE topic IS NOT NULL;

CREATE TRIGGER rules_added AFTER INSERT ON rules BEGIN
    UPDATE rules SET rev = ai7_digest(
        (SELECT rev FROM tombstones WHERE record = NEW.id), NEW.layer, NEW.series, NEW.kind,
        NEW.text, NEW.detail, NEW.topic, NEW.scope, NEW.applies_when, NEW.enabled, NEW.source
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'rule', rev, (SELECT rev FROM tombstones WHERE record = NEW.id),
        json_object('layer', NEW.layer, 'series', NEW.series, 'kind', NEW.kind, 'text', NEW.text,
            'detail', NEW.detail, 'topic', NEW.topic, 'scope', NEW.scope,
            'applies_when', NEW.applies_when, 'enabled', NEW.enabled, 'source', NEW.source)
    FROM rules WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
    DELETE FROM tombstones WHERE record = NEW.id;
END;

CREATE TRIGGER rules_changed AFTER UPDATE OF
    layer, series, kind, text, detail, topic, scope, applies_when, enabled, source
ON rules
WHEN (OLD.layer, OLD.series, OLD.kind, OLD.text, OLD.detail, OLD.topic, OLD.scope,
    OLD.applies_when, OLD.enabled, OLD.source)
    IS NOT (NEW.layer, NEW.series, NEW.kind, NEW.text, NEW.detail, NEW.topic, NEW.scope,
    NEW.applies_when, NEW.enabled, NEW.source) BEGIN
    UPDATE rules SET rev = ai7_digest(
        OLD.rev, NEW.layer, NEW.series, NEW.kind, NEW.text, NEW.detail, NEW.topic, NEW.scope,
        NEW.applies_when, NEW.enabled, NEW.source
    ) WHERE id = NEW.id;
    INSERT INTO record_history (record, kind, rev, prev, content)
    SELECT NEW.id, 'rule', rev, OLD.rev,
        json_object('layer', NEW.layer, 'series', NEW.series, 'kind', NEW.kind, 'text', NEW.text,
            'detail', NEW.detail, 'topic', NEW.topic, 'scope', NEW.scope,
            'applies_when', NEW.applies_when, 'enabled', NEW.enabled, 'source', NEW.source)
    FROM rules WHERE id = NEW.id
    ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER rules_removed AFTER DELETE ON rules BEGIN
    INSERT INTO record_history (record, kind, rev, prev, gone)
    VALUES (OLD.id, 'rule', ai7_digest(OLD.rev, 'gone'), OLD.rev, 1)
    ON CONFLICT DO NOTHING;
    INSERT INTO tombstones (record, kind, rev)
    VALUES (OLD.id, 'rule', ai7_digest(OLD.rev, 'gone'))
    ON CONFLICT DO UPDATE SET rev = excluded.rev, at = excluded.at;
END;
