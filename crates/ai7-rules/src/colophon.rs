//! 写着日期的行，和它在不在篇末。
//!
//! 只认写了年份的，分成三样：1979 年起的四位年份是今天的；1950 到 1978 年的四位年份，和“九八年”这样只写后两位、
//! 看得出在 1950 年以后的，算一样；别的都算早年，或者看不出。不换算是公元哪一年，不看是谁写的，
//! 也不看说的是不是写作。

use std::ops::Range;

use crate::{
    context::{Form, OPENERS, Paragraph, closer_of},
    tuning::{EARLY_BEFORE, LINE_CHARS, LONGEST_REIGN, SIGNATURE_CHARS, TITLE_CHARS, TODAY_FROM},
};

/// 一个年份是什么时候的。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum When {
    /// 早年，或者看不出。
    Early,
    /// 1950 年以后，又不是写全了的今天的年份。
    Later,
    /// 今天的，是哪一年。
    Today(u16),
}

impl When {
    pub fn is_today(self) -> bool {
        matches!(self, Self::Today(_))
    }
}

/// 写着年份的一行。一行里有几个年份的，各算一处。
pub(crate) struct Dated<'a> {
    pub paragraph: &'a Paragraph,
    /// 段落里的哪一行，见 [`line`]。
    pub line: Range<usize>,
    pub when: When,
    /// 在篇末，后面没有正文。
    pub closing: bool,
}

/// 一篇里写着年份的行。今天的不管写在哪里都算；别的只看单独成段的，和接在段末的。
///
/// `guessed`：这一篇到这里为止，是看见下一段像题目猜的，下一段也可能只是隔开场景的一行。
/// 这时写着日期的那一句若是在讲故事，就不当作篇末。
pub(crate) fn dates<'a>(held: &[&'a Paragraph], guessed: bool) -> Vec<Dated<'a>> {
    // 最后一段正文以后是篇末。正文自己的末一句也算：落款可能没有另起一行。
    let body = held.iter().rposition(|one| !trails(&one.text));
    let mut found = Vec::new();
    for (nth, paragraph) in held.iter().enumerate() {
        let text = &paragraph.text;
        let own = own(text);
        for (at, when) in years(text) {
            let own = own.clone().filter(|own| own.contains(&at));
            let told = guessed && tells(&text[sentence(text, at)]);
            // 标题里的年份是题目，不是落款。
            let closing = own.is_some()
                && nth >= body.unwrap_or(0)
                && paragraph.form != Form::Heading
                && !told;
            let today = when.is_today().then(|| line(text, at));
            found.extend(own.or(today).map(|line| Dated {
                paragraph,
                line,
                when,
                closing,
            }));
        }
    }
    found
}

/// 篇末可以有的一段：写着日期的，“作者”“（全书完）”这样的短行，写得长一点的“写于某地”“原载《某刊》”，
/// 整段括起来的附注，一条横线。
fn trails(text: &str) -> bool {
    let chars = text.trim().chars().count();
    let line = text.contains(['于', '於', '》']) && !prose(text.trim().trim_end_matches('。'));
    let short = chars <= SIGNATURE_CHARS || line || is_bracketed(text) || is_wordless(text);
    chars <= LINE_CHARS && is_dated(text) || !is_quote(text) && short
}

/// 没有一个字的一行：空行，“* * *”，一条横线。
pub(crate) fn is_wordless(text: &str) -> bool {
    !text.contains(char::is_alphanumeric)
}

/// 整段括在一对括号里。
fn is_bracketed(text: &str) -> bool {
    let text = text.trim().trim_end_matches('。');
    let mut depth = 0;
    let held = text.chars().take_while(|one| {
        depth += i32::from("（(〔[［【".contains(*one));
        depth -= i32::from("）)〕]］】".contains(*one));
        depth > 0
    });
    let held = held.count();
    held > 0 && held + 1 == text.chars().count()
}

/// 这一句是在讲故事：有“他”；或者有“了、来、到”，又没有说到写作；或者只有“的”，也没有写“于某地”；
/// 或者年份前面写着“建于”“死于”，不是“写于”。光有名字、地点的看不出，不算。
fn tells(sentence: &str) -> bool {
    let has = |these: &str| sentence.contains(|one| these.contains(one));
    let moves = has("了着过過是来來去到没沒不就还還被把");
    let points = has("的得我这這那") && !has("于於");
    let before = years(sentence).first().map(|(at, _)| &sentence[..*at]);
    let verb = before.and_then(|one| one.trim_end().strip_suffix(['于', '於']));
    let happens = |verb: &str| verb.ends_with(char::is_alphanumeric) && !verb.ends_with(is_writing);
    has("他她它你们們")
        || (moves || points) && !has("写寫記记改稿译譯")
        || verb.is_some_and(happens)
}

/// 这一段自己写着日期。
pub(crate) fn is_dated(text: &str) -> bool {
    own(text).is_some_and(|own| years(text).iter().any(|(at, _)| own.contains(at)))
}

/// 一段里可能是落款的一行：最末一行，不太长，也不是引来的话。
fn own(text: &str) -> Option<Range<usize>> {
    let own = line(text, text.rfind(char::is_alphanumeric)?);
    let said = &text[own.clone()];
    (said.chars().count() <= LINE_CHARS && !is_quote(said)).then_some(own)
}

/// 这个字在哪一行：短的整段是一行，长的一句是一行。
fn line(text: &str, at: usize) -> Range<usize> {
    match text.chars().count() <= LINE_CHARS {
        true => 0..text.len(),
        false => sentence(text, at),
    }
}

/// 这个字在哪一句。
fn sentence(text: &str, at: usize) -> Range<usize> {
    let mark = |one| "。！？…；!?;\n".contains(one);
    let close = |one: char| one.is_whitespace() || "”’」』）)".contains(one);
    let before = text[..at].rfind(mark).map_or(text, |at| &text[at..]);
    let start = before.trim_start_matches(|one| mark(one) || close(one));
    let after = text[at..].find(mark).map_or("", |next| &text[at + next..]);
    let end = after.trim_start_matches(|one| mark(one) || close(one));
    text.len() - start.len()..text.len() - end.len()
}

/// 整行是一句引来的话，或者对白。地名、书斋名自己带着引号的不是。
fn is_quote(text: &str) -> bool {
    let mut rest = text.trim().trim_end_matches(['。', '，']).chars();
    let open = rest
        .next()
        .filter(|one| *one == '"' || OPENERS.contains(one));
    let rest = rest.as_str();
    open.map(closer_of).is_some_and(|close| {
        let end = rest.find(close);
        end.is_none_or(|at| at + close.len_utf8() == rest.len())
    })
}

/// 成句的，话没有说完的，或者太长的，不是题目，哪怕没有标点。
pub(crate) fn prose(text: &str) -> bool {
    let text = text.trim();
    text.contains(['。', '！', '？', '…', '；', '!', '?', ';'])
        || text.ends_with(['.', '：', ':', '，', ','])
        || text.chars().count() > TITLE_CHARS
}

/// 每一个年份，和它从第几个字节起。
fn years(text: &str) -> Vec<(usize, When)> {
    let (text, places) = squeezed(text);
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(one) = text[at..].chars().next() {
        let (before, here) = text.split_at(at);
        let era = ERAS.split(' ').find_map(|era| here.strip_prefix(era));
        let number = here.trim_start_matches(is_number);
        let pair = here.strip_prefix(is_stem);
        let pair = pair.and_then(|one| one.strip_prefix(is_branch));
        let (after, when) = if let Some(after) = era {
            (after, reign(after).then_some(When::Early))
        } else if number.len() < here.len() {
            let said = &here[..here.len() - number.len()];
            (number, numbered(before, said, number))
        } else if let Some(after) = pair {
            // “丁丑年”“壬寅冬月”。
            let sound = year(after).is_some() || goes_on(after.trim_start_matches(is_mark));
            (after, sound.then_some(When::Early))
        } else {
            (&here[one.len_utf8()..], None)
        };
        found.extend(when.map(|when| (places[at], when)));
        at = text.len() - after.len();
    }
    found
}

/// 一个字一个字隔开写的，先并起来：“民　国　二　十　年”。连同并好以后的每个字节原来在哪里。
fn squeezed(text: &str) -> (String, Vec<usize>) {
    let is_gap = |one: &(usize, char)| one.1.is_whitespace();
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let runs = chars.chunk_by(|one, next| is_gap(one) == is_gap(next));
    let runs: Vec<_> = runs.collect();
    let single = |nth: usize| runs.get(nth).is_some_and(|run| run.len() == 1);
    // 前后都是单个的字，才并；一串单字的头尾连着别的话的，也并，两个数除外：“1932 6 10”。
    let spaced = |nth: usize| {
        let (Some(before), Some(after)) = (nth.checked_sub(1), runs.get(nth + 1)) else {
            return false;
        };
        let (last, first) = (runs[before][runs[before].len() - 1].1, after[0].1);
        let chain = before.checked_sub(2).is_some_and(single) && single(before)
            || single(nth + 1) && single(nth + 3);
        single(before) && single(nth + 1) || chain && !(is_number(last) && is_number(first))
    };
    let (mut joined, mut places) = (String::new(), Vec::new());
    for (nth, run) in runs.iter().enumerate() {
        if is_gap(&run[0]) && spaced(nth) {
            continue;
        }
        for (at, one) in *run {
            joined.push(*one);
            places.resize(joined.len(), *at);
        }
    }
    (joined, places)
}

/// 年号后面是不是写着第几年，中间只有数、干支和标点：“民国三十七八年”“民国十六又十七年”“光绪丙午年”。
/// 数后面没写“年”的，断开的、接着季节的算，几十几的也算；“民国四公子”不算。
fn reign(after: &str) -> bool {
    // 大写的数和“念”只在这里认：别处多半是别的字，“大陆1998年”“纪念1998年”。
    let tens = |one| unit(one).is_some() || "念拾佰".contains(one);
    let counts = |one| {
        let single = digit(one).is_some() || "元初末壹贰貳叁參肆伍陆陸柒捌玖".contains(one);
        single || tens(one) || is_stem(one) || is_branch(one)
    };
    let between = |one| is_mark(one) || "又有和与纪紀前".contains(one);
    let rest = after.trim_start_matches(|one| counts(one) || between(one));
    let said = &after[..after.len() - rest.len()];
    let many = said.chars().filter(|one| counts(*one)).count() > 1;
    let ends = rest.starts_with(['年', '载', '載']) || !rest.starts_with(char::is_alphanumeric);
    said.contains(counts) && (ends || goes_on(rest) || many && said.contains(tens))
}

/// 一个数是不是年份。
fn numbered(before: &str, number: &str, after: &str) -> Option<When> {
    let arabic = number.starts_with(|one: char| matches!(one, '0'..='9' | '０'..='９'));
    let digits: Vec<u32> = number.chars().map_while(digit).collect();
    let length = number.chars().count();
    let nth = before.ends_with('第');
    match digits[..] {
        // 汉字连着写五六位的，是两个挨着的年份：“一九三七八年”。
        [a, b, c, d, ref more @ ..] if more.is_empty() || !arabic && more.len() <= 2 => {
            // 没写“年”的，汉字连写的四位数就是年份，阿拉伯数字要看两边。“第1932次”“一八〇六号房”
            // “房号一八〇六”是编号。
            let code = nth || before.ends_with(['号', '號']) || after.starts_with(['号', '號']);
            let alone = !code && more.is_empty() && (!arabic || stands(before, after));
            let sound = year(after).is_some() || alone;
            full_year(a * 1000 + b * 100 + c * 10 + d).filter(|_| sound)
        }
        // “第三年春天”“那一年冬天”。
        _ if nth || number == "一" => None,
        // 写到个位的“一千九百三十二年”。
        _ if length > 5 => year(after).and_then(|_| full_year(value(number))),
        _ => {
            // 没写朝代的，后面接着几月、“写于”的是年份。只接着季节、节日的，前面也要断开，不然说的是
            // 过了多久：“整整二十年春节”。连写的两位数不会是过了多久，不用看前面。
            // 隔了逗号的是另一句话：“隔了三年，十月的一个下午”。
            let rest = year(after)?.trim_start();
            let wrote = rest.trim_start_matches(is_mark);
            let two = digits.len() == 2 && length == 2;
            // “九八年”“零三年”：哪个朝代都没有这样写的，是 1950 年以后的。
            let late = two && matches!(digits[0], 0 | 5..);
            let open = late || two && !arabic || before.is_empty() || before.ends_with(is_open);
            let sound = is_month(rest)
                || wrote.starts_with(is_writing) && goes_on(wrote)
                || open && goes_on(rest);
            match late {
                _ if !sound => None,
                true => Some(When::Later),
                false => (value(number) <= LONGEST_REIGN).then_some(When::Early),
            }
        }
    }
}

/// 写全了的年份。太早太晚的，多半是别的数。
fn full_year(year: u32) -> Option<When> {
    match year {
        1600..EARLY_BEFORE => Some(When::Early),
        EARLY_BEFORE..TODAY_FROM => Some(When::Later),
        TODAY_FROM..=2100 => Some(When::Today(year as u16)),
        _ => None,
    }
}

/// 没写“年”的四位阿拉伯数字，看两边像不像年份。“共 1932 字”“只要1800块”不像。
fn stands(before: &str, after: &str) -> bool {
    let (left, right) = (before.trim_end(), after.trim_start());
    // “2022国庆”“据2005版”“1932初稿”“《读书》2005第3期”“写于1932北平”。
    let printed = after.trim_start_matches(|one| "初再新原定".contains(one));
    let place = left.strip_suffix(['于', '於']);
    let said = goes_on(after.trim_start_matches(is_mark))
        || printed.starts_with(['版', '稿', '第'])
        || place.is_some_and(|one| one.ends_with(is_writing));
    // 两边都断开的：“（人民文学出版社，2005）”“写于1932，北平”。
    let apart = (left.is_empty() || place.is_some() || left.ends_with(is_stop))
        && (right.is_empty() || right.starts_with(is_stop));
    // 括号里的末了，一行短话的头上、末了：“（商务印书馆1932）”“北平 1932”“1932　北平西山”。
    let short = before.chars().count() + after.chars().count() < SIGNATURE_CHARS;
    let ends = !after.starts_with(char::is_alphanumeric);
    let last = right.trim_end_matches('。').is_empty();
    let edge = right.starts_with(['）', ')', '〕']) || short && ends && (left.is_empty() || last);
    // 接着别的数的：“1932.10”“1926—1936”。
    let joined = right.starts_with(JOINS)
        && right.trim_start_matches(is_mark).starts_with(is_number)
        || left.ends_with(JOINS) && left.trim_end_matches(is_mark).ends_with(is_number);
    said || apart || edge || joined
}

/// “年”字后面的话。
fn year(after: &str) -> Option<&str> {
    after.trim_start().strip_prefix('年')
}

/// 年份后面接着月份、季节、节日，或者“写于某地”。
fn goes_on(after: &str) -> bool {
    // “初春”“深秋”“冬月”；“五十年春秋”“十年青春”说的是过了多久。
    let is_season = |one: char| "春夏秋冬".contains(one);
    let season = after.strip_prefix(|one| "初早新仲孟季暮晚深隆残殘立".contains(one));
    let season = season.unwrap_or(after).strip_prefix(is_season);
    let place = after.trim_start_matches(is_writing);
    is_month(after)
        || season.is_some_and(|rest| !rest.starts_with(is_season))
        || TIMES.split(' ').any(|one| after.starts_with(one))
        || place.starts_with(['于', '於']) && !place.starts_with("于是")
}

/// “十月”“10 月”。
fn is_month(after: &str) -> bool {
    let rest = after.trim_start_matches(is_number);
    rest.len() < after.len() && rest.trim_start().starts_with('月')
}

/// 季节以外，历书上有名字的日子：月份的别名，节日，节气，年头年尾。
const TIMES: &str = "元月 正月 腊月 臘月 闰月 閏月 \
                     元旦 新年 元宵 上元 花朝 寒食 清明 端午 端阳 端陽 七夕 中元 中秋 重阳 重陽 重九 \
                     双十 雙十 国庆 國慶 圣诞 聖誕 腊八 臘八 除夕 除夜 \
                     惊蛰 驚蟄 谷雨 穀雨 小满 小滿 芒种 芒種 小暑 大暑 处暑 處暑 白露 寒露 霜降 \
                     小雪 大雪 小寒 大寒 \
                     岁首 歲首 岁末 歲末 岁暮 歲暮 岁杪 歲杪 岁除 歲除 年初 年末 年底 年终 年終";

/// 明末以来的年号，和日本近代的，早不过 [`full_year`] 认的年份。“民廿一年”“民卅一年”是民国的省写。
const ERAS: &str = "民国 民國 民廿 民卅 洪宪 洪憲 \
                    万历 萬曆 泰昌 天启 天啟 崇祯 崇禎 弘光 隆武 永历 永曆 \
                    顺治 順治 康熙 雍正 乾隆 嘉庆 嘉慶 道光 咸丰 咸豐 同治 光绪 光緒 宣统 宣統 \
                    明治 大正 昭和";

/// “写于”“作于”“改定于”“刊于”，说写作和印书的，“于”前面的那个字。
fn is_writing(one: char) -> bool {
    "写寫作记記识識题題撰草稿改定订訂校译譯抄录錄编編成印刊载載".contains(one)
}

/// 把话断开的标点。书名号、括号都算，引号不算：“1800，不能再少了。”是对白。
fn is_stop(one: char) -> bool {
    "，。、；：！？…—（）《》〈〉【】〔〕［］,.;:!?()[]".contains(one)
}

/// 两个数之间的。
const JOINS: [char; 12] = [
    '.', '．', '·', '/', '-', '—', '－', '–', '~', '～', '至', '到',
];

/// 前面到这里断开了，后面是另起的话。
fn is_open(one: char) -> bool {
    is_mark(one) || is_stop(one) || "于於".contains(one)
}

/// 夹在年、月、日之间的。
fn is_mark(one: char) -> bool {
    one.is_whitespace() || JOINS.contains(&one) || "，,、间間".contains(one)
}

/// 天干。
fn is_stem(one: char) -> bool {
    "甲乙丙丁戊己庚辛壬癸".contains(one)
}

/// 地支。
fn is_branch(one: char) -> bool {
    "子丑寅卯辰巳午未申酉戌亥".contains(one)
}

fn is_number(one: char) -> bool {
    digit(one).is_some() || unit(one).is_some()
}

/// “十、百、千”，和自己就是几十的“廿、卅”。
fn unit(one: char) -> Option<u32> {
    match one {
        '十' => Some(10),
        '廿' => Some(20),
        '卅' => Some(30),
        '百' => Some(100),
        '千' => Some(1000),
        _ => None,
    }
}

/// 数是多少。“三十七八”取后一个。
fn value(number: &str) -> u32 {
    let (mut whole, mut last) = (0u32, 0u32);
    for one in number.chars() {
        match (unit(one), digit(one)) {
            (Some(unit), _) => {
                whole = whole.saturating_add(last.max(1).saturating_mul(unit));
                last = 0;
            }
            (_, Some(one)) if whole > 0 => last = one,
            (_, one) => last = last.saturating_mul(10).saturating_add(one.unwrap_or(0)),
        }
    }
    whole.saturating_add(last)
}

pub(crate) fn digit(one: char) -> Option<u32> {
    let found = "〇一二三四五六七八九".chars().position(|same| same == one);
    match one {
        // 稿子里常拿字母 O 当“〇”。
        '零' | '○' | 'O' | 'Ｏ' => Some(0),
        '０'..='９' => Some(one as u32 - '０' as u32),
        _ => one.to_digit(10).or(found.map(|at| at as u32)),
    }
}
