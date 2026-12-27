//! 对账用的数值，全在这里。都是初值【待验】：没有实测依据，拿到真书的记录以后只改这一处。

use ai7_protocol::work::archive::Attribute;

/// 一串互相牵着的日期（或长幼关系）里最多找几个环。到了顶在 [`Report::unfinished`](super::Report::unfinished) 里说。
pub(super) const MAX_LOOPS: usize = 20;
/// 找到顶以后还要去掉几个环，剩下的“三天后”才好拿来推时间。再多就是整串都乱了，这一串的“三天后”全不用。
pub(super) const MAX_CUTS: usize = 200;
/// 一串时间里，绕另一条路也推得出相隔多久的，最多看几处岔口。平常一条只从一件事算起，没有岔口。
pub(super) const MAX_DETOURS: usize = 32;
/// 一个人的同一样东西、岁数、差事，有“三天后”牵着、得两两比的，最多拿几条来比。
/// 再多的在 `unfinished` 里说；各自写着日子的，照日子比的那一遍不受这个限制。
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

/// 预计每十万字有几条候选，总数超过几倍就先查归一是不是坏了。
pub(super) const EXPECTED_PER_100K_CHARS: usize = 10;
pub(super) const TOO_MANY_TIMES: usize = 3;
/// 少于这么多条候选时不看占比和总数：只有一两条，一条规则占了一半说明不了什么。
pub(super) const JUDGE_FROM: usize = 10;

/// 约数上下放宽百分之几。
pub(super) const ABOUT_PERCENT: i64 = 20;
/// “近五十”“不到五十”往下放宽百分之几，至少 [`ROUND_AGE_SLACK`] 岁。
pub(super) const NEARLY_PERCENT: i64 = 10;
/// “半百”“花甲”这些说法，上下各差几岁。
pub(super) const ROUND_AGE_SLACK: i64 = 2;
/// “二十出头”最多到二十几。
pub(super) const JUST_OVER: i64 = 4;
/// “年过五十”“五十开外”最多到五十几。
pub(super) const WELL_OVER: i64 = 9;

/// “几天”“数年”是多少。
pub(super) const A_FEW: (i64, i64) = (2, 9);
/// “多年以后”最多是几年。
pub(super) const MANY_YEARS: i64 = 99;
/// 一个月、一年是多少天。
pub(super) const MONTH_DAYS: (i64, i64) = (28, 31);
pub(super) const YEAR_DAYS: (i64, i64) = (365, 366);
/// “半年”“半个月”是多少天。
pub(super) const HALF_YEAR_DAYS: (i64, i64) = (150, 200);
pub(super) const HALF_MONTH_DAYS: (i64, i64) = (12, 18);
/// “半年多”“半个多月”：过了一半，不到一整个。
pub(super) const OVER_HALF_YEAR_DAYS: (i64, i64) = (180, 366);
pub(super) const OVER_HALF_MONTH_DAYS: (i64, i64) = (15, 31);
/// “大半年”到十一个月，“小半年”从三个月起；“大半个月”到将近一个月。
pub(super) const MOST_OF_A_YEAR_DAYS: (i64, i64) = (150, 340);
pub(super) const LESS_THAN_HALF_YEAR_DAYS: (i64, i64) = (90, 200);
pub(super) const MOST_OF_A_MONTH_DAYS: (i64, i64) = (14, 30);
pub(super) const LESS_THAN_HALF_MONTH_DAYS: (i64, i64) = (7, 16);
/// “三年后”是两年半到三年半：前后各差半个单位；满十以后按百分之几算，取大的。
pub(super) const LONG_SPAN_PERCENT: i64 = 10;

/// 一样东西的叫法最多几个字，再长就是一句话。
pub(super) const MOST_NAME_CHARS: usize = 8;

/// “1937年前后”上下各差几年。
pub(super) const ABOUT_YEARS: i64 = 2;
/// “七月七日前后”上下各差几天。
pub(super) const ABOUT_DAYS: i64 = 10;

/// 普通书里没有哪条规则对得了的几类：照收，按人物交给模型。
pub(super) const WITHOUT_RULE: [Attribute; 3] = [
    Attribute::Appearance,
    Attribute::Knowledge,
    Attribute::Other,
];

/// 春夏秋冬在那一年的几月几日到几月几日：公历和农历的说法取并集。冬天到下一年二月底。
pub(super) const SEASONS: [((i64, i64), (i64, i64)); 4] = [
    ((1, 21), (5, 31)),
    ((4, 20), (8, 31)),
    ((7, 20), (11, 30)),
    ((10, 20), (14, 28)),
];
/// “年初”“年中”“年底”“上半年”“下半年”。农历的年尾也算进去，月份超过十二的是下一年。
pub(super) const YEAR_START: ((i64, i64), (i64, i64)) = ((1, 1), (4, 30));
pub(super) const YEAR_MIDDLE: ((i64, i64), (i64, i64)) = ((5, 1), (9, 30));
pub(super) const YEAR_END: ((i64, i64), (i64, i64)) = ((11, 1), (14, 20));
pub(super) const FIRST_HALF: ((i64, i64), (i64, i64)) = ((1, 1), (7, 31));
pub(super) const SECOND_HALF: ((i64, i64), (i64, i64)) = ((7, 1), (14, 20));
/// 1582 年以前，书上的公历日期和往回推的公历差几天，两头各放宽这么多。
pub(super) const OLD_CALENDAR_DAYS: i64 = 10;
