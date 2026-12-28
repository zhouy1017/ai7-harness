//! 要靠实测校准的数值，全在这里。
//!
//! 都是初值：开工时没有实测依据，将来用离线样例校准后只改这一处。
//! 改动会改变配对结果，要连同 `tests/fixtures09/text/` 里的期望一起核对。

/// 改过的两段，相同的字占两段总字数的百分之几以上才算同一段（ADR 0012 第 2 条，不低于六成）。
/// 拆段、并段时，每一小段也要有这么多字出自对方。
pub(crate) const SIMILAR_PERCENT: usize = 60;

/// 另一种配法只比最好的差这么多（占这一对总字数的百分之几）以内，就算分不清。
pub(crate) const UNCLEAR_PERCENT: usize = 10;

/// 短于这么多字的相同文字可能是碰巧：单独挪了位置的短段、夹在两处改动之间的短片段，都不作依据。
pub(crate) const COINCIDENCE_CHARS: usize = 8;

/// 大幅删节后成列摘录的最短正文。须多处互证，不能用这种短语单独认段。
pub(crate) const EXCERPT_CHARS: usize = 4;

/// 考虑孤立短段改写时，两处有依据的段之间最多容纳几段。
pub(crate) const SHORT_GAP: usize = 4;

/// 保留段界的局部逐字复核，每行至多取这么多字。
pub(crate) const STREAM_LIMIT: usize = 256;

/// 成片模板的移动旁证索引最多收这么多种四字线索。超出时仍由原来的有界配对核实。
pub(crate) const MAX_WITNESS_CHARS: usize = 512_000;

/// 只留文字和数字以后相同的两段，不短于这么多字、又只有这一处，才直接认作同一段。
pub(crate) const LOOSE_ANCHOR_CHARS: usize = 8;

/// 在全书找挪走的段时，只看不短于这么多字的。
pub(crate) const MOVED_CHARS: usize = 12;

/// 挪走的段，相同的字占两段总字数的百分之几以上才认。
pub(crate) const MOVED_PERCENT: usize = 80;

/// 挪走的段，要比第二像的高出这么多个百分点才认；差得不够的列为待重定位。
pub(crate) const MOVED_LEAD_PERCENT: usize = 10;

/// 核对有没有换位置时，前后隔这么多段以内算附近：两种配法差不多就不信先后，列为待重定位。
/// 再远的，先后可信，要明显更像才换。
pub(crate) const SWAP_REACH: usize = 8;

/// 核对换位最多从头过几遍。过完还有没换到位的，列为待重定位。
pub(crate) const MAX_SWAP_ROUNDS: usize = 8;

/// 找挪走的段时，两段共有的“连着的两个字”至少要占这一段的百分之几，才值得逐字比。
/// 八成像的段一定过得了这一关。
pub(crate) const MOVED_SHARED_PERCENT: usize = 10;

/// 找挪走的段时，一段最多和这么多段逐字比。再多就是到处都像的套话，不认挪动。
pub(crate) const MAX_RIVALS: usize = 256;

/// 找挪走的段时，这一段平均每个字最多查这么多处。超过也是套话，不认挪动。
pub(crate) const MAX_LOOKUPS_PER_CHAR: usize = 1_000;

/// 旧文字附近改得对不上时，在新旧两边都只出现一次、又不短于这么多字的原文，可以直接按原文找回。
pub(crate) const UNIQUE_QUOTE_CHARS: usize = 2;

/// 模糊拆并时一段最多向相邻几段试比。只改分段且全文逐字相同的情况直接按共同段界核实。
pub(crate) const MAX_PIECES: usize = 8;

/// 同一段文字在一处待配的新旧两边重复得太多（两边段数的乘积超过它），不再逐一比较，直接列为待重定位。
pub(crate) const MAX_REPEATS: usize = 40_000;

/// 两边长度的乘积不超过它，逐字比对保证改动最少；再长就换成有上限的近似算法，结果同样固定。
pub(crate) const EXACT_DIFF_WORK: usize = 4_000_000;

/// 两边长度的乘积不超过它，相同的字数得准确；再长就用比对结果估，只会少算不会多算。
pub(crate) const EXACT_COUNT_WORK: usize = 1_000_000_000;

/// 配段时平均每个字最多比这么多次，一次是一个机器字。再多就是大片段落都长得差不多，要先收窄再比。
pub(crate) const MAX_WORK_PER_CHAR: usize = 1_000;

/// 配一次书稿另有这么多次的余量，各处先到先用。成片相似但段数不多的，靠它不用收窄。
pub(crate) const SPARE_WORK: usize = 500_000_000;

/// 收窄以后，找一段的配法平均每个字最多比这么多次。
pub(crate) const NARROW_WORK_PER_CHAR: usize = 4_000;

/// 收窄以后，一段平均每个字最多记这么多种配法。
pub(crate) const OPTIONS_PER_CHAR: usize = 8;

/// 收窄时，连着这么多段一起认在对面的哪里。
pub(crate) const COURSE_RUN: usize = 8;

/// 收窄时，除了连着的两个字，还拿连着的这么多个字当线索。
pub(crate) const COURSE_CHARS: usize = 4;

/// 收窄时，一段里的字加起来有这么多分量就够认了。只在一万段里出现一次的，分量是十三。
pub(crate) const COURSE_WEIGHT: u32 = 32;

/// 收窄时，估的位置要去掉这么多分量的线索还站得住；另一条线只差这么多分量以内，也算站得住。
/// 连着几段像是整块挪到了别处，也要比第二像的地方多出这么多分量才信。
pub(crate) const COURSE_MARGIN: usize = 64;

/// 收窄时，连着几段像是整块挪到了别处，还要比第二像的地方多出自己分量的百分之几才信。
pub(crate) const COURSE_LEAD_PERCENT: u32 = 25;

/// 收窄时，最多有几处差不多像还算线索。再多就等于没说在哪里。
pub(crate) const COURSE_RIVALS: usize = 8;

/// 收窄时，平均每个字每一遍最多查这么多处线索。
pub(crate) const COURSE_LOOKUPS_PER_CHAR: usize = 500;

/// 收窄以后，找可能像的段、核对有没有换位置，平均每个字最多查这么多处。
pub(crate) const NARROW_LOOKUPS_PER_CHAR: usize = 300;
