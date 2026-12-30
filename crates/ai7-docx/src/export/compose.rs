//! 把现在的稿件和原件重读出来的稿件对起来：哪几处要重写，重写的地方按什么先后放什么。
//!
//! 原件的段落归成单元（一段稿件由哪几个 `w:p` 连成），一个字没动的单元不碰。动了的连着邻居成一处，
//! 每一处排成一串 [`Item`]，交给 [`write`](super::write) 拼成段落。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    ops::Range,
};

use ai7_protocol::{
    ids::{MarkId, ParagraphId, ReplyId},
    ops::{
        import::RevisionChoice,
        manuscript::{Anchored, Part},
        marks::{MarkKind, MarkState},
    },
};
use ai7_text::{TextRange, diff, utf16_len};

use super::{
    Blocked, BlockedWhy, Failed, Lost, Mark, Paragraph, Request,
    leaves::{End, Kind, Leaves, Reading, Role, Tok, kept, model_key},
    pair::{self, Anchors, Now, Olds},
    plan::{self, Ed, Fresh, Item, New, Old, What},
    veil::{Veil, Veils, alike},
    xml::El,
};
use crate::{
    import::{Manuscript, old_reply, own_mark, own_reply},
    model::{Anchor, Document, Inline, Laid, Revised, RevisionKind, View},
};

/// 原件这一边。
#[derive(Clone, Copy)]
pub(super) struct Original<'a> {
    pub doc: &'a Document,
    pub base: &'a Manuscript,
    /// 见 [`Sight::said`](crate::import::Sight::said)。
    pub said: &'a [Vec<Veil>],
    /// 每个原件段落在部件里的样子，和段落外面有没有套着插入、删除的修订。
    pub elements: &'a [(&'a El, (bool, bool))],
    /// 每个注号和图是不是作者删掉的。
    pub deleted: &'a [bool],
    /// 见 [`Stream::shapes`](super::check::Stream::shapes)。
    pub shapes: &'a [u32],
    /// 见 [`Stream::looks`](super::check::Stream::looks)。
    pub looks: &'a [u128],
    /// 整套记号都在一个文本框里的批注，和记号不成一套的批注。
    pub boxed: &'a HashSet<usize>,
    pub torn: &'a HashSet<usize>,
    /// 两个原件段落在 XML 里是不是紧挨着的兄弟。
    pub adjacent: &'a dyn Fn(usize, usize) -> bool,
}

/// 原件里连在一起的几个段落，和稿件里由它们排出来的几段。空段自己是一个单元，没有稿件段落。
#[derive(Debug, Clone)]
pub(super) struct Unit {
    pub paragraphs: Range<usize>,
    pub laids: Range<usize>,
}

/// 要重写的一处。
#[derive(Clone)]
pub(super) struct Region {
    /// 第几个单元到第几个单元。只插新段落的是空的。
    pub units: Range<usize>,
    pub place: Place,
    pub items: Vec<Item>,
}

/// 只插新段落的放在哪里。`table`：放在整张表外面。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Place {
    There,
    Before {
        paragraph: usize,
        table: bool,
    },
    After {
        paragraph: usize,
        table: bool,
    },
    /// 第几条另写的注，见 [`Renewed`]。
    Note(usize),
}

/// 注号搬到了别处的一条注。旧处的注号连着旧的一条留着，记成删掉；新处的注号另有一条自己的，
/// 两处不能指着同一条（Word 会说文件坏了）。
pub(super) struct Renewed {
    /// 旧的一条叫什么，见 [`model_key`]。
    pub key: String,
    /// 新的一条是几号。
    pub id: String,
    /// 旧的一条在原件里的头一段。
    pub like: usize,
}

impl Renewed {
    /// 新的一条叫什么。
    pub(super) fn name(&self) -> String {
        let kind = &self.key[..self.key.rfind(':').map_or(0, |at| at + 1)];
        format!("{kind}{}", self.id)
    }
}

/// 一次导出里到处要用的。
pub(super) struct Book<'a> {
    pub request: &'a Request<'a>,
    pub doc: &'a Document,
    pub base: &'a Manuscript,
    /// 原件每条批注里的每个字藏不藏。
    pub said: &'a [Vec<Veil>],
    pub view: View,
    /// 作者的修订是转成建议带进来的。
    pub marked: bool,
    /// 编辑改过的地方写成修订。
    pub track: bool,
    /// 作者的修订要收拾掉：真是全部采纳，假是全部不采纳。
    pub strip: Option<bool>,
    /// 原件里的格式修订照留。
    pub records: bool,
    pub units: Vec<Unit>,
    /// 原件稿件的第几段在第几个单元。
    pub unit_of: Vec<usize>,
    /// 现稿每一段对着原件稿件里的第几段。
    pub base_of: Vec<Option<usize>>,
    /// 其中没挪过的。
    pub places: Vec<Option<usize>>,
    pub index: HashMap<ParagraphId, usize>,
    /// 每条标记是原件里的第几条建议或者批注，见 [`pair::originals`]。
    pub originals: Vec<Option<usize>>,
    /// 作者的批注里，收稿时认准是从这里导出去的说明、去掉了短号的。
    pub notes: HashSet<MarkId>,
    /// 收回来的自己的批注该是什么号：是 `base` 里的第几条。它们收的时候都去掉了短号。
    pub returned: HashMap<MarkId, usize>,
    /// 原件带来的回复该是什么号：是原件里的第几条批注，收的时候去掉了短号没有。
    pub answers: HashMap<ReplyId, (usize, bool)>,
    pub known: Anchors,
    /// 现稿每一段的锚点：第几个 UTF-16 码元以前、是全书第几个。
    pub anchors: Vec<Vec<(u32, u32)>>,
    /// 没有字的注里，连着的字都没有了、注号没地方放的，各是全书第几个锚点。
    unplaced: Vec<u32>,
    /// 每个注号和图是不是作者删掉的。
    deleted: &'a [bool],
    /// 见 [`Original::boxed`]。
    pub boxed: &'a HashSet<usize>,
    pub torn: &'a HashSet<usize>,
    /// 作者记在这些段落标记上的修订要写成普通的：留着，接受或拒绝时会把稿件里分开的两段连起来。
    pub settled: HashSet<usize>,
    /// 作者插的段落标记里，后面本来没有段、现在跟上了新段的那些：写成普通的，退回起来和原件一样，前面的字
    /// 不会并到新段里去、照新段的样子变得看不见。
    pub(super) apart: HashSet<usize>,
    /// 现稿和原件稿件里，各段的字藏不藏。
    pub veils: Veils,
    pub known_veils: Veils,
    /// 要另写一条的注，和现稿的哪几段是它们的注文。
    pub renewed: Vec<Renewed>,
    pub noted: HashMap<usize, usize>,
}

/// 现稿第几段里原来没有的字。
struct Added {
    current: usize,
    /// 那一段的全部的字，和其中的哪几截。
    all: Vec<char>,
    parts: Vec<Range<usize>>,
}

/// 原件稿件里的段落按共用的原件段落归成单元，空段填在中间。
fn units_of(base: &[Laid], count: usize) -> Vec<Unit> {
    let mut all: Vec<Unit> = Vec::new();
    let blanks = |all: &mut Vec<Unit>, upto: usize, laid: usize| {
        let next = all.last().map_or(0, |one| one.paragraphs.end);
        all.extend((next..upto).map(|at| Unit {
            paragraphs: at..at + 1,
            laids: laid..laid,
        }));
    };
    for (at, laid) in base.iter().enumerate() {
        let (first, last) = (laid.from[0], laid.from[laid.from.len() - 1]);
        match all.last_mut() {
            Some(unit) if first < unit.paragraphs.end => {
                unit.laids.end = at + 1;
                unit.paragraphs.end = unit.paragraphs.end.max(last + 1);
            }
            _ => {
                blanks(&mut all, first, at);
                all.push(Unit {
                    paragraphs: first..last + 1,
                    laids: at..at + 1,
                });
            }
        }
    }
    blanks(&mut all, count, base.len());
    all
}

impl<'a> Book<'a> {
    pub(super) fn new(request: &'a Request<'a>, original: Original<'a>) -> Result<Self, Failed> {
        let Original {
            doc, base, said, ..
        } = original;
        let laids = &base.paragraphs;
        let options = request.options;
        let marked = request.choice == RevisionChoice::AsMarks;
        let units = units_of(laids, doc.paragraphs.len());
        let mut unit_of = vec![0; laids.len()];
        for (nth, unit) in units.iter().enumerate() {
            unit_of[unit.laids.clone()].fill(nth);
        }
        let mut known = Anchors {
            first: vec![0],
            ..Default::default()
        };
        for (at, laid) in laids.iter().enumerate() {
            for (place, anchor) in &laid.anchors {
                if let Some(key) = model_key(anchor) {
                    known.keys.push(key);
                    known.laid.push(at);
                    known.at.push(*place);
                }
            }
            known.first.push(known.keys.len() as u32);
        }

        let places: HashMap<_, _> = laids
            .iter()
            .enumerate()
            .map(|(at, one)| ((one.part, one.place.number, one.place.piece), at))
            .collect();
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
                .filter(|&at| laids[at].place.starts_at == origin.starts_at);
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

        let (originals, notes) = pair::originals(request, base, &index)?;
        let own = 0..base.comments.len();
        let returned = own.map(|at| (own_mark(request.source, at), at)).collect();
        let answers = base.comments.iter().flat_map(|one| &one.replies);
        let answers = answers.flat_map(|one| {
            let (source, at) = (request.source, one.comment);
            [
                (old_reply(source, at), (at, false)),
                (own_reply(source, at), (at, true)),
            ]
        });
        let answers = answers.collect();
        let mut book = Self {
            request,
            originals,
            notes,
            returned,
            answers,
            doc,
            base,
            said,
            view: if marked { View::Original } else { View::Clean },
            marked,
            track: options.show_edits,
            strip: match marked {
                true => (!options.suggestions).then_some(false),
                false => (!options.show_edits).then_some(true),
            },
            records: options.show_edits && (!marked || options.suggestions),
            units,
            unit_of,
            places: Vec::new(),
            base_of,
            index,
            known,
            anchors: Vec::new(),
            unplaced: Vec::new(),
            deleted: original.deleted,
            boxed: original.boxed,
            torn: original.torn,
            settled: HashSet::new(),
            apart: HashSet::new(),
            veils: Veils::marked(
                request
                    .paragraphs
                    .iter()
                    .map(|one| (&*one.text, &*one.anchors)),
            ),
            known_veils: Veils::read(&base.hidden, |at| &base.paragraphs[at].text),
            renewed: Vec::new(),
            noted: HashMap::new(),
        };
        let unseen = book.unseen();
        book.pair_anchors(&note_ids, original.looks, &unseen)?;
        book.gather(original.shapes);
        book.wordless_notes(unseen);
        book.places = book.in_place();
        book.settle();
        Ok(book)
    }

    fn settle(&mut self) {
        // 记修订的，拒绝以后就该是原稿，连起来是对的。
        if self.strip.is_none() {
            self.settled = match (self.marked, self.track) {
                (true, false) => self.settled(),
                (true, true) => HashSet::new(),
                (false, _) => self.followed(|at| self.doc.paragraphs[at].mark.deleted.is_some()),
            };
            if self.track {
                let all = &self.doc.paragraphs;
                self.apart = self.followed(|at| {
                    let (one, two) = (&all[at], all.get(at + 1));
                    let next = two.is_some_and(|two| {
                        (one.part, &one.note, one.cell) == (two.part, &two.note, two.cell)
                    });
                    one.mark.inserted.is_some() && !next
                });
            }
        }
    }

    /// 原件的这一段是哪一条注的，叫什么，见 [`model_key`]。
    pub(super) fn note_of(&self, paragraph: usize) -> Option<String> {
        let one = &self.doc.paragraphs[paragraph];
        let (part, id) = (one.part, one.note.clone()?);
        model_key(&Anchor::Note { part, id })
    }

    /// 这几条注另写一条：它们的注文整个搬到新的一条里去，旧的一条里的记成删掉。
    pub(super) fn renew(&mut self, renewed: Vec<Renewed>) {
        let laids = &self.base.paragraphs;
        let note = |laid: usize| self.note_of(laids[laid].from[0]);
        let mut now: HashMap<u8, Option<String>> = HashMap::new();
        let mut noted = HashMap::new();
        for (current, paragraph) in self.request.paragraphs.iter().enumerate() {
            if paragraph.part == Part::Body {
                continue;
            }
            // 新的段跟着前面最近的没挪过的一段，打头的归头一条，和 `regions` 排的一样。
            let part = rank(paragraph.part);
            let head = || {
                let first = laids.iter().position(|one| rank(one.part) == part);
                first.and_then(note)
            };
            let now = now.entry(part).or_insert_with(head);
            if let Some(at) = self.places[current] {
                *now = note(at);
            }
            let mine = now
                .as_ref()
                .and_then(|now| renewed.iter().position(|one| one.key == *now));
            if let Some(nth) = mine {
                noted.insert(current, nth);
            }
        }
        for current in noted.keys() {
            self.places[*current] = None;
        }
        (self.renewed, self.noted) = (renewed, noted);
        self.settle();
    }

    fn pair_anchors(
        &mut self,
        note_ids: &HashMap<ParagraphId, usize>,
        looks: &[u128],
        unseen: &BTreeSet<u32>,
    ) -> Result<(), Failed> {
        let laids = &self.base.paragraphs;
        // 作者的标记原来在哪一段、现在在哪一段。
        let born = |mark: &Mark, nth: usize| match mark.kind {
            MarkKind::Suggestion => self.base.suggestions[nth].paragraph,
            _ => self.base.comments[nth].paragraph,
        };
        let marks = self.request.marks.iter().zip(&self.originals);
        let marks: Vec<(usize, Option<usize>)> = marks
            .filter_map(|(mark, &nth)| {
                let current = self.index.get(&mark.paragraph).copied();
                Some((born(mark, nth?), current.filter(|_| mark.placed)))
            })
            .collect();
        let mut brought = vec![HashSet::new(); self.request.paragraphs.len()];
        for &(born, current) in &marks {
            if let Some(current) = current {
                brought[current].insert(born);
            }
        }
        let mut now = Vec::with_capacity(self.request.paragraphs.len());
        for (at, paragraph) in self.request.paragraphs.iter().enumerate() {
            let end = utf16_len(&paragraph.text);
            let mut placed = Vec::new();
            for anchor in &paragraph.anchors {
                let key = match &anchor.what {
                    Anchored::Note { note } => {
                        let found = note_ids.get(note);
                        let found =
                            found.map(|&at| &self.doc.paragraphs[self.base.paragraphs[at].from[0]]);
                        let Some((part, Some(id))) =
                            found.map(|one| (one.part, one.note.as_deref()))
                        else {
                            return Err(self.blocked(BlockedWhy::Stranger, at));
                        };
                        let kind = if part == Part::Endnote { 'e' } else { 'f' };
                        format!("n:{kind}:{id}")
                    }
                    Anchored::Image { source, .. } => format!("i:{source}"),
                    Anchored::Other { source, .. } => format!("o:{source}"),
                    _ => continue,
                };
                placed.push((anchor.at.min(end), key));
            }
            placed.sort_by_key(|one| one.0);
            now.push(Now {
                base: self.base_of[at],
                part: rank(paragraph.part),
                text: &paragraph.text,
                anchors: placed,
                brought: std::mem::take(&mut brought[at]),
            });
        }
        // 稿件里看不见的不参加认：没动过的段看着就像少了一样，别的段也多出一处对不上的。
        let (seen, ids) = self.known.without(unseen);
        let looks: Vec<u128> = ids.iter().map(|&id| looks[id as usize]).collect();
        let olds = Olds {
            known: &seen,
            looks: &looks,
            texts: laids
                .iter()
                .map(|one| (rank(one.part), &*one.text))
                .collect(),
            marked: marks.iter().map(|one| one.0).collect(),
        };
        let found = pair::anchors(&olds, &now)
            .map_err(|(at, detail)| self.mismatch(BlockedWhy::Stranger, detail, Some(at)))?;
        let all = now.into_iter().zip(found);
        self.anchors = all
            .map(|(one, found)| {
                let found = found.into_iter().map(|nth| ids[nth as usize]);
                one.anchors
                    .into_iter()
                    .map(|one| one.0)
                    .zip(found)
                    .collect()
            })
            .collect();
        Ok(())
    }

    /// 同一个图形里的几样（文本框和图）是一个元素，拆不开，都放在一处。里面有图的，图在哪里图形
    /// 就在哪里：图又抄了一份、文本框没跟着，或者拆段时留在了另一半的，都是整个图形。
    fn gather(&mut self, shapes: &[u32]) {
        let mut sizes: HashMap<u32, u32> = HashMap::new();
        for shape in shapes {
            *sizes.entry(*shape).or_default() += 1;
        }
        let shape = |id: u32| shapes[id as usize];
        let several = |id: u32| sizes[&shape(id)] > 1;
        let image = |id: u32| self.known.keys[id as usize].starts_with("i:");
        let all = self.anchors.iter().flatten().map(|one| one.1);
        let images = all.filter(|&id| several(id) && image(id));
        let pictured: HashSet<u32> = images.map(shape).collect();
        for here in &mut self.anchors {
            here.retain(|one| image(one.1) || !pictured.contains(&shape(one.1)));
            // 一份一份的图形，里面的几样各是这一段的第几个。停在一处的先凑成一份，
            // 剩下不全的再照先后凑。
            let mut parts: BTreeMap<u32, Vec<Vec<usize>>> = BTreeMap::new();
            for nth in (0..here.len()).filter(|&nth| several(here[nth].1)) {
                let (at, id) = here[nth];
                let mine = parts.entry(shape(id)).or_default();
                let mut fits = mine.iter_mut().filter(|part| {
                    let mut part = part.iter().map(|&one| here[one]);
                    part.all(|one| one.0 == at && one.1 != id)
                });
                match fits.next() {
                    Some(part) => part.push(nth),
                    None => mine.push(vec![nth]),
                }
            }
            if parts.is_empty() {
                continue;
            }
            // 在第几个字以前、排第几、是哪一个。
            let alone = here.iter().enumerate();
            let alone = alone.filter(|one| !several(one.1.1));
            let mut out: Vec<(u32, usize, u32)> =
                alone.map(|(nth, one)| (one.0, nth, one.1)).collect();
            for (shape, parts) in parts {
                let mut copies: Vec<Vec<usize>> = Vec::new();
                let has = |copy: &[usize], id: u32| copy.iter().any(|&one| here[one].1 == id);
                for part in parts {
                    let mut apart = copies
                        .iter_mut()
                        .filter(|copy| part.iter().all(|&one| !has(copy, here[one].1)));
                    match apart.next() {
                        Some(copy) => copy.extend(part),
                        None => copies.push(part),
                    }
                }
                for copy in copies {
                    let mine = shape..shape + sizes[&shape];
                    let mine = mine.filter(|&id| has(&copy, id) || pictured.contains(&shape));
                    out.extend(mine.map(|id| (here[copy[0]].0, copy[0], id)));
                }
            }
            out.sort_unstable();
            *here = out.into_iter().map(|one| (one.0, one.2)).collect();
        }
    }

    /// 一个字也没有的注没有段可指，导入不记它的注号，稿件里看不见。各是全书第几个锚点。
    fn unseen(&self) -> BTreeSet<u32> {
        let laids = self.base.paragraphs.iter();
        let worded: HashSet<String> = laids.filter_map(|one| self.note_of(one.from[0])).collect();
        let all = (0..).zip(&self.known.keys);
        let missing = all.filter(|one| one.1.starts_with("n:") && !worded.contains(one.1));
        missing.map(|one| one.0).collect()
    }

    /// 稿件里看不见的注号，编辑也就没有删过：照原件补上，跟着它前面的字走。字挪去了别的段，
    /// 到那里去找；哪里都没有了，记在 `unplaced` 里。
    fn wordless_notes(&mut self, unseen: BTreeSet<u32>) {
        let laids = &self.base.paragraphs;
        // 前面的字不在原来那里了的，别处也找不到的话，还可以放在哪里。
        let mut missing: BTreeMap<u32, Option<(usize, u32)>> =
            unseen.into_iter().map(|id| (id, None)).collect();
        if missing.is_empty() {
            return;
        }
        let paragraphs = &self.request.paragraphs;
        let still: HashSet<usize> = self.base_of.iter().flatten().copied().collect();
        let mut placed = Vec::new();
        for current in 0..paragraphs.len() {
            let Some(first) = self.base_of[current] else {
                continue;
            };
            // 后面没了的几段可能并进来了，后面新的几段可能是拆出去的。
            let gone = |at: &usize| !still.contains(at) && laids[*at].part == laids[first].part;
            let olds = first..first + 1 + (first + 1..laids.len()).take_while(gone).count();
            let mine = self.known.first[olds.start]..self.known.first[olds.end];
            let mine: Vec<u32> = missing.range(mine).map(|one| *one.0).collect();
            if mine.is_empty() {
                continue;
            }
            let new = |at: &usize| {
                self.base_of[*at].is_none() && paragraphs[*at].part == paragraphs[current].part
            };
            let more = (current + 1..paragraphs.len()).take_while(new).count();
            let news = current..current + 1 + more;
            let old: String = laids[olds.clone()].iter().map(|one| &*one.text).collect();
            let new: String = paragraphs[news.clone()]
                .iter()
                .map(|one| &*one.text)
                .collect();
            let edits = if old == new {
                Vec::new()
            } else {
                diff(&old, &new)
            };
            // 第几个码元那个字还在。
            let kept = |at: u32| {
                let mut all = edits.iter();
                !all.any(|edit| (edit.old.start..edit.old.end).contains(&at))
            };
            let starts = |laid: usize| -> u32 {
                let before = laids[olds.start..laid].iter();
                before.map(|one| utf16_len(&one.text)).sum()
            };
            for id in mine {
                let laid = self.known.laid[id as usize];
                let from = starts(laid);
                let at = from + self.known.at[id as usize];
                let end = from + utf16_len(&laids[laid].text);
                let after = at < end && kept(at);
                let before = if from < at { kept(at - 1) } else { after };
                let mut to = plan::carried(&old, &new, &[at])[0];
                let mut home = current;
                // 注号跟着它前面的字。
                while home + 1 < news.end && to > utf16_len(&paragraphs[home].text) {
                    to -= utf16_len(&paragraphs[home].text);
                    home += 1;
                }
                // 那一段已经没有了的，几个字还在可能是碰巧：留下一半，或者挨着注号连着几个，才算它的。
                let count = |range: Range<u32>| range.filter(|&at| kept(at)).count() as u32;
                let run = (from..at).rev().take_while(|&at| kept(at)).count()
                    + (at..end).take_while(|&at| kept(at)).count();
                let solid =
                    |most| laid == first || run >= most || count(from..end) * 2 >= end - from;
                if before && solid(2) {
                    placed.push((home, (to, id)));
                    missing.remove(&id);
                } else if laid == first || after && solid(4) {
                    missing.insert(id, Some((home, to)));
                }
            }
        }
        if !missing.is_empty() {
            let added = self.added();
            for (id, near) in missing {
                match self.sought(id, &added).or(near) {
                    Some((home, to)) => placed.push((home, (to, id))),
                    None => self.unplaced.push(id),
                }
            }
        }
        for (home, one) in placed {
            let here = &mut self.anchors[home];
            let nth = here.partition_point(|two| *two < one);
            here.insert(nth, one);
        }
    }

    /// 没有字的注里没地方放的，各说一声原来在哪里。记修订的还在删掉的字里，不算没了。
    pub(super) fn lost_notes(&self) -> Vec<Lost> {
        let all = self.unplaced.iter().map(|&id| id as usize);
        let all = all.filter(|&id| !self.track && !self.deleted[id]);
        all.map(|id| {
            let laid = self.known.laid[id];
            let text = &self.base.paragraphs[laid].text;
            let at = plan::characters(text, self.known.at[id]);
            // 藏着的字不摘出来。
            let seen = |one: &(usize, char)| self.known_veils.at(laid, one.0).is_none();
            let (before, after): (Vec<_>, Vec<_>) =
                text.chars().enumerate().partition(|one| one.0 < at);
            let before: Vec<_> = before.into_iter().filter(seen).collect();
            let before: String = before[before.len().saturating_sub(12)..]
                .iter()
                .map(|one| one.1)
                .collect();
            let after = after.into_iter().filter(seen);
            let after: String = after.take(12).map(|one| one.1).collect();
            let kind = match self.known.keys[id].starts_with("n:e") {
                true => "尾注",
                false => "脚注",
            };
            let place = match (before.is_empty(), after.is_empty()) {
                (false, _) => format!("在“{before}”后面，那里的字"),
                (true, false) => format!("在“{after}”前面，那里的字"),
                (true, true) => "自己占一段，那一段".to_string(),
            };
            Lost {
                author: String::new(),
                body: format!("一条没有写字的{kind}：注号原来{place}删掉了，注号也没有了。"),
            }
        })
        .collect()
    }

    /// 现稿的哪几段里有原来那一段没有的字。
    fn added(&self) -> Vec<Added> {
        let mut out = Vec::new();
        for (current, one) in self.request.paragraphs.iter().enumerate() {
            let all: Vec<char> = one.text.chars().collect();
            let parts = match self.base_of[current] {
                Some(base) if self.base.paragraphs[base].text == one.text => continue,
                Some(base) => diff(&self.base.paragraphs[base].text, &one.text)
                    .iter()
                    .filter(|edit| edit.new.start < edit.new.end)
                    .map(|edit| {
                        let at = |at| plan::characters(&one.text, at);
                        at(edit.new.start)..at(edit.new.end)
                    })
                    .collect(),
                None => std::iter::once(0..all.len()).collect(),
            };
            out.push(Added {
                current,
                all,
                parts,
            });
        }
        out
    }

    /// 没有字的注，它前后的字挪到了哪里：现稿的第几段、第几个码元以前。碰巧一样的几个字不算。
    fn sought(&self, id: u32, added: &[Added]) -> Option<(usize, u32)> {
        // 前后各看这么多字。
        const AROUND: usize = 40;
        let laid = self.known.laid[id as usize];
        let one = &self.base.paragraphs[laid];
        let old: Vec<char> = one.text.chars().collect();
        let (before, after) = old.split_at(plan::characters(&one.text, self.known.at[id as usize]));
        let before = &before[before.len().saturating_sub(AROUND)..];
        let after = &after[..after.len().min(AROUND)];
        let near = self.near(laid).unwrap_or(0);
        // 对上的字最多、一样多的离得最近的。
        let mut most = (0, Reverse(usize::MAX));
        let mut best = None;
        let mut singles = 0;
        for Added {
            current,
            all,
            parts,
        } in added
        {
            let part = self.paragraph(*current).part;
            for part in parts.iter().filter(|_| part == one.part) {
                for at in part.start..=part.end {
                    let same = |one: &(&char, &char)| one.0 == one.1;
                    let head = all[..at].iter().rev().zip(before.iter().rev());
                    let tail = all[at..].iter().zip(after);
                    let size = head.take_while(same).count() + tail.take_while(same).count();
                    let whole = size == before.len() + after.len() || size == all.len();
                    // 拆出的一整段或并入的原段只有一个字时，须恰好是新增的那一个字，
                    // 且只有一处能对上。注号优先跟前面的字，段首才跟后面的字。
                    let single = size == 1
                        && whole
                        && part.len() == 1
                        && if before.is_empty() {
                            at == part.start && all.get(at) == after.first()
                        } else {
                            at == part.end && all.get(part.start) == before.last()
                        };
                    if single {
                        singles += 1;
                    }
                    let key = (size, Reverse(near.abs_diff(*current)));
                    if (size >= 4 || size >= 2 && whole || single) && key > most {
                        most = key;
                        best = Some((*current, &all[..at]));
                    }
                }
            }
        }
        if most.0 == 1 && singles > 1 {
            return None;
        }
        let (current, before) = best?;
        let to = before.iter().map(|one| one.len_utf16() as u32).sum();
        Some((current, to))
    }

    pub(super) fn paragraph(&self, current: usize) -> &'a Paragraph {
        &self.request.paragraphs[current]
    }

    /// 导不出来，毛病在现稿的这一段。
    pub(super) fn blocked(&self, why: BlockedWhy, current: usize) -> Failed {
        self.mismatch(why, "", Some(current))
    }

    /// 导不出来，毛病在这一条标记里。它那一段已经不在稿件里的，段号是空的。
    pub(super) fn blocked_mark(&self, why: BlockedWhy, mark: &Mark) -> Failed {
        Failed::Blocked(Blocked {
            why,
            paragraph: Some(mark.paragraph).filter(|one| self.index.contains_key(one)),
            detail: "",
            mark: Some(mark.id),
        })
    }

    /// `detail` 是哪一样对不上，给日志看。
    pub(super) fn mismatch(
        &self,
        why: BlockedWhy,
        detail: &'static str,
        current: Option<usize>,
    ) -> Failed {
        Failed::Blocked(Blocked {
            why,
            paragraph: current.map(|current| self.paragraph(current).id),
            detail,
            mark: None,
        })
    }

    /// 原件的这一段（`doc` 里的第几个）现在是哪一段；没有了的，给前面最近的。
    pub(super) fn around(&self, paragraph: usize) -> Option<usize> {
        let laids = &self.base.paragraphs;
        let laid = laids.iter().rposition(|one| one.from[0] <= paragraph)?;
        self.near(laid)
    }

    /// 原件稿件的这一段现在是哪一段；没有了的，给前面最近的。
    pub(super) fn near(&self, laid: usize) -> Option<usize> {
        let mut found = None;
        for (current, &base) in self.base_of.iter().enumerate() {
            let Some(base) = base else { continue };
            if base <= laid && found.is_none_or(|one: (usize, usize)| one.0 < base) {
                found = Some((base, current));
            }
        }
        found.map(|one| one.1)
    }

    /// 要看的段落标记里，后面现在跟上了新段的那些。作者删掉的，原来后面都没有段可连。
    fn followed(&self, wanted: impl Fn(usize) -> bool) -> HashSet<usize> {
        let mut out = HashSet::new();
        // 前面最近的没挪过的一段在哪个单元，后面跟没跟着新段。
        let mut last: Option<(usize, bool)> = None;
        let places = self.places.iter().enumerate();
        // 另写一条的注文不在这些段中间。
        let places = places.filter(|one| !self.noted.contains_key(&one.0));
        let ends = places.map(|one| one.1.map(|at| self.unit_of[at]));
        for unit in ends.chain([Some(self.units.len())]) {
            let Some(unit) = unit else {
                last = last.map(|one| (one.0, true));
                continue;
            };
            if let Some((from, true)) = last {
                let filled = self.units[from..unit]
                    .iter()
                    .filter(|one| !one.laids.is_empty());
                let marks = filled.map(|one| one.paragraphs.end - 1);
                out.extend(marks.filter(|&at| wanted(at)));
            }
            last = Some((unit, false));
        }
        out
    }

    /// 作者插的段落标记里，拒绝以后会把现稿两段有东西的连成一段的那些。
    fn settled(&self) -> HashSet<usize> {
        let inserted = |at: usize| self.doc.paragraphs[at].mark.inserted.is_some();
        let level = |at: usize| self.doc.paragraphs[at].level;
        // 段没有了、并掉了或者挪走了的，段落标记可能收着别的段的尾。
        let still: HashSet<usize> = self.places.iter().flatten().copied().collect();
        let gone = |one: &&Unit| !one.laids.is_empty() && !still.contains(&(one.laids.end - 1));
        let units = self.units.iter().filter(gone);
        let mut out: HashSet<usize> = units.map(|one| one.paragraphs.end - 1).collect();
        // 前面有没有东西、只隔着作者插的哪一个段落标记；中间插着新段的看 `near`。
        let mut filled = false;
        let (mut bridge, mut near) = (None, None);
        for (current, place) in self.places.iter().enumerate() {
            let solid =
                !self.paragraph(current).text.is_empty() || !self.anchors[current].is_empty();
            if solid && filled {
                out.extend(if place.is_some() { bridge } else { near });
            }
            filled |= solid;
            // 新的一段可能是拆出来的，原来的段落标记在它后面。
            let Some(at) = *place else { continue };
            // 连成一段以后层级照后一段的，也不行。
            if filled && bridge.is_some_and(|last| level(last) != self.base.paragraphs[at].level) {
                out.extend(bridge);
            }
            let unit = self.unit_of[at];
            if at + 1 < self.units[unit].laids.end {
                (bridge, near) = (None, None);
                continue;
            }
            let last = self.units[unit].paragraphs.end - 1;
            let blank = self.units[unit + 1..]
                .iter()
                .take_while(|one| one.laids.is_empty());
            let mut chain = blank.flat_map(|one| one.paragraphs.clone());
            near = inserted(last).then_some(last);
            let end = near.and_then(|_| chain.find(|&at| !inserted(at)));
            if filled && end.is_some_and(|end| level(end) != level(last)) {
                out.insert(last);
            }
            bridge = near.filter(|_| end.is_none());
            filled &= near.is_some();
        }
        out
    }

    /// 接受了作者全部修订的样子，和接受了全部建议的样子，对不对得上。对不上的，
    /// 是里面有建议表达不了的修订：并段、删整段。移动一律算。
    fn structural(&self, unit: &Unit) -> bool {
        let moves = |one: Revised| {
            let mut all = one.inserted.into_iter().chain(one.deleted);
            all.any(|one| self.doc.revisions[one].kind == RevisionKind::Move)
        };
        // 一行里有几个注号和图没有删掉，不管在哪个字旁边。
        const FIXED: char = '\u{fffc}';
        let mut anchor = self.known.first[unit.laids.start] as usize;
        let mut fixed = |inline: &Inline| {
            let known = matches!(inline, Inline::Anchor(one) if model_key(one).is_some());
            anchor += usize::from(known);
            usize::from(known && !self.deleted[anchor - 1])
        };
        let mut waiting = 0;
        let mut clean = String::new();
        for at in unit.paragraphs.clone() {
            let paragraph = &self.doc.paragraphs[at];
            if moves(paragraph.mark) {
                return true;
            }
            for inline in &paragraph.content {
                waiting += fixed(inline);
                let Inline::Text(run) = inline else { continue };
                if moves(run.revised) {
                    return true;
                }
                if run.revised.deleted.is_none() {
                    clean.push_str(&run.text);
                }
            }
            if paragraph.mark.deleted.is_none() {
                clean.extend((0..std::mem::take(&mut waiting)).map(|_| FIXED));
                clean.push('\0');
                clean.extend(char::from_digit(paragraph.level, 36));
                clean.push('\0');
            }
        }
        clean.extend((0..waiting).map(|_| FIXED));
        let mut suggested = String::new();
        let mut waiting = 0;
        for laid in unit.laids.clone() {
            waiting += self
                .known
                .of(laid)
                .filter(|&id| !self.deleted[id as usize])
                .count();
            let one = &self.base.paragraphs[laid];
            let first = self
                .base
                .suggestions
                .partition_point(|s| s.paragraph < laid);
            let mut at = 0;
            let text: Vec<u16> = one.text.encode_utf16().collect();
            let mut out: Vec<u16> = Vec::new();
            let mine = self.base.suggestions[first..].iter();
            for one in mine.take_while(|s| s.paragraph == laid) {
                out.extend(&text[at..(one.start as usize).max(at)]);
                out.extend(one.replacement.encode_utf16());
                at = (one.end as usize).max(at);
            }
            out.extend(&text[at..]);
            suggested.push_str(&String::from_utf16_lossy(&out));
            match self.base.paragraphs.get(laid + 1) {
                Some(next) if unit.laids.contains(&(laid + 1)) => {
                    let end = one.place.starts_at + utf16_len(&one.text);
                    if next.place.starts_at == end + 1 {
                        suggested.push('\n');
                    }
                }
                _ => {
                    suggested.extend((0..std::mem::take(&mut waiting)).map(|_| FIXED));
                    suggested.push('\0');
                    suggested.extend(char::from_digit(one.level, 36));
                    suggested.push('\0');
                }
            }
        }
        // 每段是字、层级两截。没有字的段不算，有字的段断没断开要算。
        fn words(text: &str) -> impl Iterator<Item = (&str, Option<&str>)> {
            let mut all = text.split('\0');
            std::iter::from_fn(move || Some((all.next()?, all.next())))
                .filter(|one| !one.0.is_empty())
        }
        !words(&clean).eq(words(&suggested))
    }

    /// `two` 是不是和 `one` 同一个原件段落切出来的下一截；是的话中间空不空着一个软回车。
    pub(super) fn joined(&self, one: usize, two: usize) -> Option<bool> {
        let (first, second) = (self.base_of[one]?, self.base_of[two]?);
        let laid = &self.base.paragraphs;
        let (before, after) = (&laid[first], &laid[second]);
        let same = second == first + 1
            && after.place.piece == before.place.piece + 1
            && (after.part, after.place.number) == (before.part, before.place.number)
            && self.paragraph(one).level == self.paragraph(two).level;
        let end = before.place.starts_at + utf16_len(&before.text);
        same.then(|| after.place.starts_at == end + 1)
    }

    /// 稿件里在这个原件段落后面断开了，不管段落标记是不是作者插的。
    pub(super) fn breaks(&self, paragraph: usize) -> bool {
        let nth = self
            .units
            .partition_point(|one| one.paragraphs.end <= paragraph);
        let unit = &self.units[nth];
        !unit.laids.is_empty() && paragraph + 1 == unit.paragraphs.end
    }

    fn rank(&self, unit: &Unit) -> u8 {
        rank(self.doc.paragraphs[unit.paragraphs.start].part)
    }

    /// 原件的这一段，段落标记在稿件里算什么。
    fn end_of(&self, unit: &Unit, at: usize) -> End {
        let mark = self.doc.paragraphs[at].mark;
        if at + 1 < unit.paragraphs.end {
            End::Joined
        } else if !unit.laids.is_empty() {
            End::Real
        } else if kept(self.view, mark.inserted.is_some(), mark.deleted.is_some()) {
            End::Blank
        } else {
            End::Joined
        }
    }

    /// 没挪过的段，各在原件稿件的第几段；挪过的和新的没有。
    fn in_place(&self) -> Vec<Option<usize>> {
        let based: Vec<(usize, usize)> = self
            .base_of
            .iter()
            .enumerate()
            .filter_map(|(current, base)| Some((current, (*base)?)))
            .collect();
        let weights: Vec<(usize, u64)> = based
            .iter()
            .map(|&(current, at)| {
                let laid = &self.base.paragraphs[at];
                let unit = &self.units[self.unit_of[at]];
                // 带着批注、注号和图的，几段连成的，尽量留在原处；表格一定不动。
                let held = laid.anchors.len() + self.anchors[current].len();
                let held = held + 10 * (unit.paragraphs.len() - 1);
                let table = u64::from(laid.cell.is_some()) << 40;
                let text = self.paragraph(current).text.len() as u64 + 1;
                (at, text + 100_000 * held as u64 + table)
            })
            .collect();
        let chosen = plan::in_order(&weights);
        let mut places = vec![None; self.request.paragraphs.len()];
        for (nth, (current, at)) in based.into_iter().enumerate() {
            places[current] = chosen.contains(&nth).then_some(at);
        }
        places
    }

    /// 表格里的段一处也没动过。动过的不导：格子里拆段、删段写不稳，会把字写到别的格子里去。
    fn tables(&self, places: &[Option<usize>]) -> Result<(), Failed> {
        let laids = &self.base.paragraphs;
        let mut still = HashSet::new();
        // 前面最近的一段在哪张表里。
        let mut table = None;
        for (current, paragraph) in self.request.paragraphs.iter().enumerate() {
            let laid = places[current].map(|at| (at, &laids[at]));
            let cell = laid.and_then(|one| one.1.cell);
            let refuse = || Err(self.blocked(BlockedWhy::Table, current));
            match laid {
                Some((at, laid)) if cell.is_some() => {
                    let same = match paragraph.text == laid.text {
                        true => self.anchors_kept(current, at),
                        false => self.adopted(current, at),
                    };
                    if !same || paragraph.level != laid.level {
                        return refuse();
                    }
                    still.insert(at);
                }
                _ if paragraph.cell.is_some() => return refuse(),
                Some(_) => {}
                // 新段夹在同一张表的两格中间。
                None => {
                    let next = places[current..].iter().flatten().next();
                    let next = next.and_then(|&at| laids[at].cell).map(|one| one.table);
                    if table.is_some() && table == next {
                        return refuse();
                    }
                }
            }
            if laid.is_some() {
                table = cell.map(|one| one.table);
            }
        }
        for (at, laid) in laids.iter().enumerate() {
            if laid.cell.is_some() && !still.contains(&at) {
                return Err(self.mismatch(BlockedWhy::Table, "", self.near(at)));
            }
        }
        Ok(())
    }

    /// 这一段和原来的差别，正好是采纳了作者自己的几条建议。
    fn adopted(&self, current: usize, at: usize) -> bool {
        let first = self.base.suggestions.partition_point(|s| s.paragraph < at);
        let mine = self.base.suggestions[first..].iter();
        let mine = mine.take_while(|one| one.paragraph == at).count();
        // 采纳了的各把哪里换成了什么，照先后。
        let mut changes: Vec<(usize, usize, Vec<u16>)> = Vec::new();
        for nth in first..first + mine {
            let mut marks = self.request.marks.iter().zip(&self.originals);
            let taken = marks.find_map(|(mark, &original)| {
                let accepted =
                    (mark.kind, mark.state) == (MarkKind::Suggestion, MarkState::Accepted);
                match accepted && original == Some(nth) {
                    true => {
                        let one = &self.base.suggestions[nth];
                        Some((TextRange::new(one.start, one.end), one.replacement.clone()))
                    }
                    false if accepted => pair::widened(self.base, mark, nth),
                    false => None,
                }
            });
            if let Some((range, words)) = taken {
                let words = words.encode_utf16().collect();
                changes.push((range.start as usize, range.end as usize, words));
            }
        }
        changes.sort_by_key(|one| one.0);
        let old: Vec<u16> = self.base.paragraphs[at].text.encode_utf16().collect();
        let new: Vec<u16> = self.paragraph(current).text.encode_utf16().collect();
        let step = |reached: &BTreeSet<usize>, words: &[u16]| -> BTreeSet<usize> {
            let all = reached.iter().map(|&at| (at, at + words.len()));
            all.filter(|one| new.get(one.0..one.1) == Some(words))
                .map(|one| one.1)
                .collect()
        };
        // 走到旧文字的第几个，新文字可能走到了哪里。
        let ends = changes.iter().flat_map(|one| [one.0, one.1]);
        let mut reached: BTreeMap<usize, BTreeSet<usize>> = ends
            .chain([old.len()])
            .map(|at| (at, BTreeSet::new()))
            .collect();
        reached.entry(0).or_default().insert(0);
        let stops: Vec<usize> = reached.keys().copied().collect();
        for (nth, &stop) in stops.iter().enumerate() {
            // 添在这里的先走，再走从这里起头的。
            let here = changes.iter().filter(|one| one.0 == stop);
            let (added, replaced): (Vec<_>, Vec<_>) = here.partition(|one| one.1 == stop);
            for (_, end, words) in added.into_iter().chain(replaced) {
                let more = step(&reached[&stop], words);
                reached.entry(*end).or_default().extend(more);
            }
            if let Some(&next) = stops.get(nth + 1) {
                let more = step(&reached[&stop], &old[stop..next]);
                reached.entry(next).or_default().extend(more);
            }
        }
        let anchors = self.anchors[current].iter().map(|one| one.1);
        reached[&old.len()].contains(&new.len()) && anchors.eq(self.known.of(at))
    }

    fn anchors_kept(&self, current: usize, at: usize) -> bool {
        let before = self.known.of(at);
        let before = before.map(|id| (self.known.at[id as usize], id));
        before.eq(self.anchors[current].iter().copied())
    }

    /// 排出要重写的各处。`needs` 是现稿里哪几段另有东西要写，`touched` 是哪几个单元非重写不可。
    pub(super) fn regions<'x>(
        &self,
        original: Original<'x>,
        needs: &HashSet<usize>,
        touched: &HashSet<usize>,
        leaves: &mut Leaves<'x>,
        live: &Live,
    ) -> Result<Vec<Region>, Failed> {
        let request = self.request;
        let places = &self.places;
        self.tables(places)?;
        let moved: HashSet<usize> = (0..places.len())
            .filter(|&at| self.base_of[at].is_some() && places[at].is_none())
            .collect();

        // 每个单元手里有哪几段，后面跟着哪几段新的。
        let count = self.units.len();
        let mut owners = vec![Vec::new(); count];
        let mut extras = vec![Vec::new(); count];
        let mut heads: BTreeMap<u8, Vec<usize>> = BTreeMap::new();
        let mut last: HashMap<u8, usize> = HashMap::new();
        let mut renewed = vec![Vec::new(); self.renewed.len()];
        for (current, paragraph) in request.paragraphs.iter().enumerate() {
            if let Some(&nth) = self.noted.get(&current) {
                renewed[nth].push(current);
                continue;
            }
            let part = rank(paragraph.part);
            match places[current] {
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
        let mut dirty: Vec<bool> = (0..count)
            .map(|at| {
                let unit = &self.units[at];
                let mine = &owners[at];
                touched.contains(&at)
                    || mine.len() != unit.laids.len()
                    || mine.iter().zip(unit.laids.clone()).any(|(&current, laid)| {
                        let (now, one) = (self.paragraph(current), &self.base.paragraphs[laid]);
                        places[current] != Some(laid)
                            || now.text != one.text
                            || now.level != one.level
                            || !self.anchors_kept(current, laid)
                            || !self.veils.same(current, &self.known_veils, laid, &one.text)
                            || needs.contains(&current)
                    })
                    || mine.windows(2).any(|two| two[1] != two[0] + 1)
                    || self.marked && self.structural(unit)
                    || unit
                        .paragraphs
                        .clone()
                        .any(|one| self.settled.contains(&one) || self.apart.contains(&one))
            })
            .collect();

        // 相邻的改动单元能不能连着比：有一边整个没了，才可能是拆段并段。空段隔着也算相邻。
        let filled = |at: usize| !self.units[at].laids.is_empty();
        let mut after = vec![count; count];
        for at in (0..count.saturating_sub(1)).rev() {
            after[at] = if filled(at + 1) {
                at + 1
            } else {
                after[at + 1]
            };
        }
        let adjacent = |one: usize, two: usize| {
            (one..two).all(|at| {
                let (first, second) = (&self.units[at], &self.units[at + 1]);
                self.rank(first) == self.rank(second)
                    && (original.adjacent)(first.paragraphs.end - 1, second.paragraphs.start)
            })
        };
        // 不记修订时整段删掉、里面却有批注或书签的一头：前后得有一段一起重写，好把它放过去。
        if !self.track {
            for at in (0..count).filter(|&at| owners[at].is_empty() && filled(at)) {
                let laids = &self.base.paragraphs[self.units[at].laids.clone()];
                let mut anchors = laids.iter().flat_map(|one| &one.anchors);
                // 文本框里的批注跟着框没有了，不用放到哪里去。
                let whole = |one: &Anchor| match one {
                    Anchor::CommentPoint(comment) => self.boxed.contains(comment),
                    one => model_key(one).is_some(),
                };
                if anchors.all(|one| whole(&one.1)) {
                    continue;
                }
                let before = (0..at).rev().find(|&one| filled(one));
                match before.filter(|&one| !owners[one].is_empty() && adjacent(one, at)) {
                    Some(one) => dirty[one] = true,
                    None if after[at] < count && adjacent(at, after[at]) => dirty[after[at]] = true,
                    None => {}
                }
            }
        }
        let followed: Vec<bool> = extras.iter().map(|one| !one.is_empty()).collect();
        let glued = |one: usize, two: usize| {
            dirty[one]
                && dirty[two]
                && (owners[one].is_empty() && !followed[one] || owners[two].is_empty())
                && adjacent(one, two)
        };
        // 排在没动的单元后面的新段：能并进下一个改动单元的并进去，不能的单独插。
        let mut prefix = vec![Vec::new(); count];
        let mut lone: Vec<(Place, Vec<usize>)> = Vec::new();
        let cell = |one: usize| self.doc.paragraphs[one].cell;
        for at in (0..count).filter(|&at| filled(at)) {
            if extras[at].is_empty() {
                continue;
            }
            // 表格后面的新段插在整张表外面，改没改过那一段都一样。
            let paragraph = self.units[at].paragraphs.end - 1;
            let table = cell(paragraph).is_some();
            let next = after[at];
            if table || !dirty[at] {
                let new = std::mem::take(&mut extras[at]);
                if !table && next < count && next == at + 1 && dirty[next] && adjacent(at, next) {
                    prefix[next] = new;
                } else {
                    lone.push((Place::After { paragraph, table }, new));
                }
            }
        }
        for (part, head) in heads {
            let of_part = |at: &usize| self.rank(&self.units[*at]) == part;
            let first = (0..count).filter(|&at| filled(at)).find(of_part);
            let Some(first) = first.or_else(|| (0..count).find(of_part)) else {
                return Err(self.blocked(BlockedWhy::Nowhere, head[0]));
            };
            let paragraph = self.units[first].paragraphs.start;
            let table = cell(paragraph).is_some();
            match dirty[first] && !table && filled(first) {
                true => prefix[first].splice(0..0, head).for_each(drop),
                false => lone.push((Place::Before { paragraph, table }, head)),
            }
        }

        let notes = renewed.into_iter().enumerate();
        let notes = notes.filter(|one| !one.1.is_empty());
        lone.extend(notes.map(|(nth, all)| (Place::Note(nth), all)));

        // 一处一处。
        let mut spans: Vec<(Range<usize>, Vec<usize>)> = Vec::new();
        let mut at = 0;
        while at < count {
            if !dirty[at] {
                at += 1;
                continue;
            }
            let mut end = at + 1;
            if filled(at) {
                let mut tail = at;
                while after[tail] < count && glued(tail, after[tail]) {
                    tail = after[tail];
                }
                end = tail + 1;
            }
            let mut current = Vec::new();
            for one in at..end {
                current.extend_from_slice(&prefix[one]);
                current.extend_from_slice(&owners[one]);
                current.extend_from_slice(&extras[one]);
            }
            // 插在同一个原件段落两截中间的新段，要排回两截中间。
            current.sort_unstable();
            spans.push((at..end, current));
            at = end;
        }

        self.read(original, leaves, &spans, &lone)?;
        let sheet = Sheet::new(self, leaves, &moved, live);
        let mut regions = Vec::new();
        let mut gone = HashSet::new();
        for (units, current) in spans {
            let items = sheet.region(units.clone(), &current, &mut gone)?;
            regions.push(Region {
                units,
                place: Place::There,
                items,
            });
        }
        for (place, current) in lone {
            regions.push(Region {
                units: 0..0,
                place,
                items: sheet.region(0..0, &current, &mut gone)?,
            });
        }
        for region in &mut regions {
            let stays = |item: &Item| !matches!(item.what, What::Orig(tok) if gone.contains(&tok));
            region.items.retain(stays);
            if let Place::Note(nth) = region.place {
                sheet.numbered(&self.renewed[nth], &mut region.items);
            }
        }
        Ok(regions)
    }

    /// 用得着的单元拆成片。
    fn read<'x>(
        &self,
        original: Original<'x>,
        leaves: &mut Leaves<'x>,
        spans: &[(Range<usize>, Vec<usize>)],
        lone: &[(Place, Vec<usize>)],
    ) -> Result<(), Failed> {
        let mut wanted: BTreeSet<usize> = spans.iter().flat_map(|one| one.0.clone()).collect();
        let all = spans.iter().map(|one| &one.1);
        for &current in all.chain(lone.iter().map(|one| &one.1)).flatten() {
            let ids = self.anchors[current].iter().map(|one| one.1);
            wanted.extend(ids.map(|id| self.unit_of[self.known.laid[id as usize]]));
        }
        let comments: HashMap<&str, u32> = original
            .doc
            .comments
            .iter()
            .enumerate()
            .map(|(at, one)| (&*one.id, at as u32))
            .collect();
        for unit in wanted {
            let unit = &self.units[unit];
            let mut anchor = self.known.first[unit.laids.start];
            let mut reading = Reading::new(leaves, self.view, &comments, &mut anchor);
            for at in unit.paragraphs.clone() {
                let (element, outer) = original.elements[at];
                let end = self.end_of(unit, at);
                reading.read(at, element, &original.doc.paragraphs[at], outer, end)?;
            }
        }
        Ok(())
    }
}

pub(super) fn rank(part: Part) -> u8 {
    match part {
        Part::Body => 0,
        Part::Footnote => 1,
        Part::Endnote => 2,
    }
}

/// 作者还没处置的一处修订，照原件的写法原样留着：在现稿的哪里。
#[derive(Debug, Clone, Copy)]
pub(super) struct Alive {
    pub paragraph: usize,
    /// 第几个字。
    pub start: usize,
    pub end: usize,
}

/// 哪个单元里的第几处修订，到它现在的位置。
pub(super) type Live = HashMap<(usize, usize), Alive>;

/// 排一处时手里拿着的。
struct Sheet<'s, 'a, 'x> {
    book: &'s Book<'a>,
    leaves: &'s Leaves<'x>,
    moved: &'s HashSet<usize>,
    live: &'s Live,
    /// 锚点是第几个记号。
    anchor_toks: HashMap<u32, u32>,
    /// 有头有尾的域里的记号。
    fielded: HashSet<u32>,
}

impl<'s, 'a, 'x> Sheet<'s, 'a, 'x> {
    fn new(
        book: &'s Book<'a>,
        leaves: &'s Leaves<'x>,
        moved: &'s HashSet<usize>,
        live: &'s Live,
    ) -> Self {
        let anchor_toks = leaves
            .toks
            .iter()
            .enumerate()
            .filter_map(|(at, tok)| match tok.kind {
                Kind::Anchor(id) => Some((id, at as u32)),
                _ => None,
            })
            .collect();
        // 域一层套一层，用前后差记深浅。
        let mut depth = vec![0_i32; leaves.toks.len() + 1];
        for &(from, to) in &leaves.fields {
            depth[from as usize] += 1;
            depth[to as usize] -= 1;
        }
        let mut now = 0;
        let mut fielded = HashSet::new();
        for (at, change) in depth.into_iter().enumerate() {
            now += change;
            if now > 0 {
                fielded.insert(at as u32);
            }
        }
        Self {
            book,
            leaves,
            moved,
            live,
            anchor_toks,
            fielded,
        }
    }

    fn kind(&self, tok: u32) -> Kind {
        self.leaves.toks[tok as usize].kind
    }

    fn role(&self, tok: u32) -> Role {
        let leaf = self.leaves.toks[tok as usize].leaf;
        self.leaves
            .leaves
            .get(leaf as usize)
            .map_or(Role::Plain, |leaf| leaf.role)
    }

    /// 稿件里数得着的：字、锚点和真的段落标记。
    fn counted(&self, tok: u32) -> bool {
        matches!(
            self.kind(tok),
            Kind::Char(_) | Kind::Anchor(_) | Kind::End(End::Real)
        )
    }

    fn toks(&self, units: Range<usize>) -> Range<u32> {
        let units = &self.book.units[units];
        let (Some(first), Some(last)) = (units.first(), units.last()) else {
            return 0..0;
        };
        let range = |at: usize| self.leaves.paragraphs[&at].clone();
        range(first.paragraphs.start).start..range(last.paragraphs.end - 1).end
    }

    fn old(&self, toks: Range<u32>) -> Vec<Old> {
        toks.filter(|&tok| self.counted(tok))
            .map(|tok| Old {
                tok,
                letter: match self.kind(tok) {
                    Kind::Char(one) => Some(one),
                    Kind::End(_) => Some('\0'),
                    _ => None,
                },
                veil: self.leaves.toks[tok as usize].veil,
                home: 0,
            })
            .collect()
    }

    /// 现稿的一段排成一串。末尾是什么由调用方加。
    fn fresh(&self, current: usize, out: &mut Vec<New>) {
        let paragraph = self.book.paragraph(current);
        let mut push = |what, at| {
            let letter = matches!(what, Fresh::Char(_));
            out.push(New {
                what,
                at: (current, at),
                veil: letter.then(|| self.book.veils.at(current, at)).flatten(),
            });
        };
        let mut anchors = self.book.anchors[current].iter().peekable();
        let (mut units, mut count) = (0, 0);
        for one in paragraph.text.chars() {
            while let Some((_, id)) = anchors.next_if(|one| one.0 <= units) {
                push(Fresh::Anchor(*id), count);
            }
            push(Fresh::Char(one), count);
            units += one.len_utf16() as u32;
            count += 1;
        }
        for (_, id) in anchors {
            push(Fresh::Anchor(*id), count);
        }
    }

    /// `gone` 收下跟着挪走的段走了的批注记号，原处不再放。
    fn region(
        &self,
        units: Range<usize>,
        all: &[usize],
        gone: &mut HashSet<u32>,
    ) -> Result<Vec<Item>, Failed> {
        let toks = self.toks(units.clone());
        let mut old = self.old(toks.clone());
        // 稿件的每一段还在不在：没有了的，字该在哪一截里。
        let mut vanished = Vec::new();
        for laid in units
            .clone()
            .flat_map(|one| self.book.units[one].laids.clone())
        {
            let toks = self.laid(laid);
            let from = old.partition_point(|one| one.tok < toks.start);
            let to = old.partition_point(|one| one.tok < toks.end);
            match all.iter().find(|&&one| self.book.places[one] == Some(laid)) {
                Some(&home) => old[from..to].iter_mut().for_each(|one| one.home = home),
                None => vanished.push((laid, from..to)),
            }
        }
        let mut new = Vec::new();
        let mut same = Vec::new();
        for (nth, &current) in all.iter().enumerate() {
            if self.moved.contains(&current) {
                new.push(New {
                    what: Fresh::Moved,
                    at: (current, 0),
                    veil: None,
                });
                continue;
            }
            let start = new.len();
            self.fresh(current, &mut new);
            if let Some(at) = self.book.places[current] {
                self.same(at, &old, &new, start, &mut same);
            }
            let next = all.get(nth + 1).filter(|next| !self.moved.contains(next));
            let what = match next.and_then(|&next| self.book.joined(current, next)) {
                Some(true) => Fresh::Char('\n'),
                Some(false) => Fresh::Seam,
                None => Fresh::Break,
            };
            let length = self.book.paragraph(current).text.chars().count();
            new.push(New {
                what,
                at: (current, length),
                veil: None,
            });
        }
        // 整段搬走的，字都在新地方，不和留下的比。
        let away: HashSet<usize> = self
            .moved
            .iter()
            .filter_map(|&one| self.book.base_of[one])
            .collect();
        for (_, range) in vanished.iter().filter(|one| away.contains(&one.0)) {
            old[range.clone()]
                .iter_mut()
                .for_each(|one| one.letter = None);
        }
        let mut items = self.compare(&old, &new, &same);
        // 没有了的一段，字留下不到一半，留下的字也没有自成一段：是整段删掉的，
        // 碰巧一样的几个字不算它的。
        let mut again = false;
        let mut owner = vec![usize::MAX; old.len()];
        for (nth, (_, range)) in vanished.iter().enumerate() {
            owner[range.clone()].fill(nth);
        }
        let mut stay: Vec<HashMap<usize, usize>> = vec![HashMap::new(); vanished.len()];
        for item in items.iter().filter(|item| item.ed == Ed::Kept) {
            if let (What::Orig(tok), Some(at)) = (&item.what, item.at) {
                let nth = old.partition_point(|one| one.tok < *tok);
                if old.get(nth).is_some_and(|one| one.tok == *tok)
                    && let Some(stay) = stay.get_mut(owner[nth])
                {
                    *stay.entry(at.0).or_default() += 1;
                }
            }
        }
        for ((_, range), stay) in vanished.into_iter().zip(stay) {
            let own = stay.iter().any(|(&current, &count)| {
                let length = self.book.paragraph(current).text.chars().count();
                self.book.places[current].is_none() && count * 2 >= length
            });
            let count: usize = stay.values().sum();
            if !own && count > 0 && count * 2 < range.len() {
                old[range].iter_mut().for_each(|one| one.letter = None);
                again = true;
            }
        }
        if again {
            items = self.compare(&old, &new, &same);
        }
        let items = self.whole_elements(items)?;
        let mut items = self.interleave(items, toks.clone());
        self.settle(&mut items, units, toks);
        let items = self.tuck(items);

        let mut out = Vec::with_capacity(items.len());
        for item in items {
            match item.what {
                What::Moved(current) => {
                    out.extend(self.moved(current, gone)?);
                    // 另写一条的注，导入时切开的几截在新处还是一段。
                    let next = all.iter().position(|&one| one == current);
                    let next = next.filter(|_| self.book.noted.contains_key(&current));
                    let next = next.and_then(|nth| all.get(nth + 1));
                    let what = match next.and_then(|&next| self.book.joined(current, next)) {
                        Some(true) => What::New('\n'),
                        Some(false) => What::Seam,
                        None => continue,
                    };
                    if let Some(end) = out.last_mut() {
                        end.what = what;
                    }
                }
                _ => out.push(item),
            }
        }
        Ok(out)
    }

    /// 另写的一条注，注文前面也要有注号：原来那一处没有跟着哪一段搬来的，补在最前面。
    fn numbered(&self, note: &Renewed, items: &mut Vec<Item>) {
        let own = |tok: &Tok| {
            let leaf = self.leaves.leaves.get(tok.leaf as usize);
            leaf.is_some_and(|leaf| matches!(&*leaf.el.name, "w:footnoteRef" | "w:endnoteRef"))
                && self.book.note_of(tok.paragraph as usize).as_ref() == Some(&note.key)
        };
        let copied = items.iter().any(|item| match item.what {
            What::Copy(tok) => own(&self.leaves.toks[tok as usize]),
            _ => false,
        });
        if copied {
            return;
        }
        if let Some(at) = self.leaves.toks.iter().position(own) {
            items.insert(0, Item::new(What::Copy(at as u32), Ed::Inserted));
        }
    }

    /// 一段的开头和它自己原来（导入时的第 `at` 段）一样的字直接对上，不和别处碰巧一样的字比；
    /// 前面拆走了、并进来了、改过了的，对末尾。
    fn same(
        &self,
        at: usize,
        old: &[Old],
        new: &[New],
        start: usize,
        out: &mut Vec<(usize, usize)>,
    ) {
        let toks = self.laid(at);
        let from = old.partition_point(|one| one.tok < toks.start);
        let to = old.partition_point(|one| one.tok < toks.end);
        let mine = (from..to).filter_map(|nth| Some((nth, old[nth].letter?)));
        let before: Vec<(usize, char)> = mine.collect();
        let after: Vec<(usize, char)> = (start..new.len())
            .filter_map(|nth| match new[nth].what {
                Fresh::Char(letter) => Some((nth, letter)),
                _ => None,
            })
            .collect();
        let agree = |one: &(&(usize, char), &(usize, char))| {
            let (letter, veils) = (one.0.1, (old[one.0.0].veil, new[one.1.0].veil));
            letter == one.1.1 && alike(letter, veils.0, veils.1)
        };
        let size = before.len().min(after.len());
        let head = before.iter().zip(&after).take_while(agree).count();
        let ends = before.iter().rev().zip(after.iter().rev());
        let (head, tail) = match ends.take_while(agree).count() {
            all if all == size && head < size => (0, size),
            // 末尾一样的不到一半，说不准是不是碰巧。
            some if some * 2 < size => (head, 0),
            some => (head, some.min(size - head)),
        };
        let fore = before.iter().zip(&after).take(head);
        let rear = before[before.len() - tail..]
            .iter()
            .zip(&after[after.len() - tail..]);
        let pairs = fore.chain(rear);
        out.extend(pairs.map(|(one, two)| (one.0, two.0)));
    }

    fn compare(&self, old: &[Old], new: &[New], same: &[(usize, usize)]) -> Vec<Item> {
        let mut items = plan::compare(old, new, same, |tok| match self.kind(tok) {
            Kind::Anchor(id) => Some(id),
            _ => None,
        });
        for item in &mut items {
            if let What::Copy(id) = item.what {
                item.what = What::Copy(self.anchor_toks[&id]);
            }
        }
        items
    }

    /// 注音这类一个元素里有几个字的，要么整个留，要么整个换：动了一半的，留下的那几个字另写。
    fn whole_elements(&self, mut items: Vec<Item>) -> Result<Vec<Item>, Failed> {
        let several = |item: &Item| match item.what {
            What::Orig(tok) => {
                let at = self.leaves.toks[tok as usize].leaf;
                let leaf = self.leaves.leaves.get(at as usize)?;
                let count = leaf.toks.clone().filter(|&one| self.counted(one)).count();
                (!leaf.text && count > 1).then_some((at, count))
            }
            _ => None,
        };
        let mut at = 0;
        while at < items.len() {
            let Some((leaf, count)) = several(&items[at]) else {
                at += 1;
                continue;
            };
            let same = |item: &Item| several(item).is_some_and(|one| one.0 == leaf);
            let run = items[at..].iter().take_while(|one| same(one)).count();
            let ed = items[at].ed;
            if run == count && items[at..at + count].iter().all(|one| one.ed == ed) {
                at += count;
                continue;
            }
            // 原来的整个删掉，排在头一个那里；留下的字原地重写。
            let mut left = count;
            let mut nth = at;
            let mut deleted = Vec::new();
            while left > 0 && nth < items.len() {
                if same(&items[nth]) {
                    left -= 1;
                    let What::Orig(tok) = items[nth].what else {
                        unreachable!()
                    };
                    deleted.push(Item::new(What::Orig(tok), Ed::Deleted));
                    match (items[nth].ed, self.kind(tok)) {
                        (Ed::Deleted, _) => {
                            items.remove(nth);
                            continue;
                        }
                        (_, Kind::Char(one)) => {
                            items[nth].what = What::New(one);
                            items[nth].ed = Ed::Inserted;
                            items[nth].veil = self.leaves.toks[tok as usize].veil;
                            items[nth].from = Some(tok);
                            items[nth].look = self.leaves.run(tok);
                        }
                        // 里面有图或者注号：再抄一份会连字带来，写不对。
                        _ => {
                            let current = items[nth].at.map_or(0, |one| one.0);
                            return Err(self.book.blocked(BlockedWhy::Mixed, current));
                        }
                    }
                }
                nth += 1;
            }
            items.splice(at..at, deleted);
            at += count;
        }
        Ok(items)
    }

    /// 作者插入的字现在该在哪个字以前。
    fn unread(&self, tok: u32) -> Option<(usize, usize)> {
        let one = &self.leaves.toks[tok as usize];
        let leaf = &self.leaves.leaves[one.leaf as usize];
        let revision = leaf.revised.inserted?;
        let unit = self.unit_with(one.paragraph as usize);
        let alive = self.live.get(&(unit, revision))?;
        // 删一处插一处合成的，插在删掉的字后面的，算在末尾。
        let before = (leaf.toks.start..self.toks(unit..unit + 1).end)
            .find(|&next| self.deleted_by(next) == Some(revision));
        let at = if before.is_some() {
            alive.start
        } else {
            alive.end
        };
        Some((alive.paragraph, at))
    }

    fn deleted_by(&self, tok: u32) -> Option<usize> {
        let one = &self.leaves.toks[tok as usize];
        let leaf = self.leaves.leaves.get(one.leaf as usize)?;
        matches!(one.kind, Kind::Char(_))
            .then_some(leaf.revised.deleted)
            .flatten()
    }

    fn unit_with(&self, paragraph: usize) -> usize {
        let units = &self.book.units;
        units.partition_point(|one| one.paragraphs.end <= paragraph)
    }

    /// 看不见的和稿件里没有的，按原来的先后插回去。新字夹在里面时，收尾的（批注、域的末尾）
    /// 跟着前面的字，开头的跟着后面的字；换掉的字是批注里的最后几个，换上的也算批注里的。
    fn interleave(&self, items: Vec<Item>, toks: Range<u32>) -> Vec<Item> {
        let mut out = Vec::with_capacity(items.len());
        let mut next = toks.start;
        let keep = |tok: u32| Item::new(What::Orig(tok), Ed::Kept);
        let gap = |from: u32| -> u32 {
            (from..toks.end)
                .find(|&tok| self.counted(tok))
                .unwrap_or(toks.end)
        };
        let mut fresh = false;
        // 前一个原字是删掉的：新字是换上去的，还算在里面，到新分段为止。
        let mut replaced = false;
        // 还没放的收尾记号，到第几个。
        let mut closing = None;
        let mut until = 0;
        for item in items {
            if let What::Orig(tok) = item.what {
                out.extend((next..tok).map(keep));
                next = tok + 1;
                fresh = false;
                replaced = item.ed == Ed::Deleted;
                closing = None;
                out.push(item);
                continue;
            }
            if !fresh {
                fresh = true;
                until = gap(next);
                let ends = |&tok: &u32| {
                    matches!(
                        self.role(tok),
                        Role::FieldEnds
                            | Role::CommentEnd(_)
                            | Role::CommentMark(_)
                            | Role::RangeEnd
                    )
                };
                // 批注从这里起、后面才圈着字的，不能为了收尾把它的起点也带到新字前面去。
                let shut = |comment: u32| {
                    let mut all = (next..until).map(|tok| self.role(tok));
                    all.any(|one| matches!(one, Role::CommentEnd(one) if one == comment))
                };
                let stops = |&tok: &u32| match self.role(tok) {
                    Role::CommentStart(comment) => !shut(comment),
                    _ => matches!(self.kind(tok), Kind::End(_)),
                };
                let line = (next..until).take_while(|tok| !stops(tok));
                closing = line.filter(ends).last();
            }
            let apart = matches!(item.what, What::Break(_) | What::Moved(_));
            if let Some(last) = closing.filter(|_| !replaced || apart) {
                out.extend((next..=last).map(keep));
                next = next.max(last + 1);
                closing = None;
            }
            if let Some(at) = item.at {
                let before = |&tok: &u32| {
                    self.kind(tok) == Kind::Unread
                        && self.unread(tok).is_some_and(|place| place <= at)
                };
                if let Some(last) = (next..until).rfind(before) {
                    out.extend((next..=last).map(keep));
                    next = last + 1;
                }
            }
            out.push(item);
        }
        out.extend((next..toks.end).map(keep));
        out
    }

    /// 字删光了，跟着它的看不见的东西去留：整个域、整段。空段夹在并起来的两段中间的，跟着没有。
    fn settle(&self, items: &mut [Item], units: Range<usize>, toks: Range<u32>) {
        let size = toks.len();
        let place = |tok: u32| (tok - toks.start) as usize;
        // 数得着的、删掉的，各累计到第几个。
        let mut counts = vec![(0_u32, 0_u32); size + 1];
        for item in items.iter() {
            if let What::Orig(tok) = item.what
                && self.counted(tok)
            {
                counts[place(tok) + 1] = (1, u32::from(item.ed == Ed::Deleted));
            }
        }
        for at in 0..size {
            counts[at + 1].0 += counts[at].0;
            counts[at + 1].1 += counts[at].1;
        }
        let emptied = |range: Range<u32>| {
            let (from, to) = (counts[place(range.start)], counts[place(range.end)]);
            to.0 > from.0 && to.0 - from.0 == to.1 - from.1
        };
        let mut gone = vec![0_i32; size + 1];
        let mut drop = |range: Range<u32>| {
            gone[place(range.start)] += 1;
            gone[place(range.end)] -= 1;
        };
        let first = self
            .leaves
            .fields
            .partition_point(|one| one.1 <= toks.start);
        for &(from, to) in &self.leaves.fields[first..] {
            if from >= toks.end {
                break;
            }
            if from >= toks.start && to <= toks.end && emptied(from..to) {
                drop(from..to);
            }
        }
        for unit in units {
            let mine = self.toks(unit..unit + 1);
            if emptied(mine.clone()) {
                drop(mine);
            }
        }
        for at in 0..size {
            gone[at + 1] += gone[at];
        }

        // 这一段里已经有留下的字了，还没到它的段落标记。
        let mut open = false;
        for item in items {
            let What::Orig(tok) = item.what else {
                match item.what {
                    What::Break(_) | What::Moved(_) => open = false,
                    What::New(_) | What::Copy(_) => open = true,
                    _ => {}
                }
                continue;
            };
            match self.kind(tok) {
                Kind::Char(_) | Kind::Anchor(_) => open |= item.ed == Ed::Kept,
                Kind::Unread => open |= self.unread(tok).is_some(),
                Kind::End(End::Real) => open &= item.ed != Ed::Kept,
                Kind::End(End::Blank) if open => item.ed = Ed::Deleted,
                Kind::Hidden if gone[place(tok)] > 0 => {
                    let leaf = self.leaves.toks[tok as usize].leaf as usize;
                    let role = self.role(tok);
                    let code = matches!(role, Role::FieldOpens | Role::FieldEnds);
                    if self.leaves.leaves[leaf].run != super::leaves::NONE
                        && (role == Role::Plain || code && self.fielded.contains(&tok))
                    {
                        item.ed = Ed::Deleted;
                    }
                }
                _ => {}
            }
        }
    }

    /// 批注的起记号和它圈着的头一个字在同一段，止记号和最后一个字在同一段：中间只隔着
    /// 删掉的字和分段的，挪过去。一个字也没圈着的不动。
    fn tuck(&self, items: Vec<Item>) -> Vec<Item> {
        let role = |item: &Item| match item.what {
            What::Orig(tok) => self.role(tok),
            _ => Role::Plain,
        };
        let live = |item: &Item| match item.what {
            What::New(_) | What::Copy(_) => true,
            What::Orig(tok) => match self.kind(tok) {
                Kind::Char(_) | Kind::Anchor(_) => item.ed == Ed::Kept,
                Kind::Unread => self.unread(tok).is_some(),
                _ => false,
            },
            _ => false,
        };
        let breaks = |item: &Item| match item.what {
            What::Break(_) | What::Moved(_) => true,
            What::Orig(tok) => {
                item.ed == Ed::Kept && matches!(self.kind(tok), Kind::End(End::Real | End::Blank))
            }
            _ => false,
        };
        // 往后看：下一个还在的字、它以前最后一处分段。
        let mut lands: Vec<(usize, usize)> = Vec::new();
        let mut ends: HashMap<u32, usize> = HashMap::new();
        let (mut next, mut after) = (items.len(), None);
        for (nth, item) in items.iter().enumerate().rev() {
            if live(item) {
                (next, after) = (nth, None);
            } else if breaks(item) {
                after = after.or(Some(nth + 1));
            }
            match role(item) {
                Role::CommentEnd(one) => drop(ends.insert(one, nth)),
                Role::CommentStart(one) => {
                    let some = ends.get(&one).is_none_or(|&end| end > next);
                    lands.extend(
                        after
                            .filter(|_| some && next < items.len())
                            .map(|at| (nth, at)),
                    );
                }
                _ => {}
            }
        }
        // 往前看：上一个还在的字、它以后头一处分段。
        let mut starts: HashMap<u32, usize> = HashMap::new();
        let mut closed: HashMap<u32, usize> = HashMap::new();
        let (mut last, mut before) = (None, None);
        for (nth, item) in items.iter().enumerate() {
            if live(item) {
                (last, before) = (Some(nth), None);
            } else if breaks(item) {
                before = before.or(Some(nth));
            }
            match role(item) {
                Role::CommentStart(one) => drop(starts.insert(one, nth)),
                Role::CommentEnd(one) => {
                    let some = starts
                        .get(&one)
                        .is_none_or(|start| Some(start) < last.as_ref());
                    if let Some(at) = before.filter(|_| some && last.is_some()) {
                        lands.push((nth, at));
                        closed.insert(one, at);
                    }
                }
                Role::CommentMark(one) => lands.extend(closed.get(&one).map(|&at| (nth, at))),
                _ => {}
            }
        }
        if lands.is_empty() {
            return items;
        }
        let away: HashSet<usize> = lands.iter().map(|one| one.0).collect();
        lands.sort_by_key(|one| (one.1, one.0));
        let moved: Vec<(usize, Item)> = lands
            .into_iter()
            .map(|(from, to)| (to, items[from].clone()))
            .collect();
        let mut moved = moved.into_iter().peekable();
        let mut out = Vec::with_capacity(items.len());
        for (nth, item) in items.into_iter().enumerate() {
            while let Some((_, one)) = moved.next_if(|one| one.0 == nth) {
                out.push(one);
            }
            if !away.contains(&nth) {
                out.push(item);
            }
        }
        out.extend(moved.map(|one| one.1));
        out
    }

    /// 稿件里的一段在原件里占哪几个记号，不含段落标记。
    fn laid(&self, laid: usize) -> Range<u32> {
        let unit = self.book.unit_of[laid];
        let mut toks = self.toks(unit..unit + 1);
        toks.end -= 1;
        if self.book.units[unit].laids.len() == 1 {
            return toks;
        }
        let one = &self.book.base.paragraphs[laid];
        let (start, end) = (
            one.place.starts_at,
            one.place.starts_at + utf16_len(&one.text),
        );
        let mut units = 0;
        let mut mine = Vec::new();
        for tok in toks {
            match self.kind(tok) {
                Kind::Char(one) => {
                    if units >= start && units < end {
                        mine.push(tok);
                    }
                    units += one.len_utf16() as u32;
                }
                Kind::Anchor(id) if self.book.known.laid[id as usize] == laid => mine.push(tok),
                _ => {}
            }
        }
        match (mine.first(), mine.last()) {
            (Some(&first), Some(&last)) => first..last + 1,
            _ => 0..0,
        }
    }

    /// 挪过来的一段：照原来那一段抄，改过的地方写新的。
    fn moved(&self, current: usize, gone: &mut HashSet<u32>) -> Result<Vec<Item>, Failed> {
        let Some(base) = self.book.base_of[current] else {
            return Err(Failed::broken("挪过的段找不到原处"));
        };
        let toks = self.laid(base);
        let whole = self.book.units[self.book.unit_of[base]].laids.len() == 1;
        let mut new = Vec::new();
        self.fresh(current, &mut new);
        let old = self.old(toks.clone());
        let mut same = Vec::new();
        self.same(base, &old, &new, 0, &mut same);
        let items = self.compare(&old, &new, &same);
        let items = self.interleave(self.whole_elements(items)?, toks.clone());

        // 起止都在这一段里的批注跟着走；跨段的留在原处，起止的先后才不会乱。
        let laid = &self.book.base.paragraphs[base];
        let point = |comment: u32| {
            let same = |one: &(u32, Anchor)| one.1 == Anchor::CommentPoint(comment as usize);
            laid.anchors.iter().any(same)
        };
        // 另写一条的注，整条注一起看。
        let mut together = vec![current];
        if let Some(note) = self.book.noted.get(&current) {
            let mine = |one: &usize| self.book.noted.get(one) == Some(note);
            together = (0..self.book.places.len()).filter(mine).collect();
        }
        let mut held: HashMap<u32, [Option<usize>; 3]> = HashMap::new();
        for &one in &together {
            let laid = self.book.base_of[one].map(|laid| self.laid(laid));
            for tok in laid.into_iter().flatten() {
                let (comment, nth) = match self.role(tok) {
                    Role::CommentStart(comment) => (comment, 0),
                    Role::CommentEnd(comment) => (comment, 1),
                    Role::CommentMark(comment) => (comment, 2),
                    _ => continue,
                };
                held.entry(comment).or_default()[nth] = Some(one);
            }
        }
        let goes_along = |one: &[Option<usize>; 3]| match one {
            [Some(start), Some(end), mark] => {
                start == end || start < end && mark.is_some_and(|mark| mark >= *end)
            }
            _ => false,
        };
        let mut out = Vec::new();
        for mut item in items {
            let What::Orig(tok) = item.what else {
                out.push(item);
                continue;
            };
            let counted = self.counted(tok);
            if counted && item.ed == Ed::Deleted {
                continue;
            }
            let goes = match (self.kind(tok), self.role(tok)) {
                _ if counted => true,
                // 作者没处置的修订在这里另写，不抄。
                (Kind::Unread, _) => false,
                (_, Role::CommentStart(one) | Role::CommentEnd(one) | Role::CommentMark(one)) => {
                    let ends = held.get(&one).filter(|one| one[..2] != [None, None]);
                    ends.map_or_else(|| point(one), goes_along)
                }
                (_, Role::FieldOpens | Role::FieldEnds) => self.fielded.contains(&tok),
                (Kind::Hidden, Role::Plain) => {
                    let leaf = self.leaves.toks[tok as usize].leaf;
                    whole && self.leaves.leaves[leaf as usize].run != super::leaves::NONE
                }
                _ => false,
            };
            if !goes {
                continue;
            }
            // 批注在原处就没有了；别的在原处按删掉写。
            if matches!(
                self.role(tok),
                Role::CommentStart(_) | Role::CommentEnd(_) | Role::CommentMark(_)
            ) {
                gone.insert(tok);
            }
            item.what = What::Copy(tok);
            item.ed = Ed::Inserted;
            out.push(item);
        }
        let mut end = Item::new(What::Break(current), Ed::Inserted);
        let length = self.book.paragraph(current).text.chars().count();
        end.at = Some((current, length));
        out.push(end);
        Ok(out)
    }
}
