-- 书库：标记的来源、组和“没经过复审”各成一列，数数和筛选走索引，不用逐条拆 JSON。
--
-- 都由 source 算出来，不另存一份：source 已经算进版次，旧库带来的组也写在里面，不会两处对不上。

-- 谁提的：editor、model、author。
ALTER TABLE marks ADD COLUMN origin TEXT AS (
    CASE WHEN json_valid(source) THEN json_extract(source, '$.from') END
) VIRTUAL;
ALTER TABLE marks ADD COLUMN unreviewed INTEGER AS (
    CASE WHEN json_valid(source) THEN json_extract(source, '$.unreviewed') IS 1 ELSE 0 END
) VIRTUAL;

-- 同一组的标记一起处置：要么全接受，要么全不接受。两种情形用同一个办法：
-- 几处要一起改的修改建议；Word 里一条跨几段的批注，每段各挂一条，bundle_place 是第几部分，从 1 起。
-- 旧库的组没有先后。一共几部分，数一数同组的就知道。
ALTER TABLE marks ADD COLUMN bundle TEXT AS (
    CASE WHEN json_valid(source) THEN
        coalesce(json_extract(source, '$.bundle.id'), json_extract(source, '$.legacy.group.id'))
    END
) VIRTUAL;
ALTER TABLE marks ADD COLUMN bundle_place INTEGER AS (
    CASE WHEN json_valid(source) THEN json_extract(source, '$.bundle.place') END
) VIRTUAL;

CREATE INDEX marks_by_count ON marks (manuscript, state, kind, origin, unreviewed, placed, id);
CREATE INDEX marks_unreviewed ON marks (manuscript, id) WHERE unreviewed;
CREATE INDEX marks_by_bundle ON marks (bundle, bundle_place, id) WHERE bundle IS NOT NULL;
