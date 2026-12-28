//! 接受着的建议，写进稿件的那几个字现在在稿面上的哪一处。
//!
//! 不拿字去找：一个逗号、一个“的”，书里到处都有，旁边就可能有一个一样的。接受时换在哪里，操作日志里写着，之后
//! 每一次改动也写着，一步一步推过去就是准的。推到哪里记在版本和恢复的账里，恢复换掉了整份稿面，就从那里接着推。
//!
//! 真推不准的不猜，记成 [`Where::Unsure`]：返回时那几个字留着，标记也还算接受着，另外点名。

use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};

use ai7_protocol::{
    error::ServiceError,
    ids::{ManuscriptId, MarkId, ParagraphId, VersionId},
    ops::manuscript::Half,
};
use ai7_store::{parse, unreadable};
use ai7_text::{TextRange, utf16_len};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    places::{Places, Spot},
    recorded::{self, MarkThen},
    restore::known_from,
    returning::SENTENCE,
    settling::Look,
};
use crate::{
    paragraphs::Paragraph,
    record::{corrupt, json},
};

/// 写进稿件的字在哪里。早先的程序没有记、日志又清空过的，不知道，另用空的表示。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Where {
    /// 就在这里。
    At(Block),
    /// 作者后来改过、删掉了。
    Gone,
    /// 在这几段里，认不准是哪几个：从中间拆成了两段，或者改到它们的那几个字又改过。
    Unsure(Vec<ParagraphId>),
}

impl Where {
    pub(super) fn on(place: Spot) -> Self {
        Self::At(Block::at(place.paragraph, place.start))
    }

    /// 正好是 `words` 的一处。后来的建议改到了它们的、说不准的，是空的。
    pub(super) fn spot(&self, words: &str) -> Option<Spot> {
        match self {
            Self::At(block) if block.covered.is_none() && !block.doubtful => {
                let (start, end) = block.range(words);
                Some(Spot {
                    paragraph: block.paragraph,
                    start,
                    end,
                })
            }
            _ => None,
        }
    }

    /// 稿面换过以后还在哪里。`words` 是写进去的字，挨着的字变了的说不清，是空的。
    pub(super) fn stays(&self, words: &str, places: &Places<'_>) -> Option<Self> {
        let Self::At(block) = self else {
            return None;
        };
        let (start, end) = block.range(words);
        let spot = places.stays(Spot {
            paragraph: block.paragraph,
            start,
            end,
        })?;
        Some(Self::At(Block {
            paragraph: spot.paragraph,
            start: spot.start,
            ..block.clone()
        }))
    }

    /// 在哪一段。认不准的可能有几段。
    pub(super) fn paragraphs(&self) -> &[ParagraphId] {
        match self {
            Self::At(block) => std::slice::from_ref(&block.paragraph),
            Self::Unsure(all) => all,
            Self::Gone => &[],
        }
    }
}

/// 写进去的一处字。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Block {
    pub paragraph: ParagraphId,
    pub start: u32,
    /// 改成了空的几条停在同一处时，从前往后是第几条。
    #[serde(default, skip_serializing_if = "is_first")]
    nth: u32,
    /// 只有一个字、只有标点的剪到了这里，也可能是编辑碰巧打了一样的。
    #[serde(default, skip_serializing_if = "is_sure")]
    doubtful: bool,
    /// 后来接受的建议改到了其中几个字。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    covered: Option<Box<Covered>>,
}

fn is_first(nth: &u32) -> bool {
    *nth == 0
}

fn is_sure(doubtful: &bool) -> bool {
    !doubtful
}

/// 几条建议叠在一起的一片：后来的一条一条退掉，原来那几个字才又完整。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Covered {
    /// 这一片现在是哪些字。
    text: String,
    /// 全退掉以后，自己那几个字从这一片的哪里起。
    within: u32,
    /// 改到它们的各条，后接受的在后。
    by: Vec<Cover>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Cover {
    mark: MarkId,
    /// 接受那时，在这一片的哪里。
    at: u32,
    old: String,
    new: String,
}

impl Block {
    fn at(paragraph: ParagraphId, start: u32) -> Self {
        Self {
            paragraph,
            start,
            nth: 0,
            doubtful: false,
            covered: None,
        }
    }

    /// 连后来改到它们的在内，这一片是哪些字。
    fn text<'a>(&'a self, words: &'a str) -> &'a str {
        self.covered.as_ref().map_or(words, |one| &one.text)
    }

    /// 从哪里到哪里。
    fn range(&self, words: &str) -> (u32, u32) {
        (self.start, self.start + utf16_len(self.text(words)))
    }

    /// 接受了 `mark`，从 `start` 起的 `old` 换成了 `new`，和这一片叠着。
    fn cover(&mut self, words: &str, mark: MarkId, start: u32, old: &str, new: &str) -> Option<()> {
        let (from, to) = self.range(words);
        let end = start + utf16_len(old);
        let part = |from: u32, to: u32| {
            let range = TextRange::new(from.max(start) - start, to.max(start) - start);
            range.slice(old).ok()
        };
        let left = part(start, from.clamp(start, end))?;
        let right = part(to.clamp(start, end), end)?;
        let longer = utf16_len(left);
        let covered = self.covered.get_or_insert_with(|| {
            Box::new(Covered {
                text: words.to_owned(),
                within: 0,
                by: Vec::new(),
            })
        });
        covered.text = format!("{left}{}{right}", covered.text);
        covered.within += longer;
        for one in &mut covered.by {
            one.at += longer;
        }
        self.start = from.min(start);
        let at = start - self.start;
        exchange(&mut covered.text, at, old, new)?;
        covered.by.push(Cover {
            mark,
            at,
            old: old.to_owned(),
            new: new.to_owned(),
        });
        Some(())
    }

    /// 改到它们的 `mark` 现在从 `start` 起，换成了 `text`。换回原来那几个字的，这一条就算退掉了。
    fn uncover(&mut self, mark: MarkId, start: u32, text: &str) -> Option<()> {
        let covered = self.covered.as_mut()?;
        let nth = covered.by.iter().position(|one| one.mark == mark)?;
        let mut at = start.checked_sub(self.start)?;
        let (old, new) = (covered.by[nth].old.clone(), covered.by[nth].new.clone());
        exchange(&mut covered.text, at, &new, text)?;
        // 比它还晚的几条和它不相干，在它后面的跟着挪。
        for one in covered.by[nth + 1..].iter_mut().rev() {
            let (was, is) = (utf16_len(&one.old), utf16_len(&one.new));
            if one.at + is <= at {
                at = at - is + was;
            } else {
                one.at = one.at - utf16_len(&new) + utf16_len(text);
            }
        }
        if text == old {
            covered.by.remove(nth);
        } else {
            covered.by[nth].new = text.to_owned();
        }
        if covered.by.is_empty() {
            self.start += covered.within;
            self.covered = None;
        }
        Some(())
    }
}

/// 从 `at` 起的 `old` 换成 `new`。不是这几个字的是空的。
fn exchange(text: &mut String, at: u32, old: &str, new: &str) -> Option<()> {
    let from = TextRange::new(0, at).slice(text).ok()?.len();
    let to = from + old.len();
    if text.get(from..to) != Some(old) {
        return None;
    }
    text.replace_range(from..to, new);
    Some(())
}

/// 一条写进去的字，和它们在哪里。
#[derive(Debug, Clone)]
struct One {
    words: Rc<str>,
    place: Where,
    /// 整个去掉了的，去掉时是什么样子：可能是剪下来，还要贴到别处。
    lost: Option<Lost>,
}

#[derive(Debug, Clone)]
struct Lost {
    /// 一起去掉的字，和这一片从它的第几个字节起。
    cut: Rc<str>,
    at: usize,
    block: Block,
    /// 是第几步去掉的，有没有顺手换成别的字。
    step: usize,
    replaced: bool,
}

/// 每条建议写进去的字在哪里，跟着改动走。
#[derive(Default, Clone)]
pub(super) struct Written {
    all: HashMap<MarkId, One>,
    /// 每一段里有哪几条。
    on: HashMap<ParagraphId, HashSet<MarkId>>,
    /// 去掉了、还可能贴回来的。
    lost: HashSet<MarkId>,
    /// 走到了第几次提交、第几步，最后一次有字整个去掉是第几步。
    edit: i64,
    step: usize,
    cut: usize,
    /// 前一步换了哪几个字。先贴上、再去掉原处的，靠它认。
    last: Option<Retyped>,
    /// 还能撤销、能重做的各步。
    done: Vec<Group>,
    undone: Vec<Group>,
}

/// 编辑的一步，和它动过的各条在这一步以前（撤销过的是在这一步以后）的样子。
#[derive(Clone)]
struct Group {
    /// 撤销时说的是哪个号。
    step: String,
    /// 重做以后顶的是谁。
    stands_for: String,
    marks: HashMap<MarkId, Option<One>>,
}

/// 从 `start` 起的 `removed` 换成了 `inserted`。
#[derive(Clone)]
struct Retyped {
    /// 是哪一次提交。
    edit: i64,
    paragraph: ParagraphId,
    start: u32,
    removed: String,
    inserted: String,
    /// 只去掉了一部分的建议。紧接着贴上时，两段都要算。
    torn: Vec<MarkId>,
}

/// 日志里的一次提交。
struct Logged {
    seq: i64,
    step: String,
    undoes: Option<String>,
    changes: Vec<Change>,
    /// 这一次接受的。
    accepted: Vec<MarkId>,
}

enum Change {
    Text {
        paragraph: ParagraphId,
        start: u32,
        removed: String,
        inserted: String,
    },
    Split(Joint),
    Merge(Joint),
    Remove(ParagraphId, String),
}

/// 一道接缝，和日志里写的一样。
#[derive(Deserialize)]
struct Joint {
    at: u32,
    kept: Half,
    whole: ParagraphId,
    other: ParagraphId,
}

impl Joint {
    fn halves(&self) -> [ParagraphId; 2] {
        match self.kept {
            Half::Front => [self.whole, self.other],
            Half::Rear => [self.other, self.whole],
        }
    }
}

impl Written {
    /// 记着的这些。
    pub(super) fn of<'a>(marks: impl IntoIterator<Item = &'a MarkThen>) -> Self {
        let mut written = Self::default();
        for one in marks {
            if let (Some(words), Some(place)) = (&one.applied, one.wrote.clone()) {
                written.put(one.mark, words, place);
            }
        }
        written
    }

    /// 从日志里推出来的，推到“正文与结构”分区的 `until` 那一版为止。从那以前最近一次恢复推起：那时在哪里，账里
    /// 记着。没有恢复过的，从日志的开头推。推的时候没有看稿面，[`check`](Self::check) 过才算数。
    pub(super) fn replayed(
        connection: &Connection,
        manuscript: ManuscriptId,
        until: i64,
    ) -> Result<Self, ServiceError> {
        let (mut written, since) = Self::restored(connection, manuscript, until)?;
        let mut query = connection.prepare_cached(LOG).map_err(unreadable)?;
        let mut rows = query
            .query(params![manuscript.to_string(), since, until])
            .map_err(unreadable)?;
        let mut edit: Option<Logged> = None;
        while let Some(row) = rows.next().map_err(unreadable)? {
            let maybe = |at: usize| row.get::<_, Option<String>>(at).map_err(unreadable);
            let text = |at: usize| maybe(at)?.ok_or_else(corrupt);
            let seq = row.get(0).map_err(unreadable)?;
            if edit.as_ref().is_none_or(|edit| edit.seq != seq) {
                let next = Logged {
                    seq,
                    step: text(1)?,
                    undoes: maybe(2)?,
                    changes: Vec::new(),
                    accepted: Vec::new(),
                };
                if let Some(done) = edit.replace(next) {
                    written.follow(done);
                }
            }
            let edit = edit.as_mut().expect("刚放进去");
            let paragraph = parse(&text(4)?)?;
            let change = match text(3)?.as_str() {
                "text" => Change::Text {
                    paragraph,
                    start: row.get(5).map_err(unreadable)?,
                    removed: text(6)?,
                    inserted: text(7)?,
                },
                "split" => Change::Split(json(&text(8)?)?),
                "merge" => Change::Merge(json(&text(8)?)?),
                "add" => Change::Text {
                    paragraph,
                    start: 0,
                    removed: String::new(),
                    inserted: text(9)?,
                },
                "remove" => Change::Remove(paragraph, text(9)?),
                _ => {
                    edit.accepted.push(parse(&text(10)?)?);
                    continue;
                }
            };
            edit.changes.push(change);
        }
        if let Some(done) = edit {
            written.follow(done);
        }
        written.done.clear();
        written.undone.clear();
        Ok(written)
    }

    /// 从哪一版推起，和那时的样子：最近一次恢复刚做完的时候。
    fn restored(
        connection: &Connection,
        manuscript: ManuscriptId,
        until: i64,
    ) -> Result<(Self, i64), ServiceError> {
        let last: Option<(String, String, i64)> = connection
            .prepare_cached(RESTORED)
            .and_then(|mut query| {
                query
                    .query_row(params![manuscript.to_string(), until], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                    })
                    .optional()
            })
            .map_err(unreadable)?;
        let Some((restore, kept, at)) = last else {
            return Ok((Self::default(), -1));
        };
        // 日志要清空就一行不留：恢复以前的还在，恢复以后就没有清空过。一行也没有的，看版本号接不接得上。清空过的，
        // 那以前的事不知道了。
        let earlier: bool = connection
            .prepare_cached(EARLIER)
            .and_then(|mut query| {
                query.query_row(params![manuscript.to_string(), at], |row| row.get(0))
            })
            .map_err(unreadable)?;
        if !earlier && known_from(connection, manuscript, at)? > at {
            return Ok((Self::default(), at));
        }
        let kept: VersionId = parse(&kept)?;
        let mut written = Self::of(
            recorded::of(connection, kept)?
                .iter()
                .flat_map(|all| all.values()),
        );
        let mut query = connection.prepare_cached(MARKS_AFTER).map_err(unreadable)?;
        let mut rows = query.query([restore]).map_err(unreadable)?;
        while let Some(row) = rows.next().map_err(unreadable)? {
            let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
            let (mark, after): (MarkId, Value) = (parse(&text(0)?)?, json(&text(1)?)?);
            match (Look(&after).words(), noted(&after)) {
                (Some(words), Some(place)) => written.put(mark, &words, place),
                _ => written.set(mark, None),
            }
        }
        Ok((written, at))
    }

    /// 稿面上那里真是那几个字的才留下。
    pub(super) fn check(&mut self, text: &[Paragraph]) {
        let on: HashMap<ParagraphId, &str> = text
            .iter()
            .filter(|one| self.on.contains_key(&one.id))
            .map(|one| (one.id, one.text.as_str()))
            .collect();
        let reads = |one: &One| match &one.place {
            Where::At(block) => {
                let (from, to) = block.range(&one.words);
                let there = on.get(&block.paragraph);
                let there = there.map(|there| TextRange::new(from, to).slice(there));
                there == Some(Ok(block.text(&one.words)))
            }
            Where::Gone | Where::Unsure(_) => true,
        };
        let wrong: Vec<_> = self.all.iter().filter(|(_, one)| !reads(one)).collect();
        for mark in wrong.into_iter().map(|(mark, _)| *mark).collect::<Vec<_>>() {
            self.set(mark, None);
        }
    }

    /// 自己没有的，用 `other` 的。
    pub(super) fn fill(&mut self, other: Self) {
        for (mark, one) in other.all {
            if !self.all.contains_key(&mark) {
                self.set(mark, Some(one));
            }
        }
    }

    /// 这一条写进去的 `words` 在哪里。不知道的、记的不是这几个字的，是空的。
    pub(super) fn place(&self, mark: MarkId, words: &str) -> Option<&Where> {
        let one = self.all.get(&mark)?;
        (&*one.words == words).then_some(&one.place)
    }

    /// 一个不差的一处，后来的建议也没有改到它。
    pub(super) fn whole(&self, mark: MarkId) -> Option<Spot> {
        let one = self.all.get(&mark)?;
        one.place.spot(&one.words)
    }

    pub(super) fn put(&mut self, mark: MarkId, words: &str, place: Where) {
        let one = One {
            words: words.into(),
            place,
            lost: None,
        };
        self.set(mark, Some(one));
    }

    fn set(&mut self, mark: MarkId, next: Option<One>) {
        let before = self.all.remove(&mark);
        self.lost.remove(&mark);
        for from in before.iter().flat_map(|one| one.place.paragraphs()) {
            if let Some(all) = self.on.get_mut(from) {
                all.remove(&mark);
            }
        }
        if let Some(next) = next {
            for paragraph in next.place.paragraphs() {
                self.on.entry(*paragraph).or_default().insert(mark);
            }
            if next.lost.is_some() {
                self.lost.insert(mark);
            }
            self.all.insert(mark, next);
        }
        if let Some(group) = self.done.last_mut() {
            group.marks.entry(mark).or_insert(before);
        }
    }

    /// 换个地方，别的不变。
    fn settle(&mut self, mark: MarkId, place: Where) {
        let next = One {
            place,
            ..self.all[&mark].clone()
        };
        self.set(mark, Some(next));
    }

    /// 去掉了的，找到了：贴在了 `place`。
    fn found(&mut self, mark: MarkId, place: Where) {
        let words = self.all[&mark].words.clone();
        let lost = None;
        self.set(mark, Some(One { words, place, lost }));
    }

    /// 这一段里一个不差的各处。
    fn blocks(&self, paragraph: ParagraphId) -> Vec<(MarkId, Rc<str>, Block)> {
        let marks = self.on.get(&paragraph).into_iter().flatten();
        let all = marks.filter_map(|mark| {
            let one = &self.all[mark];
            match &one.place {
                Where::At(block) => Some((*mark, one.words.clone(), block.clone())),
                _ => None,
            }
        });
        all.collect()
    }

    /// 日志里的一次提交做完以后。
    ///
    /// 撤销最后一步、紧接着重做，和那一步以前、以后一模一样，不用重推：剪掉、改掉的字都原样回来了。
    fn follow(&mut self, edit: Logged) {
        self.edit = edit.seq;
        self.last = self.last.take().filter(|_| edit.undoes.is_none());
        if let Some(undoes) = &edit.undoes {
            if let Some(last) = self.done.pop_if(|last| last.step == *undoes) {
                let marks = self.back(last.marks);
                self.undone.push(Group {
                    step: edit.step,
                    stands_for: last.stands_for,
                    marks,
                });
                return;
            }
            if let Some(last) = self.undone.pop_if(|last| last.step == *undoes) {
                let marks = self.back(last.marks);
                self.done.push(Group {
                    step: last.stands_for.clone(),
                    stands_for: last.stands_for,
                    marks,
                });
                return;
            }
            // 中间隔着别的，照着改动推。
            self.done.clear();
        }
        self.undone.clear();
        if self.done.last().is_none_or(|last| last.step != edit.step) {
            self.done.push(Group {
                stands_for: edit.step.clone(),
                step: edit.step,
                marks: HashMap::new(),
            });
        }
        // 接受一条，正好是换一处字。别的写法认不出换的是哪一处，当作不知道。
        if let ([mark], [change], None) = (&edit.accepted[..], &edit.changes[..], &edit.undoes)
            && let Change::Text {
                paragraph,
                start,
                removed,
                inserted,
            } = change
        {
            self.accepted(*mark, *paragraph, *start, removed, inserted);
            return;
        }
        let changed = !edit.changes.is_empty();
        for change in edit.changes {
            match change {
                Change::Text {
                    paragraph,
                    start,
                    removed,
                    inserted,
                } => self.retyped(paragraph, start, &removed, &inserted),
                Change::Split(joint) => self.split(&joint),
                Change::Merge(joint) => self.merged(&joint),
                Change::Remove(paragraph, text) => {
                    self.retyped(paragraph, 0, &text, "");
                }
            }
        }
        // 批注转回建议，字本来就在稿面上，没有动稿面。
        for mark in edit.accepted.into_iter().filter(|_| changed) {
            self.set(mark, None);
        }
    }

    /// 各条放回这个样子，交回放回以前的。
    fn back(&mut self, marks: HashMap<MarkId, Option<One>>) -> HashMap<MarkId, Option<One>> {
        // 放回去的不算哪一步做的。
        let done = std::mem::take(&mut self.done);
        let before = marks.into_iter().map(|(mark, one)| {
            let before = self.all.get(&mark).cloned();
            self.set(mark, one);
            (mark, before)
        });
        let before = before.collect();
        self.done = done;
        self.step += 1;
        before
    }

    /// 接受了 `mark`：从 `start` 起的 `old` 换成了 `new`。
    fn accepted(&mut self, mark: MarkId, paragraph: ParagraphId, start: u32, old: &str, new: &str) {
        self.step += 1;
        self.last = None;
        let end = start + utf16_len(old);
        let mut own = Block::at(paragraph, start);
        let mut behind = Vec::new();
        for (other, words, mut block) in self.blocks(paragraph) {
            if other == mark {
                continue;
            }
            let (from, to) = block.range(&words);
            if end <= from {
                block.start = from - end + start + utf16_len(new);
                behind.push((other, block, from == end && from == to));
            } else if to <= start {
                if from == start {
                    own.nth = own.nth.max(block.nth + 1);
                }
            } else {
                let place = match block.cover(&words, mark, start, old, new) {
                    Some(()) => Where::At(block),
                    None => Where::Unsure(vec![paragraph]),
                };
                self.settle(other, place);
            }
        }
        for (other, mut block, beside) in behind {
            if beside && new.is_empty() {
                block.nth += own.nth + 1;
            }
            self.settle(other, Where::At(block));
        }
        self.put(mark, new, Where::At(own));
    }

    /// 编辑自己改的字：从 `start` 起的 `removed` 换成了 `inserted`。
    fn retyped(&mut self, paragraph: ParagraphId, start: u32, removed: &str, inserted: &str) {
        self.step += 1;
        let (start, removed, inserted) = trimmed(start, removed, inserted);
        let end = start + utf16_len(removed);
        let mut behind = Vec::new();
        let mut before = None;
        let mut torn = Vec::new();
        for (mark, words, mut block) in self.blocks(paragraph) {
            let (from, to) = block.range(&words);
            if end <= from {
                block.start = from - end + start + utf16_len(inserted);
                behind.push((mark, block, from == end && from == to));
            } else if to <= start {
                if from == start {
                    before = before.max(Some(block.nth));
                }
            } else if start <= from && to <= end {
                let front = TextRange::new(0, from - start).slice(removed);
                let at = front.map_or(0, str::len);
                // 记着的不准，不如当作不知道。
                if !removed[at..].starts_with(block.text(&words)) {
                    self.set(mark, None);
                    continue;
                }
                let lost = Some(Lost {
                    cut: removed.into(),
                    at,
                    block,
                    step: self.step,
                    replaced: !inserted.is_empty(),
                });
                self.cut = self.step;
                let place = Where::Gone;
                self.set(mark, Some(One { words, place, lost }));
            } else if block.covered.is_some() {
                self.settle(mark, Where::Unsure(vec![paragraph]));
            } else {
                if inserted.is_empty() && !removed.is_empty() {
                    torn.push(mark);
                }
                self.settle(mark, Where::Gone);
            }
        }
        for (mark, mut block, beside) in behind {
            if beside && inserted.is_empty() {
                block.nth += before.map_or(0, |nth| nth + 1);
            }
            self.settle(mark, Where::At(block));
        }
        let next = Retyped {
            edit: self.edit,
            paragraph,
            start,
            removed: removed.to_owned(),
            inserted: inserted.to_owned(),
            torn,
        };
        self.carried(&next);
        self.pasted(&next);
        self.last = Some(next);
    }

    /// 认不准在哪几段里的，那一段里又有字挪到了别的段：也可能跟着去了那里。
    fn carried(&mut self, next: &Retyped) {
        let Some(last) = &self.last else { return };
        let same = |one: &str, other: &str| !one.is_empty() && one == other;
        // 先剪再贴，或者先贴上再把原处的去掉。
        let (cut, to) = if same(&last.removed, &next.inserted) {
            (last, next.paragraph)
        } else if same(&last.inserted, &next.removed) {
            (next, last.paragraph)
        } else {
            return;
        };
        let from = cut.paragraph;
        if from == to {
            return;
        }
        for mark in cut.torn.clone() {
            self.settle(mark, Where::Unsure(vec![from, to]));
        }
        for (mark, mut all) in self.unsure(from) {
            if !all.contains(&to) {
                all.push(to);
                self.settle(mark, Where::Unsure(all));
            }
        }
    }

    /// 去掉了的字，是不是又贴在了这里；或者前一步已经先贴好了。
    fn pasted(&mut self, next: &Retyped) {
        let (paragraph, start) = (next.paragraph, next.start);
        let (removed, inserted) = (&*next.removed, &*next.inserted);
        let short = inserted.chars().nth(SENTENCE - 1).is_none();
        if self.lost.is_empty() || (short && self.cut + 1 < self.step) {
            return;
        }
        let place = |at: usize, text: &str, start: u32| start + utf16_len(&text[..at]);
        let end = start + utf16_len(removed);
        // 前一步加的字，这一步没有动到的，现在从哪里起。这一步去掉的可能正是它们。
        let before = self.last.clone().and_then(|last| {
            let (from, to) = (last.start, last.start + utf16_len(&last.inserted));
            let start = match last.paragraph == paragraph {
                true if end <= from => from - end + start + utf16_len(inserted),
                true if start < to => return None,
                _ => from,
            };
            Some(Retyped { start, ..last })
        });
        for mark in self.lost.iter().copied().collect::<Vec<_>>() {
            let One {
                words,
                lost,
                place: now,
            } = &self.all[&mark];
            let lost = lost.as_ref().expect("都是去掉了的");
            let (cut, at, block) = (&*lost.cut, lost.at, &lost.block);
            let text = block.text(words);
            let on = |paragraph: ParagraphId, start: u32, doubtful| {
                Where::At(Block {
                    paragraph,
                    start,
                    doubtful: block.doubtful || doubtful,
                    ..block.clone()
                })
            };
            let known = |there: ParagraphId, start: u32, new: &str| {
                let found = match cut == new && sentence(cut) {
                    true => Match::Only(at),
                    false => again(cut, at, text, new)?,
                };
                Some(match found {
                    Match::Only(at) => on(there, place(at, new, start), false),
                    Match::Several => Where::Unsure(vec![there]),
                })
            };
            // 不到一句话的，只看紧挨着的一步：去掉的一个不差都在这里。去掉时顺手换成了别的字的，是改掉了。
            let whole = |there: ParagraphId, start: u32, new: &str, sure: bool| {
                let same = cut == new && !lost.replaced;
                same.then(|| on(there, place(at, cut, start), !(sure && telling(cut))))
            };
            let just = lost.step + 1 == self.step;
            if let [there] = now.paragraphs() {
                // 去掉以前刚加过一样的几个字，去掉以后又加了一次：说不清是哪一处。
                let place = match just && cut == inserted {
                    true if self
                        .last
                        .as_ref()
                        .is_some_and(|last| last.edit == self.edit) =>
                    {
                        on(paragraph, place(at, cut, start), !telling(cut))
                    }
                    true => Where::Unsure(vec![*there, paragraph]),
                    false => now.clone(),
                };
                self.found(mark, place);
            } else if let Some(place) = known(paragraph, start, inserted) {
                self.found(mark, place);
            } else if lost.step == self.step {
                // 选中一片重写的，改上去的字还在里头，可是不好说是不是原来那几个。
                if !text.is_empty() && inserted.contains(text) {
                    self.found(mark, Where::Unsure(vec![paragraph]));
                } else if let Some(one) = &before {
                    let (there, start, new) = (one.paragraph, one.start, &one.inserted);
                    let together = one.edit == self.edit;
                    if let Some(place) = known(there, start, new) {
                        self.found(mark, place);
                    } else if let Some(place) = whole(there, start, new, together) {
                        // 不是一次做完的，也可能只是碰巧刚打过一样的，再看下一步。
                        match together {
                            true => self.found(mark, place),
                            false => self.settle(mark, place),
                        }
                    }
                }
            } else if let Some(place) = whole(paragraph, start, inserted, true).filter(|_| just) {
                self.found(mark, place);
            }
        }
    }

    fn split(&mut self, joint: &Joint) {
        self.last = None;
        let [front, rear] = joint.halves();
        for (mark, words, mut block) in self.blocks(joint.whole) {
            let (from, to) = block.range(&words);
            if to <= joint.at {
                block.paragraph = front;
            } else if from >= joint.at {
                block.paragraph = rear;
                block.start -= joint.at;
            } else {
                self.settle(mark, Where::Unsure(vec![front, rear]));
                continue;
            }
            self.settle(mark, Where::At(block));
        }
        for (mark, mut all) in self.unsure(joint.whole) {
            if !all.contains(&joint.other) {
                all.push(joint.other);
                self.settle(mark, Where::Unsure(all));
            }
        }
    }

    /// 可能在这一段里的，另外还可能在哪几段。
    fn unsure(&self, paragraph: ParagraphId) -> Vec<(MarkId, Vec<ParagraphId>)> {
        let marks = self.on.get(&paragraph).into_iter().flatten();
        let all = marks.filter_map(|mark| match &self.all[mark].place {
            Where::Unsure(all) => Some((*mark, all.clone())),
            _ => None,
        });
        all.collect()
    }

    fn merged(&mut self, joint: &Joint) {
        self.last = None;
        let [front, rear] = joint.halves().map(|half| self.blocks(half));
        // 改成了空的，正好都停在接缝上：前一段的在前。
        let empty = |words: &str, block: &Block, at| block.range(words) == (at, at);
        let last = front.iter().filter(|one| empty(&one.1, &one.2, joint.at));
        let last = last.map(|one| one.2.nth + 1).max().unwrap_or(0);
        for (mark, _, mut block) in front {
            block.paragraph = joint.whole;
            self.settle(mark, Where::At(block));
        }
        for (mark, words, mut block) in rear {
            if empty(&words, &block, 0) {
                block.nth += last;
            }
            block.paragraph = joint.whole;
            block.start += joint.at;
            self.settle(mark, Where::At(block));
        }
        for (mark, mut all) in self.unsure(joint.other) {
            all.retain(|one| *one != joint.other && *one != joint.whole);
            all.push(joint.whole);
            self.settle(mark, Where::Unsure(all));
        }
    }

    /// 把一条写进去的字换成 `text`：退回原文，或者换成后来定的另外几个字。交回换掉的是哪一处。
    /// 后来的建议又改到了它的，要等那一条先退；认不准在哪里的也退不了，是空的。
    pub(super) fn reword(&mut self, mark: MarkId, text: &str) -> Option<Spot> {
        let spot = self.whole(mark)?;
        let Where::At(own) = self.all[&mark].place.clone() else {
            return None;
        };
        for (other, words, mut block) in self.blocks(spot.paragraph) {
            if other == mark {
                continue;
            }
            let covers = block.covered.as_ref();
            let covered = covers.is_some_and(|all| all.by.iter().any(|one| one.mark == mark));
            let (from, to) = block.range(&words);
            let point = from == to && from == spot.start && spot.start == spot.end;
            let ahead = to <= spot.start && !(point && block.nth > own.nth);
            let place = if covered {
                block
                    .uncover(mark, spot.start, text)
                    .map(|()| Where::At(block))
            } else if ahead {
                continue;
            } else if spot.end <= from {
                block.start = from - spot.end + spot.start + utf16_len(text);
                Some(Where::At(block))
            } else {
                None
            };
            self.settle(
                other,
                place.unwrap_or_else(|| Where::Unsure(vec![spot.paragraph])),
            );
        }
        let own = Where::At(Block {
            nth: 0,
            ..own.clone()
        });
        self.put(mark, text, own);
        Some(spot)
    }
}

/// 恢复的账里，做完以后的样子上另外记着的一项。
const WROTE: &str = "wrote";

/// 恢复做完以后，写进稿件的字在哪里。没有记的是空的。
pub(super) fn noted(after: &Value) -> Option<Where> {
    serde_json::from_value(after.get(WROTE)?.clone()).ok()
}

/// 一起记进恢复的账。
pub(super) fn note(after: &mut Value, place: Option<&Where>) {
    if let Some(place) = place {
        after[WROTE] = serde_json::to_value(place).expect("都能写成 JSON");
    }
}

/// 两头一样的字没有动过，去掉不算。
fn trimmed<'a>(start: u32, removed: &'a str, inserted: &'a str) -> (u32, &'a str, &'a str) {
    let alike = |one: &mut dyn Iterator<Item = (char, char)>| -> usize {
        let same = one.take_while(|(one, other)| one == other);
        same.map(|(one, _)| one.len_utf8()).sum()
    };
    let front = alike(&mut removed.chars().zip(inserted.chars()));
    let (old, new) = (&removed[front..], &inserted[front..]);
    let rear = alike(&mut old.chars().rev().zip(new.chars().rev()));
    (
        start + utf16_len(&removed[..front]),
        &old[..old.len() - rear],
        &new[..new.len() - rear],
    )
}

enum Match {
    Only(usize),
    Several,
}

/// 剪下来的 `cut` 里从 `at` 起的 `words`，在贴上去的 `pasted` 里从哪里起：连着旁边的字一起认，至少要有一句话那么长。
/// 有两处一样像的，说不清。
fn again(cut: &str, at: usize, words: &str, pasted: &str) -> Option<Match> {
    fn alike(one: impl Iterator<Item = char>, other: impl Iterator<Item = char>) -> [usize; 2] {
        let same = one.zip(other).take_while(|(one, other)| one == other);
        same.fold([0, 0], |[all, words], (one, _)| {
            [all + 1, words + usize::from(one.is_alphanumeric())]
        })
    }
    let (front, rear) = (&cut[..at], &cut[at + words.len()..]);
    let own = alike(words.chars(), words.chars());
    let starts: Vec<usize> = match words {
        "" => (0..=pasted.len())
            .filter(|at| pasted.is_char_boundary(*at))
            .collect(),
        words => {
            let all = pasted.char_indices().map(|(at, _)| at);
            all.filter(|at| pasted[*at..].starts_with(words)).collect()
        }
    };
    let mut most = 0;
    let mut best = None;
    for start in starts {
        let left = alike(front.chars().rev(), pasted[..start].chars().rev());
        let right = alike(rear.chars(), pasted[start + words.len()..].chars());
        let beside = left[0] + right[0];
        if beside < 2 || own[0] + beside < SENTENCE || own[1] + left[1] + right[1] < 2 {
            continue;
        }
        if beside > most {
            most = beside;
            best = Some(Match::Only(start));
        } else if beside == most {
            best = Some(Match::Several);
        }
    }
    best
}

/// 够得上一句话的，隔多久再贴上都认得。
pub(super) fn sentence(cut: &str) -> bool {
    let words = cut.chars().filter(|one| one.is_alphanumeric());
    cut.chars().nth(SENTENCE - 1).is_some() && words.count() > 1
}

/// 刚剪下来就一个不差地贴上，认不认得准：只有一个字、只有标点的，也可能是编辑碰巧打了一样的。
fn telling(cut: &str) -> bool {
    cut.chars().nth(1).is_some() && cut.contains(char::is_alphanumeric)
}

const RESTORED: &str = "SELECT id, kept, text_version FROM restores
     WHERE manuscript = ?1 AND text_version > 0 AND text_version <= ?2 ORDER BY seq DESC LIMIT 1";
const EARLIER: &str =
    "SELECT EXISTS (SELECT 1 FROM edits WHERE manuscript = ?1 AND text_version <= ?2)";
const MARKS_AFTER: &str = "SELECT mark, after FROM restore_marks WHERE restore = ?1";
const LOG: &str =
    "SELECT e.seq, coalesce(e.intent, e.id), e.undoes, s.kind, s.paragraph, s.range_start,
            s.removed, s.inserted, s.seam,
            CASE s.kind WHEN 'add' THEN s.after ->> '$.text'
                        WHEN 'remove' THEN s.before ->> '$.text' END, s.mark
     FROM edits AS e JOIN edit_steps AS s ON s.edit = e.seq
     WHERE e.manuscript = ?1 AND e.text_version > ?2 AND e.text_version <= ?3
         AND (s.kind IN ('text', 'split', 'merge', 'add', 'remove')
              OR (s.kind = 'mark' AND s.after ->> '$.state' = 'accepted'
                  AND s.before ->> '$.state' <> 'accepted'))
     ORDER BY e.seq, s.step";

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[RESTORED, EARLIER, MARKS_AFTER, LOG];
