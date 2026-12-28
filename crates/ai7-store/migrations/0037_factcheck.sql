-- 书库：断言查出来的结论、证据、编辑的处置，和拟过的每条检索词。断言在 claims 里，按 key 对。
-- 断言、检索词和摘录里都有书稿文字。

-- 一条断言的结论。复查是另写一行，用 at 最晚的，同一刻看 seq。
CREATE TABLE claim_verdicts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    key TEXT NOT NULL,
    -- 协议的 ClaimVerdict。
    verdict TEXT NOT NULL,
    -- 没有定下来的是为什么，协议的 UndecidedWhy（JSON）。
    why TEXT CHECK (why IS NULL OR json_type(why) = 'text'),
    -- 哪几条证据、各算几分、怎么合成的（JSON）。
    body TEXT NOT NULL,
    -- ai7_factcheck::calc::Volatility 的序列化名称：stable 不变、slow 慢慢变、fast 变得快。
    volatility TEXT NOT NULL,
    -- 核查那一天，从 1970-01-01 数第几天；结论管到什么时候，一直管用的空着。
    checked_day INTEGER NOT NULL,
    valid_until INTEGER,
    task TEXT NOT NULL REFERENCES tasks,
    -- 沿用别的卷查过的：哪本书、哪一条结论（JSON）。自己查的空着。
    reused TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (why IS NULL OR verdict = 'undecided')
) STRICT;
CREATE INDEX claim_verdicts_latest ON claim_verdicts (key, at, seq);

CREATE TRIGGER claim_verdicts_keep BEFORE UPDATE ON claim_verdicts
BEGIN SELECT RAISE(ABORT, 'claim_verdicts is append-only'); END;
CREATE TRIGGER claim_verdicts_stay BEFORE DELETE ON claim_verdicts
BEGIN SELECT RAISE(ABORT, 'claim_verdicts is append-only'); END;

-- 一条证据：网页上的，或者本机资料里的。
CREATE TABLE claim_evidence (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    verdict TEXT NOT NULL REFERENCES claim_verdicts (id),
    url TEXT,
    -- 本机资料的哪一块，material_chunks 的号，可能在这本书的库里，也可能在本社库里。
    material TEXT,
    title TEXT,
    publisher TEXT,
    -- 协议的 SourceTier 和 EvidenceStance。
    tier TEXT NOT NULL,
    stance TEXT NOT NULL,
    -- 摘录。服务商只给了链接的空着。
    excerpt TEXT,
    -- 1 是摘录和网页对不上，不算证据，留着给编辑看。
    voided INTEGER NOT NULL DEFAULT 0 CHECK (voided IN (0, 1)),
    fetched_at INTEGER NOT NULL,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (url IS NOT NULL OR material IS NOT NULL)
) STRICT;
CREATE INDEX claim_evidence_of ON claim_evidence (verdict, seq);
-- 一块资料给哪几条当过证据：资料要改、要删以前先说出来。
CREATE INDEX claim_evidence_by_material ON claim_evidence (material) WHERE material IS NOT NULL;

CREATE TRIGGER claim_evidence_keep BEFORE UPDATE ON claim_evidence
BEGIN SELECT RAISE(ABORT, 'claim_evidence is append-only'); END;
CREATE TRIGGER claim_evidence_stay BEFORE DELETE ON claim_evidence
BEGIN SELECT RAISE(ABORT, 'claim_evidence is append-only'); END;

-- 编辑怎么处置一条结论，用 at 最晚的一行，同一刻看 seq。要求重新核实也在这里。
CREATE TABLE claim_decisions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    key TEXT NOT NULL,
    verdict TEXT NOT NULL REFERENCES claim_verdicts (id),
    -- 协议的 ClaimDecision。
    decision TEXT NOT NULL,
    -- 采用以后成了哪条标记。
    mark TEXT,
    reason TEXT,
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE INDEX claim_decisions_latest ON claim_decisions (key, at, seq);

CREATE TRIGGER claim_decisions_keep BEFORE UPDATE ON claim_decisions
BEGIN SELECT RAISE(ABORT, 'claim_decisions is append-only'); END;
CREATE TRIGGER claim_decisions_stay BEFORE DELETE ON claim_decisions
BEGIN SELECT RAISE(ABORT, 'claim_decisions is append-only'); END;

-- 拟过的一条检索词。拦下的、没搜到的也记着：以后来源变了，靠它找当时没搜到的。
CREATE TABLE search_tries (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    key TEXT NOT NULL,
    task TEXT NOT NULL REFERENCES tasks,
    -- 这条断言的第几轮，从 1 数。
    round INTEGER NOT NULL CHECK (round > 0),
    query TEXT NOT NULL,
    -- 没有发出去的是为什么，协议的 QueryBlocked。
    blocked TEXT,
    -- 哪一家搜索服务，search_services 的号。空的是服务商自带的搜索。
    service TEXT,
    -- 哪一次外发，和搜到几条。拦下的没有；发了没有结果的，found 是 0；不知道有没有的空着。
    attempt TEXT REFERENCES attempts (id),
    found INTEGER CHECK (found >= 0),
    at INTEGER NOT NULL DEFAULT (unixepoch()),
    format INTEGER NOT NULL DEFAULT 1,
    CHECK (blocked IS NULL OR (service IS NULL AND attempt IS NULL AND found IS NULL))
) STRICT;
CREATE INDEX search_tries_of ON search_tries (key, at, seq);

CREATE TRIGGER search_tries_keep BEFORE UPDATE ON search_tries
BEGIN SELECT RAISE(ABORT, 'search_tries is append-only'); END;
CREATE TRIGGER search_tries_stay BEFORE DELETE ON search_tries
BEGIN SELECT RAISE(ABORT, 'search_tries is append-only'); END;
