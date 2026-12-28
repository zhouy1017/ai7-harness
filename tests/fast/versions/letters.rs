//! 随机地改稿、剪贴、拆并、接受、撤销、存版、恢复、改判、返回，用的都是书里到处都有的字：一个“的”、一个逗号、一样的
//! 两个字挨在一起。种子固定。
//!
//! 对照的是每个字一个号：接受时换上去的是哪几个号，跟着编辑走，一样的字也分得清。返回以后，改判过的只该退掉那几个
//! 号，作者打的一样的字一个不少；说接受着的，那几个号在稿面上，不是接受着的，不在。

use std::collections::{HashMap, HashSet};

use super::{random::Random, *};

const SEEDS: [u64; 4] = [3, 832, 1333, 4943];
const STEPS: usize = 60;

/// 一样的字分开算，每个一个号。
type Letters = Vec<(char, u64)>;

/// 接受一条时，换下来的和换上去的。
#[derive(Clone)]
struct Taken {
    old: Letters,
    new: Letters,
}

/// 稿件的一个样子。
#[derive(Clone, Default)]
struct Page {
    all: Vec<(ParagraphId, Letters)>,
    /// 接受着的各条。
    taken: HashMap<MarkId, Taken>,
    /// 其中只有一个字的剪过、从中间拆开过的，认不准是可以的。
    vague: HashSet<MarkId>,
}

/// 改成了空的，也要有个号记着是哪里。不在稿面上，也不算长度。
const NOTHING: char = '\0';

fn read(letters: &[(char, u64)]) -> String {
    let all = letters.iter().map(|one| one.0);
    all.filter(|one| *one != NOTHING).collect()
}

/// 第 `at` 个字前面，在那里空着的几条的前面。
fn ahead(letters: &Letters, at: usize) -> usize {
    let mut all = letters
        .iter()
        .enumerate()
        .filter(|(_, one)| one.0 != NOTHING);
    let last = at.checked_sub(1).map(|nth| all.nth(nth).unwrap().0 + 1);
    last.unwrap_or(0)
}

/// 同上，在那里空着的几条的后面。
fn behind(letters: &Letters, at: usize) -> usize {
    let start = ahead(letters, at);
    let empty = letters[start..].iter().take_while(|one| one.0 == NOTHING);
    start + empty.count()
}

/// 把第几个到第几个字换成 `new`，交回换下来的。空着的一条只在正中间才一起换下来；只加字的，加在它前面。
fn exchange(letters: &mut Letters, (from, to): (usize, usize), new: Letters) -> Letters {
    let range = match from == to {
        true => ahead(letters, from)..ahead(letters, from),
        false => behind(letters, from)..ahead(letters, to),
    };
    letters.splice(range, new).collect()
}

impl Page {
    fn get(&self, id: ParagraphId) -> Option<&Letters> {
        self.all.iter().find(|one| one.0 == id).map(|one| &one.1)
    }

    fn text(&self, id: ParagraphId) -> Option<String> {
        self.get(id).map(|one| read(one))
    }

    fn texts(&self) -> Vec<(ParagraphId, String)> {
        let all = self.all.iter();
        all.map(|(id, letters)| (*id, read(letters))).collect()
    }

    /// 这几个字一个不差、挨在一起，在第几段的哪里。
    fn whole(&self, letters: &Letters) -> Option<(usize, usize)> {
        let all = self.all.iter().enumerate();
        let mut all = all.filter_map(|(nth, (_, there))| {
            let mut windows = there.windows(letters.len());
            Some((nth, windows.position(|one| one == &letters[..])?))
        });
        all.next()
    }

    /// 一条写进去的字，连着后来的几条改到它们、换上去的。
    fn covered(&self, mark: MarkId) -> Letters {
        let mut covered = self.taken[&mark].new.clone();
        loop {
            let over = self.taken.values().filter(|one| {
                let on = |all: &Letters| all.iter().any(|one| covered.contains(one));
                on(&one.old) && !on(&one.new)
            });
            let over: Letters = over.flat_map(|one| one.new.clone()).collect();
            if over.is_empty() {
                return covered;
            }
            covered.extend(over);
        }
    }

    /// 这几个字在哪一段里。
    fn home(&self, letters: &Letters) -> Option<ParagraphId> {
        let mut all = self.all.iter();
        let there = all.find(|one| one.1.iter().any(|one| letters.contains(one)));
        there.map(|one| one.0)
    }

    /// 这几个字里有几个还在稿面上，算上重复的。
    fn count(&self, letters: &Letters) -> usize {
        let wanted: HashSet<u64> = letters.iter().map(|one| one.1).collect();
        let all = self.all.iter().flat_map(|one| &one.1);
        all.filter(|one| wanted.contains(&one.1)).count()
    }
}

/// 一次还没有返回的恢复。
struct Restored {
    id: RestoreId,
    before: Page,
    after: Page,
}

struct Walk {
    book: Book,
    random: Random,
    last: u64,
    now: Page,
    /// 每一步以前的样子，恢复、返回以后重新记。
    done: Vec<Page>,
    undone: Vec<Page>,
    versions: Vec<(VersionId, Page)>,
    restores: Vec<Restored>,
    marks: Vec<MarkId>,
    /// 返回过几次，退掉过几条，认不准留着的有几条。
    seen: [u32; 3],
}

const WORDS: [&str; 10] = [
    "的", "，", "地", "缓缓", "慢慢", "走", "了", "很", "了，", "。",
];

impl Walk {
    fn new(seed: u64) -> Self {
        let texts = [
            "他慢慢地走过来，很慢很慢。",
            "门缓缓地关上了。",
            "天黑了，灯也灭了，屋里没有人。",
            "她走了，他也走了。",
        ];
        let mut random = Random(seed);
        let mut all = body(&texts);
        for one in &mut all {
            one.id = random.id();
        }
        let mut walk = Self {
            book: Book::new(&all),
            random,
            last: 0,
            now: Page::default(),
            done: Vec::new(),
            undone: Vec::new(),
            versions: Vec::new(),
            restores: Vec::new(),
            marks: Vec::new(),
            seen: [0; 3],
        };
        for one in &all {
            let letters = walk.fresh(&one.text);
            walk.now.all.push((one.id, letters));
        }
        walk.save();
        walk
    }

    fn walk(mut self) -> [u32; 3] {
        for _ in 0..STEPS {
            self.step();
            let page = self.book.everything();
            let page = page.paragraphs.iter().map(|one| (one.id, one.text.clone()));
            assert_eq!(
                self.now.texts(),
                page.collect::<Vec<_>>(),
                "稿面不是该有的字"
            );
        }
        self.seen
    }

    fn fresh(&mut self, text: &str) -> Letters {
        let numbers = self.last + 1..;
        let all: Letters = text.chars().zip(numbers).collect();
        self.last += all.len() as u64;
        all
    }

    fn save(&mut self) {
        let version = self.book.save("随手");
        self.versions.push((version, self.now.clone()));
    }

    /// 做这一步以前。
    fn before(&mut self) {
        self.done.push(self.now.clone());
        self.undone.clear();
    }

    /// 一段里的一处，和到它后面 `most` 个字以内的一处。
    fn range(&mut self, nth: usize, most: usize) -> (usize, usize) {
        let length = read(&self.now.all[nth].1).chars().count();
        let start = self.random.below(length + 1);
        let end = start + self.random.below(most + 1);
        (start, end.min(length))
    }

    /// 这几个字都在基本平面里，第几个字就是第几个单位。
    fn place(&self, nth: usize, (from, to): (usize, usize)) -> Position {
        at(self.now.all[nth].0, from as u32, to as u32)
    }

    fn change(&self, nth: usize, range: (usize, usize), text: &str) -> EditChange {
        let Position {
            paragraph,
            start,
            end,
        } = self.place(nth, range);
        EditChange::Text(TextChange {
            paragraph,
            start,
            end,
            text: text.into(),
            before_anchors: false,
        })
    }

    fn put(&mut self, nth: usize, range: (usize, usize), new: Letters) -> Letters {
        exchange(&mut self.now.all[nth].1, range, new)
    }

    /// 编辑自己改字。两头一样的没有动过，还是原来那几个。
    fn type_over(&mut self, nth: usize, (from, to): (usize, usize), text: &str) {
        self.before();
        let change = self.change(nth, (from, to), text);
        self.book.commit(vec![change]).unwrap();
        let old: Vec<char> = read(&self.now.all[nth].1).chars().collect();
        let (mut old, mut new) = (&old[from..to], &text.chars().collect::<Vec<_>>()[..]);
        let (mut front, mut rear) = (from, to);
        while let ([one, left @ ..], [other, more @ ..]) = (old, new)
            && one == other
        {
            (old, new, front) = (left, more, front + 1);
        }
        while let ([left @ .., one], [more @ .., other]) = (old, new)
            && one == other
        {
            (old, new, rear) = (left, more, rear - 1);
        }
        let new = self.fresh(&new.iter().collect::<String>());
        self.put(nth, (front, rear), new);
    }

    fn step(&mut self) {
        let count = self.now.all.len();
        let nth = self.random.below(count);
        match self.random.below(24) {
            0..4 => {
                // 打几个字，有时顺手换掉几个。
                let most = 2 * self.random.below(2);
                let (from, to) = self.range(nth, most);
                let text = match self.random.one_in(5) && from < to {
                    true => "",
                    false => WORDS[self.random.below(WORDS.len())],
                };
                self.type_over(nth, (from, to), text);
            }
            4..7 => self.cut(nth),
            7 => {
                let at = self.range(nth, 0).0;
                let id = self.random.id();
                let paragraph = self.now.all[nth].0;
                self.before();
                let split = turning::split(paragraph, at as u32, id);
                self.book.commit(vec![split]).unwrap();
                let whole = &mut self.now.all[nth].1;
                let rear = whole.split_off(behind(whole, at));
                self.now.all.insert(nth + 1, (id, rear));
                self.torn(nth);
            }
            8 if count > 3 && nth > 0 => {
                self.before();
                let (front, rear) = (self.now.all[nth - 1].0, self.now.all[nth].0);
                let kept = [Half::Front, Half::Rear][self.random.below(2)];
                let merge = EditChange::Merge { front, rear, kept };
                self.book.commit(vec![merge]).unwrap();
                let (rear, letters) = self.now.all.remove(nth);
                let whole = &mut self.now.all[nth - 1];
                whole.1.extend(letters);
                if kept == Half::Rear {
                    whole.0 = rear;
                }
            }
            9..14 => {
                let (from, to) = self.range(nth, 2);
                let quote: String = read(&self.now.all[nth].1);
                let quote: String = quote.chars().skip(from).take(to - from).collect();
                let words = match self.random.one_in(6) && from < to {
                    true => "",
                    false => WORDS[self.random.below(WORDS.len())],
                };
                if quote == words {
                    return;
                }
                self.before();
                let place = self.place(nth, (from, to));
                let mark = self.book.mark_at(place, Some(words.into()));
                self.marks.push(mark);
                if !quote.is_empty() && self.random.one_in(4) {
                    self.place_again(mark, nth, (from, to));
                }
                self.accept(mark, None);
            }
            14 => {
                if !self.done.is_empty() {
                    self.book.undo_last().unwrap();
                    let before = self.done.pop().unwrap();
                    self.undone.push(std::mem::replace(&mut self.now, before));
                }
            }
            15 => {
                if let Some(after) = self.undone.pop() {
                    self.book.redo_last().unwrap();
                    self.done.push(std::mem::replace(&mut self.now, after));
                }
            }
            16 => self.save(),
            17 | 18 => {
                let (version, page) = &self.versions[self.random.below(self.versions.len())];
                if page.texts() == self.now.texts() {
                    return;
                }
                let after = page.clone();
                let id = self.book.restore(*version);
                let before = std::mem::replace(&mut self.now, after.clone());
                // 早就被编辑改掉了的，和恢复不相干，仍算接受着。
                for (mark, taken) in &before.taken {
                    if before.whole(&taken.new).is_none()
                        && self.state(*mark) == Some(State::Accepted)
                    {
                        self.now.taken.entry(*mark).or_insert(taken.clone());
                    }
                }
                self.restores.push(Restored { id, before, after });
                self.done.clear();
                self.undone.clear();
                self.agree("恢复以后");
            }
            19..21 => {
                // 退回来的几条重新处置。
                for mark in self.marks.clone() {
                    if self.random.one_in(2) || self.gone(mark) {
                        continue;
                    }
                    let one = self.book.get(mark);
                    if one.state != State::Open {
                        continue;
                    }
                    if one.placed && self.random.one_in(3) {
                        let words = WORDS[self.random.below(WORDS.len())];
                        self.accept(mark, Some(words));
                    } else {
                        self.before();
                        self.book.decide(mark, State::Rejected, None).unwrap();
                    }
                }
            }
            _ => self.go_back(),
        }
    }

    /// 加上它的那一步撤销过的，没有了。
    fn gone(&self, mark: MarkId) -> bool {
        let id = format!("[\"{mark}\"");
        !self
            .book
            .everything()
            .marks
            .iter()
            .any(|one| one.starts_with(&id))
    }

    /// 一截剪到别处：一步做完，或者隔一次提交再贴，或者先贴好再去掉原处的。
    fn cut(&mut self, nth: usize) {
        let there = self.random.below(self.now.all.len());
        let text = read(&self.now.all[nth].1);
        let (from, to) = match text.find('。') {
            Some(end) if self.random.one_in(2) => (0, text[..end].chars().count() + 1),
            _ => self.range(nth, 6),
        };
        if from == to || there == nth {
            return;
        }
        let at = self.range(there, 0).0;
        let cut = exchange(&mut self.now.all[nth].1.clone(), (from, to), Vec::new());
        let words = read(&cut);
        let away = self.change(nth, (from, to), "");
        let paste = self.change(there, (at, at), &words);
        // 分两次提交剪贴，剪以前一步又刚加过一模一样的字，两处都可能是贴进去的。
        let how = self.random.below(3);
        let twice = how == 1
            && self.done.last().is_some_and(|last| {
                let old: HashSet<_> = last.all.iter().flat_map(|(_, letters)| letters).collect();
                let added = self
                    .now
                    .all
                    .iter()
                    .flat_map(|(_, letters)| letters)
                    .filter(|one| !old.contains(one))
                    .copied()
                    .collect::<Letters>();
                read(&added) == words
            });
        let mut found = Vec::new();
        for (mark, taken) in &self.now.taken {
            let inside = taken.new.iter().any(|one| cut.contains(one));
            // 只剪了一个字、只剪了标点，或从中间剪断的，认不准。
            let few = words.chars().count() < 2 || !words.contains(char::is_alphanumeric);
            let torn = taken.new.iter().any(|one| !cut.contains(one));
            if inside && (few || torn || twice) {
                found.push(*mark);
            }
        }
        let vague = |walk: &mut Self| walk.now.vague.extend(found);
        match how {
            0 => {
                self.before();
                self.book.commit(vec![away, paste]).unwrap();
                self.put(nth, (from, to), Vec::new());
                self.put(there, (at, at), cut);
                vague(self);
            }
            1 => {
                self.before();
                self.book.commit(vec![away]).unwrap();
                self.put(nth, (from, to), Vec::new());
                self.before();
                self.book.commit(vec![paste]).unwrap();
                self.put(there, (at, at), cut);
                vague(self);
            }
            _ => {
                self.before();
                self.book.commit(vec![paste, away]).unwrap();
                self.put(there, (at, at), cut);
                self.put(nth, (from, to), Vec::new());
                vague(self);
            }
        }
    }

    /// 第 `nth` 段刚拆成了两段。正好从中间拆开的几条，认不准；后来的几条改到了它们的，连着一起算。
    fn torn(&mut self, nth: usize) {
        let halves = [nth, nth + 1].map(|nth| &self.now.all[nth].1);
        let torn = self.now.taken.keys().filter(|mark| {
            let covered = self.now.covered(**mark);
            halves
                .iter()
                .all(|half| half.iter().any(|one| covered.contains(one)))
        });
        let torn: Vec<_> = torn.copied().collect();
        self.now.vague.extend(torn);
    }

    /// 原来的字改掉了，编辑另选一处。
    fn place_again(&mut self, mark: MarkId, nth: usize, (from, to): (usize, usize)) {
        self.type_over(nth, (from, to), "累");
        if self.random.one_in(2) {
            self.save();
        }
        let nth = self.random.below(self.now.all.len());
        let (from, to) = self.range(nth, 2);
        if from < to {
            let place = self.place(nth, (from, to));
            self.before();
            exact::place(&self.book, mark, place);
        }
    }

    /// 接受一条，换上去的是新的几个号。
    fn accept(&mut self, mark: MarkId, words: Option<&str>) {
        let one = self.book.get(mark);
        if !one.placed || Some(one.quote.as_str()) == words.or(one.replacement.as_deref()) {
            return;
        }
        let Position {
            paragraph,
            start,
            end,
        } = one.position;
        self.before();
        self.book.decide(mark, State::Accepted, words).unwrap();
        let nth = self.now.all.iter().position(|one| one.0 == paragraph);
        let nth = nth.unwrap();
        let words = words.or(one.replacement.as_deref()).unwrap();
        let new = match words {
            "" => self.fresh(&NOTHING.to_string()),
            words => self.fresh(words),
        };
        let old = self.put(nth, (start as usize, end as usize), new.clone());
        self.now.taken.insert(mark, Taken { old, new });
        self.now.vague.remove(&mark);
    }

    fn state(&self, mark: MarkId) -> Option<State> {
        (!self.gone(mark)).then(|| self.book.get(mark).state)
    }

    fn go_back(&mut self) {
        let Some(last) = self.restores.pop() else {
            return;
        };
        let now = self.now.clone();
        let states: HashMap<MarkId, Option<State>> = self
            .marks
            .iter()
            .map(|one| (*one, self.state(*one)))
            .collect();
        let named = self.book.return_preview(last.id).unwrap().conflicts;
        self.book.go_back(last.id);
        self.done.clear();
        self.undone.clear();
        self.seen[0] += 1;
        let page = self.book.everything();
        let page_of = |id| {
            page.paragraphs
                .iter()
                .find(|one| one.id == id)
                .map(|one| one.text.clone())
        };

        // 恢复以前的样子，把改判过的倒着一条一条退掉。退不掉的，仍旧接受着。
        let mut old = last.before.clone();
        let mut waiting: Vec<(MarkId, Letters)> = Vec::new();
        for (mark, taken) in &last.before.taken {
            // 恢复到的那时就是这样接受着的，不是后来改判的。
            let then = last.after.taken.get(mark).map(|one| &one.new);
            if then.is_some() && then == now.taken.get(mark).map(|one| &one.new) {
                continue;
            }
            let new = match (states[mark], now.taken.get(mark)) {
                (Some(State::Accepted), Some(own)) if own.new == taken.new => continue,
                (Some(State::Accepted), Some(own)) if read(&own.old) == read(&taken.old) => {
                    // 后来定的字在另外一段里，那一段留着，这里的只去掉。
                    let there = now
                        .home(&own.new)
                        .filter(|id| page_of(*id) == now.text(*id));
                    let here = last.before.home(&taken.new);
                    let here = here.filter(|id| page_of(*id) != now.text(*id));
                    match there.is_some() && here.is_some() && there != here {
                        true => Letters::new(),
                        false => own.new.clone(),
                    }
                }
                (Some(State::Rejected | State::Accepted), _) => taken.old.clone(),
                _ => continue,
            };
            waiting.push((*mark, new));
        }
        waiting.sort_by_key(|(mark, _)| last.before.taken[mark].new.first().map(|one| one.1));
        let mut stuck = Vec::new();
        for (mark, new) in waiting.into_iter().rev() {
            let taken = old.taken.remove(&mark).unwrap();
            let kept = self.state(mark) == Some(State::Accepted);
            let there = old.whole(&taken.new);
            match there {
                // 认不准的留着，另外点名。
                Some((nth, _)) if kept && old.vague.contains(&mark) => {
                    stuck.push((mark, old.all[nth].0));
                    old.taken.insert(mark, taken);
                }
                Some((nth, at)) => {
                    let end = at + taken.new.len();
                    old.all[nth].1.splice(at..end, new.clone());
                    self.seen[1] += 1;
                    old.vague.remove(&mark);
                    if let Some(own) = now.taken.get(&mark).filter(|own| own.new == new) {
                        old.taken.insert(mark, own.clone());
                    }
                }
                None => {
                    stuck.extend(
                        old.all
                            .iter()
                            .find(|one| one.1.iter().any(|one| taken.new.contains(one)))
                            .map(|one| (mark, one.0)),
                    );
                    old.taken.insert(mark, taken);
                }
            }
        }
        // 每一段不是现在这样，就是恢复以前那样。
        let mut next = Page::default();
        let mut vague = Vec::new();
        for one in &page.paragraphs {
            let changed = last.before.text(one.id) != last.after.text(one.id);
            // 两边的字相同时，照返回时留下的处置分清字的来历。删成空的也有一个号。
            let same = old.text(one.id) == now.text(one.id);
            let agrees = |side: &Page| {
                let mut score = 0;
                for (mark, taken) in &side.taken {
                    if side.home(&taken.new) == Some(one.id) {
                        score += if self.state(*mark) == Some(State::Accepted) {
                            1
                        } else {
                            -1
                        };
                    }
                }
                score
            };
            let prefer_old = if same {
                match agrees(&old).cmp(&agrees(&now)) {
                    std::cmp::Ordering::Equal => changed,
                    order => order.is_gt(),
                }
            } else {
                changed
            };
            let sides = if prefer_old {
                [&old, &now]
            } else {
                [&now, &old]
            };
            let from = sides
                .into_iter()
                .find(|side| side.text(one.id).as_ref() == Some(&one.text));
            let Some(from) = from else {
                panic!(
                    "{}：“{}”不是现在的 {:?}，也不是恢复以前的 {:?}",
                    one.id,
                    one.text,
                    now.text(one.id),
                    old.text(one.id)
                );
            };
            let letters = from.get(one.id).unwrap();
            let here = |mark: &&MarkId| {
                let there = from.taken.contains_key(mark);
                there && letters.iter().any(|one| from.covered(**mark).contains(one))
            };
            vague.extend(from.vague.iter().filter(here));
            next.all.push((one.id, letters.clone()));
        }
        for side in [&old, &now] {
            for (mark, taken) in &side.taken {
                if self.state(*mark) == Some(State::Accepted)
                    && (next.count(&taken.new) > 0 || !next.taken.contains_key(mark))
                {
                    next.taken.insert(*mark, taken.clone());
                    if vague.contains(&mark) {
                        next.vague.insert(*mark);
                    }
                }
            }
        }
        for (mark, paragraph) in stuck {
            let here = next.text(paragraph) == old.text(paragraph);
            let kept = self.state(mark) == Some(State::Accepted);
            if here && kept && next.count(&old.taken[&mark].new) > 0 {
                let named = named.contains(&ReturnConflict::Text { paragraph });
                assert!(named, "{mark} 退不掉，没有点名");
                self.seen[2] += 1;
            }
        }
        self.now = next;
        self.agree("返回以后");
    }

    /// 说接受着的，字在稿面上，只有一份；不是接受着的，不在。编辑自己改过的不算。
    fn agree(&self, when: &str) {
        for mark in &self.marks {
            let Some(state) = self.state(*mark) else {
                continue;
            };
            let sides = self
                .restores
                .iter()
                .flat_map(|one| [&one.before, &one.after]);
            let sides = sides
                .chain([&self.now])
                .filter_map(|side| side.taken.get(mark));
            // 改成了空的看不见，稿面是哪些字已经对过。
            let every: Vec<_> = sides.filter(|one| !read(&one.new).is_empty()).collect();
            let accepted = state == State::Accepted;
            assert_eq!(
                accepted,
                self.now.taken.contains_key(mark),
                "{when}：{mark}"
            );
            for taken in every {
                let here = self.now.whole(&taken.new).is_some();
                let own = self
                    .now
                    .taken
                    .get(mark)
                    .is_some_and(|own| own.new == taken.new);
                assert!(!here || own, "{when}：{mark} 不是接受着的，字还在稿面上");
            }
        }
    }
}

#[test]
fn the_same_letters_are_told_apart() {
    let seen = std::thread::scope(|scope| {
        let all = SEEDS.map(|seed| scope.spawn(move || Walk::new(seed).walk()));
        all.map(|one| one.join().unwrap())
    });
    for (nth, what) in ["返回", "退掉", "退不掉"].into_iter().enumerate() {
        let times: u32 = seen.iter().map(|one| one[nth]).sum();
        assert!(times > 1, "{what}只走到 {times} 次");
    }
}
