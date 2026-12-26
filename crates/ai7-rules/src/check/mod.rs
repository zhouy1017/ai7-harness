//! 本地规则检查：段落、规则、字表和审阅标准进去，候选出来。
//!
//! 不调用模型，不生成标记。候选要经模型复审才给编辑看（ADR 0016）。与保留用法抵触的、
//! 本书容许的，收起并写明原因，不丢。同样的输入得到同样的结果。

mod names;
mod punctuation;
mod quotes;
mod rules;
mod tables;

pub(crate) use rules::{Precedence, taken};

use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    ops::Range,
};

use ai7_protocol::{
    ids::RuleId,
    position::Position,
    work::standard::{Level, ReviewStandard},
};
use ai7_text::Lexicon;

use crate::{
    Condition, Kind, Rules,
    context::{Context, Form, Paragraph, Spans, spans},
    level::{allows, effective},
    matching::{Text, conditions},
    repeat::{Duplicate, duplicates},
    tables::Table,
};

/// 哪一项检查。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Check {
    /// 引号、括号、书名号不成对。
    Unpaired,
    /// 逗号、顿号、分号、冒号、句号连着打了两个。
    Repeated,
    /// 中文里夹着半角标点。
    HalfWidth,
    /// 用连着的点或句号当省略号。
    DotsAsEllipsis,
    /// 省略号只有一半。
    ShortEllipsis,
    /// 用两个短横当破折号。
    HyphenAsDash,
    /// 用直角引号。
    CornerQuotes,
    /// 小数缺了前面的零。
    LeadingZero,
    /// 数值范围前一个数少了百分号或“万”“亿”。
    RangeUnit,
    /// 一个数里半角、全角数字混着。
    MixedDigits,
    /// 不在《通用规范汉字表》里的字。
    OffTable,
    /// 字形对照表里不推荐的字形。
    CharacterForm,
    /// 异形词。
    WordForm,
    /// 和本书多数地方的写法不一样。
    Inconsistent,
    /// 像是专名写错了一个字。
    ProperName,
    /// 本社盯住的词。
    WatchedWord,
    /// 词表条目规则里不用的写法。
    Word,
    /// 术语规则里不用的写法。
    Term,
}

const ALL: &[Level] = &[Level::Original, Level::Light, Level::Contemporary];
const EDITED: &[Level] = &[Level::Light, Level::Contemporary];
const STRICT: &[Level] = &[Level::Contemporary];

impl Check {
    /// 这一项在哪几档查。原貌保留的书只查本书自己前后不一致的和几乎肯定的错字。
    pub fn levels(self) -> &'static [Level] {
        match self {
            Self::Unpaired
            | Self::Repeated
            | Self::MixedDigits
            | Self::Inconsistent
            | Self::ProperName
            | Self::WatchedWord
            | Self::Word
            | Self::Term => ALL,
            Self::HalfWidth
            | Self::DotsAsEllipsis
            | Self::LeadingZero
            | Self::RangeUnit
            | Self::OffTable
            | Self::CharacterForm
            | Self::WordForm => EDITED,
            Self::ShortEllipsis | Self::HyphenAsDash | Self::CornerQuotes => STRICT,
        }
    }
}

/// 依据有多硬。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Strength {
    National,
    /// 国家推荐规范。
    Recommended,
    Dictionary,
    House,
}

/// 依据在哪里。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Basis {
    /// 程序自带的查法。
    Program,
    /// 字表的某一版里第几条，从 1 数。整张表作依据的（表外字）第几条是空的。
    Table {
        table: String,
        version: String,
        entry: Option<u32>,
    },
    Rule(RuleId),
    /// 主名单里的这个名称。
    Name(String),
}

/// 为什么收起。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Collapsed {
    /// 与这条保留用法抵触。
    Keep(RuleId),
    /// 这条规则推荐的正是这个写法。
    Preferred(RuleId),
    /// 本书审阅标准里写明容许。
    Allowed,
    /// 原貌保留的部分不按本社和书系的词表、术语改。
    Standard,
}

/// 一处候选。它不是发现，也不是标记。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub at: Position,
    pub original: String,
    /// 空的是只能提请核对。
    pub suggestion: Option<String>,
    pub check: Check,
    pub basis: Basis,
    pub strength: Option<Strength>,
    pub context: Context,
    /// 这一处按哪一档看的（FR-REF-067）。
    pub level: Level,
    /// 命中的边界落在一个词中间，可能只是碰巧。
    pub weak: bool,
    pub collapsed: Option<Collapsed>,
    /// 适用条件，或要复审的人知道的话。
    pub note: Option<String>,
}

/// 同一种写法、同一种语境的全部地方。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    pub original: String,
    pub suggestion: Option<String>,
    pub check: Check,
    pub basis: Basis,
    pub context: Context,
    /// 在 [`Report::candidates`] 里排第几，全部列出。
    pub places: Vec<usize>,
}

/// 没有收起的候选按写法和语境分组，先出现的在前。
pub fn group(candidates: &[Candidate]) -> Vec<Group> {
    let mut groups: Vec<Group> = Vec::new();
    let mut known = std::collections::HashMap::new();
    for (nth, one) in candidates.iter().enumerate() {
        if one.collapsed.is_some() {
            continue;
        }
        let key = (
            &one.original,
            &one.suggestion,
            one.check,
            &one.basis,
            one.context,
        );
        let at = *known.entry(key).or_insert_with(|| {
            groups.push(Group {
                original: one.original.clone(),
                suggestion: one.suggestion.clone(),
                check: one.check,
                basis: one.basis.clone(),
                context: one.context,
                places: Vec::new(),
            });
            groups.len() - 1
        });
        groups[at].places.push(nth);
    }
    groups
}

/// 一次检查要的东西。没有审阅标准就凑不出它，检查也就跑不起来。
#[derive(Debug, Clone, Copy)]
pub struct Job<'a> {
    /// 全书，按先后。
    pub paragraphs: &'a [Paragraph],
    pub standard: &'a ReviewStandard,
    pub rules: &'a Rules,
    pub tables: &'a [Table],
    /// 本书主名单。
    pub names: &'a [String],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    /// 按在书里的先后。
    pub candidates: Vec<Candidate>,
    pub duplicates: Vec<Duplicate>,
    /// 启用着但读不出来、没有用上的规则。
    pub unreadable: Vec<String>,
    /// 同一层里互相打架的两条规则，它们争的写法这次没有查。
    pub conflicts: Vec<(RuleId, RuleId)>,
    /// 被盖住的规则和盖住它的那一条。
    pub covered: Vec<(RuleId, RuleId)>,
    /// 用了哪些表的哪一版。
    pub tables: Vec<(String, String)>,
}

/// 一段和从它算出来的东西。
struct View<'a> {
    paragraph: &'a Paragraph,
    text: Text<'a>,
    spans: Spans,
    conditions: Vec<Condition>,
    /// 名称占的字节区间。
    names: Vec<Range<usize>>,
}

/// 查出来、还没有按标准过一遍的一处。
struct Raw {
    nth: usize,
    bytes: Range<usize>,
    suggestion: Option<String>,
    check: Check,
    basis: Basis,
    strength: Option<Strength>,
    note: Option<String>,
    /// 另一种写法是不是占了绝大多数：原貌保留的书里，只有这样的还要报。
    dominant: bool,
}

impl Raw {
    fn new(nth: usize, bytes: Range<usize>, check: Check) -> Self {
        Self {
            nth,
            bytes,
            suggestion: None,
            check,
            basis: Basis::Program,
            strength: None,
            note: None,
            dominant: false,
        }
    }
}

/// 扫全书。`cancelled` 每段问几次，取消了返回空的。
pub fn run(job: &Job<'_>, cancelled: &dyn Fn() -> bool) -> Option<Report> {
    let lexicon = Lexicon::new(job.names);
    let mut views = Vec::with_capacity(job.paragraphs.len());
    for paragraph in job.paragraphs {
        if cancelled() {
            return None;
        }
        let spans = spans(paragraph);
        let names = job
            .names
            .iter()
            .filter(|name| !name.is_empty())
            .flat_map(|name| {
                paragraph
                    .text
                    .match_indices(name.as_str())
                    .map(|(at, found)| at..at + found.len())
            })
            .collect();
        views.push(View {
            paragraph,
            text: Text::new(paragraph),
            conditions: conditions(paragraph, &spans),
            spans,
            names,
        });
    }

    let mut ruled = rules::scan(&views, job.rules, cancelled)?;
    let mut raw = std::mem::take(&mut ruled.raw);
    raw.extend(punctuation::scan(&views, cancelled)?);
    raw.extend(tables::scan(&views, job.tables, cancelled)?);
    raw.extend(names::scan(&views, job.names, &lexicon, cancelled)?);

    // 规则说过的那一处，字表不再重复说。
    let by_rule: HashSet<(usize, usize, usize)> = raw
        .iter()
        .filter(|one| matches!(one.basis, Basis::Rule(_)))
        .map(|one| (one.nth, one.bytes.start, one.bytes.end))
        .collect();
    let mut boundaries: BTreeMap<usize, BTreeSet<u32>> = BTreeMap::new();
    let mut candidates = Vec::new();
    for mut one in raw {
        if cancelled() {
            return None;
        }
        if matches!(one.basis, Basis::Table { .. })
            && by_rule.contains(&(one.nth, one.bytes.start, one.bytes.end))
        {
            continue;
        }
        let view = &views[one.nth];
        let inside_name = view
            .names
            .iter()
            .any(|name| name.start <= one.bytes.start && one.bytes.end <= name.end);
        let around = view.spans.at(one.bytes.start);
        let standard = effective(
            job.standard,
            view.paragraph.chapter,
            around,
            view.paragraph.form == Form::Quotation,
            view.paragraph.form == Form::Verse,
        );
        if !one.check.levels().contains(&standard.level) {
            // 原貌保留的书里，和多数写法不一样的仍然要报。
            if matches!(
                one.check,
                Check::WordForm | Check::CharacterForm | Check::HalfWidth
            ) && one.dominant
            {
                one.check = Check::Inconsistent;
            } else {
                continue;
            }
        }
        let original = view.paragraph.text[one.bytes.clone()].to_owned();
        let at = view.text.position(one.bytes.clone());
        let weak = matches!(
            one.basis,
            Basis::Table { entry: Some(_), .. } | Basis::Rule(_)
        ) && {
            let edges = boundaries.entry(one.nth).or_insert_with(|| {
                lexicon
                    .words(&view.paragraph.text)
                    .iter()
                    .flat_map(|word| [word.start, word.end])
                    .collect()
            });
            !edges.contains(&at.start) || !edges.contains(&at.end)
        };
        let collapsed = ruled
            .kept(one.nth, &one.bytes)
            .map(Collapsed::Keep)
            .or_else(|| {
                matches!(one.basis, Basis::Table { .. })
                    .then(|| ruled.preferred(one.nth, &one.bytes))
                    .flatten()
                    .map(Collapsed::Preferred)
            })
            .or_else(|| allows(&standard.allowed, &original).then_some(Collapsed::Allowed))
            .or_else(|| {
                // 盯住的词都是本社的表。
                (standard.level == Level::Original
                    && (one.check == Check::WatchedWord || ruled.is_above_book(&one.basis)))
                .then_some(Collapsed::Standard)
            });
        candidates.push((
            one.nth,
            Candidate {
                at,
                original,
                suggestion: one.suggestion,
                check: one.check,
                basis: one.basis,
                strength: one.strength,
                context: if inside_name { Context::Name } else { around },
                level: standard.level,
                weak,
                collapsed,
                note: one.note,
            },
        ));
    }
    candidates.sort_by_key(|(nth, one)| (*nth, one.at.start, one.at.end, one.check));

    Some(Report {
        candidates: candidates.into_iter().map(|(_, one)| one).collect(),
        duplicates: duplicates(job.paragraphs, cancelled)?,
        unreadable: job.rules.unreadable.clone(),
        conflicts: ruled.conflicts,
        covered: job
            .rules
            .covered
            .iter()
            .map(|one| (one.rule.id, one.by))
            .collect(),
        tables: job
            .tables
            .iter()
            .map(|one| (one.id.clone(), one.version.clone()))
            .collect(),
    })
}

/// 规则里“词表条目”这两种的名字，免得和检查项混淆。
fn check_of(kind: Kind) -> Check {
    if kind == Kind::Name {
        Check::Term
    } else {
        Check::Word
    }
}
