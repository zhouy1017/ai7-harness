//! 旧稿里的一处字在新稿的哪里；建议被怎样回应，标记和修订挂在哪里。

use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    rc::Rc,
};

use ai7_protocol::ids::{MarkId, ParagraphId};
use ai7_text::{Edit, Link, LinkKind, Pairing, QuoteMatch, TextRange, diff, find_quote, utf16_len};

use super::{
    Answer, At, Carried, Draft, Held, HeldId, Lost, OldParagraph, Place, Response, RevisionFate,
    Row, Span, Why, draft::Hunk,
};

/// 一组配上的段连起来的新旧文字和改动。
struct Joined {
    old: String,
    new: String,
    edits: Vec<Edit>,
}

pub(super) struct Carry<'a> {
    old: &'a [OldParagraph<'a>],
    pub draft: &'a Draft<'a>,
    new: Vec<&'a str>,
    pairing: &'a Pairing<'a>,
    number: HashMap<ParagraphId, usize>,
    /// 旧稿第几段在哪一组配对里。
    link: Vec<usize>,
    /// 新稿第几段在哪一组认得清的配对里。
    from: HashMap<usize, usize>,
    joined: RefCell<HashMap<usize, Rc<Joined>>>,
    /// 配不上任何旧段的新段。
    added: HashSet<usize>,
    /// 改过、添出来的新段里有哪些相邻两字，在哪几段。
    changed: HashMap<(char, char), Vec<usize>>,
    /// 旧稿里几段一字不差、到了新稿不再都原样留在原处的那几段。
    doubled: HashSet<usize>,
}

/// 旧稿一处字对着的新稿那一块。
struct Region {
    /// 旧稿连起来的文字里，碰到这一处的改动合起来占哪里。
    old: TextRange,
    /// 这一处本身。
    exact: TextRange,
    now: String,
    at: At,
    joined: Rc<Joined>,
}

enum Spot {
    Gone,
    Unsure,
    Found(Box<Region>),
}

/// 相邻的两个字，不算标点空白。
fn bigrams(text: &str) -> impl Iterator<Item = (char, char)> {
    let letters: Vec<char> = text.chars().filter(|one| one.is_alphanumeric()).collect();
    let pairs: Vec<_> = letters.windows(2).map(|two| (two[0], two[1])).collect();
    pairs.into_iter()
}

fn cut(text: &str, range: TextRange) -> &str {
    range.slice(text).unwrap_or_default()
}

/// 换掉一段文字里的一处。
fn replaced(text: &str, range: TextRange, with: &str) -> String {
    let head = cut(text, TextRange::new(0, range.start));
    let tail = cut(text, TextRange::new(range.end, utf16_len(text)));
    format!("{head}{with}{tail}")
}

fn touches(one: At, two: At) -> bool {
    one.paragraph == two.paragraph
        && one.range.start <= two.range.end
        && two.range.start <= one.range.end
}

/// 账上的一条建议在旧稿里是哪几个字。说不清是哪一处的空着。
fn quoted(text: &str, row: &Row) -> Option<TextRange> {
    let removed = row.removed.as_deref().unwrap_or_default();
    let whole = format!("{}{removed}{}", row.before, row.after);
    if whole.is_empty() {
        return text.is_empty().then(|| TextRange::new(0, 0));
    }
    let start = match find_quote(text, &whole) {
        QuoteMatch::Once(found) => found.start + utf16_len(&row.before),
        _ => match find_quote(text, removed) {
            QuoteMatch::Once(found) => found.start,
            _ => return None,
        },
    };
    Some(TextRange::new(start, start + utf16_len(removed)))
}

impl<'a> Carry<'a> {
    pub fn new(
        old: &'a [OldParagraph<'a>],
        draft: &'a Draft<'a>,
        pairing: &'a Pairing<'a>,
    ) -> Self {
        let mut number = HashMap::new();
        for (at, one) in old.iter().enumerate() {
            number.entry(one.id).or_insert(at);
        }
        let mut link = vec![usize::MAX; old.len()];
        for (at, one) in pairing.links().iter().enumerate() {
            for &paragraph in &one.old {
                if let Some(place) = link.get_mut(paragraph) {
                    *place = at;
                }
            }
        }
        let new = draft.texts();
        let mut from = HashMap::new();
        for (at, one) in pairing.links().iter().enumerate() {
            if one.kind != LinkKind::Unclear {
                from.extend(one.new.iter().map(|&new| (new, at)));
            }
        }
        let mut changed: HashMap<(char, char), Vec<usize>> = HashMap::new();
        for one in pairing.links() {
            if one.kind == LinkKind::Same {
                continue;
            }
            for &at in &one.new {
                for pair in bigrams(new[at]) {
                    let list = changed.entry(pair).or_default();
                    if list.last() != Some(&at) {
                        list.push(at);
                    }
                }
            }
        }
        let added = pairing
            .links()
            .iter()
            .filter(|one| one.kind == LinkKind::Added)
            .flat_map(|one| one.new.iter().copied())
            .collect();
        let mut alike: HashMap<&str, Vec<usize>> = HashMap::new();
        for (at, one) in old.iter().enumerate() {
            alike.entry(one.text).or_default().push(at);
        }
        let steady = |at: &usize| {
            let one = link.get(*at).and_then(|&at| pairing.links().get(at));
            one.is_some_and(|one| one.kind == LinkKind::Same && !one.moved)
        };
        let added: HashSet<usize> = added;
        let resembled = |text: &str| {
            let pairs: HashSet<(char, char)> = bigrams(text).collect();
            added.iter().any(|&at| {
                let found: HashSet<(char, char)> =
                    bigrams(new[at]).filter(|one| pairs.contains(one)).collect();
                !found.is_empty() && found.len() * 2 >= pairs.len()
            })
        };
        let doubled = alike
            .into_iter()
            .filter(|(text, all)| all.len() > 1 && (!all.iter().all(steady) || resembled(text)))
            .flat_map(|(_, all)| all)
            .collect();
        Self {
            old,
            draft,
            new,
            added,
            changed,
            doubled,
            pairing,
            number,
            link,
            from,
            joined: RefCell::default(),
        }
    }

    fn link_of(&self, old: usize) -> Option<(usize, &Link)> {
        let at = *self.link.get(old)?;
        Some((at, self.pairing.links().get(at)?))
    }

    /// 新稿的这一段配不上任何旧段。
    pub fn unplaced(&self, new: usize) -> bool {
        self.added.contains(&new)
    }

    /// 旧稿的这一段配到了新稿的这一段。
    pub fn follows(&self, old: ParagraphId, new: usize) -> bool {
        let link = self.number.get(&old).and_then(|&at| self.link_of(at));
        link.is_some_and(|(_, link)| link.kind != LinkKind::Unclear && link.new.contains(&new))
    }

    /// 配对说这一段没了，原处没有冒出认不出来历的新段，别处也找不到像它的字，才说删了。
    /// 短段改得多的，配对当作删一段、添一段，那是改写，不是删。
    fn deleted(&self, old: usize) -> bool {
        let paired = |&one: &usize| self.link_of(one).filter(|(_, link)| !link.new.is_empty());
        let before = (0..old).rev().find_map(|one| paired(&one));
        let after = (old + 1..self.old.len()).find_map(|one| paired(&one));
        let from = before.map_or(0, |(_, link)| link.new[link.new.len() - 1] + 1);
        let to = after.map_or(self.new.len(), |(_, link)| link.new[0]);
        if (from.min(to)..from.max(to)).any(|new| self.added.contains(&new)) {
            return false;
        }
        let pairs: HashSet<(char, char)> = bigrams(self.old[old].text).collect();
        let mut shared: HashMap<usize, HashSet<(char, char)>> = HashMap::new();
        for pair in &pairs {
            for &new in self.changed.get(pair).into_iter().flatten() {
                shared.entry(new).or_default().insert(*pair);
            }
        }
        let enough = |found: &HashSet<_>| found.len() >= 2 && found.len() * 7 >= pairs.len();
        !shared.values().any(enough)
    }

    /// 这一段在旧稿或新稿里还有一模一样的一份，现在是哪一份说不清。
    fn twin(&self, old: usize) -> bool {
        let text = self.old[old].text;
        let copied = self
            .link_of(old)
            .is_some_and(|(_, link)| link.kind == LinkKind::Same)
            && !text.is_empty()
            && self.added.iter().any(|&new| self.new[new].contains(text));
        copied || self.doubled.contains(&old)
    }

    fn joined(&self, at: usize, link: &Link) -> Rc<Joined> {
        let mut kept = self.joined.borrow_mut();
        let found = kept.entry(at).or_insert_with(|| {
            let old: String = link.old.iter().map(|&one| self.old[one].text).collect();
            let new: String = link.new.iter().map(|&one| self.new[one]).collect();
            let edits = diff(&old, &new);
            Rc::new(Joined { old, new, edits })
        });
        found.clone()
    }

    /// 新稿连起来的文字里的一处，在哪一段。跨段的没有。
    fn within(&self, link: &Link, range: TextRange) -> Option<At> {
        let mut start = 0;
        for &paragraph in &link.new {
            let end = start + utf16_len(self.new[paragraph]);
            if start <= range.start && range.end <= end {
                let range = TextRange::new(range.start - start, range.end - start);
                return Some(At { paragraph, range });
            }
            start = end;
        }
        None
    }

    fn region(&self, old: usize, range: TextRange) -> Spot {
        let Some((number, link)) = self.link_of(old).filter(|_| !self.twin(old)) else {
            return Spot::Unsure;
        };
        match link.kind {
            LinkKind::Removed if self.deleted(old) => return Spot::Gone,
            LinkKind::Removed => return Spot::Unsure,
            LinkKind::Unclear | LinkKind::Added => return Spot::Unsure,
            _ => {}
        }
        let joined = self.joined(number, link);
        let ahead: u32 = link
            .old
            .iter()
            .take_while(|&&one| one != old)
            .map(|&one| utf16_len(self.old[one].text))
            .sum();
        let exact = TextRange::new(range.start + ahead, range.end + ahead);
        let (mut start, mut end) = (exact.start, exact.end);
        let (mut before, mut inside) = (0_i64, 0_i64);
        let length = |one: TextRange| i64::from(one.end) - i64::from(one.start);
        for edit in &joined.edits {
            let grew = length(edit.new) - length(edit.old);
            if edit.old.end < exact.start {
                before += grew;
            } else if edit.old.start <= exact.end {
                start = start.min(edit.old.start);
                end = end.max(edit.old.end);
                inside += grew;
            }
        }
        let moved = |at: u32, by: i64| u32::try_from(i64::from(at) + by).unwrap_or(0);
        let found = TextRange::new(moved(start, before), moved(end, before + inside));
        let Some(at) = self.within(link, found) else {
            return Spot::Unsure;
        };
        Spot::Found(Box::new(Region {
            old: TextRange::new(start, end),
            exact,
            now: cut(&joined.new, found).to_string(),
            at,
            joined,
        }))
    }

    /// 引文原样还在、而且说得清是哪一处时的新位置。
    fn still(&self, old: usize, range: TextRange) -> Option<At> {
        if self.twin(old) {
            return None;
        }
        let (paragraph, range) = self.pairing.locate(old, range).ok()??;
        Some(At { paragraph, range })
    }

    /// 一处旧字带到新稿，连带现在的字。
    fn place(&self, span: &Span) -> (Place, Option<String>) {
        let lost = (Place::Relocate { near: None }, None);
        let Some(&old) = self.number.get(&span.paragraph) else {
            return lost;
        };
        if span.range.slice(self.old[old].text).ok() != Some(&span.quote) {
            return lost;
        }
        if let Some(at) = self.still(old, span.range) {
            return (Place::Kept(at), Some(span.quote.clone()));
        }
        match self.region(old, span.range) {
            Spot::Gone => (Place::Gone, None),
            Spot::Unsure => lost,
            // 字没有变，却说不清是哪一处：不自己挑。
            Spot::Found(region) if region.now == span.quote => lost,
            Spot::Found(region) => {
                let near = Some(region.at);
                (Place::Relocate { near }, Some(region.now))
            }
        }
    }

    /// 没有原样修订的一条建议，看新稿那个位置的字。
    fn answer(&self, row: &Row) -> (Answer, Option<At>) {
        let unsure = (Answer::Unsure, None);
        let Some(&old) = self.number.get(&row.paragraph) else {
            return unsure;
        };
        let text = self.old[old].text;
        let Some(range) = quoted(text, row) else {
            return unsure;
        };
        let removed = row.removed.as_deref().unwrap_or_default();
        let inserted = row.inserted.as_deref().unwrap_or_default();
        let region = match self.region(old, range) {
            Spot::Gone => return (Answer::Gone, None),
            Spot::Unsure => return unsure,
            Spot::Found(region) => region,
        };
        let joined = &region.joined;
        let done = replaced(&joined.old, region.exact, inserted);
        let head = utf16_len(cut(&joined.old, TextRange::new(0, region.old.start)));
        let tail = utf16_len(&joined.old) - region.old.end;
        // 整段正好等于照改后的样子，或者那一块正好等于。
        let block = TextRange::new(head, utf16_len(&done).saturating_sub(tail));
        if removed != inserted && (joined.new == done || region.now == cut(&done, block)) {
            return (Answer::Done, Some(region.at));
        }
        // 紧挨着打了别的字，引文本身没动，也是没有改；建议本身是在原文上添字的不算。
        let beside = !removed.is_empty()
            && !inserted.contains(removed)
            && joined.edits.iter().all(|edit| {
                let outside =
                    edit.old.end < region.exact.start || edit.old.start > region.exact.end;
                let at_an_end = edit.old.is_empty()
                    && (edit.old.start == region.exact.start || edit.old.start == region.exact.end);
                outside || at_an_end && !cut(&joined.new, edit.new).contains(inserted)
            });
        if let Some(at) = self.still(old, range)
            && (region.now == removed || beside)
        {
            return (Answer::Kept, Some(at));
        }
        if region.now == cut(&joined.old, region.old) {
            return unsure;
        }
        // 建议的字还在旁边（多打了别的字），或者跟着拆段到了别的新段：说不成是另改。
        let elsewhere = |words: &str| {
            !words.is_empty()
                && (region.now.contains(words)
                    || self.added.iter().any(|&at| self.new[at].contains(words)))
        };
        if elsewhere(inserted) || elsewhere(removed) {
            return unsure;
        }
        let other = Answer::Other {
            was: removed.to_string(),
            suggested: inserted.to_string(),
            now: region.now,
        };
        (other, Some(region.at))
    }

    /// 账上的建议，一条标记一项。
    fn suggestions(&self) -> Vec<(MarkId, Vec<&'a Row>)> {
        let mut places = HashMap::new();
        let mut all: Vec<(MarkId, Vec<&Row>)> = Vec::new();
        for row in self.draft.ledger {
            let Some(mark) = row.mark else { continue };
            if row.reply.is_some() || row.removed.is_none() && row.inserted.is_none() {
                continue;
            }
            let at = *places.entry(mark).or_insert_with(|| {
                all.push((mark, Vec::new()));
                all.len() - 1
            });
            all[at].1.push(row);
        }
        all
    }

    /// 我们的修订各是哪一条建议的。按配上的段、再按前后文挑，两边都只有对方一个的才认。
    fn assign(&self, suggestions: &[(MarkId, Vec<&Row>)]) -> Assigned {
        let mut by_words: HashMap<(&str, &str), Vec<usize>> = HashMap::new();
        for (at, (_, rows)) in suggestions.iter().enumerate() {
            for row in rows {
                let key = (
                    row.removed.as_deref().unwrap_or_default(),
                    row.inserted.as_deref().unwrap_or_default(),
                );
                let list = by_words.entry(key).or_default();
                if list.last() != Some(&at) {
                    list.push(at);
                }
            }
        }
        let hunks = &self.draft.hunks;
        let fits = |hunk: &Hunk, suggestion: usize, context: bool| {
            let Some(at) = hunk.at else { return false };
            suggestions[suggestion].1.iter().any(|row| {
                self.follows(row.paragraph, at.paragraph) && (!context || self.context(row, at))
            })
        };
        let mut mark = vec![None; hunks.len()];
        let mut taken = vec![false; suggestions.len()];
        let all: Vec<&[usize]> = hunks
            .iter()
            .map(|hunk| {
                let key = (hunk.removed.as_str(), hunk.inserted.as_str());
                let found = by_words.get(&key).filter(|_| hunk.suggested);
                found.map_or(&[][..], |one| one)
            })
            .collect();
        // 账上只有一条这样改的、稿子里也只有一处的，段落说不清也认得。
        for round in 0..3 {
            let mut candidates: Vec<Vec<usize>> = vec![Vec::new(); hunks.len()];
            let mut claims = vec![0; suggestions.len()];
            for (at, hunk) in hunks.iter().enumerate() {
                if mark[at].is_some() {
                    continue;
                }
                for &one in all[at] {
                    let fit = match round {
                        0 => fits(hunk, one, false),
                        1 => fits(hunk, one, true),
                        _ => all[at].len() == 1,
                    };
                    if fit {
                        candidates[at].push(one);
                        claims[one] += 1;
                    }
                }
            }
            for (at, found) in candidates.iter().enumerate() {
                if let [one] = found[..]
                    && claims[one] == 1
                    && !taken[one]
                {
                    mark[at] = Some(one);
                    taken[one] = true;
                }
            }
        }
        // 分不清的几条建议都说不准。
        let mut doubtful = vec![false; suggestions.len()];
        for (at, found) in all.iter().enumerate() {
            if mark[at].is_none() {
                for &one in found.iter().filter(|&&one| !taken[one]) {
                    doubtful[one] = true;
                }
            }
        }
        // 原样的修订还在、位置却对不上的：那几条建议不能说成别的。
        for hunk in hunks.iter().filter(|hunk| hunk.stray) {
            let key = (hunk.removed.as_str(), hunk.inserted.as_str());
            for &one in by_words.get(&key).into_iter().flatten() {
                // 采纳了正是旧稿的样子，那是编辑直接改的字，和建议无关。
                if !taken[one] && !hunk.at.is_some_and(|at| self.already(at)) {
                    doubtful[one] = true;
                }
            }
        }
        Assigned { mark, doubtful }
    }

    /// 账上记的前后文在新稿这个位置上还在。
    fn context(&self, row: &Row, at: At) -> bool {
        let text = self.new[at.paragraph];
        let head = cut(text, TextRange::new(0, at.range.start));
        let tail = cut(text, TextRange::new(at.range.end, utf16_len(text)));
        head.ends_with(&row.before) && tail.starts_with(&row.after)
    }

    /// 署名是我们的、账上没有的一处：采纳了正是旧稿的样子，就是编辑直接改的字。
    fn already(&self, at: At) -> bool {
        let text = self.new[at.paragraph];
        let length = utf16_len(text);
        let around = TextRange::new(
            at.range.start.saturating_sub(12),
            at.range.end.saturating_add(12).min(length),
        );
        let Ok(around) = around.expand(text) else {
            return false;
        };
        let around = cut(text, around);
        let link = self.from.get(&at.paragraph);
        link.is_some_and(|&one| {
            let link = &self.pairing.links()[one];
            let old: String = link.old.iter().map(|&one| self.old[one].text).collect();
            old.contains(around)
        })
    }

    pub fn settle(&self, held: &[Held]) -> (Vec<Response>, Vec<RevisionFate>, Vec<Carried>) {
        let suggestions = self.suggestions();
        let assigned = self.assign(&suggestions);
        let mut waiting: HashMap<usize, At> = HashMap::new();
        for (hunk, one) in self.draft.hunks.iter().zip(&assigned.mark) {
            if let (Some(one), true, Some(at)) = (one, hunk.pending, hunk.at) {
                waiting.insert(*one, at);
            }
        }
        let responses: Vec<Response> = suggestions
            .iter()
            .enumerate()
            .map(|(at, (mark, rows))| {
                let (answer, at) = match waiting.get(&at) {
                    Some(&at) => (Answer::Pending, Some(at)),
                    None if assigned.doubtful[at] => (Answer::Unsure, None),
                    // 导出过几次的，看最后记的那一行。
                    None => self.answer(rows[rows.len() - 1]),
                };
                Response {
                    mark: *mark,
                    answer,
                    at,
                }
            })
            .collect();

        let mut carried = Vec::new();
        for one in held {
            let (place, _) = self.place(&one.at);
            let mut lost = Vec::new();
            for (basis, span) in one.basis.iter().enumerate() {
                let (place, now) = self.place(span);
                if !matches!(place, Place::Kept(_)) {
                    lost.push(Lost { basis, place, now });
                }
            }
            carried.push(Carried {
                id: one.id,
                place,
                lost,
            });
        }

        // 每一段上有哪些标记。
        let mut marked: HashMap<usize, Vec<(At, MarkId)>> = HashMap::new();
        for one in &carried {
            let HeldId::Mark(mark) = one.id else { continue };
            let at = match one.place {
                Place::Kept(at) | Place::Relocate { near: Some(at) } => at,
                _ => continue,
            };
            marked.entry(at.paragraph).or_default().push((at, mark));
        }
        let revisions = self.revisions(&suggestions, &assigned, &marked);
        (responses, revisions, carried)
    }

    fn revisions(
        &self,
        suggestions: &[(MarkId, Vec<&Row>)],
        assigned: &Assigned,
        marked: &HashMap<usize, Vec<(At, MarkId)>>,
    ) -> Vec<RevisionFate> {
        let document = self.draft.document;
        let mut hunks: Vec<Vec<usize>> = vec![Vec::new(); document.revisions.len()];
        for (at, hunk) in self.draft.hunks.iter().enumerate() {
            for &revision in &hunk.revisions {
                hunks[revision].push(at);
            }
        }
        // 编辑直接改的字，账上记了的。
        let direct: HashSet<(&str, &str)> = self
            .draft
            .ledger
            .iter()
            .filter(|row| row.mark.is_none())
            .map(|row| {
                (
                    row.removed.as_deref().unwrap_or_default(),
                    row.inserted.as_deref().unwrap_or_default(),
                )
            })
            .collect();
        let one = |revision: usize| {
            let mine = &hunks[revision];
            let at = mine.iter().find_map(|&at| self.draft.hunks[at].at);
            let name = document.revisions[revision].author.as_ref();
            if !name.is_some_and(|name| self.draft.signers.contains(name)) {
                let mut marks = Vec::new();
                for at in mine.iter().filter_map(|&at| self.draft.hunks[at].at) {
                    for &(place, mark) in marked.get(&at.paragraph).into_iter().flatten() {
                        if touches(at, place) && !marks.contains(&mark) {
                            marks.push(mark);
                        }
                    }
                }
                return RevisionFate::Author { marks, at };
            }
            if let Some(found) = mine.iter().find_map(|&at| assigned.mark[at]) {
                let mark = Some(suggestions[found].0);
                return RevisionFate::Own { mark };
            }
            let known = mine.iter().all(|&at| {
                let hunk = &self.draft.hunks[at];
                !hunk.suggested
                    && (direct.contains(&(hunk.removed.as_str(), hunk.inserted.as_str()))
                        || hunk.at.is_some_and(|at| self.already(at)))
            });
            if known {
                return RevisionFate::Own { mark: None };
            }
            let why = match mine.iter().any(|&at| self.draft.hunks[at].suggested) {
                true => Why::Ambiguous,
                false => Why::LooksOurs,
            };
            RevisionFate::Unsettled { why, at }
        };
        (0..document.revisions.len()).map(one).collect()
    }
}

struct Assigned {
    /// 第几处修订是第几条建议的。
    mark: Vec<Option<usize>>,
    doubtful: Vec<bool>,
}
