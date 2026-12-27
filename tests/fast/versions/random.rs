//! 随机的编辑、标记、处置、存版、恢复、返回，混在一起，还会套着恢复。种子固定。
//!
//! 对照的是这里另写的一份简单规则：段一段一段地对，几段要一起定的反复并到不再变为止，每一段的字是从哪几段
//! 来的一步一步记着。慢，但一眼看得懂。

use std::collections::{HashMap, HashSet};

use ai7_protocol::ops::{marks::MarkState, versions::ReturnConflict};

use super::*;

/// 从一万多个里挑的：恢复、返回、套着恢复、两头都动过、剪贴，每个都走到好多次；早先的写法在其中几个里错过。
/// 故意弄坏先后、剪贴、改判的主要规则，这几个里都有会失败的；走不到的少见情形另有单独的测试。
const SEEDS: [u64; 6] = [132, 568, 753, 1148, 2080, 2244];
/// 这几个会恢复到“已接受、字却早被编辑改掉了”的一版。别处走到多少次不论，这种情形每个都要走到。
const REWORDED: [u64; 4] = [42, 368, 520, 590];
/// 只加字的一条，恢复以前在拆出来的一段里接受，恢复以后又在前一段接受，返回时那几个字来过两份。
const TWICE: u64 = 2743;
const BOOKS: usize = 3;
const STEPS: usize = 60;

/// SplitMix64。同一个种子在哪台机器上都是同一串数。
pub(super) struct Random(pub(super) u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        mixed ^ (mixed >> 31)
    }

    pub(super) fn below(&mut self, end: usize) -> usize {
        (self.next() % end.max(1) as u64) as usize
    }

    pub(super) fn one_in(&mut self, many: usize) -> bool {
        self.below(many) == 0
    }

    pub(super) fn uuid(&mut self) -> String {
        let (one, two) = (self.next(), self.next());
        format!(
            "{:08x}-{:04x}-4{:03x}-8{:03x}-{:012x}",
            one >> 32,
            one >> 16 & 0xffff,
            one & 0xfff,
            two >> 52,
            two & 0xffff_ffff_ffff
        )
    }

    pub(super) fn id(&mut self) -> ParagraphId {
        self.uuid().parse().unwrap()
    }

    /// 自拟的几个字：重复的多，才容易认错地方。
    pub(super) fn words(&mut self, least: usize, most: usize) -> String {
        const WORDS: [&str; 10] = ["春", "春", "风", "的", "𠮷", "，", "a", "夜", "绿", "灯"];
        (0..least + self.below(most - least + 1))
            .map(|_| WORDS[self.below(WORDS.len())])
            .collect()
    }

    /// 段里的一处，不落在接受过的那几个独一份的字中间：编辑自己把它改掉一半的，没有对错可说。
    pub(super) fn spot(&mut self, text: &str) -> u32 {
        let nth = self.below(text.chars().count() + 1);
        let mut end: u32 = 0;
        let mut inside = false;
        for (at, one) in text.chars().enumerate() {
            if at >= nth && !inside {
                break;
            }
            inside = one == '〔' || inside && one != '〕';
            end += one.len_utf16() as u32;
        }
        end
    }

    pub(super) fn range(&mut self, text: &str) -> (u32, u32) {
        let (one, two) = (self.spot(text), self.spot(text));
        (one.min(two), one.max(two))
    }

    fn chapter(&mut self) -> Chapter {
        Chapter {
            id: self.uuid().parse().unwrap(),
            title: self.one_in(2).then(|| self.words(1, 3)),
        }
    }

    /// 一部小稿件：几章，几段带注，注文都在。
    pub(super) fn manuscript(&mut self) -> Vec<Paragraph> {
        let mut notes = Vec::new();
        let mut all: Vec<_> = (0..10)
            .map(|nth| {
                let mut one = Paragraph::body(self.words(3, 12));
                one.id = self.id();
                if nth % 4 == 0 {
                    one.level = 1;
                    one.chapter = Some(self.chapter());
                }
                if nth % 3 == 1 {
                    let mut foot = note(&self.words(2, 6));
                    foot.id = self.id();
                    let at = self.spot(&one.text);
                    noted(&mut one, at, foot.id);
                    notes.push(foot);
                }
                one
            })
            .collect();
        all.extend(notes);
        all
    }

    pub(super) fn change(&mut self, all: &[Paragraph]) -> Vec<EditChange> {
        let bodies: Vec<_> = all.iter().filter(|one| one.part == Part::Body).collect();
        let nth = self.below(bodies.len());
        let one = bodies[nth];
        let half = if self.one_in(2) {
            Half::Front
        } else {
            Half::Rear
        };
        let anywhere = bodies[self.below(bodies.len())].id;
        match self.below(13) {
            0..5 => {
                let one = &all[self.below(all.len())];
                let (start, end) = self.range(&one.text);
                let end = if self.one_in(2) { start } else { end };
                vec![EditChange::Text(TextChange {
                    paragraph: one.id,
                    start,
                    end,
                    text: self.words(0, 3),
                    before_anchors: self.one_in(2),
                })]
            }
            5 | 6 => vec![EditChange::Split {
                paragraph: one.id,
                at: self.spot(&one.text),
                new: self.id(),
                kept: half,
                before_anchors: false,
            }],
            7 | 8 => vec![EditChange::Merge {
                front: one.id,
                rear: bodies.get(nth + 1).unwrap_or(&one).id,
                kept: half,
            }],
            9 => vec![EditChange::Insert {
                after: (!self.one_in(5)).then_some(one.id),
                paragraphs: vec![NewParagraph {
                    id: self.id(),
                    text: self.words(1, 6),
                    level: 0,
                }],
            }],
            10 if bodies.len() > 6 => {
                // 和编辑器一样，段没有了，它的注文也一起去掉。
                let mut changes = vec![EditChange::Remove { paragraph: one.id }];
                changes.extend(notes_of(one).map(|paragraph| EditChange::Remove { paragraph }));
                changes
            }
            10 | 11 => vec![EditChange::Move {
                paragraph: one.id,
                after: (!self.one_in(5)).then_some(anywhere),
            }],
            _ if self.one_in(3) => vec![EditChange::Level {
                paragraph: one.id,
                level: self.below(3) as u32,
            }],
            _ => vec![EditChange::Chapter {
                paragraph: one.id,
                chapter: self.one_in(2).then(|| self.chapter()),
            }],
        }
    }
}

fn notes_of(one: &Paragraph) -> impl Iterator<Item = ParagraphId> {
    let anchors = one.anchors().unwrap().into_iter();
    anchors.filter_map(|anchor| match anchor.what {
        Anchored::Note { note } => Some(note),
        _ => None,
    })
}

/// 注号和注文是不是一个对一个。
fn notes_agree(all: &[Paragraph]) -> bool {
    let mut referred: Vec<_> = all.iter().flat_map(notes_of).collect();
    let notes = all.iter().filter(|one| one.part != Part::Body);
    let mut notes: Vec<_> = notes.map(|one| one.id).collect();
    referred.sort();
    notes.sort();
    referred == notes
}

fn get(all: &[Paragraph], id: ParagraphId) -> Option<&Paragraph> {
    all.iter().find(|one| one.id == id)
}

fn has(all: &[Paragraph], words: &str) -> bool {
    all.iter().any(|one| one.text.contains(words))
}

/// 照 `like` 的先后，只看 `among` 里也有的。
fn order(like: &[Paragraph], among: &[Paragraph], part: Part) -> Vec<ParagraphId> {
    let these = like.iter().filter(|one| one.part == part);
    let ids = these.map(|one| one.id);
    ids.filter(|id| get(among, *id).is_some()).collect()
}

/// 一次改字：哪一段，去掉什么，加上什么。
type Retyped = (ParagraphId, String, String);

/// 之后挪过字的两段：连着四个字，从一段里没有了，在另一段里多出来；或者挨着的两次改字，一次去掉的
/// 正好是另一次加上的。四个字的牵涉到好多段的，是全部替换，不算。
fn carried(
    target: &[Paragraph],
    old: &[Paragraph],
    typed: &[Retyped],
) -> Vec<(ParagraphId, ParagraphId)> {
    let text = |side: &[Paragraph], id| get(side, id).map_or(String::new(), |one| one.text.clone());
    let change = |quote: &str, id| {
        let quote: Vec<char> = quote.chars().collect();
        let count = |side| {
            let text: Vec<char> = text(side, id).chars().collect();
            let windows = text.windows(quote.len());
            windows.filter(|one| *one == &quote[..]).count() as i64
        };
        (count(old) - count(target)).signum()
    };
    let ids: HashSet<_> = target.iter().chain(old).map(|one| one.id).collect();
    let mut quotes = HashSet::new();
    for one in target.iter().chain(old) {
        let text: Vec<char> = one.text.chars().collect();
        for four in text.windows(4) {
            if four.iter().filter(|one| one.is_alphanumeric()).count() >= 2 {
                quotes.insert(four.iter().collect::<String>());
            }
        }
    }
    let mut found = Vec::new();
    for quote in quotes {
        let changed = ids.iter().map(|id| (*id, change(&quote, *id)));
        let changed: Vec<_> = changed.filter(|one| one.1 != 0).collect();
        if changed.len() <= 3 {
            for one in &changed {
                let other = changed.iter().filter(|other| other.1 == -one.1);
                found.extend(other.map(|other| (one.0, other.0)));
            }
        }
    }
    for two in typed.windows(2) {
        let [(one, out, put), (other, out_too, put_too)] = two else {
            unreachable!()
        };
        for (quote, again) in [(out, put_too), (put, out_too)] {
            let real = quote.chars().count() > 1 && quote.chars().any(char::is_alphanumeric);
            let moved = || change(quote, *one) * change(quote, *other) == -1;
            if one != other && quote == again && real && moved() {
                found.push((*one, *other));
            }
        }
    }
    found
}

/// 要一起定的几段：拆过并过的、挪过字的、开着同一章的、有同一个注号的。并到不再变为止。
fn together(
    id: ParagraphId,
    sides: [&[Paragraph]; 3],
    seams: &[(ParagraphId, ParagraphId)],
) -> HashSet<ParagraphId> {
    let mut all = HashSet::from([id]);
    let every: Vec<&Paragraph> = sides.iter().flat_map(|side| side.iter()).collect();
    loop {
        let before = all.len();
        for (one, other) in seams {
            if all.contains(one) || all.contains(other) {
                all.extend([*one, *other]);
            }
        }
        let ours: Vec<_> = every.iter().filter(|one| all.contains(&one.id)).collect();
        let chapters: HashSet<_> = ours
            .iter()
            .filter_map(|one| one.chapter.as_ref().map(|chapter| chapter.id))
            .collect();
        let notes: HashSet<_> = ours.iter().flat_map(|one| notes_of(one)).collect();
        for one in &every {
            let opens = one
                .chapter
                .as_ref()
                .is_some_and(|one| chapters.contains(&one.id));
            if opens || notes_of(one).any(|note| notes.contains(&note)) {
                all.insert(one.id);
            }
        }
        if all.len() == before {
            return all;
        }
    }
}

/// 恢复以后，每一段里有哪几段的字。拆开的两截都有原来那几段的，并起来的接在一起。
type Origins = HashMap<ParagraphId, Vec<ParagraphId>>;

fn carry_origins(origins: &mut Origins, changes: &[EditChange]) {
    for change in changes {
        match change {
            EditChange::Split { paragraph, new, .. } => {
                let same = origins.get(paragraph).cloned().unwrap_or_default();
                origins.insert(*new, same);
            }
            EditChange::Merge { front, rear, kept } => {
                let (stays, goes) = match kept {
                    Half::Front => (front, rear),
                    Half::Rear => (rear, front),
                };
                let more = origins.remove(goes).unwrap_or_default();
                origins.entry(*stays).or_default().extend(more);
            }
            EditChange::Remove { paragraph } => {
                origins.remove(paragraph);
            }
            _ => {}
        }
    }
}

/// 每个字一个号，照先后。跟着编辑、存版、恢复和返回走，说得出现在的哪个字就是以前的哪个字。
type Letters = HashMap<ParagraphId, Vec<(char, u64)>>;

#[derive(Default)]
struct Numbered {
    last: u64,
    now: Letters,
    /// 走到过的每个样子。撤销退回去的在这里找。
    seen: Vec<(Vec<Paragraph>, Letters)>,
}

impl Numbered {
    fn fresh(&mut self, text: &str) -> Vec<(char, u64)> {
        let numbers = self.last + 1..;
        let all: Vec<_> = text.chars().zip(numbers).collect();
        self.last += all.len() as u64;
        all
    }

    fn edit(&mut self, changes: &[EditChange]) {
        fn at(all: &[(char, u64)], units: u32) -> usize {
            let ends = all.iter().scan(0, |end, one| {
                *end += one.0.len_utf16() as u32;
                Some(*end)
            });
            ends.take_while(|end| *end <= units).count()
        }
        for change in changes {
            match change {
                EditChange::Text(one) => {
                    let new = self.fresh(&one.text);
                    let all = self.now.get_mut(&one.paragraph).unwrap();
                    let range = at(all, one.start)..at(all, one.end);
                    all.splice(range, new);
                }
                EditChange::Split {
                    paragraph,
                    at: units,
                    new,
                    kept,
                    ..
                } => {
                    let mut front = self.now.remove(paragraph).unwrap();
                    let rear = front.split_off(at(&front, *units));
                    let (ours, theirs) = match kept {
                        Half::Front => (front, rear),
                        Half::Rear => (rear, front),
                    };
                    self.now.extend([(*paragraph, ours), (*new, theirs)]);
                }
                EditChange::Merge { front, rear, kept } => {
                    let mut all = self.now.remove(front).unwrap();
                    all.extend(self.now.remove(rear).unwrap());
                    let whole = if *kept == Half::Front { front } else { rear };
                    self.now.insert(*whole, all);
                }
                EditChange::Insert { paragraphs, .. } => {
                    for one in paragraphs {
                        let new = self.fresh(&one.text);
                        self.now.insert(one.id, new);
                    }
                }
                EditChange::Remove { paragraph } => drop(self.now.remove(paragraph)),
                _ => {}
            }
        }
    }

    /// 正文现在是 `now`。对不上的那几段照 `like` 里头一份字一样的；都不一样的，头尾没有变的字沿用，中间的算新写的。
    fn settle(&mut self, now: &[Paragraph], like: &[&Letters]) {
        let same =
            |all: &Vec<(char, u64)>, text: &str| all.iter().map(|one| one.0).eq(text.chars());
        let mut settled = Letters::new();
        for one in now {
            let known = like.iter().filter_map(|like| like.get(&one.id));
            let known = known.chain(self.now.get(&one.id)).cloned();
            let known: Vec<_> = known.collect();
            let all = match known.iter().find(|all| same(all, &one.text)) {
                Some(all) => all.clone(),
                None => {
                    let old = known.into_iter().next().unwrap_or_default();
                    let new: Vec<char> = one.text.chars().collect();
                    let most = old.len().min(new.len());
                    let front = (0..most).take_while(|at| old[*at].0 == new[*at]).count();
                    let rear = (0..most - front)
                        .take_while(|at| old[old.len() - 1 - at].0 == new[new.len() - 1 - at])
                        .count();
                    let middle: String = new[front..new.len() - rear].iter().collect();
                    let middle = self.fresh(&middle);
                    [&old[..front], &middle, &old[old.len() - rear..]].concat()
                }
            };
            settled.insert(one.id, all);
        }
        self.now = settled;
        self.seen.push((now.to_vec(), self.now.clone()));
    }

    /// 撤销了一步，退回到以前有过的样子。
    fn undone(&mut self, now: &[Paragraph]) {
        let found = self.seen.iter().rev().find(|(all, _)| all == now);
        let like = found.map(|(_, letters)| letters.clone());
        self.settle(now, &like.iter().collect::<Vec<_>>());
    }
}

/// 恢复以后新写的一段，挨着它的前后两个字还在的，返回以后仍然一前一后；换了位置的都点了名。
fn check_between(
    last: &Restored,
    [old, new]: [(&[Paragraph], &Letters); 2],
    named: &HashSet<ParagraphId>,
) {
    let mut places: HashMap<u64, Vec<usize>> = HashMap::new();
    for (nth, one) in new.0.iter().enumerate() {
        for (_, letter) in &new.1[&one.id] {
            places.entry(*letter).or_default().push(nth);
        }
    }
    let known = last.letters.iter().flat_map(|side| side.values()).flatten();
    let known: HashSet<u64> = known.map(|(_, letter)| *letter).collect();
    let bodies: Vec<_> = old.0.iter().filter(|one| one.part == Part::Body).collect();
    let since = |one: &Paragraph| {
        let known = [&last.before, &last.after];
        known
            .iter()
            .all(|side| get(&side.paragraphs, one.id).is_none())
    };
    let texts = |all: &[Paragraph]| -> Vec<String> {
        all.iter()
            .filter(|one| one.part == Part::Body)
            .map(|one| format!("{}:{}", &one.id.to_string()[..4], one.text))
            .collect()
    };
    for (nth, one) in bodies.iter().enumerate() {
        let Some(here) = new.0.iter().position(|other| other.id == one.id) else {
            continue;
        };
        // 拆出来的一截不算新写的，它的字原来就有。
        let piece = |(front, rear): &(_, _)| *front == one.id || *rear == one.id;
        let fresh = !last.seams.iter().any(piece)
            && old.1[&one.id]
                .iter()
                .all(|(_, letter)| !known.contains(letter));
        if !since(one) || !fresh || named.contains(&one.id) {
            continue;
        }
        // 前后最近的、返回以后还在的那个字，现在在哪几处。那一段的字全换过了，就看那一段。
        let near = |one: &Paragraph, letters: &mut dyn Iterator<Item = &(char, u64)>| {
            let mut found = None;
            for (_, letter) in letters {
                found = found.or_else(|| places.get(letter).cloned());
            }
            found.or_else(|| Some(vec![new.0.iter().position(|other| other.id == one.id)?]))
        };
        let real = |one: &&&Paragraph| !since(one);
        let mut front = bodies[..nth].iter().rev().filter(real);
        let front = front.find_map(|one| near(one, &mut old.1[&one.id].iter().rev()));
        let rear = bodies[nth + 1..].iter().filter(real).enumerate();
        let mut rear =
            rear.filter_map(|(nth, one)| Some((nth, near(one, &mut old.1[&one.id].iter())?)));
        let rear = rear.next();
        let story = || {
            format!(
                "{}\n恢复前 {:?}\n恢复到 {:?}\n返回前 {:?}\n返回后 {:?}",
                one.text,
                texts(&last.before.paragraphs),
                texts(&last.after.paragraphs),
                texts(old.0),
                texts(new.0)
            )
        };
        if let Some(places) = front {
            assert!(
                places.iter().all(|at| *at < here),
                "新写的跑到了前面：{}",
                story()
            );
        }
        if let Some((far, places)) = rear {
            // 后面开着新的一章的，那一章整个挪走也不关它的事：它本来就在前一章里。
            let mut between = bodies[nth + 1..].iter().filter(real).take(far + 1);
            let opens =
                |one: &&Paragraph| get(new.0, one.id).is_some_and(|one| one.chapter.is_some());
            assert!(
                between.any(opens) || places.iter().all(|at| here < *at),
                "新写的落到了后面：{}",
                story()
            );
        }
    }
}

/// 一次恢复：之前的样子、恢复到的样子、之后的样子，和之后拆过并过的段。
struct Restored {
    id: RestoreId,
    before: Everything,
    after: Everything,
    seams: Vec<(ParagraphId, ParagraphId)>,
    /// 之后每一次改字，撤销的不算。
    typed: Vec<Retyped>,
    /// 之后又处置过的。
    decided: HashSet<MarkId>,
    /// 之后走到过的每个样子，和那时每一段的来历。撤销退回去的在这里找；又恢复过、找不到的是空的。
    origins: Option<Origins>,
    seen: Vec<(Vec<Paragraph>, Origins)>,
    /// 恢复以前和刚恢复完时，每个字的号。
    letters: [Letters; 2],
    untouched: bool,
}

impl Restored {
    /// 又做了一步，现在是 `now`。`changes` 空的是撤销、恢复和返回：退回到以前有过的样子，来历也照那时的。
    fn settle_origins(&mut self, now: &[Paragraph], changes: Option<&[EditChange]>) {
        match (changes, &mut self.origins) {
            (Some(changes), Some(origins)) => carry_origins(origins, changes),
            (Some(_), None) => return,
            (None, _) => {
                let mut seen = self.seen.iter().rev();
                let same = seen.find(|(all, _)| all == now);
                self.origins = same.map(|(_, origins)| origins.clone());
            }
        }
        if let Some(origins) = &self.origins {
            self.seen.push((now.to_vec(), origins.clone()));
        }
    }
}

/// 接受过的一条，改上去的是全书独一份的字。退回以后换一种改法再接受的，有好几样。
type Tokens = HashMap<MarkId, Vec<String>>;

/// 编辑自己把改上去的字剪到了别的段里的，不算：那一处已经没有了，和自己删掉一样，处置不跟着字走。
fn in_place(tokens: &Tokens, cut: &str) -> Tokens {
    let mut tokens = tokens.clone();
    tokens.retain(|_, some| !some.iter().any(|token| cut.contains(token.as_str())));
    tokens
}

fn any(all: &[Paragraph], tokens: &[String]) -> bool {
    tokens.iter().any(|token| has(all, token))
}

/// 这一版记着已经接受了的。
fn accepted_in(book: &Book, version: VersionId) -> HashSet<MarkId> {
    let all = book.records(version).into_iter().flatten().flatten();
    let all = all.map(|one| serde_json::from_value::<MarkThen>(one).unwrap());
    all.filter(|one| one.state == MarkState::Accepted)
        .map(|one| one.mark)
        .collect()
}

/// 放好的标记，原文都对得上；接受着的，改上去的字原来在，现在也在。`recorded` 是恢复到的那一版本来就
/// 记着已接受的：那时字已经被编辑改掉了，恢复过去也没有，不算错。交回这样的有几条。
fn check_marks(
    book: &Book,
    before: &Everything,
    tokens: &Tokens,
    now: &Everything,
    recorded: &HashSet<MarkId>,
) -> u32 {
    let mut reworded = 0;
    for line in &now.marks {
        let mark: Value = serde_json::from_str(line).unwrap();
        let id: MarkId = mark[0].as_str().unwrap().parse().unwrap();
        let one = book.get(id);
        if mark[5] == 1 {
            assert!(one.placed, "说是放好了，原文却对不上：{line}");
        }
        let Some(tokens) = tokens.get(&id) else {
            continue;
        };
        let gone = any(&before.paragraphs, tokens) && !any(&now.paragraphs, tokens);
        if one.state == State::Accepted && gone {
            let was = before.paragraphs.iter();
            let was = was.filter(|one| tokens.iter().any(|token| one.text.contains(token)));
            let was: Vec<_> = was.map(|one| (one, get(&now.paragraphs, one.id))).collect();
            assert!(recorded.contains(&id), "接受着，字却不在：{line}\n{was:?}");
            reworded += 1;
        }
    }
    reworded
}

fn line(all: &Everything, mark: MarkId) -> Option<&String> {
    let id = mark.to_string();
    all.marks
        .iter()
        .find(|line| line.contains(&format!("[\"{id}\"")))
}

fn state_of(line: &str) -> String {
    let mark: Value = serde_json::from_str(line).unwrap();
    mark[9].as_str().unwrap().to_owned()
}

/// 这条标记记着的写进稿件的字。
fn words_of(line: &str) -> Option<String> {
    let mark: Value = serde_json::from_str(line).unwrap();
    let source: Value = serde_json::from_str(mark[10].as_str().unwrap()).unwrap();
    source["words"].as_str().map(str::to_owned)
}

/// 恢复以后，写进稿件的字剪到了另一段的那两段，也一起定：只退一段的，字没了，顶掉的原文却没有回来，或者两样都在。
fn followed(target: &[Paragraph], now: &Everything) -> Vec<(ParagraphId, ParagraphId)> {
    let mut found = Vec::new();
    for line in &now.marks {
        let mark: Value = serde_json::from_str(line).unwrap();
        let Some(words) = words_of(line) else {
            continue;
        };
        let words = words.as_str();
        let home: ParagraphId = mark[2].as_str().unwrap().parse().unwrap();
        // 标记所在的那一段里还有的，就在那里；别处要只有一处的才算。
        let holder = |side: &[Paragraph]| {
            let count = |one: &Paragraph| one.text.matches(words).count();
            if get(side, home).is_some_and(|one| count(one) > 0) {
                return Some(home);
            }
            let only = side.iter().map(count).sum::<usize>() == 1;
            let there = side.iter().find(|one| count(one) > 0);
            there.filter(|_| only).map(|one| one.id)
        };
        let from = holder(target).unwrap_or(home);
        found.extend(holder(&now.paragraphs).map(|to| (from, to)));
    }
    found
}

/// 恢复以前的样子，恢复动过、之后又换过字的那几处换成现在的字。换过字的段另列出来，它的锚点不逐个对。
///
/// 后来定的字在另一段里、返回又不动那一段的，这里只去掉：同一条建议的字不能有两份。
fn reworded(
    last: &Restored,
    now: &Everything,
    tokens: &Tokens,
    joined: &[(ParagraphId, ParagraphId)],
) -> (Vec<Paragraph>, Vec<ParagraphId>, Vec<ParagraphId>) {
    let sides = [
        &last.after.paragraphs[..],
        &last.before.paragraphs,
        &now.paragraphs,
    ];
    let stays = |id| {
        let group = together(id, sides, joined);
        let mut group = group.iter();
        group.all(|id| get(sides[0], *id) == get(sides[1], *id))
    };
    let mut kept = last.before.paragraphs.clone();
    let mut changed = Vec::new();
    let mut twice = Vec::new();
    for (id, tokens) in tokens {
        let lines = [&last.before, &last.after, now].map(|side| line(side, *id));
        let [Some(was), Some(restored), Some(current)] = lines else {
            continue;
        };
        let [was_words, restored_words, current_words] =
            [was, restored, current].map(|line| words_of(line));
        // 恢复没有退掉它、字也没有变过的，和恢复以后没有再定过的，都照恢复以前。
        if was_words.is_none()
            || restored_words == current_words
                && (restored_words.is_some() || state_of(restored) == state_of(current))
        {
            continue;
        }
        let restored: Value = serde_json::from_str(restored).unwrap();
        let words = current_words.as_deref();
        let words = words.unwrap_or(restored[6].as_str().unwrap());
        let current: Value = serde_json::from_str(current).unwrap();
        let there = now.paragraphs.iter().find(|one| match &current_words {
            Some(words) => one.text.contains(words),
            None => !words.is_empty() && current[5] == 1 && current[2] == one.id.to_string(),
        });
        let there = there.map(|one| one.id).filter(|id| stays(*id));
        // 换过几种改法的，那时算数的是稿面上还有的最后一种。
        let shown = tokens.iter().rev().find(|token| has(&kept, token));
        for one in &mut kept {
            let away = there.is_some_and(|there| there != one.id);
            if let Some(token) = shown
                && (token != words || away)
                && one.text.contains(token)
            {
                // 同一样改法的字有两份的，说不清哪一份是这一条的。
                if one.text.matches(token).count() > 1 {
                    twice.push(one.id);
                }
                let words = if away { "" } else { words };
                one.text = one.text.replace(token, words);
                changed.push(one.id);
                // 换完和恢复到的样子一样的，锚点也该一样，这里没有挪它们。
                if let Some(target) = get(&last.after.paragraphs, one.id)
                    && target.text == one.text
                    && notes_of(target).eq(notes_of(one))
                {
                    one.attrs = target.attrs.clone();
                }
            }
        }
    }
    (kept, changed, twice)
}

/// 补回来的、后写的，都在该在的地方；说不准的都点了名。
fn check_places(
    [target, kept, old, new]: [&[Paragraph]; 4],
    origins: &Origins,
    reverted: &HashSet<ParagraphId>,
    named: &HashSet<ParagraphId>,
) {
    let of = |side: &[Paragraph]| -> Vec<ParagraphId> {
        let body = side.iter().filter(|one| one.part == Part::Body);
        body.map(|one| one.id).collect()
    };
    let [target, kept, old, new] = [target, kept, old, new].map(of);
    let at = |id| new.iter().position(|one| *one == id);
    let story = |id: &ParagraphId| {
        let short = |side: &[ParagraphId]| -> String {
            let ids = side.iter().map(|one| one.to_string()[..4].to_owned() + " ");
            ids.collect()
        };
        let sides = [&target, &kept, &old, &new].map(|side| short(side));
        format!(
            "{id}\n恢复到 {}\n恢复前 {}\n返回前 {}\n返回后 {}",
            sides[0], sides[1], sides[2], sides[3]
        )
    };
    // 这一段的字现在在哪几段里。退回到恢复以前的，里面就是它自己。
    let holders = |id| -> Vec<usize> {
        let has = |one: &&ParagraphId| {
            **one == id
                || old.contains(one)
                    && !reverted.contains(one)
                    && origins.get(one).is_some_and(|all| all.contains(&id))
        };
        new.iter().filter(has).filter_map(|one| at(*one)).collect()
    };
    for (nth, id) in kept.iter().enumerate() {
        let Some(here) = at(*id).filter(|_| !old.contains(id) && !named.contains(id)) else {
            continue;
        };
        let front = kept[..nth].iter().rev().map(|one| holders(*one));
        if let Some(front) = front.into_iter().find(|all| !all.is_empty()) {
            assert!(
                front.iter().all(|one| *one < here),
                "补回来的插到了前一段的中间：{}",
                story(id)
            );
        }
        let behind = kept[nth + 1..].iter().map(|one| holders(*one));
        if let Some(behind) = behind.into_iter().find(|all| !all.is_empty()) {
            assert!(
                behind.iter().all(|one| *one > here),
                "补回来的落到了后一段后面：{}",
                story(id)
            );
        }
    }
    for (nth, id) in old.iter().enumerate() {
        let written = !target.contains(id) && !kept.contains(id);
        let Some(here) = at(*id).filter(|_| written && !named.contains(id)) else {
            continue;
        };
        let front = old[..nth].iter().rev().find_map(|one| at(*one));
        let from = front.map_or(0, |front| front + 1);
        assert!(from <= here, "后写的跑到了前面：{}", story(id));
        let between = new[from..here].iter();
        // 补回来的、跟着恢复以前的先后挪回来的，可以在中间。
        let known = |one: &&ParagraphId| old.contains(one) && target.contains(one);
        let still: Vec<_> = target.iter().filter(|one| kept.contains(one)).collect();
        let same = still
            .iter()
            .copied()
            .eq(kept.iter().filter(|one| target.contains(one)));
        assert!(
            !same || between.into_iter().all(|one| !known(&one)),
            "后写的离开了前一段：{}",
            story(id)
        );
    }
}

/// 返回以后逐段、逐条对。
fn check_return(
    book: &Book,
    last: &Restored,
    now: &Everything,
    conflicts: &[ReturnConflict],
    tokens: &Tokens,
    cut: &str,
    numbered: &mut Numbered,
) {
    let result = book.everything();
    let (target, old, new) = (&last.after.paragraphs, &now.paragraphs, &result.paragraphs);
    let mut joined = last.seams.clone();
    joined.extend(carried(target, old, &last.typed));
    joined.extend(followed(target, now));
    let effects = book.effects(last.id).into_iter();
    let touched: HashSet<MarkId> = effects.map(|one| one.0).collect();
    let mut applied = tokens.clone();
    // 恢复没有动过的，它那一段照现在的，没有字要换。
    applied.retain(|mark, _| touched.contains(mark));
    let (kept, changed, twice) = reworded(last, now, &applied, &joined);
    let kept = &kept;
    let mut named: HashSet<ParagraphId> = HashSet::new();
    let mut decisions: HashSet<MarkId> = HashSet::new();
    for one in conflicts {
        match one {
            ReturnConflict::Text { paragraph } => assert!(named.insert(*paragraph)),
            ReturnConflict::Decision { mark } => assert!(decisions.insert(*mark)),
        }
    }
    let agreed = [target, kept, old].iter().all(|side| notes_agree(side));
    if agreed {
        assert!(notes_agree(new), "注号和注文对不上");
    }
    let ids: HashSet<_> = [target, kept, old]
        .into_iter()
        .flatten()
        .map(|one| one.id)
        .collect();
    let mut all_reverted = HashSet::new();
    for id in ids {
        let group = together(id, [target, kept, old], &joined);
        let reverted = group.iter().any(|id| get(target, *id) != get(kept, *id));
        all_reverted.extend(reverted.then_some(id));
        let is_note = [target, kept, old]
            .iter()
            .find_map(|side| get(side, id))
            .is_some_and(|one| one.part != Part::Body);
        let wanted = if reverted {
            get(kept, id)
        } else {
            get(old, id)
        };
        // 注文另外还跟着注号走，上面整个核过了。
        if !is_note && !twice.contains(&id) {
            let whole = |one: Option<&Paragraph>| {
                let mut one = one.cloned();
                if let Some(one) = one.as_mut().filter(|_| changed.contains(&id)) {
                    one.attrs = format!("{:?}", notes_of(one).collect::<Vec<_>>());
                }
                one
            };
            let texts = [target, kept, old].map(|side| get(side, id).map(|one| &one.text));
            assert_eq!(
                whole(get(new, id)),
                whole(wanted),
                "{texts:?} {:?}",
                now.marks
            );
        }
        // 之后写的字，要么还在，要么说出来了。
        if get(old, id).is_some_and(|one| Some(one) != get(target, id))
            && get(new, id) != get(old, id)
        {
            let same = get(new, id) == get(kept, id) && get(old, id) == get(kept, id);
            assert!(
                same || named.contains(&id),
                "悄悄丢了一段：{:?}",
                get(old, id)
            );
        }
    }
    if let Some(origins) = &last.origins {
        check_places([target, kept, old, new], origins, &all_reverted, &named);
    }
    let was = numbered.now.clone();
    numbered.settle(new, &[&last.letters[0]]);
    check_between(last, [(old, &was), (new, &numbered.now)], &named);
    for part in [Part::Body, Part::Footnote] {
        // 恢复没有挪过段，就照现在的先后；之后没有挪过，就照恢复以前的。
        if order(target, kept, part) == order(kept, target, part) {
            let texts = [kept, target, old, new].map(|side| -> Vec<_> {
                let these = side.iter().filter(|one| one.part == part);
                these
                    .map(|one| format!("{}:{}", &one.id.to_string()[..4], one.text))
                    .collect()
            });
            // 恢复以后新写的，前后两段返回以后倒了过来，就圆不了：那时一定点了名。
            let kept_place = |ids: Vec<ParagraphId>| -> Vec<_> {
                let since = |id| get(target, id).is_none() && get(kept, id).is_none();
                let sure = |id: &ParagraphId| !(since(*id) && named.contains(id));
                ids.into_iter().filter(sure).collect()
            };
            let [was, is] = [order(old, new, part), order(new, old, part)].map(kept_place);
            assert_eq!(is, was, "{texts:#?}");
        }
        if order(target, old, part) == order(old, target, part) {
            assert_eq!(order(new, kept, part), order(kept, new, part));
        }
    }
    assert_eq!(result.marks.len(), now.marks.len(), "标记一条也不能少");
    // 没有再处置过的，回到恢复以前的处置就对了：字可能本来就是编辑自己删的。
    let mut since = in_place(tokens, cut);
    since.retain(|mark, tokens| {
        let was = line(&last.before, *mark).is_some_and(|line| state_of(line) == "accepted");
        last.decided.contains(mark) && !(was && !any(kept, tokens))
    });
    check_marks(book, now, &since, &result, &HashSet::new());
    for current in &now.marks {
        let mark: Value = serde_json::from_str(current).unwrap();
        let id: MarkId = mark[0].as_str().unwrap().parse().unwrap();
        let after = line(&result, id).unwrap();
        let (was, restored) = (line(&last.before, id), line(&last.after, id));
        if last.decided.contains(&id) {
            // 之后定的，只有接受过、字又退掉了的才转回待处置。
            let state = state_of(after);
            assert!(state == state_of(current) || state == "open" || !decisions.contains(&id));
            let states = [was, restored].map(|line| line.map(|line| state_of(line)));
            let states = states.each_ref().map(|one| one.as_deref());
            if states == [Some("accepted"), Some("open")] && state == "rejected" {
                assert!(decisions.contains(&id), "改判过却没有说：{current}");
            }
        } else if let (Some(was), Some(restored)) = (was, restored) {
            // 没有再处置过的，回到恢复以前的处置。
            assert_eq!(
                state_of(after),
                state_of(was),
                "{was}\n{restored}\n{current}\n{after}"
            );
        }
    }
}

/// 走完一个种子，交回走到要查的几种地方各多少次：恢复、返回、套着恢复、说不准的、剪贴，和恢复到
/// “已接受、字却早被改掉了”的。
fn mixed_up(seed: u64) -> ([usize; 5], u32) {
    let mut random = Random(seed);
    let (mut restored, mut returned, mut nested, mut clashed) = (0, 0, 0, 0);
    let (mut pasted, mut reworded) = (0, 0);
    for nth in 0..BOOKS {
        let book = Book::new(&random.manuscript());
        // 有的书每一步都在同一秒里，有的一步一秒。
        let pace = (nth % 2) as i64;
        let mut clock = 100;
        let mut tokens = Tokens::new();
        let mut cut = String::new();
        let mut numbered = Numbered::default();
        numbered.settle(&book.everything().paragraphs, &[]);
        let mut versions = vec![(book.save("开头"), numbered.now.clone())];
        let mut stack: Vec<Restored> = Vec::new();
        for step in 0..STEPS {
            clock += pace;
            book.clock.set(Some(clock));
            let now = book.everything();
            let mut decided = None;
            let mut undone = false;
            let mut seams = Vec::new();
            let mut done = Vec::new();
            let mut typed: Vec<Retyped> = Vec::new();
            let text_of = |id| get(&now.paragraphs, id).unwrap().text.clone();
            match random.below(24) {
                0..8 => {
                    let changes = random.change(&now.paragraphs);
                    if book.commit(changes.clone()).is_ok() {
                        typed.extend(changes.iter().filter_map(|change| match change {
                            EditChange::Text(one) => {
                                let range = ai7_text::TextRange::new(one.start, one.end);
                                let text = text_of(one.paragraph);
                                let removed = range.slice(&text).unwrap().to_owned();
                                Some((one.paragraph, removed, one.text.clone()))
                            }
                            _ => None,
                        }));
                        done = changes.clone();
                        seams = changes
                            .iter()
                            .filter_map(|change| match change {
                                EditChange::Split { paragraph, new, .. } => {
                                    Some((*paragraph, *new))
                                }
                                EditChange::Merge { front, rear, .. } => Some((*front, *rear)),
                                _ => None,
                            })
                            .collect();
                    }
                }
                8..11 => {
                    let one = &now.paragraphs[random.below(now.paragraphs.len())];
                    let (start, end) = random.range(&one.text);
                    let position = Position {
                        paragraph: one.id,
                        start,
                        end,
                    };
                    let token = random.one_in(3).then(String::new);
                    let replacement = token.is_none().then(|| format!("〔{step}〕"));
                    book.mark_as(random.uuid().parse().unwrap(), position, replacement);
                }
                11..14 => {
                    let open: Vec<_> = now
                        .marks
                        .iter()
                        .map(|line| serde_json::from_str::<Value>(line).unwrap())
                        .filter(|mark| mark[9] == "open" && mark[5] == 1)
                        .collect();
                    if !open.is_empty() {
                        let mark = &open[random.below(open.len())];
                        let id: MarkId = mark[0].as_str().unwrap().parse().unwrap();
                        let own = random.one_in(3).then(|| format!("〔{step}改〕"));
                        let was = mark[6].as_str().unwrap().to_owned();
                        let at: ParagraphId = mark[2].as_str().unwrap().parse().unwrap();
                        let done = match mark[7].as_str() {
                            Some(replacement) if !random.one_in(4) => {
                                let done = book.decide(id, State::Accepted, own.as_deref());
                                if done.is_ok() {
                                    let token = own.unwrap_or(replacement.to_owned());
                                    typed.push((at, was, token.clone()));
                                    tokens.entry(id).or_default().push(token);
                                }
                                done
                            }
                            Some(_) => book.decide(id, State::Rejected, None),
                            None => book.decide(id, State::Resolved, None),
                        };
                        decided = done.is_ok().then_some(id);
                    }
                }
                14 => versions.push((book.save("随手"), numbered.now.clone())),
                15 | 16 => {
                    let (version, letters) = versions[random.below(versions.len())].clone();
                    let preview = book.preview(version);
                    if preview.paragraphs == 0 {
                        continue;
                    }
                    let id = book.restore(version);
                    let after = book.everything();
                    assert_eq!(after.paragraphs, book.content(version));
                    assert_eq!(book.content(book.kept(id)), now.paragraphs);
                    assert_eq!(after.marks.len(), now.marks.len());
                    let tokens = in_place(&tokens, &cut);
                    let recorded = accepted_in(&book, version);
                    reworded += check_marks(&book, &now, &tokens, &after, &recorded);
                    for (mark, token) in &tokens {
                        // 加上标记的那一步撤销过的，没有了。
                        let Some(was) = line(&now, *mark) else {
                            continue;
                        };
                        let is = line(&after, *mark).unwrap();
                        // 字还在的，不能说它退回了。同一条的字有两份的，说不清是哪一份。
                        let count = |token: &String| {
                            let all = now.paragraphs.iter();
                            all.map(|one| one.text.matches(token).count())
                                .sum::<usize>()
                        };
                        let only = token.iter().map(count).sum::<usize>() == 1;
                        if only && state_of(was) == "accepted" && any(&after.paragraphs, token) {
                            assert_eq!(state_of(is), "accepted", "{was}\n{is}");
                        }
                    }
                    let count = |effect: &str| {
                        let all = book.effects(id).into_iter();
                        all.filter(|one| one.1 == effect).count() as u32
                    };
                    assert_eq!(preview.reopened, count("reopened"));
                    assert_eq!(preview.edited, count("edited"));
                    let was = numbered.now.clone();
                    numbered.settle(&after.paragraphs, &[&letters]);
                    restored += 1;
                    nested += usize::from(!stack.is_empty());
                    for one in &mut stack {
                        one.untouched = false;
                        one.settle_origins(&after.paragraphs, None);
                    }
                    let ids = after.paragraphs.iter().map(|one| one.id);
                    let origins = ids.map(|id| (id, vec![id])).collect();
                    stack.push(Restored {
                        id,
                        before: now,
                        after: after.clone(),
                        seams: Vec::new(),
                        typed: Vec::new(),
                        decided: HashSet::new(),
                        seen: vec![(after.paragraphs.clone(), origins)],
                        origins: None,
                        letters: [was, letters],
                        untouched: true,
                    });
                    let last = stack.last_mut().expect("刚加上");
                    last.settle_origins(&after.paragraphs, None);
                    settle_clock(&book, clock);
                    continue;
                }
                17 | 18 => {
                    let Some(last) = stack.pop() else { continue };
                    let ids: Vec<_> = stack.iter().rev().map(|one| one.id).collect();
                    assert_eq!(book.restores(), [vec![last.id], ids].concat());
                    let preview = book.return_preview(last.id).unwrap();
                    let back = book.go_back(last.id);
                    assert_eq!(book.content(book.kept(back)), now.paragraphs);
                    let conflicts = &preview.conflicts;
                    check_return(&book, &last, &now, conflicts, &tokens, &cut, &mut numbered);
                    if last.untouched {
                        assert_eq!(preview.conflicts, []);
                        assert_eq!(book.everything(), last.before, "没有动过，要一样不差");
                    }
                    for one in &mut stack {
                        one.settle_origins(&book.everything().paragraphs, None);
                    }
                    returned += 1;
                    clashed += preview.conflicts.len();
                    settle_clock(&book, clock);
                    continue;
                }
                19 | 20 => {
                    // 剪下来，有时先在别处打几个字，再贴到另一段。
                    let bodies = now.paragraphs.len();
                    let (one, other) = (random.below(bodies), random.below(bodies));
                    let (one, other) = (&now.paragraphs[one], &now.paragraphs[other]);
                    let (start, end) = random.range(&one.text);
                    if one.id == other.id || start == end {
                        continue;
                    }
                    let mut put = |paragraph, start, end, text: &str| {
                        let now = book.everything();
                        let range = ai7_text::TextRange::new(start, end);
                        let removed = range.slice(now.text(paragraph).unwrap()).unwrap();
                        typed.push((paragraph, removed.to_owned(), text.to_owned()));
                        book.commit(vec![EditChange::Text(TextChange {
                            paragraph,
                            start,
                            end,
                            text: text.into(),
                            before_anchors: false,
                        })])
                        .unwrap();
                        removed.to_owned()
                    };
                    let words = put(one.id, start, end, "");
                    cut.push_str(&words);
                    let mut at = random.spot(&other.text);
                    if random.one_in(3) {
                        let more = random.words(1, 3);
                        put(other.id, at, at, &more);
                        at += ai7_text::utf16_len(&more);
                    }
                    put(other.id, at, at, &words);
                    pasted += 1;
                }
                21 | 22 => {
                    // 紧接着恢复动过的段，新写一段。
                    let Some(last) = stack.last() else { continue };
                    let bodies = now.paragraphs.iter().filter(|one| one.part == Part::Body);
                    let changed =
                        |one: &&Paragraph| get(&last.before.paragraphs, one.id) != Some(*one);
                    let changed: Vec<_> = bodies.filter(changed).collect();
                    let Some(one) = changed.get(random.below(changed.len())) else {
                        continue;
                    };
                    done = vec![EditChange::Insert {
                        after: Some(one.id),
                        paragraphs: vec![NewParagraph {
                            id: random.id(),
                            text: random.words(1, 6),
                            level: 0,
                        }],
                    }];
                    book.commit(done.clone()).unwrap();
                }
                _ => {
                    undone = true;
                    if book.history().undo.is_some() {
                        book.undo_last().unwrap();
                    }
                }
            }
            settle_clock(&book, clock);
            let after = book.everything();
            let moved = after != now;
            if undone {
                numbered.undone(&after.paragraphs);
            } else {
                numbered.edit(&done);
                numbered.settle(&after.paragraphs, &[]);
            }
            for one in &mut stack {
                one.typed.extend(typed.iter().cloned());
                one.settle_origins(&after.paragraphs, (!undone).then_some(&done[..]));
                one.seams.extend(&seams);
                one.decided.extend(decided);
                one.untouched &= !moved;
            }
            // 自己改稿时把接受过的字改掉，是编辑的事，只核位置。
            let now_is = book.everything();
            check_marks(&book, &now, &Tokens::new(), &now_is, &HashSet::new());
        }
    }
    ([restored, returned, nested, clashed, pasted], reworded)
}

/// 版本的时间也照这里的钟走。
fn settle_clock(book: &Book, clock: i64) {
    book.fixture.sql(&format!(
        "UPDATE versions SET created_at = {clock} WHERE created_at > 1000000"
    ));
}

#[test]
fn restores_and_returns_follow_the_simple_rules() {
    std::thread::scope(|scope| {
        for seed in SEEDS {
            scope.spawn(move || {
                let (seen, _) = mixed_up(seed);
                let least = [8, 4, 2, 2, 4];
                assert!(
                    seen.iter().zip(least).all(|(seen, least)| *seen > least),
                    "种子 {seed} 没有走到要查的地方：{seen:?}"
                );
            });
        }
        for seed in REWORDED {
            scope.spawn(move || {
                let (_, reworded) = mixed_up(seed);
                assert!(reworded > 0, "种子 {seed} 没有走到要查的地方");
            });
        }
        scope.spawn(|| mixed_up(TWICE));
    });
}
