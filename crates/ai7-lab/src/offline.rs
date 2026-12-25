//! 段落配对、否定词和数字的离线实测（OQ-95）。不发任何调用。
//!
//! 旧稿用 T-302 拼出来的第一版，新稿由程序照固定的种子改，改的时候就记下每段的来处，这就是标准答案。
//! 否定词和数字的标注在 `offline/` 里，由代理先标、后跑。

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    ops::Range,
    path::Path,
    time::Instant,
};

use ai7_text::{KeywordKind, Lexicon, LinkKind, TextRange, pair, sentences};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    Error, Result,
    cli::{Args, usage},
    fields as f,
    materials::{is_name, read_paragraphs},
    report::{self, Metric, Plan, Report, metric},
    update::{Conclusion, parse_conclusions},
};

const NEGATIONS: &str = include_str!("../offline/negation.jsonl");
const NUMBERS: &str = include_str!("../offline/numbers.jsonl");
const MEASURES: &str = include_str!("../offline/measures.txt");

/// T-302 的一对成对改稿。
pub struct Pair {
    pub id: String,
    pub old: Vec<String>,
    pub new: Vec<String>,
    pub conclusions: Vec<Conclusion>,
    /// 新稿第 n 段来自旧稿哪几段。
    pub origin: Vec<Vec<usize>>,
}

impl Pair {
    pub fn read_all(directory: &Path) -> Result<Vec<Self>> {
        let entries = fs::read_dir(directory).map_err(|error| Error::io("读改稿目录", &error))?;
        let mut names: Vec<String> = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                Some(name.strip_suffix(".expected.json")?.to_owned())
            })
            .collect();
        names.sort();
        if names.is_empty() {
            return Err(usage("目录里没有成对改稿，用 tool.py build pair 拼"));
        }
        names
            .into_iter()
            .map(|id| Self::read(directory, id))
            .collect()
    }

    fn read(directory: &Path, id: String) -> Result<Self> {
        let bad = |what: &str| Error::new("LAB_BAD_LIST", format!("改稿 {what}"), "重新拼一次");
        if !is_name(&id) {
            return Err(bad("编号不对"));
        }
        let written = fs::read_to_string(directory.join(format!("{id}.expected.json")))
            .map_err(|error| Error::io("读旧结论", &error))?;
        let old = read_paragraphs(&directory.join(format!("{id}-old.txt")))?;
        let new = read_paragraphs(&directory.join(format!("{id}-new.txt")))?;
        let value: Value = serde_json::from_str(&written).map_err(|_| bad("答案读不懂"))?;
        let origin: Vec<Vec<usize>> = serde_json::from_value(value[f::NEW_TO_OLD].clone())
            .map_err(|_| bad("缺每段的来处"))?;
        if origin.len() != new.len() || origin.iter().flatten().any(|&at| at >= old.len()) {
            return Err(bad("的来处和段数对不上"));
        }
        Ok(Self {
            conclusions: parse_conclusions(&written)?,
            id,
            old,
            new,
            origin,
        })
    }
}

/// 旧段的结局，互不相交。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Tally {
    /// 有内容的旧段。
    all: u64,
    right: u64,
    /// 配到了不该配的段。
    wrong: u64,
    /// 配到了别处，但那里的文字和这段、或和该去的那段一模一样。
    twin: u64,
    /// 列为待重定位。
    unclear: u64,
    /// 该有去处却当成删了，或者只配上一部分。
    lost: u64,
}

impl Tally {
    fn add(&mut self, other: Self) {
        self.all += other.all;
        self.right += other.right;
        self.wrong += other.wrong;
        self.twin += other.twin;
        self.unclear += other.unclear;
        self.lost += other.lost;
    }
}

fn grade(old: &[String], new: &[String], origin: &[Vec<usize>], watched: &[usize]) -> Tally {
    graded(old, new, origin, watched).0
}

/// 照来处数配得对不对，并列出配错的旧段。`watched` 不空时只看这几个旧段。
fn graded(
    old: &[String],
    new: &[String],
    origin: &[Vec<usize>],
    watched: &[usize],
) -> (Tally, Vec<usize>) {
    let old_refs: Vec<&str> = old.iter().map(String::as_str).collect();
    let new_refs: Vec<&str> = new.iter().map(String::as_str).collect();
    let pairing = pair(&old_refs, &new_refs);
    let mut truth: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
    for (at, from) in origin.iter().enumerate() {
        for &old in from {
            truth.entry(old).or_default().insert(at);
        }
    }
    let watched: BTreeSet<usize> = watched.iter().copied().collect();
    let (mut tally, mut wrong) = (Tally::default(), Vec::new());
    for link in pairing.links() {
        for &at in &link.old {
            if old[at].trim().is_empty() || !watched.is_empty() && !watched.contains(&at) {
                continue;
            }
            tally.all += 1;
            let want = truth.get(&at).cloned().unwrap_or_default();
            let got: BTreeSet<usize> = match link.kind {
                LinkKind::Unclear => {
                    tally.unclear += 1;
                    continue;
                }
                LinkKind::Removed | LinkKind::Added => BTreeSet::new(),
                _ => link.new.iter().copied().collect(),
            };
            let same_words = |stray: &usize| {
                old[at] == new[*stray] || want.iter().any(|one| new[*one] == new[*stray])
            };
            let slot = if got == want {
                &mut tally.right
            } else if got.is_subset(&want) {
                &mut tally.lost
            } else if got.difference(&want).all(same_words) {
                &mut tally.twin
            } else {
                wrong.push(at);
                &mut tally.wrong
            };
            *slot += 1;
        }
    }
    (tally, wrong)
}

/// 固定种子，每次一样。
struct Dice(u64);

impl Dice {
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % limit.max(1) as u64) as usize
    }
}

/// 改好的新稿和每段的来处。
struct Revised {
    text: Vec<String>,
    origin: Vec<Vec<usize>>,
}

impl Revised {
    fn same(old: &[String]) -> Self {
        Self {
            text: old.to_vec(),
            origin: (0..old.len()).map(|at| vec![at]).collect(),
        }
    }

    fn grade(&self, old: &[String]) -> Tally {
        grade(old, &self.text, &self.origin, &[])
    }
}

/// 随机换掉 `percent` 的字，至少一个。换进来的字从这本书里取，标点不动。
fn garble(text: &str, percent: usize, letters: &[char], dice: &mut Dice) -> String {
    let mut chars: Vec<char> = text.chars().collect();
    let mut places: Vec<usize> = (0..chars.len())
        .filter(|&at| chars[at].is_alphanumeric())
        .collect();
    let count = (places.len() * percent).div_ceil(100).max(1);
    for _ in 0..count.min(places.len()) {
        let at = places.swap_remove(dice.below(places.len()));
        let old = chars[at];
        while chars[at] == old {
            chars[at] = letters[dice.below(letters.len())];
        }
    }
    chars.into_iter().collect()
}

struct Base {
    name: String,
    text: Vec<String>,
    chapters: Vec<Range<usize>>,
    letters: Vec<char>,
}

impl Base {
    fn words(&self, at: usize) -> usize {
        self.text[at]
            .chars()
            .filter(|c| c.is_alphanumeric())
            .count()
    }

    /// 有内容的段里每 `step` 段取一段，字数不少于 `least`。
    fn every(&self, step: usize, least: usize) -> Vec<usize> {
        let long = (0..self.text.len()).filter(|&at| self.words(at) >= least);
        long.skip(step / 2).step_by(step).collect()
    }

    /// 前三分之一处的一章挪到三分之二处。
    fn move_chapter(&self) -> Option<Revised> {
        let (from, to) = (self.chapters.len() / 3, self.chapters.len() * 2 / 3);
        if to <= from + 1 {
            return None;
        }
        let mut order: Vec<usize> = (0..self.text.len()).collect();
        let block: Vec<usize> = self.chapters[from].clone().collect();
        let before = self.chapters[to].start - block.len();
        order.drain(self.chapters[from].clone());
        order.splice(before..before, block);
        Some(self.ordered(&order))
    }

    /// 每十段挪一段，往后挪二十段。
    fn move_paragraphs(&self) -> Revised {
        let mut order: Vec<usize> = (0..self.text.len()).collect();
        for at in self.every(10, 1).into_iter().rev() {
            if at + 20 < order.len() {
                let one = order.remove(at);
                order.insert(at + 20, one);
            }
        }
        self.ordered(&order)
    }

    fn ordered(&self, order: &[usize]) -> Revised {
        Revised {
            text: order.iter().map(|&at| self.text[at].clone()).collect(),
            origin: order.iter().map(|&at| vec![at]).collect(),
        }
    }

    /// 每五段拆一段，从中间那句分开。
    fn split(&self) -> Revised {
        let chosen: BTreeSet<usize> = self.every(5, 20).into_iter().collect();
        let mut out = Revised {
            text: Vec::new(),
            origin: Vec::new(),
        };
        for (at, text) in self.text.iter().enumerate() {
            let cuts = sentences(text);
            let cut = cuts.get(cuts.len() / 2).filter(|cut| cut.start > 0);
            let halves = cut.filter(|_| chosen.contains(&at)).and_then(|cut| {
                let end = cuts.last()?.end;
                let front = TextRange::new(0, cut.start).slice(text).ok()?;
                Some((front, TextRange::new(cut.start, end).slice(text).ok()?))
            });
            let pieces = halves.map_or_else(|| vec![text.as_str()], |(a, b)| vec![a, b]);
            for piece in pieces {
                out.text.push(piece.to_owned());
                out.origin.push(vec![at]);
            }
        }
        out
    }

    /// 每五段并一段，和后面紧挨着的那段并。
    fn merge(&self) -> Revised {
        let chosen: BTreeSet<usize> = self.every(5, 1).into_iter().collect();
        let mut out = Revised {
            text: Vec::new(),
            origin: Vec::new(),
        };
        let mut joined = false;
        for (at, text) in self.text.iter().enumerate() {
            if joined {
                joined = false;
                continue;
            }
            let next = self.text.get(at + 1).filter(|next| !next.trim().is_empty());
            if let Some(next) = next.filter(|_| chosen.contains(&at)) {
                out.text.push(format!("{text}{next}"));
                out.origin.push(vec![at, at + 1]);
                joined = true;
            } else {
                out.text.push(text.clone());
                out.origin.push(vec![at]);
            }
        }
        out
    }

    /// 每十段抄一段，插到五段以后。原来的还在原处。
    fn repeat(&self) -> Revised {
        let mut out = Revised::same(&self.text);
        for at in self.every(10, 1).into_iter().rev() {
            let place = (at + 5).min(out.text.len());
            out.text.insert(place, self.text[at].clone());
            out.origin.insert(place, Vec::new());
        }
        out
    }

    /// 每三段改一段，换掉给定比例的字。
    fn rewrite(&self, percent: usize, dice: &mut Dice) -> (Revised, Vec<usize>) {
        let chosen = self.every(3, 8);
        let mut out = Revised::same(&self.text);
        for &at in &chosen {
            out.text[at] = garble(&self.text[at], percent, &self.letters, dice);
        }
        (out, chosen)
    }

    /// 每十段整段换成别的书里的一段。
    fn replace(&self, other: &Self) -> (Revised, Vec<usize>) {
        let chosen = self.every(10, 8);
        let mut out = Revised::same(&self.text);
        let fresh = other.every(1, 8);
        for (n, &at) in chosen.iter().enumerate() {
            out.text[at].clone_from(&other.text[fresh[n * 7 % fresh.len()]]);
            out.origin[at] = Vec::new();
        }
        (out, chosen)
    }

    /// 必测一：长得很像的两段挨在一起，互换位置，又都改了字。
    /// `apart` 是两段相差多少，`changed` 是互换以后各改多少。返回（旧稿，新稿，要看的旧段）。
    fn twins(
        &self,
        apart: usize,
        changed: usize,
        dice: &mut Dice,
    ) -> (Vec<String>, Revised, Vec<usize>) {
        let chosen: BTreeSet<usize> = self.every(12, 20).into_iter().collect();
        let (mut old, mut watched) = (Vec::new(), Vec::new());
        let mut new = Revised {
            text: Vec::new(),
            origin: Vec::new(),
        };
        for (at, text) in self.text.iter().enumerate() {
            let first = old.len();
            old.push(text.clone());
            if chosen.contains(&at) {
                let twin = garble(text, apart, &self.letters, dice);
                for (one, from) in [(&twin, first + 1), (text, first)] {
                    new.text.push(garble(one, changed, &self.letters, dice));
                    new.origin.push(vec![from]);
                }
                old.push(twin);
                watched.extend([first, first + 1]);
            } else {
                new.text.push(text.clone());
                new.origin.push(vec![first]);
            }
        }
        (old, new, watched)
    }

    /// 必测二：每一段都改。
    fn all_changed(&self, percent: usize, dice: &mut Dice) -> Revised {
        let mut out = Revised::same(&self.text);
        for text in out.text.iter_mut().filter(|text| !text.trim().is_empty()) {
            *text = garble(text, percent, &self.letters, dice);
        }
        out
    }
}

fn bases(directory: &Path) -> Result<Vec<Base>> {
    let entries = fs::read_dir(directory).map_err(|error| Error::io("读素材目录", &error))?;
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            Some(
                name.strip_suffix(&format!("-v1{}", f::ANSWERS_SUFFIX))?
                    .to_owned(),
            )
        })
        .collect();
    names.sort();
    if names.len() < 2 {
        return Err(usage("素材目录里至少要有两本书的第一版"));
    }
    names
        .into_iter()
        .map(|name| {
            let bad = || usage("素材读不懂，用 tool.py build 重新拼");
            let written =
                fs::read_to_string(directory.join(format!("{name}-v1{}", f::ANSWERS_SUFFIX)))
                    .map_err(|error| Error::io("读答案", &error))?;
            let value: Value = serde_json::from_str(&written).map_err(|_| bad())?;
            let text = read_paragraphs(&directory.join(format!("{name}-v1.txt")))?;
            let starts: Vec<usize> = value[f::CHAPTERS]
                .as_array()
                .ok_or_else(bad)?
                .iter()
                .filter_map(|one| Some(one[f::PARA].as_u64()? as usize))
                .collect();
            let ends = starts.iter().skip(1).copied().chain([text.len()]);
            let letters: BTreeSet<char> = text
                .iter()
                .flat_map(|one| one.chars())
                .filter(|c| c.is_alphabetic() && !c.is_ascii())
                .collect();
            Ok(Base {
                chapters: starts
                    .iter()
                    .copied()
                    .zip(ends)
                    .map(|(a, b)| a..b)
                    .collect(),
                letters: letters.into_iter().collect(),
                name,
                text,
            })
        })
        .collect()
}

fn share(part: u64, whole: u64) -> Value {
    if whole == 0 {
        return report::UNKNOWN.into();
    }
    ((part as f64 / whole as f64 * 1e4).round() / 1e4).into()
}

fn push_tally(out: &mut Report, key: &str, tally: Tally) {
    let basis = format!("旧段 {} 个", tally.all);
    for (name, count) in [
        ("配对·对", tally.right),
        ("配对·配错", tally.wrong),
        ("配对·配到同文", tally.twin),
        ("配对·待重定位", tally.unclear),
        ("配对·漏配", tally.lost),
    ] {
        out.metrics.push(Metric {
            key: key.to_owned(),
            ..metric(name, count, basis.clone())
        });
    }
    out.metrics.push(Metric {
        key: key.to_owned(),
        ..metric("配对·配错率", share(tally.wrong, tally.all), basis)
    });
}

fn pairing(directory: &Path, pairs: &[Pair], build: &str, out: &mut Report) -> Result<()> {
    let bases = bases(directory)?;
    let mut dice = Dice(304);
    let mut sums: BTreeMap<String, Tally> = BTreeMap::new();
    let mut add = |key: String, tally: Tally| sums.entry(key).or_default().add(tally);
    for (n, base) in bases.iter().enumerate() {
        let second = directory.join(format!("{}-v2.txt", base.name));
        if second.is_file() {
            let typos = Revised {
                text: read_paragraphs(&second)?,
                ..Revised::same(&base.text)
            };
            add("01 只改错字".into(), typos.grade(&base.text));
        }
        if let Some(moved) = base.move_chapter() {
            add("02 挪章".into(), moved.grade(&base.text));
        }
        add("03 挪段".into(), base.move_paragraphs().grade(&base.text));
        add("04 拆段".into(), base.split().grade(&base.text));
        add("05 并段".into(), base.merge().grade(&base.text));
        add("06 重复段".into(), base.repeat().grade(&base.text));
        let (replaced, chosen) = base.replace(&bases[(n + 1) % bases.len()]);
        let tally = grade(&base.text, &replaced.text, &replaced.origin, &chosen);
        add("07 整段换成别的内容".into(), tally);
        for percent in [10, 20, 30, 40, 50, 60, 70] {
            let (changed, chosen) = base.rewrite(percent, &mut dice);
            let tally = grade(&base.text, &changed.text, &changed.origin, &chosen);
            add(format!("08 换掉 {percent}% 的字"), tally);
        }
        for apart in [5, 10, 20, 30, 40] {
            for changed in [3, 10, 20] {
                let (old, new, watched) = base.twins(apart, changed, &mut dice);
                let tally = grade(&old, &new.text, &new.origin, &watched);
                add(
                    format!("09 相差 {apart}% 的两段互换又各改 {changed}%"),
                    tally,
                );
            }
        }
    }
    for (key, tally) in sums {
        push_tally(out, &key, tally);
    }
    for one in pairs {
        let (tally, wrong) = graded(&one.old, &one.new, &one.origin, &[]);
        push_tally(out, &format!("10 成对改稿 {}", one.id), tally);
        if !wrong.is_empty() {
            let ids = wrong.iter().map(|at| format!("{}.{at}", one.id));
            out.ids.insert(
                format!("成对改稿 {} 配错的旧段，从零数", one.id),
                ids.collect(),
            );
        }
    }

    let longest = bases
        .iter()
        .max_by_key(|base| base.text.iter().map(String::len).sum::<usize>());
    let Some(base) = longest else { return Ok(()) };
    let chars: usize = base.text.iter().map(|one| one.chars().count()).sum();
    for percent in [0, 10, 30] {
        // 0 是每段只改一个字。
        let new = base.all_changed(percent, &mut dice);
        let mut taken = Vec::new();
        for _ in 0..3 {
            let started = Instant::now();
            let old_refs: Vec<&str> = base.text.iter().map(String::as_str).collect();
            let new_refs: Vec<&str> = new.text.iter().map(String::as_str).collect();
            std::hint::black_box(pair(&old_refs, &new_refs));
            taken.push(started.elapsed().as_millis() as u64);
        }
        taken.sort_unstable();
        let how = if percent == 0 {
            "只改一个字".to_owned()
        } else {
            format!("改 {percent}% 的字")
        };
        let key = format!("11 整本每段{how}");
        push_tally(out, &key, new.grade(&base.text));
        out.metrics.push(Metric {
            key,
            ..metric(
                "配对用时毫秒",
                taken[1],
                format!("{chars} 字，{build}，三遍的中位数"),
            )
        });
    }
    Ok(())
}

#[derive(Deserialize)]
struct Labelled {
    id: String,
    text: String,
    range: (u32, u32),
    label: String,
}

impl Labelled {
    fn read(written: &str) -> Result<Vec<Self>> {
        let rows = written.lines().map(serde_json::from_str);
        rows.collect::<std::result::Result<_, _>>()
            .map_err(|_| usage("标注文件读不懂"))
    }

    fn at(&self) -> TextRange {
        TextRange::new(self.range.0, self.range.1)
    }

    fn holds(&self, ranges: &[TextRange]) -> bool {
        ranges
            .iter()
            .any(|one| one.start < self.range.1 && self.range.0 < one.end)
    }

    /// 把标的那几个字换成 `new` 以后的整句。
    fn with(&self, new: &str) -> Option<String> {
        let end = ai7_text::utf16_len(&self.text);
        let front = TextRange::new(0, self.range.0).slice(&self.text).ok()?;
        let rear = TextRange::new(self.range.1, end).slice(&self.text).ok()?;
        Some(format!("{front}{new}{rear}"))
    }
}

/// 一组是非判断：该认的认出几条，不该认的认了几条。
#[derive(Default)]
struct Marked {
    yes: u64,
    no: u64,
    missed: Vec<String>,
    extra: Vec<String>,
}

impl Marked {
    fn add(&mut self, id: &str, want: bool, got: bool) {
        *(if want { &mut self.yes } else { &mut self.no }) += 1;
        if want && !got {
            self.missed.push(id.to_owned());
        }
        if !want && got {
            self.extra.push(id.to_owned());
        }
    }

    fn push(self, out: &mut Report, key: &str) {
        for (name, ids, all) in [
            ("漏报", self.missed, self.yes),
            ("误报", self.extra, self.no),
        ] {
            if all == 0 {
                continue;
            }
            let basis = format!("{all} 条里 {} 条", ids.len());
            out.metrics.push(Metric {
                key: key.to_owned(),
                ..metric(name, ids.len(), basis.clone())
            });
            out.metrics.push(Metric {
                key: key.to_owned(),
                ..metric(&format!("{name}率"), share(ids.len() as u64, all), basis)
            });
            out.ids.insert(format!("{key} {name}"), ids);
        }
    }
}

/// 换一个数，字数不变。
fn other_number(text: &str) -> String {
    let swap = |c| match c {
        '一' => '三',
        '二' | '两' | '三' => '五',
        '四' => '七',
        '五' => '八',
        '六' => '九',
        '七' => '四',
        '八' | '九' => '六',
        '十' => '百',
        other => other,
    };
    text.chars().map(swap).collect()
}

/// 在离否定字和数字都远的小句里换一个字；没有这样的小句就不做。
fn elsewhere(text: &str) -> Option<String> {
    const KEEP_AWAY: &str = "不沒没未無无非别別勿否莫休毋弗〇零一二两三四五六七八九十百千万亿几";
    let mut from = 0;
    for clause in text.split_inclusive(|c: char| "，。；：！？、“”‘’『』".contains(c))
    {
        let plain = !clause
            .chars()
            .any(|c| KEEP_AWAY.contains(c) || c.is_ascii_digit());
        let words: Vec<(usize, char)> = clause
            .char_indices()
            .filter(|(_, c)| c.is_alphabetic())
            .collect();
        if plain && words.len() >= 4 {
            let (at, old) = words[words.len() / 2];
            let new = if old == '山' { '水' } else { '山' };
            let at = from + at;
            return Some(format!(
                "{}{new}{}",
                &text[..at],
                &text[at + old.len_utf8()..]
            ));
        }
        from += clause.len();
    }
    None
}

fn words(out: &mut Report) -> Result<()> {
    let lexicon = Lexicon::new(Vec::<String>::new());
    let touches = |old: &str, new: &str, kind: KeywordKind| {
        lexicon.touched(old, new).iter().any(|one| one.kind == kind)
    };
    for (what, written, kind) in [
        ("否定词", NEGATIONS, KeywordKind::Negation),
        ("数字", NUMBERS, KeywordKind::Number),
    ] {
        let negation = kind == KeywordKind::Negation;
        let (mut single, mut changed, mut calm) =
            (Marked::default(), Marked::default(), Marked::default());
        let mut doubtful = 0;
        for row in Labelled::read(written)? {
            // 没碰关键词的改动，两可的句子也能拿来试。
            if let Some(new) = elsewhere(&row.text) {
                calm.add(&row.id, false, touches(&row.text, &new, kind));
            }
            let want = match row.label.as_str() {
                "是" => true,
                "不是" => false,
                _ => {
                    doubtful += 1;
                    continue;
                }
            };
            let found = if negation {
                lexicon.negations(&row.text)
            } else {
                lexicon.numbers(&row.text)
            };
            single.add(&row.id, want, row.holds(&found));
            let word = row.at().slice(&row.text).unwrap_or_default();
            let new = if negation {
                String::new()
            } else {
                other_number(word)
            };
            if let Some(new) = row.with(&new) {
                // 只删否定字的，才说得清该不该认；固定的词少一个字就不成话，只数该认的。
                if want || !negation {
                    changed.add(&row.id, want, touches(&row.text, &new, kind));
                }
            }
        }
        single.push(out, &format!("{what}·单看一句"));
        let how = if negation {
            "删掉一个否定字"
        } else {
            "改掉一个数"
        };
        changed.push(out, &format!("{what}·{how}"));
        calm.push(out, &format!("{what}·改动没碰到"));
        out.metrics.push(Metric {
            key: what.to_owned(),
            ..metric("两可不计数的条数", doubtful, "标注时就定为两可")
        });
    }
    let mut unknown = Vec::new();
    let measures = MEASURES.trim();
    for word in measures.chars() {
        let sentence = |number: char| format!("他说起那{number}{word}的事。");
        if !touches(&sentence('三'), &sentence('五'), KeywordKind::Number) {
            unknown.push(word.to_string());
        }
    }
    let all = measures.chars().count();
    out.metrics.push(Metric {
        key: "三某改五某".into(),
        ..metric(
            "量词表里漏认的个数",
            unknown.len(),
            format!("常用量词 {all} 个，自拟短句"),
        )
    });
    out.ids.insert("漏认的量词".into(), unknown);
    Ok(())
}

pub(crate) fn command(args: &Args) -> Result<()> {
    let plan = Plan::read(&args.path("plan")?)?;
    let work = args.work()?;
    // 用时离了构建方式就没法看，程序自己认不出单个包开没开优化，由命令行说。
    let build = args.one("build")?;
    let pairs = Pair::read_all(&args.path("pairs")?)?;
    let locked_at = plan.lock(&work)?;
    let mut out = report::shell("offline", &plan, locked_at, None, "离线实测，没有调用");
    pairing(&args.path("manuscripts")?, &pairs, build, &mut out)?;
    words(&mut out)?;
    report::save(&args.path("out")?.join("offline.json"), &out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Base {
        let text: Vec<String> = (0..60u32)
            .map(|n| {
                let tell = |k: u32| char::from_u32(0x4e00 + n * 40 + k).unwrap();
                let half = |from| (from..from + 14).map(tell).collect::<String>();
                format!("{}。{}。", half(0), half(20))
            })
            .collect();
        Base {
            name: "own-x".into(),
            chapters: (0..6).map(|n| n * 10..n * 10 + 10).collect(),
            letters: ('\u{8000}'..'\u{8100}').collect(),
            text,
        }
    }

    #[test]
    fn grading_tells_wrong_from_lost_and_unclear() {
        let texts = |all: &[&str]| -> Vec<String> { all.iter().map(|s| s.to_string()).collect() };
        let old = texts(&["清晨的渡口停着两只旧木船。", "", "掌柜把账本锁进了柜子里。"]);
        let new = texts(&["掌柜把账本锁进了箱子里。"]);
        // 来处写对：一段对，一段本来就删了；空段不数。
        let all = grade(&old, &new, &[vec![2]], &[]);
        assert_eq!((all.all, all.right), (2, 2));
        // 故意把来处写反：配上的算配错，没配上的算漏配。
        let all = grade(&old, &new, &[vec![0]], &[]);
        assert_eq!((all.wrong, all.lost), (1, 1));
        // 章重写了、章名照旧：答案说章名没有来处，配上也不算配错。
        let heading = texts(&["第三章　旧事"]);
        assert_eq!(grade(&heading, &heading, &[vec![]], &[]).twin, 1);
        // 配到一模一样的另一处，不算配错。
        let copies = texts(&["掌柜把账本锁进了柜子里。", "掌柜把账本锁进了柜子里。"]);
        let all = grade(&old, &copies, &[vec![], vec![2]], &[2]);
        assert_eq!((all.all, all.wrong), (1, 0));
    }

    #[test]
    fn every_revision_accounts_for_every_old_paragraph() {
        let base = base();
        let mut dice = Dice(1);
        let whole = [
            base.move_chapter().unwrap(),
            base.move_paragraphs(),
            base.split(),
            base.merge(),
            base.repeat(),
            base.all_changed(10, &mut dice),
        ];
        for one in whole {
            assert_eq!(one.text.len(), one.origin.len());
            assert_ne!(one.text, base.text);
            let seen: BTreeSet<usize> = one.origin.iter().flatten().copied().collect();
            assert_eq!(seen.len(), base.text.len(), "每个旧段都有去处");
        }
        // 拆开的两半拼起来还是原文，一个字没丢。
        let split = base.split();
        assert!(split.text.len() > base.text.len());
        assert_eq!(split.text.concat(), base.text.concat());
        let (old, new, watched) = base.twins(20, 10, &mut dice);
        assert_eq!((old.len(), watched.len() % 2), (new.text.len(), 0));
        // 互换过：新稿里第一段来自旧稿的第二段。
        assert_eq!(new.origin[watched[0]], [watched[1]]);
    }

    #[test]
    fn garbling_changes_exactly_the_asked_share() {
        let letters: Vec<char> = ('\u{8000}'..'\u{8100}').collect();
        let text = "一二三四五六七八九十，甲乙丙丁戊己庚辛壬癸。";
        let new = garble(text, 25, &letters, &mut Dice(7));
        let changed = text
            .chars()
            .zip(new.chars())
            .filter(|(a, b)| a != b)
            .count();
        assert_eq!((changed, new.chars().count()), (5, text.chars().count()));
        assert!(new.contains('，') && new.ends_with('。'));
    }

    #[test]
    fn labels_point_at_what_they_say() {
        for (written, letters) in [
            (NEGATIONS, "不没未无非别勿否莫休毋弗"),
            (NUMBERS, "一二两三四五六七八九十"),
        ] {
            let rows = Labelled::read(written).unwrap();
            assert!(rows.len() >= 150);
            for row in rows {
                let word = row.at().slice(&row.text).unwrap();
                assert!(word.chars().all(|c| letters.contains(c)), "{}", row.id);
                assert!(["是", "不是", "两可"].contains(&row.label.as_str()));
            }
        }
        let distinct: BTreeSet<char> = MEASURES.trim().chars().collect();
        assert_eq!(distinct.len(), MEASURES.trim().chars().count());
    }

    #[test]
    fn a_change_elsewhere_stays_away_from_keywords() {
        let new = elsewhere("他不肯去，船在渡口停着。").unwrap();
        assert!(new.starts_with("他不肯去，") && new != "他不肯去，船在渡口停着。");
        assert_eq!(elsewhere("他不肯去。"), None);
    }
}
