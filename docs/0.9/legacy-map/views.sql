-- 旧库里书稿和文档共用同一批表。这几张临时视图说明每一份归哪个阶段：
--   core     书稿
--   reports  审稿意见（production_documents.type_id 以 readers-report- 开头）
--   rest     其余文档
-- tables.tsv 的“取哪些行”会用到它们。先在旧库的只读连接上执行本文件，临时视图不写进旧库。
CREATE TEMP VIEW legacy_manuscript AS
SELECT m.manuscript_id,
       CASE
         WHEN m.role = 'primary' THEN 'core'
         WHEN d.type_id LIKE 'readers-report-%' THEN 'reports'
         ELSE 'rest'
       END AS stage
FROM main.manuscripts m
LEFT JOIN main.production_documents d ON d.document_id = m.manuscript_id;

CREATE TEMP VIEW legacy_branch AS
SELECT b.branch_id, m.stage
FROM main.manuscript_branches b JOIN legacy_manuscript m ON m.manuscript_id = b.manuscript_id;

CREATE TEMP VIEW legacy_revision AS
SELECT r.revision_id, m.stage
FROM main.manuscript_revisions r JOIN legacy_manuscript m ON m.manuscript_id = r.manuscript_id;

CREATE TEMP VIEW legacy_block AS
SELECT b.block_id, m.stage
FROM main.manuscript_blocks b JOIN legacy_manuscript m ON m.manuscript_id = b.manuscript_id;

-- 编辑在旧版删掉的、已转成别的标记的旧标记单独一档 left：连同回复、建议和处置都留原件。
CREATE TEMP VIEW legacy_mark AS
SELECT k.mark_id,
       CASE WHEN k.status IN ('removed', 'converted') THEN 'left' ELSE m.stage END AS stage
FROM main.editorial_marks k JOIN legacy_manuscript m ON m.manuscript_id = k.manuscript_id;

CREATE TEMP VIEW legacy_item AS
SELECT i.item_id, k.stage
FROM main.proposal_change_items i JOIN legacy_mark k ON k.mark_id = i.mark_id;

CREATE TEMP VIEW legacy_decision AS
SELECT d.decision_id, i.stage
FROM main.proposal_item_decisions d JOIN legacy_item i ON i.item_id = d.item_id;
