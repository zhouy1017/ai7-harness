//! 把现在的稿件、标记和原件重读出来的稿件对起来，排成 [`Item`] 和要写的批注。

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ops::Range,
};

use ai7_protocol::{
    ids::{MarkId, ParagraphId},
    ops::{
        import::RevisionChoice,
        manuscript::{Anchored, Part},
        marks::{MarkKind, MarkSource, MarkState, ModelTier},
    },
};
use ai7_text::{fingerprint, utf16_len};

use super::{
    Entry, Failed, LeftOut, Mark, Request, Written,
    plan::{self, Current, Ed, Item, Marker, What, characters},
    units::{Tok, model_key},
    write::Signer,
};
use crate::{
    import::{Annotation, Manuscript},
    model::{Document, Inline, Laid},
};

/// 编辑自己署的名。
const EDITOR: &str = "编辑";
/// 批注号落在这一段里：避开别的软件从小往大编的号。
const LOW: u32 = 0x1000_0000;
const HIGH: u32 = 0x7FFF_FFFE;

/// 原件这一边。
pub(super) struct Original<'a> {
    pub doc: &'a Document,
    pub base: &'a Manuscript,
    pub toks: &'a [Tok],
    /// 每个原件段落的记号。
    pub tokens: &'a [Range<usize>],
    /// 两个原件段落在 XML 里是不是紧挨着的兄弟。
    pub adjacent: &'a dyn Fn(usize, usize) -> bool,
}

/// 要写进文件的一条批注。
#[derive(Debug, Clone)]
pub(super) struct Comment {
    pub number: u32,
    /// 回的是哪一条：号和段号。
    pub parent: Option<String>,
    pub signer: String,
    pub date: String,
    pub text: String,
    pub resolved: bool,
    /// 导出账里的第几行。
    pub row: usize,
}

/// 不挨着任何改动段落的几段新段落，放在某一段前面或后面。
pub(super) struct Insertion {
    pub paragraph: usize,
    pub after: bool,
    /// 新段落在表格外面，而挨着它的那一段在表格里。
    pub outside_table: bool,
    pub items: Vec<Item>,
}

/// 稿件里应该读出来的一段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Expected {
    pub part: Part,
    pub text: String,
    pub level: u32,
}

#[derive(Default)]
pub(super) struct Composed {
    pub items: Vec<Item>,
    /// 排记号时按原件单元一块块放着，记号往块里加，最后才接成 `items`。
    chunks: Vec<Vec<Item>>,
    /// 现稿第几段在第几块。
    home: HashMap<usize, usize>,
    pub insertions: Vec<Insertion>,
    /// 这个原件段落里原有的修订要收拾掉。
    pub strip: Vec<bool>,
    pub signers: Vec<Signer>,
    pub comments: Vec<Comment>,
    pub dropped: HashSet<String>,
    pub replies: HashMap<String, Vec<u32>>,
    /// 原有批注改成已解决或者重新打开：段号到状态。
    pub done: Vec<(usize, bool)>,
    pub ledger: Vec<Entry>,
    pub suggestions: u32,
    pub edits: u32,
    pub left_out: Vec<(MarkId, LeftOut)>,
    pub number: String,
    /// 全部接受以后应该是什么。
    pub accepted: Vec<Expected>,
    /// 不把编辑改过的地方记成修订时，全部拒绝以后应该是什么。
    pub unsuggested: Vec<Expected>,
    /// 现在稿件里的图和注号。
    pub anchors: Vec<String>,
}

impl Composed {
    /// 这一段所在的那一块；不挨着原件段落的新段不在任何一块里。
    fn chunk(&mut self, current: usize) -> Option<&mut Vec<Item>> {
        let at = *self.home.get(&current)?;
        self.chunks.get_mut(at)
    }
}

fn entry_name(source: &MarkSource) -> String {
    match source {
        MarkSource::Editor => EDITOR.to_string(),
        MarkSource::Model { tier, .. } => match tier {
            Some(ModelTier::Low) => "AI7（低档模型）",
            Some(ModelTier::Medium) => "AI7（中档模型）",
            Some(ModelTier::High) => "AI7（高档模型）",
            None => "AI7（模型）",
        }
        .to_string(),
        MarkSource::Author { name } if name.is_empty() => "作者".to_string(),
        MarkSource::Author { name } => name.clone(),
    }
}

/// Unix 秒写成 Word 用的时间。
pub(super) fn time(at: i64) -> String {
    let (days, seconds) = (at.div_euclid(86_400), at.rem_euclid(86_400));
    // 公历换算：以三月为一年的开头，四百年一轮。
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day = z.rem_euclid(146_097);
    let year = (day - day / 1460 + day / 36524 - day / 146_096) / 365;
    let of_year = day - (365 * year + year / 4 - year / 100);
    let month = (5 * of_year + 2) / 153;
    let date = of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = year + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{date:02}T{:02}:{:02}:{:02}Z",
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60
    )
}

/// 导出号：由原件、稿子、标记和选项算出，同样的东西号相同。
fn export_number(request: &Request<'_>) -> String {
    let mut sum = fingerprint(&format!(
        "{:?}{:?}",
        request.options,
        request.choice == RevisionChoice::AsMarks
    ));
    let mut add = |text: &str| sum = fingerprint(&format!("{sum:032x}{text}"));
    let original = request.original;
    let halves = original.chunks(1 << 16).map(|chunk| {
        let spelled: String = chunk.iter().map(|&byte| char::from(byte)).collect();
        fingerprint(&spelled)
    });
    add(&halves
        .fold(0_u128, |all, one| all.rotate_left(7) ^ one)
        .to_string());
    for one in request.paragraphs {
        add(&format!(
            "{}{}{:?}{}",
            one.id, one.level, one.anchors, one.text
        ));
    }
    for one in request.marks {
        add(&format!(
            "{}{:?}{:?}{}{}{}{:?}{:?}{:?}",
            one.id,
            one.kind,
            one.state,
            one.paragraph,
            one.start,
            one.end,
            one.replacement,
            one.body,
            one.replies
        ));
    }
    format!("{sum:032x}")
}

/// 取过的号。
struct Numbers(HashSet<u32>);

impl Numbers {
    fn new(doc: &Document) -> Self {
        let decimal = doc.comments.iter().filter_map(|one| one.id.parse().ok());
        let hex = doc
            .comments
            .iter()
            .flat_map(|one| [&one.para_id, &one.durable_id])
            .chain(doc.paragraphs.iter().map(|one| &one.para_id))
            .filter_map(|one| u32::from_str_radix(one.as_deref()?, 16).ok());
        Self(decimal.chain(hex).collect())
    }

    fn take(&mut self, of: &str) -> u32 {
        let span = u128::from(HIGH - LOW + 1);
        let mut number = LOW + (fingerprint(of) % span) as u32;
        while !self.0.insert(number) {
            number = if number >= HIGH { LOW } else { number + 1 };
        }
        number
    }
}

/// 现稿一段里的锚点：第几个字以前、是什么。
type Placed = Vec<(usize, String)>;

struct Work<'a> {
    request: &'a Request<'a>,
    original: &'a Original<'a>,
    /// 现稿每一段对着原件稿件里的第几段。
    base_of: Vec<Option<usize>>,
    anchors: Vec<Placed>,
    index: HashMap<ParagraphId, usize>,
    /// 原件稿件里每一段属于第几个单元。
    unit_of: Vec<usize>,
    units: Vec<Unit>,
}

/// 原件里连在一起的几个段落，和稿件里由它们排出来的几段。
struct Unit {
    paragraphs: Vec<usize>,
    laids: Range<usize>,
}

impl Unit {
    fn tokens(&self, original: &Original<'_>) -> Range<usize> {
        let first = self.paragraphs[0];
        let last = self.paragraphs[self.paragraphs.len() - 1];
        original.tokens[first].start..original.tokens[last].end
    }
}

/// 原件稿件里的段落按共用的原件段落归成单元。
pub(super) fn units_of(base: &[Laid]) -> Vec<(Vec<usize>, Range<usize>)> {
    let mut all: Vec<(Vec<usize>, Range<usize>)> = Vec::new();
    for (at, laid) in base.iter().enumerate() {
        match all.last_mut() {
            Some((paragraphs, laids))
                if laid
                    .from
                    .first()
                    .is_some_and(|first| paragraphs.last().is_some_and(|last| first <= last)) =>
            {
                laids.end = at + 1;
                for &one in &laid.from {
                    if paragraphs.last().is_some_and(|&last| one > last) {
                        paragraphs.push(one);
                    }
                }
            }
            _ => all.push((laid.from.clone(), at..at + 1)),
        }
    }
    all
}

impl Work<'_> {
    fn level(&self, current: usize) -> u32 {
        self.request.paragraphs[current].level
    }

    /// `two` 是不是和 `one` 同一个原件段落切出来的下一截；是的话中间空不空着一个软回车。
    fn joined(&self, one: usize, two: usize) -> Option<bool> {
        let (first, second) = (self.base_of[one]?, self.base_of[two]?);
        let laid = &self.original.base.paragraphs;
        let (before, after) = (&laid[first], &laid[second]);
        let same = second == first + 1
            && after.place.piece == before.place.piece + 1
            && (after.part, after.place.number) == (before.part, before.place.number)
            && self.level(one) == self.level(two);
        let end = before.place.starts_at + utf16_len(&before.text);
        same.then(|| after.place.starts_at == end + 1)
    }

    /// 现稿这几段排成记号。
    fn current(&self, all: &[usize], moved: &HashSet<usize>, orig: &[usize]) -> Vec<Current> {
        // 同一个位置上的几个锚点，照原件里的先后排。
        let mut rank = HashMap::new();
        for (nth, &token) in orig.iter().enumerate() {
            if let Tok::Anchor(key) = &self.original.toks[token] {
                rank.entry(key.clone()).or_insert(nth);
            }
        }
        let mut out = Vec::new();
        for (nth, &current) in all.iter().enumerate() {
            let paragraph = &self.request.paragraphs[current];
            let level = paragraph.level;
            let mut push = |tok, at| {
                out.push(Current {
                    tok,
                    at: (current, at),
                    level,
                });
            };
            let length = paragraph.text.chars().count();
            if moved.contains(&current) {
                push(Tok::Moved(current), 0);
                push(Tok::Break, length);
                continue;
            }
            let mut anchors = self.anchors[current].clone();
            anchors.sort_by_key(|(at, key)| (*at, rank.get(key).copied().unwrap_or(usize::MAX)));
            let mut anchors = anchors.into_iter().peekable();
            for (at, one) in paragraph.text.chars().enumerate() {
                while let Some((_, key)) = anchors.next_if(|one| one.0 <= at) {
                    push(Tok::Anchor(key), at);
                }
                push(Tok::Char(one), at);
            }
            for (_, key) in anchors {
                push(Tok::Anchor(key), length);
            }
            match all
                .get(nth + 1)
                .and_then(|&next| self.joined(current, next))
            {
                Some(true) => push(Tok::Char('\n'), length),
                Some(false) => {}
                None => push(Tok::Break, length),
            }
        }
        out
    }

    fn compare(
        &self,
        orig: &[usize],
        current: &[Current],
        deletable: &HashSet<usize>,
    ) -> Vec<Item> {
        let old: Vec<_> = orig
            .iter()
            .map(|&token| (token, self.original.toks[token].clone()))
            .collect();
        plan::compare(&old, current, |token| deletable.contains(&token))
    }
}

pub(super) fn compose(request: &Request<'_>, original: &Original<'_>) -> Result<Composed, Failed> {
    let base = &original.base.paragraphs;
    let doc = original.doc;
    let options = request.options;
    let marked = request.choice == RevisionChoice::AsMarks;
    let strip_all = !options.show_edits || marked && !options.suggestions;

    // 原件这一边：按单元归好，按位置找得到。
    let mut unit_of = vec![0; base.len()];
    let units: Vec<Unit> = units_of(base)
        .into_iter()
        .enumerate()
        .map(|(nth, (paragraphs, laids))| {
            unit_of[laids.clone()].fill(nth);
            Unit { paragraphs, laids }
        })
        .collect();
    let places: HashMap<_, _> = base
        .iter()
        .enumerate()
        .map(|(at, one)| ((one.part, one.place.number, one.place.piece), at))
        .collect();

    // 现稿这一边。
    let mut index = HashMap::new();
    for (at, paragraph) in request.paragraphs.iter().enumerate() {
        if index.insert(paragraph.id, at).is_some() {
            return Err(Failed::broken("稿件里有两段用了同一个段号"));
        }
    }
    let mut base_of = vec![None; request.paragraphs.len()];
    let mut note_ids: HashMap<ParagraphId, usize> = HashMap::new();
    for origin in request.origins {
        let key = (origin.part, origin.number, origin.piece);
        let found = places
            .get(&key)
            .copied()
            .filter(|&at| base[at].place.starts_at == origin.starts_at);
        let Some(at) = found else {
            return Err(Failed::original("原件重读出来的段落和导入时记的对不上"));
        };
        note_ids.insert(origin.paragraph, at);
        if let Some(&current) = index.get(&origin.paragraph) {
            if request.paragraphs[current].part != origin.part {
                return Err(Failed::broken("有一段换了地方：正文和注文之间不能挪"));
            }
            base_of[current].get_or_insert(at);
        }
    }

    let mut anchors: Vec<Placed> = Vec::with_capacity(request.paragraphs.len());
    for paragraph in request.paragraphs {
        let mut placed = Placed::new();
        for anchor in &paragraph.anchors {
            let key = match &anchor.what {
                Anchored::Note { note } => {
                    let paragraph = note_ids
                        .get(note)
                        .map(|&at| &doc.paragraphs[base[at].from[0]]);
                    let Some((part, Some(id))) =
                        paragraph.map(|one| (one.part, one.note.as_deref()))
                    else {
                        return Err(Failed::broken("有一处注号找不到它的注文"));
                    };
                    let kind = if part == Part::Endnote { 'e' } else { 'f' };
                    Some(format!("n:{kind}:{id}"))
                }
                Anchored::Image { source, .. } => Some(format!("i:{source}")),
                Anchored::Other { source } => Some(format!("o:{source}")),
                _ => None,
            };
            if let Some(key) = key {
                placed.push((characters(&paragraph.text, anchor.at), key));
            }
        }
        anchors.push(placed);
    }

    let work = Work {
        request,
        original,
        base_of,
        anchors,
        index,
        unit_of,
        units,
    };
    work.compose(strip_all, marked)
}

/// 一条要写的批注和它的回复。
struct Thread<'a> {
    mark: &'a Mark,
    /// 起点和终点：现稿第几段第几个字。
    from: (usize, usize),
    to: (usize, usize),
    /// 改成批注的建议。
    text: String,
}

impl Work<'_> {
    #[allow(clippy::too_many_lines)]
    fn compose(&self, strip_all: bool, marked: bool) -> Result<Composed, Failed> {
        let request = self.request;
        let original = self.original;
        let options = request.options;
        let doc = original.doc;
        let base = &original.base.paragraphs;
        let mut out = Composed {
            number: export_number(request),
            signers: vec![Signer {
                name: EDITOR.to_string(),
                date: time(request.at),
            }],
            strip: vec![strip_all; doc.paragraphs.len()],
            ..Default::default()
        };
        let characters_of =
            |current: usize, at: u32| characters(&request.paragraphs[current].text, at);

        // 标记分开：原件自带的批注、按修订写的说明、要写的建议和批注。
        let mut suggestions: Vec<(usize, usize, usize, &Mark)> = Vec::new();
        let mut threads: Vec<Thread<'_>> = Vec::new();
        let mut echoes: Vec<Thread<'_>> = Vec::new();
        let mut used = HashSet::new();
        let mut kept = HashSet::new();
        for mark in request.marks {
            let wanted = match mark.kind {
                MarkKind::Suggestion => mark.state == MarkState::Open,
                MarkKind::Comment | MarkKind::Note => {
                    matches!(mark.state, MarkState::Open | MarkState::Resolved)
                }
                MarkKind::Highlight => false,
            };
            if !wanted {
                continue;
            }
            let found = self.index.get(&mark.paragraph).filter(|_| mark.placed);
            let Some(&current) = found else {
                // 挂不上地方的原作者批注没法改写，原件里那一条照留。
                if let (MarkKind::Comment, MarkSource::Author { name }) = (mark.kind, &mark.source)
                    && marked
                {
                    let body = mark.body.as_deref().unwrap_or_default();
                    let all = original.base.comments.iter().enumerate();
                    let same = all
                        .filter(|one| one.1.body == body && one.1.author == *name)
                        .find(|one| !used.contains(&one.0));
                    if let Some((at, annotation)) = same {
                        used.insert(at);
                        kept.extend(annotation.comment);
                    }
                }
                out.left_out.push((mark.id, LeftOut::NoParagraph));
                continue;
            };
            let start = characters_of(current, mark.start);
            let end = characters_of(current, mark.end).max(start);
            let thread = |text: String| Thread {
                mark,
                from: (current, start),
                to: (current, end),
                text,
            };
            let body = mark.body.clone().unwrap_or_default();
            match (mark.kind, &mark.source) {
                (MarkKind::Suggestion, _) if options.suggestions => {
                    suggestions.push((current, start, end, mark));
                }
                (MarkKind::Comment, MarkSource::Author { name }) if marked => {
                    let same = |one: &(usize, &Annotation)| {
                        one.1.body == body && one.1.author == *name && !used.contains(&one.0)
                    };
                    let here = self.base_of[current];
                    let all = original.base.comments.iter().enumerate();
                    let found = all
                        .clone()
                        .filter(|one| same(one))
                        .find(|one| Some(one.1.paragraph) == here)
                        .or_else(|| all.clone().find(|one| same(one)));
                    match found {
                        Some((at, annotation)) => {
                            used.insert(at);
                            match annotation.comment {
                                Some(of) => {
                                    kept.insert(of);
                                    if options.comments
                                        && annotation.part_of.is_none_or(|p| p.0 == 1)
                                    {
                                        self.original_thread(&mut out, mark, of, annotation);
                                    }
                                }
                                None if options.comments => echoes.push(thread(body)),
                                None => {}
                            }
                        }
                        None if options.comments => threads.push(thread(body)),
                        None => {}
                    }
                }
                (MarkKind::Comment, _) if options.comments => threads.push(thread(body)),
                (MarkKind::Note, _) if options.notes => {
                    threads.push(thread(format!("备注：{body}")));
                }
                _ => {}
            }
        }

        // 删掉了的原有批注。
        let annotated: HashSet<usize> = original
            .base
            .comments
            .iter()
            .filter_map(|one| one.comment)
            .collect();
        for (at, comment) in doc.comments.iter().enumerate() {
            let mut top = at;
            for _ in 0..doc.comments.len() {
                match doc.comments[top].parent {
                    Some(parent) => top = parent,
                    None => break,
                }
            }
            let gone = marked && annotated.contains(&top) && !kept.contains(&top);
            if !options.comments && !options.notes || !options.comments || gone {
                out.dropped.insert(comment.id.clone());
            }
        }

        // 重叠的建议：先来的写成修订，后来的改成批注。
        suggestions.sort_by_key(|one| (one.0, one.1, one.3.at, one.3.id));
        let mut accepted: Vec<(usize, usize, usize, &Mark)> = Vec::new();
        for one in suggestions {
            let (current, start, end, mark) = one;
            let clash = accepted
                .iter()
                .rev()
                .take_while(|other| other.0 == current)
                .any(|other| start == other.1 || start < other.2 && other.1 < end);
            if !clash {
                accepted.push(one);
                continue;
            }
            if !options.comments {
                out.left_out.push((mark.id, LeftOut::Overlapping));
                continue;
            }
            out.left_out.push((mark.id, LeftOut::AsComment));
            let replacement = mark.replacement.clone().unwrap_or_default();
            let what = match replacement.is_empty() {
                true => "建议删掉这几个字。".to_string(),
                false => format!("建议改为“{replacement}”。"),
            };
            threads.push(Thread {
                mark,
                from: (current, start),
                to: (current, end),
                text: what + mark.body.as_deref().unwrap_or_default(),
            });
        }
        for &(current, start, end, mark) in &accepted {
            if let Some(body) = mark.body.as_ref().filter(|body| !body.is_empty())
                && options.comments
            {
                threads.push(Thread {
                    mark,
                    from: (current, start),
                    to: (current, end),
                    text: body.clone(),
                });
            }
        }

        // 原位置没挪的段。
        let weights: Vec<(usize, usize)> = self
            .base_of
            .iter()
            .enumerate()
            .filter_map(|(current, base)| Some((current, (*base)?)))
            .collect();
        let chosen = plan::in_order(
            &weights
                .iter()
                .map(|&(current, at)| {
                    let paragraph = &request.paragraphs[current];
                    // 带图带注的尽量留在原处。
                    let weight =
                        paragraph.text.len() as u64 + 1 + 100_000 * paragraph.anchors.len() as u64;
                    (at, weight)
                })
                .collect::<Vec<_>>(),
        );
        let mut in_place = vec![None; request.paragraphs.len()];
        let mut moved = HashSet::new();
        for (nth, &(current, at)) in weights.iter().enumerate() {
            match chosen.contains(&nth) {
                true => in_place[current] = Some(at),
                false => {
                    moved.insert(current);
                }
            }
        }

        // 每个单元手里有哪几段，后面跟着哪几段新的。
        let count = self.units.len();
        let mut owners = vec![Vec::new(); count];
        let mut extras = vec![Vec::new(); count];
        let mut heads: BTreeMap<u8, Vec<usize>> = BTreeMap::new();
        let rank = |part: Part| match part {
            Part::Body => 0_u8,
            Part::Footnote => 1,
            Part::Endnote => 2,
        };
        let mut last: HashMap<u8, usize> = HashMap::new();
        for (current, paragraph) in request.paragraphs.iter().enumerate() {
            let part = rank(paragraph.part);
            match in_place[current] {
                Some(at) => {
                    let unit = self.unit_of[at];
                    owners[unit].push(current);
                    last.insert(part, unit);
                }
                None => match last.get(&part) {
                    Some(&unit) => extras[unit].push(current),
                    None => heads.entry(part).or_default().push(current),
                },
            }
        }

        let part_of = |unit: &Unit| rank(doc.paragraphs[unit.paragraphs[0]].part);
        let mut needs = vec![false; request.paragraphs.len()];
        for one in &accepted {
            needs[one.0] = true;
        }
        for one in &threads {
            needs[one.from.0] = true;
            needs[one.to.0] = true;
        }
        let dirty: Vec<bool> = (0..count)
            .map(|at| {
                let unit = &self.units[at];
                let mine = &owners[at];
                let changed = mine.len() != unit.laids.len()
                    || mine.iter().zip(unit.laids.clone()).any(|(&current, laid)| {
                        let paragraph = &request.paragraphs[current];
                        let one = &base[laid];
                        let mut keys: Vec<(u32, String)> = one
                            .anchors
                            .iter()
                            .filter_map(|(at, anchor)| Some((*at, model_key(anchor)?)))
                            .collect();
                        keys.sort();
                        let mut now: Vec<(u32, String)> = self.anchors[current]
                            .iter()
                            .map(|(at, key)| {
                                let text = paragraph.text.chars().take(*at).collect::<String>();
                                (utf16_len(&text), key.clone())
                            })
                            .collect();
                        now.sort();
                        in_place[current] != Some(laid)
                            || paragraph.text != one.text
                            || paragraph.level != one.level
                            || keys != now
                    })
                    || mine.windows(2).any(|two| two[1] != two[0] + 1);
                if marked {
                    changed
                        || self.differs(at, mine, &accepted, strip_all)
                        || mine.iter().any(|&current| {
                            threads
                                .iter()
                                .any(|one| one.from.0 == current || one.to.0 == current)
                        })
                } else {
                    changed || mine.iter().any(|&current| needs[current])
                }
            })
            .collect();

        // AI7 按作者的修订写的说明：那一段没动，修订原样还在，不用再写。
        for echo in echoes {
            let unit = self.base_of[echo.from.0].map(|at| self.unit_of[at]);
            if unit.is_none_or(|unit| dirty[unit]) {
                threads.push(echo);
            }
        }

        // 相邻的改动单元能不能连着比：有一边整个没了，才可能是拆段并段。
        let adjacent = |one: usize, two: usize| {
            let (first, second) = (&self.units[one], &self.units[two]);
            part_of(first) == part_of(second)
                && (original.adjacent)(
                    first.paragraphs[first.paragraphs.len() - 1],
                    second.paragraphs[0],
                )
        };
        let followed: Vec<bool> = extras.iter().map(|one| !one.is_empty()).collect();
        let glued = |one: usize, two: usize| {
            dirty[one]
                && dirty[two]
                && adjacent(one, two)
                && (owners[one].is_empty() && !followed[one] || owners[two].is_empty())
        };
        // 排在没动的单元后面的新段：能并进下一个改动单元的并进去，不能的单独插。
        let mut prefix = vec![Vec::new(); count];
        let mut lone: Vec<(usize, bool, Vec<usize>)> = Vec::new();
        for at in 0..count {
            // 表格最后一段后面的表外新段：插在整张表后面，改没改过那一段都一样。
            let cell = |one: usize| doc.paragraphs[one].cell;
            let tail = self.units[at].paragraphs.last().copied().and_then(cell);
            let leaves = at + 1 == count || cell(self.units[at + 1].paragraphs[0]).is_none();
            if dirty[at] && tail.is_some() && leaves {
                let stay = extras[at]
                    .iter()
                    .rposition(|&one| request.paragraphs[one].cell.is_some())
                    .map_or(0, |last| last + 1);
                let out_of_table = extras[at].split_off(stay);
                if !out_of_table.is_empty() {
                    lone.push((at, true, out_of_table));
                }
            }
            if !dirty[at] && !extras[at].is_empty() {
                let next = at + 1;
                if next < count && dirty[next] && adjacent(at, next) {
                    prefix[next] = std::mem::take(&mut extras[at]);
                } else {
                    lone.push((at, true, std::mem::take(&mut extras[at])));
                }
            }
        }
        for (part, head) in heads {
            let Some(first) = (0..count).find(|&at| part_of(&self.units[at]) == part) else {
                return Err(Failed::broken("新段落没有地方放"));
            };
            match dirty[first] {
                true => prefix[first].splice(0..0, head).for_each(drop),
                false => lone.push((first, false, head)),
            }
        }

        let mut at = 0;
        while at < count {
            let unit = &self.units[at];
            if !dirty[at] {
                let kept = unit.tokens(original).map(Item::kept).collect();
                out.chunks.push(kept);
                at += 1;
                continue;
            }
            let mut end = at + 1;
            while end < count && glued(end - 1, end) {
                end += 1;
            }
            let mut orig = Vec::new();
            let mut current = Vec::new();
            let mut deletable = HashSet::new();
            for one in at..end {
                let unit = &self.units[one];
                let tokens = unit.tokens(original);
                // 整段不在了，或者搬走了，原处的图和注号才跟着删。
                if owners[one].is_empty() {
                    deletable.extend(tokens.clone());
                }
                orig.extend(tokens);
                current.extend(prefix[one].iter().copied());
                current.extend(owners[one].iter().copied());
                current.extend(extras[one].iter().copied());
            }
            // 插在同一个原件段落两截中间的新段，要排回两截中间。
            current.sort_unstable();
            if marked {
                for one in &self.units[at..end] {
                    for &paragraph in &one.paragraphs {
                        out.strip[paragraph] = true;
                    }
                }
            }
            let tokens = self.current(&current, &moved, &orig);
            let mut items = self.compare(&orig, &tokens, &deletable);
            if !options.show_edits {
                let mark = |token: usize| self.original.toks[token] == Tok::Break;
                plan::breaks_before_removed(&mut items, mark);
            }
            self.fill_moved(&mut items, &moved)?;
            out.home
                .extend(current.iter().map(|&one| (one, out.chunks.len())));
            out.chunks.push(items);
            at = end;
        }
        for (unit, after, current) in lone {
            let unit = &self.units[unit];
            let paragraph = match after {
                true => unit.paragraphs[unit.paragraphs.len() - 1],
                false => unit.paragraphs[0],
            };
            let cell = doc.paragraphs[paragraph].cell;
            let outside = cell.is_some()
                && current
                    .iter()
                    .any(|&one| request.paragraphs[one].cell.is_none());
            let tokens = self.current(&current, &moved, &[]);
            let mut items = self.compare(&[], &tokens, &HashSet::new());
            self.fill_moved(&mut items, &moved)?;
            out.insertions.push(Insertion {
                paragraph,
                after,
                outside_table: outside,
                items,
            });
        }

        // 编辑改过几处。
        let mut editing = false;
        for item in out.chunks.iter().flatten() {
            let changed = item.ed != Ed::Kept;
            out.edits += u32::from(changed && !editing);
            editing = changed;
        }
        out.edits += out.insertions.len() as u32;

        self.expected(&mut out, &accepted, &moved);
        // 原样留着的段上的建议就是作者自己的修订，已经在文件里。
        let untouched: HashSet<usize> = (0..count)
            .filter(|&at| !dirty[at])
            .flat_map(|at| owners[at].iter().copied())
            .collect();
        self.write_suggestions(&mut out, &accepted, &untouched)?;
        self.write_threads(&mut out, threads, &accepted)?;
        out.items = std::mem::take(&mut out.chunks)
            .into_iter()
            .flatten()
            .collect();
        out.anchors = self
            .anchors
            .iter()
            .flatten()
            .map(|(_, key)| key.clone())
            .collect();
        out.anchors.sort();
        Ok(out)
    }

    /// 带修订的稿子：这个单元上的建议和导入时的一样不一样，原样留着时全部接受又是不是现稿。
    fn differs(
        &self,
        unit: usize,
        mine: &[usize],
        accepted: &[(usize, usize, usize, &Mark)],
        strip_all: bool,
    ) -> bool {
        let original = self.original;
        let unit = &self.units[unit];
        let mut now = Vec::new();
        for (nth, &current) in mine.iter().enumerate() {
            let first = accepted.partition_point(|one| one.0 < current);
            for one in accepted[first..].iter().take_while(|one| one.0 == current) {
                let replacement = one.3.replacement.clone().unwrap_or_default();
                now.push((nth, one.1, one.2, replacement, entry_name(&one.3.source)));
            }
        }
        let mut imported = Vec::new();
        for one in &original.base.suggestions {
            if !unit.laids.contains(&one.paragraph) {
                continue;
            }
            let text = &original.base.paragraphs[one.paragraph].text;
            let author = match one.author.is_empty() {
                true => "作者".to_string(),
                false => one.author.clone(),
            };
            imported.push((
                one.paragraph - unit.laids.start,
                characters(text, one.start),
                characters(text, one.end),
                one.replacement.clone(),
                author,
            ));
        }
        imported.sort();
        now.sort();
        if now != imported || strip_all && !now.is_empty() {
            return true;
        }
        // 移动这类修订成不了建议：原样留着的话，全部接受就不是现稿了。
        let mut clean = String::new();
        for &at in &unit.paragraphs {
            let paragraph = &original.doc.paragraphs[at];
            for inline in &paragraph.content {
                if let Inline::Text(run) = inline
                    && run.revised.deleted.is_none()
                {
                    clean.push_str(&run.text);
                }
            }
            if paragraph.mark.deleted.is_none() {
                clean.push('\0');
            }
        }
        let mut suggested = String::new();
        for (nth, &current) in mine.iter().enumerate() {
            suggested.push_str(&self.suggested(current, accepted));
            match mine
                .get(nth + 1)
                .and_then(|&next| self.joined(current, next))
            {
                Some(true) => suggested.push('\n'),
                Some(false) => {}
                None => suggested.push('\0'),
            }
        }
        // 没有字的段不算，有字的段断没断开要算。
        let words = |text: &str| -> Vec<String> {
            text.split_inclusive('\0')
                .filter(|one| *one != "\0")
                .map(str::to_string)
                .collect()
        };
        words(&clean) != words(&suggested)
    }

    /// 一段接受了全部带出去的建议以后的字。
    fn suggested(&self, current: usize, accepted: &[(usize, usize, usize, &Mark)]) -> String {
        let text: Vec<char> = self.request.paragraphs[current].text.chars().collect();
        let first = accepted.partition_point(|one| one.0 < current);
        let mut out = String::new();
        let mut at = 0;
        for one in accepted[first..].iter().take_while(|one| one.0 == current) {
            out.extend(&text[at..one.1.max(at)]);
            out.push_str(one.3.replacement.as_deref().unwrap_or_default());
            at = one.2.max(at);
        }
        out.extend(&text[at..]);
        out
    }

    /// 全部接受、全部拒绝以后该读出什么。直接从交进来的稿件算，不经过比对。
    fn expected(
        &self,
        out: &mut Composed,
        accepted: &[(usize, usize, usize, &Mark)],
        moved: &HashSet<usize>,
    ) {
        let all = &self.request.paragraphs;
        let mut join: Option<bool> = None;
        for (current, paragraph) in all.iter().enumerate() {
            let now = (paragraph.part, paragraph.level);
            let texts = [
                (&mut out.accepted, self.suggested(current, accepted)),
                (&mut out.unsuggested, paragraph.text.clone()),
            ];
            for (list, text) in texts {
                match (join, list.last_mut()) {
                    (Some(gap), Some(last)) => {
                        if gap {
                            last.text.push('\n');
                        }
                        last.text.push_str(&text);
                    }
                    _ => list.push(Expected {
                        part: now.0,
                        level: now.1,
                        text,
                    }),
                }
            }
            let next = current + 1;
            join = (next < all.len() && !moved.contains(&current) && !moved.contains(&next))
                .then(|| self.joined(current, next))
                .flatten();
        }
    }

    /// 挪过来的段照原来那一段抄：把它和原来的字比出来。
    fn fill_moved(&self, items: &mut [Item], moved: &HashSet<usize>) -> Result<(), Failed> {
        for item in items {
            let What::New(Tok::Moved(current)) = item.what else {
                continue;
            };
            let Some(at) = self.base_of[current].filter(|_| moved.contains(&current)) else {
                return Err(Failed::broken("挪过的段找不到原处"));
            };
            let laid = &self.original.base.paragraphs[at];
            let unit = &self.units[self.unit_of[at]];
            // 几截里的一截：按字数找到它在单元里的那一段。
            let tokens: Vec<usize> = unit.tokens(self.original).collect();
            let (mut units, mut from, mut to) = (0, None, 0);
            let end = laid.place.starts_at + utf16_len(&laid.text);
            for (nth, &token) in tokens.iter().enumerate() {
                if units >= laid.place.starts_at && from.is_none() {
                    from = Some(nth);
                }
                if let Tok::Char(one) = &self.original.toks[token] {
                    if units >= end {
                        break;
                    }
                    units += utf16_len(one.encode_utf8(&mut [0; 4]));
                }
                if self.original.toks[token] != Tok::Break {
                    to = nth + 1;
                }
            }
            let mut own = tokens[from.unwrap_or(to).min(to)..to].to_vec();
            own.extend(tokens.last().copied());
            let paragraph = &self.request.paragraphs[current];
            let mut now = self.current(&[current], &HashSet::new(), &own);
            if let Some(last) = now.last_mut() {
                last.level = paragraph.level;
            }
            let inner = self.compare(&own, &now, &HashSet::new());
            let source = unit
                .paragraphs
                .iter()
                .copied()
                .find(|&one| !self.original.tokens[one].is_empty())
                .unwrap_or(unit.paragraphs[0]);
            if unit.paragraphs.len() > 1 {
                return Err(Failed::broken("挪过的段落在原件里由几段连成，没法照抄"));
            }
            item.what = What::Moved {
                source,
                items: inner,
            };
        }
        Ok(())
    }

    fn quote(&self, current: usize, start: usize, end: usize) -> (String, String, String) {
        let text: Vec<char> = self.request.paragraphs[current].text.chars().collect();
        let collect = |range: Range<usize>| text[range].iter().collect::<String>();
        (
            collect(start..end),
            collect(start.saturating_sub(12)..start),
            collect(end..text.len().min(end + 12)),
        )
    }

    fn write_suggestions(
        &self,
        out: &mut Composed,
        accepted: &[(usize, usize, usize, &Mark)],
        untouched: &HashSet<usize>,
    ) -> Result<(), Failed> {
        let original = self.original;
        for &(current, start, end, mark) in accepted {
            let (quote, before, after) = self.quote(current, start, end);
            let replacement = mark.replacement.clone().unwrap_or_default();
            let name = entry_name(&mark.source);
            // 作者自己的修订，时间照原件写的。
            let imported = original.base.suggestions.iter().find(|one| {
                matches!(mark.source, MarkSource::Author { .. })
                    && one.author == name
                    && one.replacement == replacement
                    && one.quote == quote
            });
            let date =
                imported.map_or_else(|| time(mark.at), |one| one.at.clone().unwrap_or_default());
            let signer = Signer { name, date };
            let found = out.signers.iter().position(|one| *one == signer);
            let signer = found.unwrap_or_else(|| {
                out.signers.push(signer);
                out.signers.len() - 1
            });
            let anchor = |token: usize| matches!(original.toks[token], Tok::Anchor(_));
            let put = |items: &mut Vec<Item>| {
                plan::suggest(items, current, start, end, &replacement, signer, &anchor)
            };
            let done = untouched.contains(&current)
                || out.chunk(current).is_some_and(put)
                || out.insertions.iter_mut().any(|one| put(&mut one.items));
            if !done {
                return Err(Failed::broken("有一条建议没有地方写"));
            }
            out.suggestions += 1;
            out.ledger.push(Entry {
                mark: mark.id,
                paragraph: mark.paragraph,
                comment: None,
                removed: Some(quote.clone()),
                inserted: Some(replacement),
                quote,
                before,
                after,
            });
        }
        Ok(())
    }

    /// 原件自带、还留着的批注：改了“已解决”、新加的回复。
    fn original_thread(&self, out: &mut Composed, mark: &Mark, of: usize, note: &Annotation) {
        let doc = self.original.doc;
        let comment = &doc.comments[of];
        let resolved = mark.state == MarkState::Resolved;
        if resolved != comment.resolved {
            out.done.push((of, resolved));
        }
        let mut old: Vec<(&str, &str)> = note
            .replies
            .iter()
            .map(|one| (&*one.author, &*one.body))
            .collect();
        for reply in &mark.replies {
            match old
                .iter()
                .position(|one| *one == (&*reply.author, &*reply.body))
            {
                Some(found) => {
                    old.remove(found);
                }
                None => {
                    let row = out.ledger.len();
                    out.ledger.push(Entry {
                        mark: mark.id,
                        paragraph: mark.paragraph,
                        comment: None,
                        quote: note.quote.clone(),
                        before: String::new(),
                        after: String::new(),
                        removed: None,
                        inserted: None,
                    });
                    out.comments.push(Comment {
                        number: 0,
                        parent: Some(comment.id.clone()),
                        signer: reply.author.clone(),
                        date: time(reply.at),
                        text: reply.body.clone(),
                        resolved: false,
                        row,
                    });
                }
            }
        }
    }

    fn write_threads(
        &self,
        out: &mut Composed,
        mut threads: Vec<Thread<'_>>,
        accepted: &[(usize, usize, usize, &Mark)],
    ) -> Result<(), Failed> {
        let doc = self.original.doc;
        let mut numbers = Numbers::new(doc);
        // 跨段的一组批注写成一条。
        threads.sort_by_key(|one| (one.from, one.mark.id));
        let mut merged: Vec<Thread<'_>> = Vec::new();
        let mut groups = HashMap::new();
        for thread in threads {
            match thread.mark.group.and_then(|group| groups.get(&group)) {
                Some(&at) => {
                    let first: &mut Thread<'_> = &mut merged[at];
                    first.to = first.to.max(thread.to);
                }
                None => {
                    if let Some(group) = thread.mark.group {
                        groups.insert(group, merged.len());
                    }
                    merged.push(thread);
                }
            }
        }
        let mut code = 0;
        let mut finish = |numbers: &mut Numbers, comment: &mut Comment, key: &str| {
            code += 1;
            comment.number = numbers.take(key);
            comment.text = format!("{}〔{code}〕", comment.text);
            code
        };
        // 先给原有批注的新回复编号。
        let waiting = std::mem::take(&mut out.comments);
        let mut codes = HashMap::new();
        for (nth, mut comment) in waiting.into_iter().enumerate() {
            let key = format!("{}{}{nth}", out.number, out.ledger[comment.row].mark);
            let code = finish(&mut numbers, &mut comment, &key);
            codes.insert(comment.number, code);
            if let Some(parent) = &comment.parent {
                out.replies
                    .entry(parent.clone())
                    .or_default()
                    .push(comment.number);
            }
            out.comments.push(comment);
        }
        let prefix_free = |text: &str, id: u32| text.replace('#', &id.to_string());
        for thread in merged {
            let mark = thread.mark;
            let (current, start) = thread.from;
            let end = match thread.to.0 == current {
                true => thread.to.1,
                false => self.request.paragraphs[current].text.chars().count(),
            };
            let (quote, before, after) = self.quote(current, start, end);
            // 建议已经在账里的，批注记在同一行。
            let existing = out
                .ledger
                .iter()
                .position(|one| one.mark == mark.id && one.comment.is_none())
                .filter(|_| accepted.iter().any(|one| one.3.id == mark.id));
            let row = existing.unwrap_or_else(|| {
                out.ledger.push(Entry {
                    mark: mark.id,
                    paragraph: mark.paragraph,
                    comment: None,
                    quote,
                    before,
                    after,
                    removed: None,
                    inserted: None,
                });
                out.ledger.len() - 1
            });
            let signer = entry_name(&mark.source);
            let mut top = Comment {
                number: 0,
                parent: None,
                signer,
                date: time(mark.at),
                text: thread.text,
                resolved: mark.state == MarkState::Resolved,
                row,
            };
            let code = finish(
                &mut numbers,
                &mut top,
                &format!("{}{}", out.number, mark.id),
            );
            codes.insert(top.number, code);
            let mut all = vec![top];
            for (nth, reply) in mark.replies.iter().enumerate() {
                let row = out.ledger.len();
                out.ledger.push(Entry {
                    mark: mark.id,
                    paragraph: mark.paragraph,
                    comment: None,
                    quote: String::new(),
                    before: String::new(),
                    after: String::new(),
                    removed: None,
                    inserted: None,
                });
                let mut one = Comment {
                    number: 0,
                    parent: Some(all[0].number.to_string()),
                    signer: reply.author.clone(),
                    date: time(reply.at),
                    text: reply.body.clone(),
                    resolved: false,
                    row,
                };
                let key = format!("{}{}:{nth}", out.number, mark.id);
                let code = finish(&mut numbers, &mut one, &key);
                codes.insert(one.number, code);
                all.push(one);
            }
            let starts: String = all
                .iter()
                .map(|one| prefix_free("<w:commentRangeStart w:id=\"#\"/>", one.number))
                .collect();
            let ends: String = all
                .iter()
                .map(|one| {
                    prefix_free(
                        "<w:commentRangeEnd w:id=\"#\"/><w:r><w:commentReference w:id=\"#\"/></w:r>",
                        one.number,
                    )
                })
                .collect();
            let mut put = |xml: String, opens: bool, (paragraph, at): (usize, usize)| {
                let marker = Marker { xml, opens };
                out.chunk(paragraph)
                    .is_some_and(|items| plan::mark(items, paragraph, at, marker.clone()))
                    || out
                        .insertions
                        .iter_mut()
                        .any(|one| plan::mark(&mut one.items, paragraph, at, marker.clone()))
            };
            if !put(starts, true, thread.from) || !put(ends, false, thread.to) {
                return Err(Failed::broken("有一条批注没有地方挂"));
            }
            out.comments.extend(all);
        }
        for comment in &out.comments {
            out.ledger[comment.row].comment = Some(Written {
                number: comment.number,
                code: codes[&comment.number].to_string(),
                signed_by: comment.signer.clone(),
                signed_at: 0,
                digest: Vec::new(),
            });
        }
        // 署名时间。
        for comment in &out.comments {
            let mark = out.ledger[comment.row].mark;
            let at = self
                .request
                .marks
                .iter()
                .find(|one| one.id == mark)
                .map_or(0, |one| one.at);
            if let Some(written) = &mut out.ledger[comment.row].comment {
                written.signed_at = at;
            }
        }
        Ok(())
    }
}
