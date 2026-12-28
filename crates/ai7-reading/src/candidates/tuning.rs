//! 对账用的数值，全在这里。都是初值【待验】：没有实测依据，拿到真书的记录以后只改这一处。

/// 一串互相牵着的日期（或长幼关系）里最多找几个环。到了顶在 [`Report::unfinished`](super::Report::unfinished) 里说。
pub(super) const MAX_LOOPS: usize = 20;
/// 找到顶以后还要去掉几个环，剩下的“三天后”才好拿来推时间。再多就是整串都乱了，这一串的“三天后”全不用。
pub(super) const MAX_CUTS: usize = 200;
/// 一串时间里，绕另一条路也推得出相隔多久的，最多看几处岔口。平常一条只从一件事算起，没有岔口。
pub(super) const MAX_DETOURS: usize = 32;
/// 一个人的同一样东西、岁数、职务，有“三天后”牵着、得两两比的，最多拿几条来比；一样事最多认几回更正。
/// 再多的在 `unfinished` 里说。各自写着日子的，照日子比的那一遍不受这个限制。
pub(super) const MAX_TOGETHER: usize = 160;
/// 辈分是绕着几个人推出来的时候，最多绕几条事实。再远的两头原文放在一起也看不出来，记“没能检查”。
pub(super) const MAX_KIN_STEPS: usize = 12;

/// 一批核对几条、约多少字的原文。
pub(super) const BATCH_CANDIDATES: usize = 10;
pub(super) const BATCH_CHARS: usize = 12_000;
/// 核对时每处原文带上前后各几段。
pub(super) const CONTEXT_PARAGRAPHS: usize = 2;
/// 不知道一段多长时，按这么多字估。
pub(super) const GUESSED_PARAGRAPH_CHARS: usize = 200;
/// 给核对看的说明里，一串最多列几条，一条最多抄几个字。再多的写明一共几条。
pub(super) const LISTED: usize = 8;
pub(super) const QUOTED_CHARS: usize = 40;

/// 预计每十万字有几条候选，总数超过几倍就先查归一是不是坏了。
pub(super) const EXPECTED_PER_100K_CHARS: usize = 10;
pub(super) const TOO_MANY_TIMES: usize = 3;
/// 少于这么多条候选时不看占比和总数：只有一两条，一条规则占了一半说明不了什么。
pub(super) const JUDGE_FROM: usize = 10;

/// “三天后”前后各差几天；十天以上按百分之几算，取大的。只差一天的、写成一段的照写的算。
pub(super) const DAYS_SLACK: i32 = 1;
pub(super) const LONG_SPAN_PERCENT: i32 = 10;
/// 一个月、一年是多少天，公历、农历都盖得住。
pub(super) const MONTH_DAYS: (i64, i64) = (28, 31);
pub(super) const YEAR_DAYS: (i64, i64) = (354, 384);
/// “三年后”也可以是三年半。
pub(super) const HALF_YEAR_DAYS: i64 = 183;
/// 虚岁照农历的年头数，和按天数推的最多差几天。
pub(super) const LUNAR_YEAR_DRIFT: i64 = 51;
/// 凌晨、早晨、上午、中午、下午、傍晚、晚上、深夜各从几点到几点。一格接一格：写的是不同的两段，就是一先一后。
/// 深夜可以过了零点，第二天的凌晨和它分不出先后。
pub(super) const PARTS: [(i64, i64); 8] = [
    (0, 5),
    (5, 8),
    (8, 11),
    (11, 13),
    (13, 17),
    (17, 19),
    (19, 22),
    (22, 29),
];
/// 1582 年以前，书上的公历日期和往回推的公历差几天，两头各放宽这么多。
pub(super) const OLD_CALENDAR_DAYS: i64 = 10;

/// 超过这个年数不换算，以免推算溢出。
pub(super) const FURTHEST_YEAR: i64 = 9_999;
