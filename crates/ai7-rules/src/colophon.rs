//! 篇末的落款，和里面写明的年份。

use std::ops::Range;

use ai7_text::Lexicon;

use crate::{
    context::{Form, OPENERS, Paragraph, closer_of},
    tuning::{
        CHRONOLOGY_ROWS, COLOPHON_CHARS, LIFE_ROWS, LIFE_YEARS, NAME_CHARS, SIGNATURE_CHARS,
        TITLE_CHARS,
    },
};

/// 一篇里的一行日期。
pub(crate) struct Dated {
    /// 第几段。
    pub nth: usize,
    pub line: Line,
    /// 在篇末，后面没有成句的正文。
    pub closing: bool,
    pub stands: Stands,
    /// 在序跋、说明、附录里。由 `assess` 填。
    pub beside: bool,
}

impl Dated {
    pub fn is_colophon(&self) -> bool {
        matches!(self.stands, Stands::Colophon | Stands::Edited)
    }
}

/// 这一行日期说的是不是写作时间。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stands {
    /// 是这一篇的落款。
    Colophon,
    /// 是编者、校者、出版社的落款，或者写着出版、重印：正文不是这时候写的。
    Edited,
    /// 看不准。
    Unclear,
    /// 不是，是年表里的一行。
    Life,
}

/// 读出来的一行日期。
#[derive(Default)]
pub(crate) struct Line {
    pub years: Vec<u16>,
    /// 括起来的、单单一个日期收着句号的，或者写着“写于、记于、改定”：不在篇末，也可能是哪一篇的落款。
    pub signed: bool,
    /// 有年份没读出来，如“1926—27年”“一九三四年十月至次年三月”。
    pub partial: bool,
    /// 日期旁边的话比一个名字长，又没有写着“写于、记于”：“沈从文于北平”。也可能是一个题目：
    /// “民国二十六年的汉口码头”。
    pub loose: bool,
    /// 编者、校者、出版社写的，或者出版、重印时写的。
    pub edited: bool,
    words: Words,
}

/// 日期以外还有什么话。
#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Words {
    /// 没有，或者整行都是落款的话，如“写于上海”“作者识”。
    #[default]
    Colophon,
    /// 像落款，又说了别的事，如“于上海逝世”“写完《狂人日记》”；或者前面隔开写着两三个字，
    /// 是“鲁迅”还是“逝世”认不出来；或者人名、地名都有，见 [`Line::loose`]。
    Unclear,
    /// 别的话，如“1936年 逝世”，说的不一定是写作；“1881—1936”这样隔着大半辈子的也是。
    Other,
}

/// 这一篇里的每一行日期。
pub(crate) fn dates(held: &[&Paragraph]) -> Vec<Dated> {
    let begins = begins(held);
    let last = last(held, begins);
    let mut found: Vec<Dated> = Vec::new();
    for (nth, one) in held.iter().enumerate() {
        let line = read(&one.text);
        if one.form == Form::Prose && !line.years.is_empty() {
            found.push(Dated {
                nth,
                line,
                closing: nth >= begins,
                stands: Stands::Unclear,
                beside: false,
            });
        }
    }
    let told = |one: &&Dated| one.line.words != Words::Colophon && !one.line.edited;
    let life = found.iter().filter(told).count() >= LIFE_ROWS;
    let bare = |one: &&Dated| last.contains(&one.nth) && !one.line.signed;
    let rows = found.iter().filter(bare).count() >= CHRONOLOGY_ROWS;
    let doubtful = !last.is_empty() && doubtful(&held[begins..last.start], &held[last.end..]);
    // “编者”两个字常常自己占一行。
    let mut signatures = held[begins..].iter().map(|one| one.text.as_str());
    let editor = signatures.any(|one| read(one).years.is_empty() && edited(one));
    // 一句成句的话也没有的是扉页、目录，不管写了几行：上面的不是写作时间。
    let sentence = |text: &str| prose(text) && read(text).years.is_empty();
    let page = !held.iter().any(|one| sentence(&one.text));
    for one in &mut found {
        let last = last.contains(&one.nth);
        one.stands = match one.line.words {
            _ if one.line.edited || editor && last => Stands::Edited,
            Words::Other if life => Stands::Life,
            Words::Colophon if doubtful && !one.line.signed => Stands::Unclear,
            // 生卒年表里的“1926年 于厦门”说的是人在哪里。
            Words::Colophon if last && !rows && !life && !page => Stands::Colophon,
            _ => Stands::Unclear,
        };
    }
    found
}

/// 这几段一共多少字。
pub(crate) fn chars(held: &[&Paragraph]) -> usize {
    held.iter().map(|one| one.text.chars().count()).sum()
}

/// 成句的，话没有说完的，或者太长的，不是题目，哪怕没有标点。
pub(crate) fn prose(text: &str) -> bool {
    let text = text.trim();
    text.contains(['。', '！', '？', '…', '；', '!', '?', ';'])
        || text.ends_with(['.', '：', ':', '，', ','])
        || text.chars().count() > TITLE_CHARS
}

/// 编者、校者（校点者、编选者）、编辑部、出版社写的，或者出版、重印时写的。
fn edited(text: &str) -> bool {
    let imprint = ["版", "印刷", "印行", "ISBN"];
    imprint.iter().any(|word| tight(text).contains(word)) || by_editor(text)
}

fn by_editor(text: &str) -> bool {
    let text = tight(text);
    text.contains("编辑部") || by_others(&text)
}

fn by_others(text: &str) -> bool {
    let who = |(at, _)| {
        let mut before = text[..at].chars().rev().take(2);
        before.any(|one| "编校".contains(one))
    };
    text.contains("重印") || text.contains("再版") || text.match_indices('者').any(who)
}

/// 这个题目写明是序跋、说明、附录，或者编者写的，不是正文。只认单独的词：“秩序”“引力”不是。
pub(crate) fn beside(title: &str) -> bool {
    const BESIDE: &str = "序 叙 自序 自叙 代序 总序 序言 序文 引 引言 前言 导言 例言 凡例 导读 说明 \
                          缘起 跋 后记 编后记 题记 附记 附录 小传 作者简介 年表 年谱";
    let title = tight(title);
    let words = Lexicon::new([""; 0]).words(&title).into_iter();
    let mut words = words.filter_map(|one| one.slice(&title).ok());
    // “弁言”词典里没有。
    by_others(&title)
        || title.contains("弁言")
        || words.any(|one| BESIDE.split(' ').any(|name| name == one))
}

/// 去掉空白，繁体换成好认的：“後　記”。
fn tight(text: &str) -> String {
    let text = text.chars().filter(|one| !one.is_whitespace());
    text.map(plain).collect()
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

/// 引号外面的话。书斋名里是什么字不要紧：“写于‘说剑楼’”。
fn unquoted(text: &str) -> String {
    let marks = ['"', '“', '”', '‘', '’', '「', '」', '『', '』'];
    text.split(marks).step_by(2).collect()
}

/// 只写着日期的一行，前后另起一行的短话说的可能是别的事：“逝世”“病逝于北京”。词典里就是一个词的，
/// 认不出是不是人名；“编者、作者”认得出。
fn doubtful(before: &[&Paragraph], after: &[&Paragraph]) -> bool {
    let lexicon = Lexicon::new([""; 0]);
    let there = |one: &&&Paragraph| !one.text.trim().is_empty();
    let mut beside = before
        .iter()
        .rfind(there)
        .into_iter()
        .chain(after.iter().filter(there));
    beside.any(|one| {
        let text: String = one.text.trim().chars().map(plain).collect();
        let word = text.chars().count() > 1 && lexicon.words(&text).len() == 1;
        !signs(&lexicon, &text) && (text.contains('于') || word && !text.ends_with('者'))
    })
}

/// 从第几段起是落款：最后一句正文以后的日期，和“作者”“（全书完）”这样不成句的短行。
fn begins(held: &[&Paragraph]) -> usize {
    let lines = held.iter().rev().map(|one| one.text.trim());
    // 一行一个年份排下来的是年表。
    let rows = lines
        .filter(|text| !text.is_empty())
        .take_while(|text| {
            let line: Vec<char> = text.chars().map(plain).collect();
            year_at(&line, None).is_some() && !read(text).signed
        })
        .count();
    if rows >= CHRONOLOGY_ROWS {
        return held.len();
    }
    held.iter()
        .rposition(|one| {
            let text = one.text.trim();
            let short = text.chars().count() <= SIGNATURE_CHARS
                && !text.contains(['。', '！', '？', '…', '，', '；'])
                && !is_quote(text)
                && !text.chars().any(|one| digit(one).is_some());
            !short && read(text).years.is_empty()
        })
        .map_or(0, |last| last + 1)
}

/// 篇末最后连着的几行日期。后面的短行合起来也只有署名那么长：不加标点的诗，一行一行都很短。
fn last(held: &[&Paragraph], begins: usize) -> Range<usize> {
    let mut found: Option<Range<usize>> = None;
    let mut after = 0;
    for nth in (begins..held.len()).rev() {
        let text = held[nth].text.trim();
        if text.is_empty() {
            continue;
        }
        if !read(text).years.is_empty() {
            found = Some(nth..found.map_or(nth + 1, |last| last.end));
            continue;
        }
        after += text.chars().count();
        if found.is_some() || after > SIGNATURE_CHARS {
            break;
        }
    }
    found.unwrap_or_default()
}

/// 叙述的话里带着年份的，和整行是一句引语的，不是一行日期，读不出年份。别的短行只要写着年份就读出来：
/// 说不准的由 [`Stands`] 分开，不能一个字也不留。
pub(crate) fn read(text: &str) -> Line {
    if text.chars().count() > COLOPHON_CHARS || is_quote(text) {
        return Line::default();
    }
    let line: Vec<char> = text.trim().chars().map(plain).collect();
    let mut found = Line::default();
    // 去掉日期还剩什么话；第一个年份前面有几个字，和它是不是连着说的，如“逝世于1936年”。
    let (mut said, mut before, mut joined) = (String::new(), 0, false);
    // 年份和标点隔开的一截一截，连着月日；第一个年份前面有几截。
    let (mut parts, mut lead) = (vec![String::new()], 0);
    // 上一个年份，和它后面是不是写着“到”。刚读完它，还没有读到别的数。
    let mut from: Option<Year> = None;
    let (mut until, mut fresh) = (false, false);
    let mut month = 0;
    let mut at = 0;
    while let Some(one) = line.get(at) {
        if let Some(year) = year_at(&line[at..], from.filter(|_| until)) {
            if found.years.is_empty() {
                before = said.chars().count();
                joined = at > 0 && is_said(line[at - 1]) || said.ends_with('于');
                lead = parts.len();
            }
            found.years.push(year.year);
            parts.push(String::new());
            at += year.length;
            (from, until, fresh, month) = (Some(year), false, true, 0);
            continue;
        }
        let part = parts.last_mut().expect("至少有一截");
        let length = numeral(&line[at..]);
        if length > 0 {
            let this = number(&line[at..at + length]).unwrap_or(0);
            let spaces = line[at + length..]
                .iter()
                .take_while(|one| one.is_whitespace());
            let after = at + length + spaces.count();
            let unit = line.get(after).copied();
            // 紧跟着年份又当不成月份的，和自己带着“年”字的，也是年份，只是没读出来。
            // “十一月至二月”跨到了下一年。
            found.partial |= from.is_some()
                && (unit == Some('年')
                    || (fresh && !(1..=12).contains(&this))
                    || (until && unit == Some('月') && this < month));
            fresh = false;
            if unit.is_some_and(|unit| "月日号".contains(unit)) {
                // “十月八日夜”都是日期。
                at = after + 1 + usize::from(line.get(after + 1) == Some(&'夜'));
                month = if unit == Some('月') { this } else { month };
                parts.push(String::new());
            } else {
                part.extend(&line[at..at + length]);
                at += length;
            }
            continue;
        }
        // “次年、翌年”，和“到”后面读不懂的“翌春、今”，也是没读出来的年份。
        let next_year = *one == '年' && at > 0 && is_said(line[at - 1]);
        let unread = until && is_said(*one) && !WRITING.contains(*one);
        found.partial |= from.is_some() && (next_year || unread);
        if next_year {
            part.clear();
        } else if is_mark(*one) || "。（）()〔〕".contains(*one) {
            parts.push(String::new());
            until = false;
        } else if !one.is_whitespace() {
            part.push(*one);
        }
        until |= UNTIL.contains(*one);
        if is_said(*one) {
            said.push(*one);
            (until, fresh) = (false, false);
        }
        at += 1;
    }
    if found.years.is_empty() {
        return Line::default();
    }
    const SIGNING: [&str; 16] = [
        "写于", "写在", "作于", "记于", "识于", "序于", "书于", "稿于", "改于", "写完", "写毕",
        "初稿", "完稿", "脱稿", "定稿", "改定",
    ];
    let signing = SIGNING.iter().any(|word| said.contains(word))
        || said.starts_with('于')
        || said.ends_with(['记', '识', '序', '志', '稿']);
    let told = unquoted(text).contains(['他', '她', '它', '你', '们', '是', '了', '说']);
    let words = said.chars().count();
    found.edited = edited(text);
    found.loose = !signing && !by_editor(text) && words > NAME_CHARS;
    let lexicon = Lexicon::new([""; 0]);
    // 成句的是叙事的话：“一九三七年冬，日军攻占南京。”落款也收句号，可是日期以外只有人名、地名、
    // 出版社、编辑部的名字。
    let sentence = text.contains(['。', '！', '？', '…', '；', '!', '?', ';']);
    let named = |part: &String| {
        part.contains('于')
            || part.ends_with(['社', '部', '局', '馆', '店'])
            || self::words(&lexicon, &unquoted(part)).len() <= 2
    };
    if told || found.loose && sentence && !parts.iter().all(named) {
        return Line::default();
    }
    let years = found.years.iter();
    let ages = years.clone().max().unwrap_or(&0) - years.min().unwrap_or(&0) >= LIFE_YEARS;
    let mut parts = parts.iter().enumerate();
    // 前面可以另写一个名字。提到一篇东西的，说的是那一篇。
    let signs = !text.contains('《')
        && parts.all(|(nth, part)| {
            nth < lead && part.chars().count() <= NAME_CHARS || signs(&lexicon, part)
        });
    found.words = if signing && signs || (words == 0 && !ages) {
        Words::Colophon
    } else if signing || found.loose || before == words && !joined && found.years.len() == 1 {
        Words::Unclear
    } else {
        Words::Other
    };
    let bracketed = line.first().is_some_and(|one| "（(〔".contains(*one));
    found.signed =
        signing || bracketed || (words == 0 && line.last().is_some_and(|one| "。.".contains(*one)));
    found
}

/// “写”和意思一样的几个字。
const WRITING: &str = "写作书改记识序志稿于";

/// 整截都是落款的话：谁，写、记或改定，在哪里。只写“于上海”也算；“于上海逝世”多说了一件事，不算。
/// 带着引号的，是书斋名还是文章名看不出，也不算。
fn signs(lexicon: &Lexicon, part: &str) -> bool {
    if part.contains('"') || part.contains(OPENERS) {
        return false;
    }
    let place = part.split_once('于').or_else(|| part.split_once('在'));
    let who = words(lexicon, place.map_or(part, |(who, _)| who));
    let place = place.map(|(_, place)| words(lexicon, place));
    // 一两个词的人名、地名。“改稿”里的“改”不是。
    let name = |words: &[&str]| {
        words.iter().map(|one| one.chars().count()).sum::<usize>() <= NAME_CHARS
            && !words
                .iter()
                .any(|one| ["写", "作", "书", "改"].contains(one))
    };
    match (wrote(&who), place) {
        // “写于某地”，“作者识”。
        (Some(_), Some(_)) => true,
        (Some(who), None) => name(who),
        // “于某地”，“鲁迅于某地记”。
        (None, Some(place)) => {
            who.is_empty() && place.len() <= 1
                || name(&who) && wrote(&place).is_some_and(|place| place.len() <= NAME_CHARS)
        }
        (None, None) => who.is_empty(),
    }
}

/// 按词典切开。开头的“晚”“秋夜”还是日期，不要。
fn words<'a>(lexicon: &Lexicon, text: &'a str) -> Vec<&'a str> {
    let date = |one: char| DATE.contains(one) || digit(one).is_some();
    let words = lexicon.words(text).into_iter();
    let words = words.filter_map(|one| one.slice(text).ok());
    words.skip_while(|one| one.chars().all(date)).collect()
}

/// 末了写着“写、记、改定”的，前面还有什么。词典里连成一个词的不算，如“杂志”“相识”“教书”。
fn wrote<'a, 'b>(words: &'a [&'b str]) -> Option<&'a [&'b str]> {
    const WROTE: [&str; 22] = [
        "写", "作", "书", "改", "记", "识", "序", "志", "稿", "写作", "创作", "改写", "修改",
        "修订", "初稿", "完稿", "脱稿", "定稿", "改定", "附记", "补记", "题记",
    ];
    match words {
        [who @ .., "写", "完" | "毕"] => Some(who),
        [who @ .., last] if WROTE.contains(last) => Some(who),
        _ => None,
    }
}

/// 两个年份之间的“到”。
const UNTIL: &str = "-—－–~～〜至到";

/// 说日期的字。
const DATE: &str = "十廿卅年月日号元初末春夏秋冬夜晨早晚旦除夕节之上中下旬底间";

/// 日期以外的话。
fn is_said(one: char) -> bool {
    let mark = "。，、.,．/·（）()〔〕".contains(one) || UNTIL.contains(one);
    !(one.is_whitespace() || digit(one).is_some() || DATE.contains(one) || mark)
}

#[derive(Clone, Copy)]
struct Year {
    year: u16,
    /// 占几个字。
    length: usize,
    /// 民国的年份。
    republic: bool,
}

/// 从这里起是不是一个年份。公元的四位数后面要有“年”，或者像“1932.10”“1926—1936”接着别的数。
/// `from` 是说到“到”字前面的那个年份：后一个可以不写“年”，也可以不再写“民国”。
fn year_at(line: &[char], from: Option<Year>) -> Option<Year> {
    let space = |at: usize| {
        let spaces = line[at..].iter().take_while(|one| one.is_whitespace());
        at + spaces.count()
    };
    let named = line.starts_with(&['民', '国']);
    let republic = named || from.is_some_and(|one| one.republic);
    let start = if named { space(2) } else { 0 };
    let length = numeral(&line[start..]);
    let digits = &line[start..start + length];
    let four = <&[char; 4]>::try_from(digits).ok().filter(|_| !named);
    let four = four.and_then(|four| {
        let mut four = four.iter().map(|one| digit(*one));
        four.try_fold(0, |year, one| Some(year * 10 + one?))
    });
    let (year, republic) = match four {
        Some(year) => (year, false),
        None if republic && length > 0 => (1911 + number(digits)?, true),
        None => return None,
    };
    let sound = if republic { 1912..=2100 } else { 1600..=2100 };
    if !sound.contains(&year) {
        return None;
    }
    let end = start + length;
    let next = space(end);
    let length = if line.get(next) == Some(&'年') {
        (line.get(next + 1) != Some(&'代')).then_some(next + 1)?
    } else {
        // 接着的是另一个数，或者它就是“到”后面的那一个。
        let mark = |one: &char| one.is_whitespace() || is_mark(*one);
        let marks = line[end..].iter().take_while(|one| mark(one)).count();
        let number = numeral(&line[end + marks..]) > 0;
        let joined = line[end..end + marks].iter().any(|one| is_mark(*one)) && number;
        (joined || (from.is_some() && !republic)).then_some(end)?
    };
    Some(Year {
        year: year as u16,
        length,
        republic,
    })
}

/// 夹在年、月、日之间的。
fn is_mark(one: char) -> bool {
    ".．/·，,、".contains(one) || UNTIL.contains(one)
}

/// 从这里起的一个数占几个字。
fn numeral(line: &[char]) -> usize {
    let first = |one: char| digit(one).is_some() || "十廿卅元".contains(one);
    if !line.first().is_some_and(|one| first(*one)) {
        return 0;
    }
    let digits = line.iter().take_while(|one| first(**one) || **one == '百');
    digits.count()
}

/// “二十六”“廿六”“一〇二”“元”。
pub(crate) fn number(text: &[char]) -> Option<u32> {
    let (mut total, mut last) = (0, 0);
    for one in text {
        match one {
            '元' => last = 1,
            '廿' => total += 20,
            '卅' => total += 30,
            '十' => (total, last) = (total + last.max(1) * 10, 0),
            '百' => (total, last) = (total + last.max(1) * 100, 0),
            _ => last = (last * 10 + digit(*one)?).min(1000),
        }
    }
    Some(total + last)
}

pub(crate) fn digit(one: char) -> Option<u32> {
    let found = "〇一二三四五六七八九".chars().position(|same| same == one);
    match one {
        '零' | '○' => Some(0),
        _ => one.to_digit(10).or(found.map(|at| at as u32)),
    }
}

/// 落款和序跋的题目里常见的几个繁体字，和全角数字，换成好认的。
fn plain(one: char) -> char {
    match one {
        '國' => '国',
        '寫' => '写',
        '記' => '记',
        '識' => '识',
        '於' => '于',
        '書' => '书',
        '編' => '编',
        '輯' => '辑',
        '說' => '说',
        '後' => '后',
        '敘' => '叙',
        '導' => '导',
        '讀' => '读',
        '錄' => '录',
        '傳' => '传',
        '譜' => '谱',
        '０'..='９' => char::from(b'0' + (one as u32 - '０' as u32) as u8),
        _ => one,
    }
}
