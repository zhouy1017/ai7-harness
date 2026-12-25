//! 随机的编辑、标记、处置、存版、恢复、返回，混在一起，还会套着恢复。种子固定。
//!
//! 对照的是这里另写的一份简单规则：段一段一段地对，几段要一起定的反复并到不再变为止，慢，但一眼看得懂。

use std::collections::{HashMap, HashSet};

use ai7_protocol::ops::versions::ReturnConflict;

use super::*;

/// 从几百个里挑的：恢复、返回、套着恢复、两头都动过，每个都走到好多次。
const SEEDS: [u64; 4] = [9, 16, 21, 22];
const BOOKS: usize = 3;
const STEPS: usize = 60;

/// SplitMix64。同一个种子在哪台机器上都是同一串数。
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        mixed ^ (mixed >> 31)
    }

    fn below(&mut self, end: usize) -> usize {
        (self.next() % end.max(1) as u64) as usize
    }

    fn one_in(&mut self, many: usize) -> bool {
        self.below(many) == 0
    }

    fn uuid(&mut self) -> String {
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

    fn id(&mut self) -> ParagraphId {
        self.uuid().parse().unwrap()
    }

    /// 自拟的几个字：重复的多，才容易认错地方。
    fn words(&mut self, least: usize, most: usize) -> String {
        const WORDS: [&str; 10] = ["春", "春", "风", "的", "𠮷", "，", "a", "夜", "绿", "灯"];
        (0..least + self.below(most - least + 1))
            .map(|_| WORDS[self.below(WORDS.len())])
            .collect()
    }

    /// 段里的一处，不落在接受过的那几个独一份的字中间：编辑自己把它改掉一半的，没有对错可说。
    fn spot(&mut self, text: &str) -> u32 {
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

    fn range(&mut self, text: &str) -> (u32, u32) {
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
    fn manuscript(&mut self) -> Vec<Paragraph> {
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

    fn change(&mut self, all: &[Paragraph]) -> Vec<EditChange> {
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

/// 要一起定的几段：拆过并过的、开着同一章的、有同一个注号的。并到不再变为止。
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

/// 一次恢复：之前的样子、恢复到的样子、之后的样子，和之后拆过并过的段。
struct Restored {
    id: RestoreId,
    before: Everything,
    after: Everything,
    seams: Vec<(ParagraphId, ParagraphId)>,
    /// 之后又处置过的。
    decided: HashSet<MarkId>,
    untouched: bool,
}

/// 接受过的一条，改上去的是全书独一份的字。退回以后换一种改法再接受的，有好几样。
type Tokens = HashMap<MarkId, Vec<String>>;

fn any(all: &[Paragraph], tokens: &[String]) -> bool {
    tokens.iter().any(|token| has(all, token))
}

/// 放好的标记，原文都对得上；接受着的，改上去的字原来在，现在也在。
fn check_marks(book: &Book, before: &Everything, tokens: &Tokens, now: &Everything) {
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
        if one.state == State::Accepted && any(&before.paragraphs, tokens) {
            let was = before.paragraphs.iter();
            let was = was.filter(|one| tokens.iter().any(|token| one.text.contains(token)));
            let was: Vec<_> = was.map(|one| (one, get(&now.paragraphs, one.id))).collect();
            assert!(
                any(&now.paragraphs, tokens),
                "接受着，字却不在：{line}\n{was:?}"
            );
        }
    }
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

/// 返回以后逐段、逐条对。
fn check_return(
    book: &Book,
    last: &Restored,
    now: &Everything,
    conflicts: &[ReturnConflict],
    tokens: &Tokens,
) {
    let result = book.everything();
    let (target, kept) = (&last.after.paragraphs, &last.before.paragraphs);
    let (old, new) = (&now.paragraphs, &result.paragraphs);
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
    for id in ids {
        let group = together(id, [target, kept, old], &last.seams);
        let reverted = group.iter().any(|id| get(target, *id) != get(kept, *id));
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
        if !is_note {
            assert_eq!(get(new, id), wanted);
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
    for part in [Part::Body, Part::Footnote] {
        // 恢复没有挪过段，就照现在的先后；之后没有挪过，就照恢复以前的。
        if order(target, kept, part) == order(kept, target, part) {
            assert_eq!(order(new, old, part), order(old, new, part));
        }
        if order(target, old, part) == order(old, target, part) {
            assert_eq!(order(new, kept, part), order(kept, new, part));
        }
    }
    assert_eq!(result.marks.len(), now.marks.len(), "标记一条也不能少");
    // 没有再处置过的，回到恢复以前的处置就对了：字可能本来就是编辑自己删的。
    let mut since = tokens.clone();
    since.retain(|mark, tokens| {
        let was = line(&last.before, *mark).is_some_and(|line| state_of(line) == "accepted");
        last.decided.contains(mark) && !(was && !any(kept, tokens))
    });
    check_marks(book, now, &since, &result);
    for current in &now.marks {
        let mark: Value = serde_json::from_str(current).unwrap();
        let id: MarkId = mark[0].as_str().unwrap().parse().unwrap();
        let after = line(&result, id).unwrap();
        let (was, restored) = (line(&last.before, id), line(&last.after, id));
        if last.decided.contains(&id) {
            // 之后定的，只有接受过、字又退掉了的才转回待处置。
            let state = state_of(after);
            assert!(state == state_of(current) || state == "open" || !decisions.contains(&id));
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

fn mixed_up(seed: u64) {
    let mut random = Random(seed);
    let (mut restored, mut returned, mut nested, mut clashed) = (0, 0, 0, 0);
    for nth in 0..BOOKS {
        let book = Book::new(&random.manuscript());
        // 有的书每一步都在同一秒里，有的一步一秒。
        let pace = (nth % 2) as i64;
        let mut clock = 100;
        let mut tokens = Tokens::new();
        let mut versions = vec![book.save("开头")];
        let mut stack: Vec<Restored> = Vec::new();
        for step in 0..STEPS {
            clock += pace;
            book.clock.set(Some(clock));
            let now = book.everything();
            let mut decided = None;
            let mut seams = Vec::new();
            match random.below(20) {
                0..8 => {
                    let changes = random.change(&now.paragraphs);
                    if book.commit(changes.clone()).is_ok() {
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
                        let done = match mark[7].as_str() {
                            Some(replacement) if !random.one_in(4) => {
                                let done = book.decide(id, State::Accepted, own.as_deref());
                                if done.is_ok() {
                                    let token = own.unwrap_or(replacement.to_owned());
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
                14 => versions.push(book.save("随手")),
                15 | 16 => {
                    let version = versions[random.below(versions.len())];
                    let preview = book.preview(version);
                    if preview.paragraphs == 0 {
                        continue;
                    }
                    let id = book.restore(version);
                    let after = book.everything();
                    assert_eq!(after.paragraphs, book.content(version));
                    assert_eq!(book.content(book.kept(id)), now.paragraphs);
                    assert_eq!(after.marks.len(), now.marks.len());
                    check_marks(&book, &now, &tokens, &after);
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
                    restored += 1;
                    nested += u32::from(!stack.is_empty());
                    for one in &mut stack {
                        one.untouched = false;
                    }
                    stack.push(Restored {
                        id,
                        before: now,
                        after,
                        seams: Vec::new(),
                        decided: HashSet::new(),
                        untouched: true,
                    });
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
                    check_return(&book, &last, &now, &preview.conflicts, &tokens);
                    if last.untouched {
                        assert_eq!(preview.conflicts, []);
                        assert_eq!(book.everything(), last.before, "没有动过，要一样不差");
                    }
                    returned += 1;
                    clashed += preview.conflicts.len();
                    settle_clock(&book, clock);
                    continue;
                }
                _ => {
                    if book.history().undo.is_some() {
                        book.undo_last().unwrap();
                    }
                }
            }
            settle_clock(&book, clock);
            let moved = book.everything() != now;
            for one in &mut stack {
                one.seams.extend(&seams);
                one.decided.extend(decided);
                one.untouched &= !moved;
            }
            // 自己改稿时把接受过的字改掉，是编辑的事，只核位置。
            check_marks(&book, &now, &Tokens::new(), &book.everything());
        }
    }
    assert!(
        restored > 8 && returned > 4 && nested > 2 && clashed > 2,
        "种子没有走到要查的地方：{restored} {returned} {nested} {clashed}"
    );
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
            scope.spawn(move || mixed_up(seed));
        }
    });
}
