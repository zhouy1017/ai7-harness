//! 引号里的话逐条回稿件核。

use ai7_text::{Grounding, QuoteMatch, TextRange, find_quote, ground_quote};

use super::{
    Hint, HintWhy, Passage, PassageKind, Spot,
    fold::{count, letters},
    limits::{EMPHASIS_CHARS, QUOTE_CHARS, SAID_WITHIN},
};

/// 引号括着的一处。
struct Quoted {
    /// 引号里面，不带引号。
    inner: TextRange,
    /// 引号后面从哪里开始。
    after: u32,
    closed: bool,
}

/// 查了多少处，和要看的几处。
#[derive(Default)]
pub(super) struct Found {
    pub(super) checked: usize,
    pub(super) missing: usize,
    pub(super) unsure: usize,
    pub(super) hints: Vec<Hint>,
}

/// `manuscript` 是稿件的段落。`materials` 是起草用过的参考材料：引的是它们的原话，也算核上了。
pub(super) fn check(all: &[Passage], manuscript: &[&str], materials: &[&str]) -> Found {
    let originals: Vec<(&str, String)> = manuscript
        .iter()
        .chain(materials)
        .map(|&text| (text, letters(text)))
        .collect();
    let mut found = Found::default();
    for (at, passage) in all.iter().enumerate() {
        let text = passage.text;
        let whole = Quoted {
            inner: TextRange::new(0, ai7_text::utf16_len(text)),
            after: ai7_text::utf16_len(text),
            closed: true,
        };
        let block = passage.kind == PassageKind::Quote;
        let quotes = if block { vec![whole] } else { quoted(text) };
        for quote in quotes {
            let words = quote.inner.slice(text).unwrap_or_default();
            if count(words) == 0 || is_title(words) {
                continue;
            }
            let spot = || Spot::new(all, at, quote.inner);
            match ground(&originals, words) {
                Ground::Exact => found.checked += 1,
                Ground::Marks(original) => {
                    found.checked += 1;
                    found.hints.push(Hint {
                        why: HintWhy::QuoteMarksDiffer,
                        at: vec![spot()],
                        old: None,
                        says: format!("字和稿件一样，标点或空格不一样。稿件里是“{original}”。"),
                    });
                }
                Ground::Missing => {
                    let sort = if block {
                        Sort::Cited
                    } else {
                        sort(text, &quote, words)
                    };
                    let (why, says) = match sort {
                        Sort::Emphasis => continue,
                        Sort::Cited => (
                            HintWhy::QuoteMissing,
                            "这句话加了引号，但和稿件里的原话对不上。请照原稿改，或者去掉引号。",
                        ),
                        Sort::Unsure => (
                            HintWhy::QuoteUnsure,
                            "拿不准这里是引用原话，还是只为了强调。要是原话，稿件里没有找到。",
                        ),
                    };
                    found.checked += 1;
                    found.missing += usize::from(why == HintWhy::QuoteMissing);
                    found.unsure += usize::from(why == HintWhy::QuoteUnsure);
                    found.hints.push(Hint {
                        why,
                        at: vec![spot()],
                        old: None,
                        says: says.to_owned(),
                    });
                }
            }
        }
    }
    found
}

enum Ground {
    Exact,
    /// 字一样，标点、空格或全半角不一样。附稿件里的样子。
    Marks(String),
    Missing,
}

fn ground(originals: &[(&str, String)], words: &str) -> Ground {
    let key = letters(words);
    let mut loose = None;
    // 字都对不上的段不用细看。
    for (text, _) in originals
        .iter()
        .filter(|(_, letters)| letters.contains(&key))
    {
        if find_quote(text, words) != QuoteMatch::Missing {
            return Ground::Exact;
        }
        // 引文末尾的标点常常跟着自己的句子走，去掉两头的标点再比一次。
        let bare = words.trim_matches(|c: char| !c.is_alphanumeric());
        for one in [words, bare] {
            let original = match ground_quote(text, one, None) {
                Grounding::Found { text, .. } => Some(text),
                Grounding::NotUnique(ranges) => ranges[0].slice(text).ok(),
                Grounding::Clash | Grounding::Missing => None,
            };
            loose = loose.or(original.map(str::to_owned));
        }
    }
    loose.map_or(Ground::Missing, Ground::Marks)
}

/// 整个是一个书名。
fn is_title(words: &str) -> bool {
    let words = words.trim();
    words.starts_with(['《', '〈']) && words.ends_with(['》', '〉'])
}

/// 没有核上的，是引的话，还是着重、反话。
enum Sort {
    Cited,
    Emphasis,
    Unsure,
}

/// 说话和写字的动词。引文前面多半以它们收尾，或者后面跟着“某某说”。
pub(crate) const SAYS: &[&str] = &[
    "说", "问", "答", "喊", "嚷", "骂", "念", "讲", "曰", "说道", "问道", "答道", "喊道", "笑道",
    "叹道", "叫道", "骂道", "写道", "心想", "写着", "写下", "写到", "提到", "引用", "援引", "声称",
    "原文", "原话", "原句",
];
/// 也以“说、讲、问”收尾，却不是在说话。
pub(crate) const NOT_SAYS: &[&str] = &[
    "小说", "传说", "学说", "演讲", "学问", "访问", "疑问", "提问", "顾问",
];
/// 引出一个叫法，不是引出一句话。
const CALLS: &[&str] = &[
    "所谓",
    "所谓的",
    "叫",
    "叫作",
    "叫做",
    "名叫",
    "名为",
    "称为",
    "称作",
    "称之为",
    "号称",
    "人称",
    "自称",
    "堪称",
    "外号",
    "绰号",
    "诨名",
    "誉为",
    "视为",
    "当作",
    "当成",
    "成为",
    "成了",
];

fn sort(text: &str, quote: &Quoted, words: &str) -> Sort {
    let size = count(words);
    let slice = |from, to| TextRange::new(from, to).slice(text).unwrap_or_default();
    // 开头的引号占一个字符。
    let before = slice(0, quote.inner.start - 1).trim_end();
    let after = slice(quote.after, ai7_text::utf16_len(text));
    let lead = before.trim_end_matches(['，', ',', '：', ':']);
    let colon = before.ends_with(['：', ':']);
    let ends_with = |text: &str, table: &[&str]| table.iter().any(|word| text.ends_with(word));
    if !colon && ends_with(lead, CALLS) && size < QUOTE_CHARS {
        return Sort::Emphasis;
    }
    let says = |text: &str| ends_with(text, SAYS) && !ends_with(text, NOT_SAYS);
    // “……”林晚说。
    let tail = after.trim_start_matches(['，', ',']);
    let tail = tail.split(|c: char| !c.is_alphanumeric()).next();
    let tail = tail.filter(|tail| count(tail) <= SAID_WITHIN);
    let said = says(lead) || tail.is_some_and(says);
    // 里面有一整句话。
    let whole = words.contains(['。', '！', '？', '!', '?', '…', '\n']);
    let long = size > EMPHASIS_CHARS;
    if whole || size >= QUOTE_CHARS || said && colon || (said || colon) && long {
        Sort::Cited
    } else if said || colon || long || !quote.closed {
        Sort::Unsure
    } else {
        Sort::Emphasis
    }
}

/// 最外层的引号，按先后。没有收尾的一直算到段末，不当作没有。
fn quoted(text: &str) -> Vec<Quoted> {
    const OPENS: &str = "“「『‘〝";
    const CLOSES: &str = "”」』’〞";
    let mut found = Vec::new();
    // 还开着的引号，外层在前。
    let mut open: Vec<(char, u32)> = Vec::new();
    let mut at = 0;
    let closes = |mark: char, c: char| {
        let place = OPENS.chars().position(|one| one == mark);
        let pair = place.and_then(|at| CLOSES.chars().nth(at));
        pair == Some(c)
            || matches!(c, '"' | '＂') && matches!(mark, '"' | '＂' | '“')
            || c == '”' && matches!(mark, '"' | '＂')
    };
    for c in text.chars() {
        let end = at + c.len_utf16() as u32;
        if let Some(level) = open.iter().rposition(|&(mark, _)| closes(mark, c)) {
            let start = open[level].1;
            open.truncate(level);
            if open.is_empty() {
                found.push(Quoted {
                    inner: TextRange::new(start, at),
                    after: end,
                    closed: true,
                });
            }
        } else if OPENS.contains(c) || matches!(c, '"' | '＂') {
            open.push((c, end));
        }
        at = end;
    }
    if let Some(&(_, start)) = open.first() {
        found.push(Quoted {
            inner: TextRange::new(start, at),
            after: at,
            closed: false,
        });
    }
    found
}
