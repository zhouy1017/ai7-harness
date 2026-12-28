//! 检索词能不能发出去。搜索出口只收这里放行的 [`Cleared`]，没过检的在类型上就发不出去。
//!
//! 比之前两边都折一遍：去掉空格和标点，全角折半角，大写折小写，繁体和常见异体折成一个字，汉字数字折成阿拉伯数字。
//! 拦下只说是哪一条，不改写后放行。
//!
//! # 挡的
//!
//! 1. 超过总长。
//! 2. 书名、作者名：整个的，中间夹字的，拆成两半换了先后、隔得远或者分在两条里的。见 [`leaks`]。
//! 3. 带出的稿件原文超过上限。这条断言已经发的加上这一条，一起算三个数，有一个超过就拦：
//!    - 顺着抄了几个字 [`Guard::in_order`]。原样照抄、夹一两个字的、隔一两个字取一个的都在里面。
//!    - 从各处抄来的整截一共几个字 [`Guard::pieces`]。
//!    - 稿件里四分之三以上都发出去过的一截，一共发了几个字 [`Guard::carried`]。夹得再宽、怎样换序、拆成几条、
//!      去掉“的、了、在”这些虚字，都一样。
//!
//! # 明知不挡的
//!
//! - 换一种说法转述。
//! - 又漏字、又打乱先后或者夹得宽的，两种：漏掉的超过四分之一；没漏那么多，但只比上限多带出两三个字（查事实最多
//!   14 个，查引语最多 23 个）。它们和从一句里挑几个词去查分不开。
//! - 打乱了的一串日期、金额：不同的汉字不到六个，拦的话毫不相干的日期和数值也查不了。照抄原样仍拦。
//! - 夹三个以上字符或者打乱了的外文：字母只有几十个，拦的话无关的外文名也查不了。照抄原样仍拦。
//! - 书名用标点分开以后，单独成一部分的年份、卷号和别的数，像“1937”“卷三”“五四”：认了的话，带这些数的年份都查不了。
//! - 只写书名的一部分、作者名不带姓；名字的字与字之间夹三个以上，或者一个字一条地发。
//! - 稿件里从 PDF 带来的部首字和兼容汉字，折叠表不管，和检索词里的普通汉字对不上。

mod table;

use std::{
    collections::{BTreeSet, HashMap},
    fmt,
};

use serde::Serialize;

// 07 号研究报告 3.2 节的数值，初值【待验】。
/// 一条检索词最多几个字。
const MAX_QUERY: usize = 40;
/// 和稿件相同最多几个字。
const MAX_COPIED: usize = 12;
/// 查引语时必须搜原句，放宽到这么多。
const MAX_QUOTED: usize = 20;
// 下面几个是怎样认“相同”，报告没有给，也是初值【待验】。
/// 顺着抄时，前后两个字中间最多隔几个字还算接着。
const GAP: usize = 2;
/// 从稿件别处抄来的一截，不短于这么多字才计入总数；更短的多半是名称和常用词。
const COUNTED_PIECE: usize = 4;
/// 一截里漏发一个汉字，要有这么多个发过的抵，也就是四分之三以上发过。
const HITS_PER_MISS: usize = 3;
/// 漏发的汉字，每这么多个少算一个发过的，零头也算一次。
const MISSES_PER_HIT: usize = 3;
/// 一截里至少有几个不同的汉字才算原文；“年、月、日、至、万、元”配上数字，和哪本书都对得上。
const ENOUGH_HAN: usize = 6;

/// 查的是什么。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    Fact,
    /// 查引语。
    Quote,
}

/// 过了检的一条检索词。只能从 [`ClaimQueries::clear`] 得到，所以不能反序列化。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Cleared {
    text: String,
}

impl Cleared {
    pub fn text(&self) -> &str {
        &self.text
    }
}

/// 拦下的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Blocked {
    Empty,
    TooLong,
    Copied,
    Reassembled,
    Title,
    Author,
}

impl Blocked {
    pub fn code(self) -> &'static str {
        match self {
            Self::Empty => "query.empty",
            Self::TooLong => "query.too_long",
            Self::Copied => "query.copied",
            Self::Reassembled => "query.reassembled",
            Self::Title => "query.title",
            Self::Author => "query.author",
        }
    }
}

impl fmt::Display for Blocked {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Empty => "检索词里没有可查的字，没有发出。请换一个检索词。",
            Self::TooLong => "检索词超过 40 个字，没有发出。请缩短。",
            Self::Copied => "检索词带出的稿件原文太多，没有发出。请改用关键词。",
            Self::Reassembled => {
                "这条说法的几个检索词合起来带出的稿件原文太多，没有发出。请少用原句里的字。"
            }
            Self::Title => "检索词里有本书书名，没有发出。请去掉书名。",
            Self::Author => "检索词里有本书作者名，没有发出。请去掉作者名。",
        })
    }
}

impl std::error::Error for Blocked {}

/// 是不是汉字这类字数多的文字。U+2E80 以前是数字和各种字母，翻来覆去就那几十个。
fn is_han(c: char) -> bool {
    c >= '\u{2E80}'
}

/// 折好的稿件，和每个字出现在哪些位置。
struct Text {
    chars: Vec<char>,
    places: HashMap<char, Vec<u32>>,
}

impl Text {
    fn new(chars: Vec<char>) -> Self {
        let mut places: HashMap<_, Vec<u32>> = HashMap::new();
        for (at, &c) in chars.iter().enumerate() {
            places.entry(c).or_default().push(at as u32);
        }
        Self { chars, places }
    }

    fn places(&self, c: char) -> &[u32] {
        self.places.get(&c).map_or(&[], Vec::as_slice)
    }
}

/// 一本书的过检依据：稿件、书名和作者名，由调用方传入。
pub struct Guard {
    manuscript: Text,
    titles: Vec<Vec<char>>,
    authors: Vec<Vec<char>>,
}

impl Guard {
    pub fn new(paragraphs: &[&str], titles: &[&str], authors: &[&str]) -> Self {
        // 段落接着排：跨段抄的也是照抄。
        let manuscript = paragraphs.iter().flat_map(|one| fold(one)).collect();
        Self {
            manuscript: Text::new(manuscript),
            titles: names(titles, |part| is_year(part) || is_volume(part)),
            authors: names(authors, is_year),
        }
    }

    /// 开始给一条断言发检索词。
    pub fn claim(&self, purpose: Purpose) -> ClaimQueries<'_> {
        self.claim_after(purpose, &[])
    }

    /// 接着发：`sent` 是这条断言以前发出去过的，一起算账。
    pub fn claim_after(&self, purpose: Purpose, sent: &[&str]) -> ClaimQueries<'_> {
        ClaimQueries {
            guard: self,
            limit: match purpose {
                Purpose::Fact => MAX_COPIED,
                Purpose::Quote => MAX_QUOTED,
            },
            sent: sent.iter().map(|one| fold(one)).collect(),
        }
    }

    /// `sent` 和 `new` 合起来带出的稿件原文超没超过上限。
    fn over(&self, sent: &[Vec<char>], new: &[char], limit: usize) -> bool {
        let all: Vec<&[char]> = sent.iter().map(Vec::as_slice).chain([new]).collect();
        // 顺着抄的一句也可能拆在两条里发。
        let joined = sent
            .iter()
            .flat_map(|one| [[one, new].concat(), [new, one].concat()]);
        joined
            .chain([new.to_vec()])
            .any(|one| self.in_order(&one) > limit)
            || self.pieces(&all) > limit
            || self.carried(&all) > limit
    }

    /// 顺着抄了多少字：按稿件的先后对得上，两边中间都隔不过 [`GAP`] 个字。
    ///
    /// 原样照抄也在里面。汉字少的一截，像外文、日期和数值，只有这一种和 [`Self::pieces`] 看着。
    fn in_order(&self, query: &[char]) -> usize {
        let step = GAP + 1;
        let mut rows: Vec<HashMap<u32, usize>> = Vec::with_capacity(query.len());
        let mut best = 0;
        for (at, c) in query.iter().enumerate() {
            let mut row = HashMap::new();
            for &here in self.manuscript.places(*c) {
                let before = rows[at.saturating_sub(step)..at]
                    .iter()
                    .flat_map(|row| {
                        (1..=step as u32).filter_map(move |back| row.get(&here.checked_sub(back)?))
                    })
                    .max()
                    .copied()
                    .unwrap_or(0);
                row.insert(here, before + 1);
                best = best.max(before + 1);
            }
            rows.push(row);
        }
        best
    }

    /// 从稿件各处原样抄来的、不短于 [`COUNTED_PIECE`] 的片段，去掉重复的以后一共多少字。
    fn pieces(&self, queries: &[&[char]]) -> usize {
        let mut pieces = BTreeSet::new();
        for query in queries {
            let mut end = 0;
            for from in 0..query.len() {
                let length = self.copied_from(&query[from..]);
                if length >= COUNTED_PIECE && from + length > end {
                    // 和前一截搭着的只算多出来的。
                    pieces.insert(&query[from.max(end)..from + length]);
                    end = from + length;
                }
            }
        }
        pieces.iter().map(|piece| piece.len()).sum()
    }

    /// 从头一个字起，和稿件哪一处连着相同得最长，有几个字。
    fn copied_from(&self, query: &[char]) -> usize {
        self.manuscript
            .places(query[0])
            .iter()
            .map(|&start| {
                self.manuscript.chars[start as usize..]
                    .iter()
                    .zip(query)
                    .take_while(|(a, b)| a == b)
                    .count()
            })
            .max()
            .unwrap_or(0)
    }

    /// 稿件里四分之三以上发出去过的一截，一共发了几个字。取最多的一截。
    ///
    /// 只看字发没发过，所以夹多少字、怎样换序、拆成几条都一样。
    ///
    /// - 漏没漏过四分之一按整截算总账 [`HITS_PER_MISS`]，不管漏的是不是挨在一起。
    /// - 发过几次最多算几个：附近又出现一个“的”，不等于又发了一个。所以发出去的字一共没超过上限的，怎样都不会拦。
    /// - 漏发的少算一点 [`MISSES_PER_HIT`]，从一句里挑几个词去查才过得了。
    /// - 漏发数字和字母不算漏：不发它们，剩下的也还是这一句。
    /// - 不同的汉字不到 [`ENOUGH_HAN`] 个的一截不算。
    fn carried(&self, queries: &[&[char]]) -> usize {
        let mut sent: HashMap<char, usize> = HashMap::new();
        for &c in queries.iter().copied().flatten() {
            *sent.entry(c).or_default() += 1;
        }
        let most_misses = queries.concat().len() / HITS_PER_MISS;
        let chars = &self.manuscript.chars;
        let hit = |at: usize| sent.contains_key(&chars[at]);
        let mut most = 0;
        // 从漏发的字后面起头就够了：往前多带几个发过的，只会更多。
        for start in (0..chars.len()).filter(|&at| hit(at) && (at == 0 || !hit(at - 1))) {
            let (mut hits, mut misses, mut different) = (0, 0, 0);
            let mut seen = HashMap::new();
            for c in &chars[start..] {
                if let Some(&times) = sent.get(c) {
                    let seen = seen.entry(c).or_insert(0);
                    *seen += 1;
                    hits += usize::from(*seen <= times);
                    different += usize::from(*seen == 1 && is_han(*c));
                } else if is_han(*c) {
                    misses += 1;
                    // 发过的全凑上也抵不完，不用再往后看。
                    if misses > most_misses {
                        break;
                    }
                }
                if different >= ENOUGH_HAN && hits >= misses * HITS_PER_MISS {
                    most = most.max(hits - misses.div_ceil(MISSES_PER_HIT));
                }
            }
        }
        most
    }
}

/// 一条断言发出去的检索词。
pub struct ClaimQueries<'a> {
    guard: &'a Guard,
    limit: usize,
    sent: Vec<Vec<char>>,
}

impl ClaimQueries<'_> {
    /// 过检。放行的记进账里，拦下的不记。
    pub fn clear(&mut self, query: &str) -> Result<Cleared, Blocked> {
        let text = query.trim();
        if text.chars().count() > MAX_QUERY {
            return Err(Blocked::TooLong);
        }
        let folded = fold(text);
        if folded.is_empty() {
            return Err(Blocked::Empty);
        }
        let guard = self.guard;
        let all: Vec<&[char]> = self
            .sent
            .iter()
            .chain([&folded])
            .map(Vec::as_slice)
            .collect();
        let tokens: Vec<Vec<char>> = text
            .split(|c: char| !c.is_alphanumeric())
            .map(fold)
            .collect();
        if guard.titles.iter().any(|name| leaks(name, &all, &tokens)) {
            return Err(Blocked::Title);
        }
        if guard.authors.iter().any(|name| leaks(name, &all, &tokens)) {
            return Err(Blocked::Author);
        }
        if guard.over(&self.sent, &folded, self.limit) {
            // 单这一条就超了，还是和前面的合起来才超。
            return Err(if guard.over(&[], &folded, self.limit) {
                Blocked::Copied
            } else {
                Blocked::Reassembled
            });
        }
        self.sent.push(folded);
        Ok(Cleared {
            text: text.to_owned(),
        })
    }
}

/// 四位的年份，后面带不带“年”都算。
fn is_year(part: &[char]) -> bool {
    let number = part.strip_suffix(&['年']).unwrap_or(part);
    number.len() == 4 && number.iter().all(char::is_ascii_digit)
}

/// 卷号，像“10”“卷三”“第十二集”。“六朝”“五代”不是。
fn is_volume(part: &[char]) -> bool {
    let number = |c: &char| c.is_ascii_digit() || *c == '十';
    part.iter().any(number)
        && part
            .iter()
            .all(|c| number(c) || "第卷册集辑部编".contains(*c))
}

/// 要认的名字：整个的，加上按标点分开的各部分（主书名和副题、合著者、译名的姓）。
///
/// `not_a_name` 是分开以后不算名字的部分：认了书名里的起止年份、作者的生卒年，那些年份就都查不了。
fn names(all: &[&str], not_a_name: impl Fn(&[char]) -> bool) -> Vec<Vec<char>> {
    let mut found = BTreeSet::new();
    for name in all {
        found.insert(fold(name));
        // 外文名字里的空格不是分界，否则书名里的每个单词都会被拦。
        let parts = name.split(|c: char| !c.is_alphanumeric() && !c.is_whitespace());
        let parts = parts.flat_map(|part| {
            if part.chars().any(|c| c.is_ascii_alphabetic()) {
                vec![part]
            } else {
                part.split_whitespace().collect()
            }
        });
        let is_name = |part: &Vec<char>| part.len() >= 2 && !not_a_name(part);
        found.extend(parts.map(fold).filter(is_name));
    }
    found.into_iter().filter(|name| !name.is_empty()).collect()
}

/// 名字有没有被带出去。
fn leaks(name: &[char], queries: &[&[char]], tokens: &[Vec<char>]) -> bool {
    // 一个字的名字太容易碰上，只认单独成词的。
    if name.len() == 1 {
        return tokens.iter().any(|token| token == name);
    }
    let holds = |part: &[char]| {
        queries
            .iter()
            .any(|query| query.windows(part.len()).any(|one| one == part))
    };
    // 夹字，包括一条的末尾接另一条的开头。
    let spread = |text: &[char]| {
        (0..text.len())
            .filter(|&at| text[at] == name[0])
            .any(|mut at| {
                name[1..].iter().all(|c| {
                    let next = text[at + 1..].iter().take(GAP + 1).position(|one| one == c);
                    next.inspect(|step| at += step + 1).is_some()
                })
            })
    };
    let spread_across = queries.iter().enumerate().any(|(i, a)| {
        spread(a)
            || queries
                .iter()
                .enumerate()
                .any(|(j, b)| i != j && spread(&[*a, *b].concat()))
    });
    spread_across
        || (1..name.len()).any(|cut| {
            let (front, rear) = name.split_at(cut);
            if name.len() > 2 {
                // 拆成两半，隔多远、谁先谁后、在不在一条里都认。
                holds(front) && holds(rear)
            } else {
                // 两个字拆开就是两个常用字，只认紧挨着倒过来的。
                holds(&[rear, front].concat())
            }
        })
}

/// 折成比对用的字。
fn fold(text: &str) -> Vec<char> {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(u32::from(c) - 0xFEE0).unwrap_or(c),
            _ => c,
        })
        .flat_map(char::to_lowercase)
        .map(
            |c| match table::VARIANTS.binary_search_by_key(&c, |pair| pair.0) {
                Ok(at) => table::VARIANTS[at].1,
                Err(_) => c,
            },
        )
        .map(
            |c| match "〇一二三四五六七八九".chars().position(|one| one == c) {
                Some(digit) => char::from(b'0' + digit as u8),
                None if c == '零' => '0',
                None => c,
            },
        )
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_variant_table_is_sorted_and_one_step() {
        assert!(table::VARIANTS.windows(2).all(|two| two[0].0 < two[1].0));
        for (_, to) in table::VARIANTS {
            assert!(
                table::VARIANTS
                    .binary_search_by_key(to, |pair| pair.0)
                    .is_err()
            );
        }
        assert_eq!(fold("臺灣，髮１９"), fold("台湾发一九"));
        assert_eq!(fold("一九零〇 ＡＢ"), fold("1900ab"));
        // 脚本里手写补的异体字。
        assert_eq!(
            fold("遊淨佔週佈託歎臥兇巖喫祕僱脣湧姪洩倖砲菸牀羣峯唸"),
            fold("游净占周布托叹卧凶岩吃秘雇唇涌侄泄幸炮烟床群峰念")
        );
        assert_eq!(
            fold("衞艷豔麪溼污汙叙敍崙癒譭鵰甯濬菴"),
            fold("卫艳艳面湿污污叙叙仑愈毁雕宁浚庵")
        );
    }

    #[test]
    fn words_of_a_foreign_title_are_not_blocked_one_by_one() {
        let found = names(&["The Old Lighthouse: A Memoir", "潮声 灯塔"], |_| {
            false
        });
        assert!(found.contains(&fold("theoldlighthouse")));
        assert!(found.contains(&fold("灯塔")));
        assert!(!found.contains(&fold("old")));
    }
}
