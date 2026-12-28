//! 随机地收下带修订的稿、打字、剪贴、处置、改写、撤销、重做、存版、恢复、返回，再恢复到存过的每一版。
//! 另有一组是两台电脑各走各的，合并了再接着走。
//!
//! 对照的是存版那一刻从库里另抄的一份：恢复以后，那时就有的标记逐条和它一样。种子固定。

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

use super::{random::Random, *};

/// 一轮是一本书，走这么多步，再恢复到存过的每一版。动过记录、恢复这一块的，把轮数改到几千另跑一遍。
const ROUNDS: u64 = 240;
const STEPS: usize = 24;
/// 两台电脑的，另走这么多轮。打包、合并要写好多文件，一轮抵得上单机的十几轮。
const MERGED: u64 = 32;
/// 合并以后要对着稿面去猜改上去的是哪几个字的时候，这几个里恢复错过。
const APART: [u64; 5] = [150, 157, 201, 235, 279];
/// 时间多半花在等写稳，不在算。
const THREADS: usize = 16;

/// 一条标记当时的样子。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Look {
    position: Position,
    placed: bool,
    state: State,
    quote: String,
    conflict: Option<MarkId>,
    /// 接受着的建议，改上去的是哪几个字。说不准的是空的，不核。
    words: Option<String>,
}

type Looks = HashMap<MarkId, Look>;

/// 不看改上去的是哪几个字。
fn plain(marks: &Looks) -> Looks {
    let mut marks = marks.clone();
    marks.values_mut().for_each(|one| one.words = None);
    marks
}

/// 存版那时抄下来的。
#[derive(Clone)]
struct Copied {
    version: VersionId,
    paragraphs: Vec<Paragraph>,
    marks: Looks,
    /// 装作早先的程序存的，没有记过标记。
    forgotten: bool,
}

/// 一次恢复：以前是什么样子，标记以前、以后各是什么样子。
#[derive(Clone)]
struct Restored {
    id: RestoreId,
    before: Everything,
    marks: Looks,
    after: Looks,
}

/// 一本书，和随手记着的事。
struct Round {
    random: Random,
    book: Book,
    copies: Vec<Copied>,
    restores: Vec<Restored>,
    /// 每条建议最近一次接受，改上去的是哪几个字。
    written: HashMap<MarkId, String>,
    /// 每条建议接受时用过的每一样字。
    used: HashMap<MarkId, HashSet<String>>,
    /// 走到过的每个样子，和那时改上去的字。撤销、重做回到的在这里找。
    been: Vec<(Everything, HashMap<MarkId, String>)>,
    /// 走到过的每一步，报错时好照着重来。
    story: Vec<String>,
    /// 恢复过几次，照记录放回去几条，其中处置跟着变了的几条。
    seen: [u32; 3],
}

impl Round {
    fn new(seed: u64) -> Self {
        let mut random = Random(seed);
        let mut all = random.manuscript();
        all.truncate(5);
        let mut foot = note(&random.words(2, 6));
        foot.id = random.id();
        for one in &mut all {
            one.set_anchors(&[]).unwrap();
        }
        noted(&mut all[1], 0, foot.id);
        all.push(foot);
        Self {
            random,
            book: Book::new(&all),
            copies: Vec::new(),
            restores: Vec::new(),
            written: HashMap::new(),
            used: HashMap::new(),
            been: Vec::new(),
            story: vec![format!("种子 {seed}")],
            seen: [0; 3],
        }
    }

    /// 从库里抄一份现在的标记。
    fn looks(&self) -> Looks {
        let reader = self.book.fixture.book.read().unwrap();
        let mut query = reader
            .prepare(
                "SELECT id, paragraph, range_start, range_end, placed, state, quote, conflict
                 FROM marks",
            )
            .unwrap();
        let rows = query.query_map([], |row| {
            let id: MarkId = row.get::<_, String>(0)?.parse().unwrap();
            let conflict: Option<String> = row.get(7)?;
            let state = serde_json::from_value(row.get::<_, String>(5)?.into()).unwrap();
            let look = Look {
                position: Position {
                    paragraph: row.get::<_, String>(1)?.parse().unwrap(),
                    start: row.get(2)?,
                    end: row.get(3)?,
                },
                placed: row.get(4)?,
                state,
                quote: row.get(6)?,
                conflict: conflict.map(|one| one.parse().unwrap()),
                words: match state {
                    State::Accepted => self.written.get(&id).cloned(),
                    _ => None,
                },
            };
            Ok((id, look))
        });
        rows.unwrap().collect::<Result<_, _>>().unwrap()
    }

    /// 撤销、重做以后，改上去的字是回到的那个样子的。没有过这个样子的，说不准。
    fn been_here(&mut self) {
        let now = self.book.everything();
        let same = self.been.iter().rev().find(|one| one.0 == now);
        self.written = same.map(|one| one.1.clone()).unwrap_or_default();
    }

    /// 抄下这一版：记着的和稿件上的一条不差。
    fn copy(&mut self, version: VersionId, paragraphs: Vec<Paragraph>, marks: Looks) {
        if let Some(same) = self.copies.iter().find(|one| one.version == version) {
            // 不另存、说就是以前那一版的，标记也得一样，不然返回时照它就错了。
            assert_eq!(same.paragraphs, paragraphs);
            assert_eq!(plain(&same.marks), plain(&marks), "{}", self.told());
            return;
        }
        assert_eq!(self.book.content(version), paragraphs);
        let mut recorded = 0;
        for one in self.book.records(version).into_iter().flatten().flatten() {
            let one: MarkThen = serde_json::from_value(one).unwrap();
            self.same(&one, &marks[&one.mark], "记下的不对");
            recorded += 1;
        }
        assert_eq!(recorded, marks.len(), "漏记了：{}", self.told());
        let forgotten = self.random.one_in(5);
        if forgotten {
            self.book.forget(version);
        }
        self.copies.push(Copied {
            version,
            paragraphs,
            marks,
            forgotten,
        });
    }

    fn same(&self, one: &MarkThen, look: &Look, why: &str) {
        let state = serde_json::to_value(one.state).unwrap();
        let found = Look {
            position: one.position,
            placed: one.placed,
            state: serde_json::from_value(state).unwrap(),
            quote: one.quote.clone(),
            conflict: one.conflict,
            words: look.words.as_ref().and(one.applied.clone()),
        };
        assert_eq!(&found, look, "{why}，{}：{}", one.mark, self.told());
    }

    fn told(&self) -> String {
        self.story.join("\n")
    }

    fn tell(&mut self, what: &str) {
        let now = self.book.everything();
        self.story
            .push(format!("{what} → {}", now.texts().join("｜")));
        self.been.push((now, self.written.clone()));
    }

    fn save(&mut self) {
        let (text, marks) = (self.book.everything().paragraphs, self.looks());
        let version = self.book.save("随手");
        self.tell(&format!("存版 {}", self.copies.len()));
        self.copy(version, text, marks);
    }

    /// 收下现在的稿件，里面有作者加的、删的、换的几处字。
    fn receive(&mut self) {
        let texts = self.book.everything().paragraphs;
        let many = 2 + self.random.below(4);
        let revisions: Vec<_> = (0..many)
            .map(|_| {
                let one = &texts[self.random.below(texts.len())];
                let (start, end) = self.random.range(&one.text);
                let (end, words) = match self.random.below(4) {
                    0 if start < end => (end, String::new()),
                    1 if start < end => (end, self.random.words(1, 2)),
                    _ => (start, self.random.words(1, 3)),
                };
                let position = Position {
                    paragraph: one.id,
                    start,
                    end,
                };
                (self.random.uuid().parse().unwrap(), position, words)
            })
            .collect();
        let version = self.book.received(&revisions);
        self.tell(&format!("收稿 {}：{revisions:?}", self.copies.len()));
        let marks = self.looks();
        self.copy(version, texts, marks);
    }

    /// 改一处字，多半紧挨着一条标记。
    fn retype(&mut self) {
        let texts = self.book.everything().paragraphs;
        let mut marks: Vec<_> = self.looks().into_values().map(|one| one.position).collect();
        marks.sort_by_key(|at| (at.paragraph, at.start, at.end));
        let near = marks.get(self.random.below(marks.len())).copied();
        let near = near.filter(|_| !self.random.one_in(4));
        let near = near.and_then(|at| Some((texts.iter().find(|one| one.id == at.paragraph)?, at)));
        let (one, start, end) = match near {
            Some((one, at)) => {
                // 一个字一个字地数，前后各让几个字。
                let ends: Vec<u32> = std::iter::once(0)
                    .chain(one.text.chars().scan(0, |end, one| {
                        *end += one.len_utf16() as u32;
                        Some(*end)
                    }))
                    .collect();
                let nth = ends.iter().filter(|end| **end < at.end).count();
                let from = nth.saturating_sub(self.random.below(4)).min(ends.len() - 1);
                let to = (from + self.random.below(4)).min(ends.len() - 1);
                (one, ends[from], ends[to])
            }
            None => {
                let one = &texts[self.random.below(texts.len())];
                let (start, end) = self.random.range(&one.text);
                (one, start, end)
            }
        };
        let words = self.random.words(0, 2);
        self.put(one.id, start, end, &words);
    }

    fn put(&mut self, paragraph: ParagraphId, start: u32, end: u32, text: &str) {
        let change = EditChange::Text(TextChange {
            paragraph,
            start,
            end,
            text: text.into(),
            before_anchors: self.random.one_in(2),
        });
        if self.book.commit(vec![change]).is_ok() {
            self.tell(&format!("改字 {start}..{end}“{text}”"));
        }
    }

    /// 剪下几个字，贴到别处。
    fn cut(&mut self) {
        let texts = self.book.everything().paragraphs;
        let one = &texts[self.random.below(texts.len())];
        let (start, end) = self.random.range(&one.text);
        let range = ai7_text::TextRange::new(start, end);
        let words = range.slice(&one.text).unwrap().to_owned();
        if words.is_empty() {
            return;
        }
        self.put(one.id, start, end, "");
        let texts = self.book.everything().paragraphs;
        let other = &texts[self.random.below(texts.len())];
        let at = self.random.spot(&other.text);
        self.put(other.id, at, at, &words);
    }

    fn decide(&mut self) {
        let mut open: Vec<_> = self.looks().into_iter().collect();
        open.retain(|(_, one)| one.state == State::Open && one.placed);
        open.sort_by_key(|(mark, one)| {
            (
                one.position.paragraph,
                one.position.start,
                one.position.end,
                *mark,
            )
        });
        if open.is_empty() {
            return;
        }
        let mark = open[self.random.below(open.len())].0;
        let replacement = self.book.get(mark).replacement;
        let (state, own) = match (&replacement, self.random.below(5)) {
            (None, _) => (State::Resolved, None),
            (Some(_), 0) => (State::Rejected, None),
            // 接受时另改的：一样是独一份的字，一样是在原来的改法前后又添了字。
            (Some(words), 1) => {
                let own = match self.random.below(3) {
                    0 => format!("{}{words}", self.random.words(1, 2)),
                    1 => format!("{words}{}", self.random.words(1, 2)),
                    _ => format!("〔{}〕", self.story.len()),
                };
                (State::Accepted, Some(own))
            }
            (Some(_), _) => (State::Accepted, None),
        };
        self.book.decide(mark, state, own.as_deref()).unwrap();
        if state == State::Accepted {
            let words = own.or(replacement).unwrap_or_default();
            self.used.entry(mark).or_default().insert(words.clone());
            self.written.insert(mark, words);
        }
        let nth = &mark.to_string()[..4];
        self.tell(&format!("处置 {nth} {state:?}"));
    }

    /// 改写一条还没有接受的建议的改法。接受过又退回来的也常常这样。
    fn rewrite(&mut self) {
        let marks = self.looks().into_iter();
        let mut open: Vec<_> = marks
            .filter(|(_, one)| one.state != State::Accepted)
            .map(|(mark, one)| (one.position.paragraph, one.position.start, mark))
            .filter(|(.., mark)| self.book.get(*mark).replacement.is_some())
            .collect();
        open.sort();
        if open.is_empty() {
            return;
        }
        let mark = open[self.random.below(open.len())].2;
        let words = self.random.words(1, 3);
        self.book.rewrite(mark, &words);
        self.tell(&format!("改写 {}“{words}”", &mark.to_string()[..4]));
    }

    /// 后来新审出的一条。
    fn found(&mut self) {
        let texts = self.book.everything().paragraphs;
        let one = &texts[self.random.below(texts.len())];
        let (start, end) = self.random.range(&one.text);
        let end = if self.random.one_in(2) { start } else { end };
        let position = Position {
            paragraph: one.id,
            start,
            end,
        };
        let replacement = (start == end || self.random.one_in(2)).then(|| self.random.words(1, 2));
        let id = self.random.uuid().parse().unwrap();
        self.book.mark_as(id, position, replacement.clone());
        self.tell(&format!("新标记 {start}..{end} {replacement:?}"));
    }

    fn restore(&mut self, nth: usize) {
        let version = self.copies[nth].version;
        let (before, now) = (self.book.everything(), self.looks());
        if before.paragraphs == self.copies[nth].paragraphs {
            return;
        }
        let foreseen = self.book.foreseen(version);
        let id = self.book.restore(version);
        // 照记录回来的，改上去的字也是那时的。那一版里没有、仍接受着的，还是原来那几个字。没有记过的一版，用过
        // 不止一样字的，说不准。
        let copied = &self.copies[nth];
        let written = now.iter().filter_map(|(mark, now)| {
            let then = copied.marks.get(mark);
            let then = then.filter(|then| then.state == State::Accepted);
            let many = || self.used.get(mark).is_some_and(|used| used.len() > 1);
            match then {
                Some(then) if !copied.forgotten => Some((*mark, then.words.clone()?)),
                _ if copied.forgotten && many() => None,
                _ => Some((*mark, now.words.clone()?)),
            }
        });
        self.written = written.collect();
        self.tell(&format!("恢复到 {nth}"));
        let after = self.looks();
        assert_eq!(foreseen.len(), after.len());
        for one in &foreseen {
            self.same(one, &after[&one.mark], "说的和真恢复的不一样");
        }
        self.copy(self.book.kept(id), before.paragraphs.clone(), now.clone());
        let copied = &self.copies[nth];
        assert_eq!(self.book.everything().paragraphs, copied.paragraphs);
        self.seen[0] += 1;
        for (mark, then) in copied.marks.iter().filter(|_| !copied.forgotten) {
            // 撤销掉的“加上标记”，没有了的不会回来。
            let (Some(now), Some(after)) = (now.get(mark), after.get(mark)) else {
                continue;
            };
            let wanted = Look {
                state: match (then.state, now.state) {
                    (State::Accepted, State::Open | State::Rejected) => State::Accepted,
                    (State::Open | State::Rejected, State::Accepted) => State::Open,
                    // 照批注自己动手改掉了原文的，原文回来就再等着处置。
                    (State::Open, State::Resolved) if then.placed && !now.placed => State::Open,
                    (_, now) => now,
                },
                ..then.clone()
            };
            let wanted = Look {
                words: wanted.words.filter(|_| wanted.state == State::Accepted),
                ..wanted
            };
            let told = || format!("恢复到 {nth}，{mark}：{}", self.told());
            assert_eq!(after, &wanted, "{}", told());
            self.seen[1] += 1;
            self.seen[2] += u32::from(after.state != now.state);
        }
        self.check_new(nth, &before.paragraphs, &now, &after);
        self.restores.push(Restored {
            id,
            before,
            marks: now,
            after,
        });
    }

    /// 不管那一版记没记过：那时没有接受、改上去的字原来在稿面上、恢复以后全书都没有了的，不能还算接受着，
    /// 不管字后来剪到了哪一段；只加字的建议两条不挤在一处，除非原来就在一处；放好了的原文都对得上。
    ///
    /// 没有记过的一版，有两种本来就说不准，不算：字早就不在它自己那一段的，分不出是剪走的还是删掉的；那一版比
    /// 现在多出来的字，正好是它以前另一次接受时用过的，分不出是那时接受着，还是编辑自己打的。
    fn check_new(&self, nth: usize, before: &[Paragraph], now: &Looks, after: &Looks) {
        let mut taken = HashMap::new();
        let copied = &self.copies[nth];
        let recorded = |mark: &MarkId| !copied.forgotten && copied.marks.contains_key(mark);
        let still = |mark: &MarkId, words: &str| {
            let own = before
                .iter()
                .find(|one| one.id == now[mark].position.paragraph);
            own.is_some_and(|one| one.text.contains(words))
        };
        let many = |all: &[Paragraph], words: &str| -> usize {
            all.iter().map(|one| one.text.matches(words).count()).sum()
        };
        let typed = |mark: &MarkId, words: &str| {
            let more = |one: &str| many(&copied.paragraphs, one) > many(before, one);
            let mut used = self.used.get(mark).into_iter().flatten();
            used.any(|one| one != words && more(one))
        };
        for (mark, one) in after {
            let was = &now[mark];
            if let Some(words) = &was.words
                && copied
                    .marks
                    .get(mark)
                    .is_none_or(|then| then.state != State::Accepted)
                && (!copied.forgotten || still(mark, words) && !typed(mark, words))
                && before.iter().any(|one| one.text.contains(words))
                && !copied.paragraphs.iter().any(|one| one.text.contains(words))
            {
                let told = || format!("恢复到 {nth}，{mark}：{}", self.told());
                assert_ne!(one.state, State::Accepted, "字退掉了还算接受着：{}", told());
            }
            let mark_now = self.book.get(*mark);
            assert_eq!(mark_now.placed, one.placed, "原文对不上：{}", self.told());
            let waits = one.placed && one.state == State::Open && one.quote.is_empty();
            if !waits || mark_now.replacement.is_none() {
                continue;
            }
            let Position {
                paragraph, start, ..
            } = one.position;
            if let Some(other) = taken.insert((paragraph, start), *mark) {
                let together = now[mark].position == now[&other].position;
                let both = recorded(mark) && recorded(&other);
                let told = || format!("恢复到 {nth}，{mark} 和 {other}：{}", self.told());
                assert!(together || both, "两条挤在一处：{}", told());
            }
        }
    }

    fn go_back(&mut self) {
        let Some(last) = self.restores.pop() else {
            return;
        };
        // 恢复以后又恢复过的、动过的，只看走不走得通，别处另有用例。
        let untouched = self.story.last().is_some_and(|one| one.starts_with("恢复"));
        if self.book.return_preview(last.id).is_err() {
            return;
        }
        let (text, marks) = (self.book.everything().paragraphs, self.looks());
        let back = self.book.go_back(last.id);
        // 恢复退回待处置、后来又接受了的，照后来的；别的回到恢复以前。
        let kept = self.book.kept(last.id);
        let kept = self.copies.iter().find(|one| one.version == kept);
        let forgotten = kept.is_some_and(|one| one.forgotten);
        let accepted = |marks: &Looks, mark| marks.get(mark).map(|one| one.state);
        let written = marks.iter().filter_map(|(mark, now)| {
            let was = last.marks.get(mark);
            let was = was.filter(|was| was.state == State::Accepted);
            let again = accepted(&last.after, mark) != Some(State::Accepted);
            let words = match was {
                // 返回到的那一版没有记过，用的是哪几个字也就说不准。
                Some(_) if forgotten => return None,
                Some(was) if now.state != State::Accepted || !again => &was.words,
                _ => &now.words,
            };
            Some((*mark, words.clone()?))
        });
        self.written = written.collect();
        self.tell("返回");
        if untouched {
            assert_eq!(self.book.everything(), last.before, "{}", self.told());
            assert_eq!(plain(&self.looks()), plain(&last.marks), "{}", self.told());
        }
        self.copy(self.book.kept(back), text, marks);
    }

    fn step(&mut self) {
        match self.random.below(24) {
            0..6 => self.retype(),
            6 | 7 => {
                let texts = self.book.everything().paragraphs;
                let changes = self.random.change(&texts);
                if self.book.commit(changes.clone()).is_ok() {
                    self.tell(&format!("改 {changes:?}"));
                }
            }
            8 | 9 => self.cut(),
            10..14 => self.decide(),
            14 | 15 if self.book.history().undo.is_some() => {
                self.book.undo_last().unwrap();
                self.been_here();
                self.tell("撤销");
            }
            16 if self.book.history().redo.is_some() => {
                self.book.redo_last().unwrap();
                self.been_here();
                self.tell("重做");
            }
            17 if self.random.one_in(2) => self.found(),
            17 => self.rewrite(),
            18 | 19 => self.save(),
            20 | 21 => {
                let nth = self.random.below(self.copies.len());
                self.restore(nth);
            }
            22 => self.go_back(),
            23 if self.random.one_in(3) => self.receive(),
            _ => self.book.wait(1),
        }
    }

    fn steps(&mut self, many: usize) {
        for _ in 0..many {
            self.step();
        }
    }

    fn walk(mut self) -> [u32; 3] {
        self.receive();
        self.steps(STEPS);
        self.every_version()
    }

    /// 恢复到存过的每一版。
    fn every_version(mut self) -> [u32; 3] {
        for nth in 0..self.copies.len() {
            self.restore(nth);
        }
        self.seen
    }

    /// 两台电脑：从同一份起步各走各的，合并到其中一台，再接着走。隔一轮再倒过来合并一次。
    fn walk_apart(mut self) -> [u32; 3] {
        self.receive();
        self.steps(STEPS / 3);
        for _ in 0..1 + self.random.below(2) {
            let mut there = self.fork();
            self.story.push("—— 这台 ——".into());
            self.steps(STEPS / 3);
            there.steps(STEPS / 3);
            self = if self.random.one_in(3) {
                there.merge(self)
            } else {
                self.merge(there)
            };
            self.steps(STEPS / 3);
        }
        self.every_version()
    }

    fn fork(&mut self) -> Self {
        let mut there = Self {
            random: Random(self.random.below(usize::MAX) as u64),
            book: self.book.copy(),
            copies: self.copies.clone(),
            restores: self.restores.clone(),
            written: self.written.clone(),
            used: self.used.clone(),
            been: self.been.clone(),
            story: self.story.clone(),
            seen: [0; 3],
        };
        there.story.push("—— 那台 ——".into());
        there
    }

    /// 每条标记的内容，不看认没认得位置：合并以后会重新核一遍。
    fn contents(&self) -> HashMap<MarkId, Vec<Value>> {
        let all = self.book.everything().marks.into_iter().map(|one| {
            let mut one: Vec<Value> = serde_json::from_str(&one).unwrap();
            one.remove(5);
            (one[0].as_str().unwrap().parse().unwrap(), one)
        });
        all.collect()
    }

    fn merge(mut self, there: Self) -> Self {
        let side = if self.random.one_in(2) {
            MergeSide::Ours
        } else {
            MergeSide::Theirs
        };
        let sides = [&self, &there].map(|one| {
            let text = one.book.everything().paragraphs;
            (one.contents(), one.written.clone(), text, one.looks())
        });
        self.book = self.book.merged(&there.book, side);
        // 一条标记用的是哪一台的，改上去的就是那一台的字。两台内容一样、字却不一样的，说不准。
        let now = self.contents();
        self.written = now
            .iter()
            .filter_map(|(mark, now)| {
                let from = sides.iter().filter(|side| side.0.get(mark) == Some(now));
                let mut from = from.map(|side| side.1.get(mark));
                let words = from.next()??;
                from.all(|other| other == Some(words))
                    .then(|| (*mark, words.clone()))
            })
            .collect();
        for (mark, used) in there.used {
            self.used.entry(mark).or_default().extend(used);
        }
        let known: Vec<_> = self.copies.iter().map(|one| one.version).collect();
        let theirs = there.copies.into_iter();
        self.copies
            .extend(theirs.filter(|one| !known.contains(&one.version)));
        // 合并时留下的整本正文，没有记过标记。
        for version in self.book.versions(None) {
            if self.copies.iter().any(|one| one.version == version.id) {
                continue;
            }
            let paragraphs = self.book.content(version.id);
            let from = sides.iter().find(|side| side.2 == paragraphs);
            self.copies.push(Copied {
                version: version.id,
                paragraphs,
                marks: from.unwrap().3.clone(),
                forgotten: true,
            });
        }
        let split = there.story.iter().rposition(|one| one.starts_with("——"));
        self.story.extend_from_slice(&there.story[split.unwrap()..]);
        self.tell(&format!("合并，两边都改过的用 {side:?}"));
        self
    }
}

/// 走这么多轮，数一数走到了多少。
fn all_rounds(
    seeds: impl Iterator<Item = u64> + Send,
    walk: impl Fn(Round) -> [u32; 3] + Sync,
) -> [u32; 3] {
    let seeds = Mutex::new(seeds);
    let seen = Mutex::new([0; 3]);
    std::thread::scope(|scope| {
        for _ in 0..THREADS {
            scope.spawn(|| {
                loop {
                    let next = seeds.lock().unwrap().next();
                    let Some(seed) = next else {
                        return;
                    };
                    let one = walk(Round::new(seed));
                    let mut all = seen.lock().unwrap();
                    *all = std::array::from_fn(|nth| all[nth] + one[nth]);
                }
            });
        }
    });
    seen.into_inner().unwrap()
}

#[test]
fn every_recorded_mark_comes_back_as_it_was() {
    let [restored, compared, turned] = all_rounds(0..ROUNDS, Round::walk);
    assert!(
        restored > 1000 && compared > 3000 && turned > 500,
        "没有走到要查的地方：{restored} {compared} {turned}"
    );
}

#[test]
fn marks_come_back_as_they_were_after_two_machines_merge() {
    let [restored, compared, turned] = all_rounds((0..MERGED).chain(APART), Round::walk_apart);
    assert!(
        restored > 200 && compared > 500 && turned > 100,
        "没有走到要查的地方：{restored} {compared} {turned}"
    );
}

/// 两次合并后从恢复返回。段首加的“，”改判为“春a，”，下一次恢复前留的版也要记对。
#[test]
fn merge_829() {
    Round::new(829).walk_apart();
}
