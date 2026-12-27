//! 篇末的落款，和里面写明的年份。

use std::ops::Range;

use ai7_text::Lexicon;

use crate::{
    context::{Form, OPENERS, Paragraph, closer_of},
    tuning::{
        CHRONOLOGY_ROWS, COLOPHON_CHARS, LIFE_ROWS, LIFE_YEARS, NAME_CHARS, NOTE_PARAGRAPHS,
        SIGNATURE_CHARS, TITLE_CHARS,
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
    /// 像叙述的话里带着年份：“一九三七年冬，日军攻占南京。”落款也有这样写的：“一九三二年十月，北平西四牌楼。”
    /// 写在正文中间的不管；写在篇末的分不清，算看不准，后面还有一两段附注的也写进依据。
    pub told: bool,
    /// 只有日期。
    bare: bool,
    words: Words,
}

impl Line {
    /// 有年份，又不是叙述的话。
    fn dated(&self) -> bool {
        !self.years.is_empty() && !self.told
    }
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

/// 这一篇里的每一行日期，连同带着年份的叙述，见 [`Line::told`]。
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
    let other =
        |one: &&Dated| one.line.words != Words::Colophon && !one.line.edited && !one.line.told;
    let life = found.iter().filter(other).count() >= LIFE_ROWS;
    let bare = |one: &&Dated| last.contains(&one.nth) && !one.line.signed;
    let rows = found.iter().filter(bare).count() >= CHRONOLOGY_ROWS;
    let around = around(held, &last);
    let headed = headed(held, last.start);
    // “编者”两个字常常自己占一行。
    let mut signatures = held[begins..].iter().map(|one| one.text.as_str());
    let editor = signatures.any(|one| read(one).years.is_empty() && edited(one));
    // 一句成句的话也没有的是扉页、目录，不管写了几行：上面的不是写作时间。
    let sentence = |text: &str| prose(text) && !read(text).dated();
    let page = !held.iter().any(|one| sentence(&one.text));
    for one in &mut found {
        let last = last.contains(&one.nth);
        one.stands = match one.line.words {
            _ if one.line.edited || editor && last => Stands::Edited,
            Words::Other if life => Stands::Life,
            Words::Colophon if headed || doubtful(&around, one.line.bare) => Stands::Unclear,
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

/// 篇末那几行日期前后另起一行的短话，一截一截的。
fn around(held: &[&Paragraph], last: &Range<usize>) -> Vec<String> {
    if last.is_empty() {
        return Vec::new();
    }
    let there = |one: &&&Paragraph| !one.text.trim().is_empty();
    let before = held[..last.start].iter().rev().filter(there);
    let before = before.take_while(|one| !prose(&one.text));
    let after = held[last.end..].iter().filter(there);
    let mut parts = Vec::new();
    for one in before.chain(after) {
        let text = tight(&one.text);
        let texts = text.split(|one| is_mark(one) || STOPS.contains(one));
        parts.extend(texts.filter(|one| !one.is_empty()).map(str::to_owned));
    }
    parts
}

/// 分成两行的落款，和写在一行时一样看：“作者识”“写于某地”都不碍事，写明了“写于、记于”的旁边还可以有一个
/// 人名；别的说的可能是别的事，或者是别人写的：“逝世”“开明书店”“胡适校点”。
fn doubtful(around: &[String], bare: bool) -> bool {
    let lexicon = Lexicon::new([""; 0]);
    let name = |one: &str| !bare && is_name(&[one]);
    let mut around = around.iter();
    around.any(|one| !name(one) && !signs(&lexicon, one))
}

/// 落款前面最后一两段带着题目，或者再前面一段整段就是题目：那可能是后人的一则说明，落款管的是它。
fn headed(held: &[&Paragraph], colophon: usize) -> bool {
    let there = |one: &&&Paragraph| !one.text.trim().is_empty();
    let before = (0..colophon).rev().filter(|nth| {
        let one = held[*nth];
        one.form == Form::Prose && prose(&one.text)
    });
    let mut before = before.take(NOTE_PARAGRAPHS + 1).enumerate();
    before.any(|(after, nth)| {
        let text = held[nth].text.trim();
        let next = held[nth + 1..].iter().find(there);
        let alone = |title: &str| text.chars().count() == title.chars().count() + 1;
        let title = label(text, next.map_or("", |one| &one.text));
        title.is_some_and(|title| after < NOTE_PARAGRAPHS || alone(title))
    })
}

/// 题目和话写在一段里的，那个题目：“重印说明：……”“【重印附记】……”“附记　……”。整段是一个短问句，
/// 或者收着冒号的，也算。引出对白的“他说：”不算，对白可能在 `next`，也就是下一段。
pub(crate) fn label<'a>(text: &'a str, next: &str) -> Option<&'a str> {
    const OPEN: [char; 6] = ['【', '〔', '［', '[', '（', '('];
    const CLOSE: [char; 6] = ['】', '〕', '］', ']', '）', ')'];
    let text = text.trim();
    let at = text.find(|one| "：:？?\u{3000}".contains(one) || CLOSE.contains(&one))?;
    let (title, rest) = text.split_at(at);
    let mark = rest.chars().next()?;
    let rest = rest[mark.len_utf8()..].trim();
    let quote = |text: &str| text.starts_with('"') || text.starts_with(OPENERS);
    let sound = match mark {
        '：' | ':' => !quote(if rest.is_empty() { next.trim() } else { rest }),
        '？' | '?' => rest.is_empty(),
        '\u{3000}' => true,
        _ => title.starts_with(OPEN),
    };
    let title = title.trim_start_matches(OPEN);
    let sound = sound && !title.is_empty() && !quote(title);
    (sound && !title.contains(['，', ',']) && !prose(title)).then_some(title)
}

/// 从第几段起是落款：最后一句正文以后的日期，和“作者”“（全书完）”这样不成句的短行。
pub(crate) fn begins(held: &[&Paragraph]) -> usize {
    let lines = held.iter().rev().map(|one| one.text.trim());
    // 一行一个年份排下来的是年表。
    let rows = lines
        .filter(|text| !text.is_empty())
        .take_while(|text| year_at(&characters(text), None).is_some() && !read(text).signed)
        .count();
    if rows >= CHRONOLOGY_ROWS {
        return held.len();
    }
    let lexicon = Lexicon::new([""; 0]);
    held.iter()
        .rposition(|one| {
            let text = one.text.trim();
            let short = text.chars().count() <= SIGNATURE_CHARS
                && !text.chars().any(|one| digit(one).is_some());
            // “写于北平西四牌楼二十三号寓所”长一点，有数字，也是落款。
            let short = (short || !prose(text) && signs(&lexicon, &tight(text)))
                && !text.contains(['。', '！', '？', '…', '，', '；'])
                && !is_quote(text);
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
        let line = read(text);
        if line.dated() {
            found = Some(nth..found.map_or(nth + 1, |last| last.end));
            continue;
        }
        if line.told {
            break;
        }
        after += text.chars().count();
        if found.is_some() || after > SIGNATURE_CHARS {
            break;
        }
    }
    found.unwrap_or_default()
}

/// 这一段只写着日期和落款的话，或者不成句。
pub(crate) fn is_date(text: &str) -> bool {
    let line = read(text);
    !line.years.is_empty() && (line.words == Words::Colophon || !prose(text))
}

/// 繁体、全角数字换成好认的，“公元”两个字去掉。
fn characters(text: &str) -> Vec<char> {
    let text: String = text.trim().chars().map(plain).collect();
    text.replace("公元", "").chars().collect()
}

/// 整行是一句引语的，不是一行日期，读不出年份。别的短行只要写着年份就读出来：说不准的由 [`Stands`] 和
/// [`Line::told`] 分开，不能一个字也不留。
pub(crate) fn read(text: &str) -> Line {
    if text.chars().count() > COLOPHON_CHARS || is_quote(text) {
        return Line::default();
    }
    let line = characters(text);
    let mut found = Line::default();
    // 去掉日期还剩什么话，句号留着：“是为序。于上海”里没有“序于”；第一个年份前面有几个字，和它是不是连着说的，
    // 如“逝世于1936年”。
    let (mut said, mut before, mut joined) = (String::new(), 0, false);
    let count = |said: &str| said.chars().filter(|one| *one != '。').count();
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
                before = count(&said);
                joined = at > 0 && is_said(line[at - 1]) || said.ends_with('于');
                lead = parts.len();
            }
            found.years.push(year.year);
            found.partial |= year.either;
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
        } else if is_mark(*one) || STOPS.contains(*one) {
            parts.push(String::new());
            until = false;
        } else if !one.is_whitespace() {
            part.push(*one);
        }
        until |= UNTIL.contains(*one);
        if *one == '。' {
            said.push('。');
        }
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
    let said = said.trim_matches('。');
    let signing = SIGNING.iter().any(|word| said.contains(word))
        || said.starts_with('于')
        || said.ends_with(['记', '识', '序', '志', '稿']);
    let words = count(said);
    let bracketed = line.first().is_some_and(|one| "（(〔".contains(*one));
    found.bare = words == 0;
    found.signed =
        signing || bracketed || found.bare && line.last().is_some_and(|one| "。.".contains(*one));
    found.edited = edited(text);
    found.loose = !signing && !by_editor(text) && words > NAME_CHARS;
    let lexicon = Lexicon::new([""; 0]);
    // 成句的是叙述的话。落款也收句号，可是日期以外只有人名、地名、出版社、编辑部的名字；只有两三个字，
    // 又连着年份说的是“那是一九三七年。”
    let sentence = text.contains(['。', '！', '？', '…', '；', '!', '?', ';']);
    let named = |part: &String| {
        part.contains('于') && !part.ends_with('于')
            || part.ends_with(HOUSES)
            || self::words(&lexicon, &unquoted(part)).len() <= 2
    };
    let named = match found.loose {
        true => parts.iter().all(named),
        false => !joined || words > NAME_CHARS,
    };
    found.told = sentence && !named && !found.signed;
    let years = found.years.iter();
    let ages = years.clone().max().unwrap_or(&0) - years.min().unwrap_or(&0) >= LIFE_YEARS;
    let mut parts = parts.iter().enumerate();
    // 前面可以另写一个名字。提到一篇东西的，说的是那一篇。
    let signs = !text.contains('《')
        && parts.all(|(nth, part)| nth < lead && is_name(&[part]) || signs(&lexicon, part));
    found.words = if signing && signs || (words == 0 && !ages) {
        Words::Colophon
    } else if signing || found.loose || before == words && !joined && found.years.len() == 1 {
        Words::Unclear
    } else {
        Words::Other
    };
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
    // “改稿”里的“改”不是人名。
    let written = |one: &&str| ["写", "作", "书", "改"].contains(one);
    let name = |words: &[&str]| is_name(words) && !words.iter().any(written);
    match (wrote(&who), place) {
        // “写于某地”，“作者识”。
        (Some(who), _) => name(who),
        // “于某地”，“鲁迅于某地记”。
        (None, Some(place)) => {
            who.is_empty() && place.len() <= 1
                || name(&who) && wrote(&place).is_some_and(|place| place.len() <= NAME_CHARS)
        }
        (None, None) => who.is_empty(),
    }
}

/// 出版社、书局这些名字的末一个字。
const HOUSES: [char; 5] = ['社', '部', '局', '馆', '店'];

/// 这几个词合起来像作者的名字，或者就是“作者”。别的“某某者”是整理、注释、翻译的人，“编译所、编委会”不是人。
fn is_name(words: &[&str]) -> bool {
    let author = |one: &&str| ["作者", "著者", "笔者"].contains(one);
    let house = |one: &&str| one.ends_with(HOUSES) || one.ends_with(['所', '室', '会']);
    let other = |one: &&str| one.ends_with('者') && !author(one) || house(one);
    words.iter().map(|one| one.chars().count()).sum::<usize>() <= NAME_CHARS
        && !words.iter().any(other)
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
    /// 是两个挨着的年份里的头一个，见 [`first_of_two`]。
    either: bool,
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
    let first = numeral(&line[start..]);
    // “民国元二年”。
    let more = match line.get(start) {
        Some('元') if named => numeral(&line[start + first..]),
        _ => 0,
    };
    let end = start + first + more;
    let next = space(end);
    let digits = &line[start..end];
    // “民国二三年十月”写明了月份，说的是二十三年。
    let month = line.get(next + 1..).is_some_and(|rest| {
        let length = numeral(rest);
        length > 0 && rest.get(length) == Some(&'月')
    });
    let either = first_of_two(digits).filter(|first| *first > 1 || digits[0] == '元' || !month);
    let digits = &digits[..either.unwrap_or(digits.len())];
    let four = <&[char; 4]>::try_from(digits).ok().filter(|_| !named);
    let four = four.and_then(|four| {
        let mut four = four.iter().map(|one| digit(*one));
        four.try_fold(0, |year, one| Some(year * 10 + one?))
    });
    let (year, republic) = match four {
        Some(year) => (year, false),
        None if republic && !digits.is_empty() => (1911 + number(digits)?, true),
        None => return None,
    };
    let sound = if republic { 1912..=2100 } else { 1600..=2100 };
    if !sound.contains(&year) {
        return None;
    }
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
        either: either.is_some(),
    })
}

/// 两个挨着的年份只写一次“年”：“三十七八”“元二”“三四”“一九三七八”。头一个写到第几个字；不是这样写的，
/// 没有。
fn first_of_two(digits: &[char]) -> Option<usize> {
    let unit = digits.iter().rposition(|one| "元十廿卅百".contains(*one));
    let after = digits.len() - unit.map_or(0, |at| at + 1);
    match (unit, digits) {
        (Some(at), _) if digits[at] == '元' => (after > 0).then_some(at + 1),
        // “一百零二”的“零”占一位。
        (Some(at), _) => (after > 1 && digit(digits[at + 1]) != Some(0)).then_some(at + 2),
        // 不写“十”的，后一个数正好大一：“一一二”“二六”都不是。
        (None, [.., one, two]) if [2, 5].contains(&after) => {
            let next = |one: u32| one > 0 && digit(*two) == Some(one + 1);
            let next = !two.is_ascii_digit() && digit(*one).is_some_and(next);
            next.then_some(after - 1)
        }
        _ => None,
    }
}

/// 句号和括号，把一行隔成几截。
const STOPS: &str = "。（）()〔〕";

/// 夹在年、月、日之间的。
fn is_mark(one: char) -> bool {
    ".．/·，,、".contains(one) || UNTIL.contains(one)
}

/// 从这里起的一个数占几个字。“元”自己是一个数，不和别的连着：“西元1932年”。
fn numeral(line: &[char]) -> usize {
    let first = |one: char| digit(one).is_some() || "十廿卅".contains(one);
    match line.first() {
        Some('元') => 1,
        Some(one) if first(*one) => {
            let digits = line.iter().take_while(|one| first(**one) || **one == '百');
            digits.count()
        }
        _ => 0,
    }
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
