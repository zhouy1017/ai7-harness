//! 检索词能不能发出去。搜索出口只收这里放行的 [`Cleared`]，没过检的在类型上就发不出去。
//!
//! 比之前两边都折一遍：去掉空格和标点，全角折半角，大写折小写，繁体和常见异体折成一个字，汉字数字折成阿拉伯数字。
//! 依次看：
//!
//! 1. 总长。
//! 2. 带没带书名、作者名，包括中间夹字、换了前后、分在两条里的。
//! 3. 和稿件连续相同的字。
//! 4. 抄稿件又夹了字的。
//! 5. 同一条断言发过的和这一条合起来算：从稿件各处抄走的字，和稿件某一片里被带出去的字。
//! 6. 同样合起来算，不看字在检索词里隔多远、排什么先后：稿件里有没有一截每个字都发出去过，
//!    或者一片里大半的字都发出去过。
//!
//! 第 5 条里的“一片”和第 6 条是一个字一个字记账的，只记汉字这类字数多的文字。数字只有十个、字母只有
//! 二三十个，逐个记的话，稿件里一句数字或外文就能让无关的年份和词“碰巧对上”。数字和字母记账时跳过，
//! 不算带出去，也不打断前后；照抄它们仍由第 3、4 条和第 5 条里的总数拦。
//!
//! 拦下只说是哪一条，不改写后放行。过检只挡照抄和改头换面的照抄，换一种说法转述的挡不住。

mod table;

use std::{
    collections::{BTreeSet, HashMap, HashSet},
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
/// 从稿件别处抄来的一截，不短于这么多字才计入总数；更短的多半是名称和常用词。
const COUNTED_PIECE: usize = 4;
/// 看稿件里多长的一片被带出去了。
const PASSAGE: u32 = 40;
/// 一片里最多几个字发出去过，不论怎么发的。常用字本来就会对上，所以放得比连续上限宽。
const MAX_GIVEN: usize = 30;
/// 夹字时，两个字之间最多隔几个字还算挨着。
const GAP: usize = 2;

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
            Self::Copied => "检索词和稿件连着相同的字太多，没有发出。请改用关键词。",
            Self::Reassembled => {
                "这条说法的几个检索词合起来带出的稿件原文太多，没有发出。请少用原句里的字。"
            }
            Self::Title => "检索词里有本书书名，没有发出。请去掉书名。",
            Self::Author => "检索词里有本书作者名，没有发出。请去掉作者名。",
        })
    }
}

impl std::error::Error for Blocked {}

/// 一个字单拿出来认不认得出是哪里的。U+2E80 以前的数字和字母表认不出。
fn telling(c: &char) -> bool {
    *c >= '\u{2E80}'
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
    /// 只留 [`telling`] 的字，逐字记账用。
    telling: Text,
    titles: Vec<Vec<char>>,
    authors: Vec<Vec<char>>,
}

impl Guard {
    pub fn new(paragraphs: &[&str], titles: &[&str], authors: &[&str]) -> Self {
        // 段落接着排：跨段抄的也是照抄。
        let manuscript: Vec<char> = paragraphs.iter().flat_map(|one| fold(one)).collect();
        let telling = manuscript.iter().copied().filter(telling).collect();
        Self {
            manuscript: Text::new(manuscript),
            telling: Text::new(telling),
            titles: names(titles),
            authors: names(authors),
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

    /// 和稿件连着相同的最长一截。
    fn longest(&self, query: &[char], from: usize) -> usize {
        let Some(&first) = query.get(from) else {
            return 0;
        };
        self.manuscript
            .places(first)
            .iter()
            .map(|&start| {
                self.manuscript.chars[start as usize..]
                    .iter()
                    .zip(&query[from..])
                    .take_while(|(a, b)| a == b)
                    .count()
            })
            .max()
            .unwrap_or(0)
    }

    /// 两边各允许隔 [`GAP`] 个字，最多能按先后对上多少个字。
    fn chain(&self, query: &[char]) -> usize {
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

    /// 这几条里从稿件各处抄走的、不短于 [`COUNTED_PIECE`] 的片段，去掉重复的以后一共多少字。
    fn pieces(&self, queries: &[&Vec<char>]) -> usize {
        let mut pieces = BTreeSet::new();
        for query in queries {
            let mut end = 0;
            for from in 0..query.len() {
                let length = self.longest(query, from);
                if length >= COUNTED_PIECE && from + length > end {
                    // 和前一截搭着的只算多出来的。
                    pieces.insert(query[from.max(end)..from + length].to_vec());
                    end = from + length;
                }
            }
        }
        pieces.iter().map(Vec::len).sum()
    }

    /// 这几条里出现过的字，在稿件里最长连着几个，一片 [`PASSAGE`] 个字里最多占几个。
    ///
    /// 只看字发没发出去，所以夹多宽、怎样换序、拆成几条都一样。
    fn given(&self, queries: &[&Vec<char>]) -> (usize, usize) {
        let sent: HashSet<char> = queries.iter().copied().flatten().copied().collect();
        let (mut run, mut longest, mut within, mut most) = (0, 0, 0, 0);
        let manuscript = &self.telling.chars;
        for (at, c) in manuscript.iter().enumerate() {
            let hit = sent.contains(c);
            run = if hit { run + 1 } else { 0 };
            within += usize::from(hit);
            if let Some(left) = at.checked_sub(PASSAGE as usize) {
                within -= usize::from(sent.contains(&manuscript[left]));
            }
            longest = longest.max(run);
            most = most.max(within);
        }
        (longest, most)
    }

    /// 稿件任何一片 [`PASSAGE`] 个字里，被这几条带出去的字最多有多少。
    ///
    /// 检索词里隔不过 [`GAP`] 个字的两个字，在稿件里也隔不过 [`GAP`] 个字，这两个字就算带出去了。
    /// 两边都不论先后，所以窄的夹字、隔字抽取、换序、倒写和拆成几条都记在同一本账上。
    fn exposed(&self, queries: &[&Vec<char>]) -> usize {
        let reach = GAP + 1;
        let mut pairs = BTreeSet::new();
        for query in queries {
            let query: Vec<char> = query.iter().copied().filter(telling).collect();
            for (i, &a) in query.iter().enumerate() {
                for &b in query[i + 1..].iter().take(reach) {
                    pairs.insert((a.min(b), a.max(b)));
                }
            }
        }
        let mut covered = BTreeSet::new();
        let manuscript = &self.telling.chars;
        for (a, b) in pairs {
            for &at in self.telling.places(a) {
                let here = at as usize;
                let start = here.saturating_sub(reach);
                let end = manuscript.len().min(here + reach + 1);
                for (near, &c) in (start..).zip(&manuscript[start..end]) {
                    if near != here && c == b {
                        covered.extend([at, near as u32]);
                    }
                }
            }
        }
        let covered: Vec<u32> = covered.into_iter().collect();
        let mut from = 0;
        let mut most = 0;
        for (to, &at) in covered.iter().enumerate() {
            while at - covered[from] >= PASSAGE {
                from += 1;
            }
            most = most.max(to - from + 1);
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
        let all: Vec<&Vec<char>> = self.sent.iter().chain([&folded]).collect();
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
        if (0..folded.len()).any(|from| guard.longest(&folded, from) > self.limit) {
            return Err(Blocked::Copied);
        }
        // 夹字的一句也可能拆在两条里发。
        let joined = self.sent.iter().flat_map(|one| {
            [
                [one.as_slice(), &folded].concat(),
                [&folded, one.as_slice()].concat(),
            ]
        });
        let (run, dense) = guard.given(&all);
        if joined
            .chain([folded.clone()])
            .any(|one| guard.chain(&one) > self.limit)
            || guard.pieces(&all) > self.limit
            || guard.exposed(&all) > self.limit
            || run > self.limit
            || dense > MAX_GIVEN
        {
            return Err(Blocked::Reassembled);
        }
        self.sent.push(folded);
        Ok(Cleared {
            text: text.to_owned(),
        })
    }
}

/// 要认的名字：整个的，加上按标点分开的各部分（主书名和副题、合著者、译名的姓）。
fn names(all: &[&str]) -> Vec<Vec<char>> {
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
        found.extend(parts.map(fold).filter(|part| part.len() >= 2));
    }
    found.into_iter().filter(|name| !name.is_empty()).collect()
}

/// 名字有没有被带出去。
fn leaks(name: &[char], queries: &[&Vec<char>], tokens: &[Vec<char>]) -> bool {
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
                .any(|(j, b)| i != j && spread(&[a.as_slice(), b.as_slice()].concat()))
    });
    spread_across
        || (1..name.len()).any(|cut| {
            let (front, rear) = name.split_at(cut);
            // 前后换了位置；三个字以上的，两半分在各处也认。
            holds(&[rear, front].concat())
                || name.len() > 2 && front.len().max(rear.len()) >= 2 && holds(front) && holds(rear)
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
        // 脚本里手写补的异体字。
        assert_eq!(
            fold("遊淨佔週佈託歎臥兇巖喫祕僱脣湧姪洩倖砲菸牀羣峯唸"),
            fold("游净占周布托叹卧凶岩吃秘雇唇涌侄泄幸炮烟床群峰念")
        );
    }

    #[test]
    fn words_of_a_foreign_title_are_not_blocked_one_by_one() {
        let found = names(&["The Old Lighthouse: A Memoir", "潮声 灯塔"]);
        assert!(found.contains(&fold("theoldlighthouse")));
        assert!(found.contains(&fold("灯塔")));
        assert!(!found.contains(&fold("old")));
    }
}
