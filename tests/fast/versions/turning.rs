//! 同一条建议来回处置：接受、拒绝、撤销，转成批注再转回来，改上去的字剪到别的段、在后面拆段，中间夹着恢复和返回。
//! 每一步以后都核：
//!
//! - 一条建议的字，稿面上最多一份；接受着的才有，记下的就是稿面上那几个字；
//! - 看不见的字还是看不见，普通字没有被标成看不见；
//! - 作者的字一个不少，也不多：改上去的字顶掉的原文也算在内。
//!
//! 改上去的字各不相同，编辑也不改它们，所以每一处都说得清对错。

use std::collections::{BTreeMap, HashMap};

use ai7_protocol::ops::import::HiddenWhy;

use super::{random::Random, *};

const STEPS: usize = 40;
const SEEN: [&str; 6] = ["春", "风", "𠮷", "，", "a", "夜"];
const HIDDEN: [&str; 4] = ["藏", "匿", "隐", "遮"];

/// 提交里只跑这几个，各走到一种容易弄错的地方。更大范围的另外跑，别往这里加。
///
/// - 27：恢复以前的字后来接受到了另一段，恢复以前那一段却没有回来；
/// - 90：看不见的字给接受时盖住了一半；
/// - 170：剪走的字退掉了，顶掉的原文也要回来；批注怎么处置都不动稿面；
/// - 2362：批注说的字是恢复带来的，返回时退掉了；
/// - 3243：批注说的字剪走了，返回时回到了原处。
const SEEDS: [u64; 5] = [27, 90, 170, 2362, 3243];
/// 拿早先读到的样子去导出的。
const SENT: [u64; 2] = [0, 1];

/// 作者的字各有多少个。
type Letters = BTreeMap<char, i64>;

struct Walk {
    random: Random,
    book: Book,
    /// 每条建议接受时用过的字。
    used: HashMap<MarkId, Vec<String>>,
    /// 接受时顶掉的原文。
    quotes: HashMap<MarkId, String>,
    versions: Vec<VersionId>,
    /// 还没有返回的恢复，恢复以前作者的字，和之后有没有打过字、撤销过。
    restores: Vec<(RestoreId, Letters, bool)>,
    /// 恢复、返回、返回以前改判过的、转成批注又转回来的各多少次。
    seen: [u32; 4],
    decided: bool,
    converted: Vec<MarkId>,
}

impl Walk {
    fn new(seed: u64) -> Self {
        let mut random = Random(seed);
        let mut all = body(&["第一章"]);
        for _ in 0..4 {
            all.push(paragraph(&mut random));
        }
        for one in &mut all {
            one.id = random.id();
        }
        let book = Book::new(&all);
        let versions = vec![book.save("开头")];
        Self {
            random,
            book,
            used: HashMap::new(),
            quotes: HashMap::new(),
            versions,
            restores: Vec::new(),
            seen: [0; 4],
            decided: false,
            converted: Vec::new(),
        }
    }

    fn typed(&mut self) {
        for one in &mut self.restores {
            one.2 = true;
        }
    }

    fn commit(&mut self, changes: Vec<EditChange>) {
        self.book.commit(changes).unwrap();
    }

    fn walk(mut self) -> [u32; 4] {
        for step in 0..STEPS {
            self.step(step);
            self.check();
        }
        self.seen
    }

    /// 每走一步都存一版。走完以后拿哪一步读到的去导出，留下的都要和那一步一样，不管后来又做过什么。字没有变过的几步，
    /// 算最后那一步。
    fn sent(mut self) {
        let mut read: HashMap<u64, VersionId> = HashMap::new();
        for step in 0..STEPS {
            self.step(step);
            read.insert(self.book.at(Area::Text).0, self.book.save("读到的"));
        }
        for (seen, version) in read {
            let sent = self
                .book
                .exported(&self.book.content(version), DataVersion(seen));
            assert_eq!(self.book.content(sent), self.book.content(version));
            assert_eq!(self.book.records(sent), self.book.records(version));
        }
    }

    fn step(&mut self, step: usize) {
        let now = self.book.everything();
        let some = self.random.below(now.paragraphs.len());
        let one = now.paragraphs[some].clone();
        let marks = now.marks.iter().map(|line| {
            let mark: Value = serde_json::from_str(line).unwrap();
            self.book.get(mark[0].as_str().unwrap().parse().unwrap())
        });
        let mut marks: Vec<_> = marks.collect();
        let any = |random: &mut Random, some: &[ai7_marks::Mark]| {
            (!some.is_empty()).then(|| some[random.below(some.len())].clone())
        };
        match self.random.below(25) {
            0..4 => {
                let (start, end) = self.random.range(&one.text);
                let range = ai7_text::TextRange::new(start, end);
                if range.slice(&one.text).unwrap().contains('〔') {
                    return;
                }
                let position = Position {
                    paragraph: one.id,
                    start,
                    end,
                };
                let id = self.random.uuid().parse().unwrap();
                self.book.mark_as(id, position, Some(format!("〔{step}〕")));
                self.used.insert(id, Vec::new());
            }
            4..9 => {
                marks.retain(|one| one.state == State::Open && one.placed);
                marks.retain(|one| one.replacement.is_some());
                let Some(mark) = any(&mut self.random, &marks) else {
                    return;
                };
                let own = self.random.one_in(3).then(|| format!("〔{step}改〕"));
                if self.random.one_in(3) {
                    self.book.decide(mark.id, State::Rejected, None).unwrap();
                } else {
                    let done = self.book.decide(mark.id, State::Accepted, own.as_deref());
                    done.unwrap();
                    let words = own.or(mark.replacement).unwrap();
                    let used = self.used.get_mut(&mark.id).unwrap();
                    if !used.contains(&words) {
                        used.push(words);
                    }
                    self.quotes.insert(mark.id, mark.quote);
                }
                self.decided = true;
            }
            9 | 10 => {
                // 建议转成批注，或者转回来：有时换一种改法。
                let accepted = |one: &ai7_marks::Mark| {
                    one.replacement.is_some() && one.state == State::Accepted
                };
                marks.retain(|one| !accepted(one));
                let Some(mark) = any(&mut self.random, &marks) else {
                    return;
                };
                let words = match (&mark.replacement, self.used[&mark.id].last()) {
                    (Some(_), _) => None,
                    (None, Some(last)) if self.random.one_in(2) => Some(last.clone()),
                    _ => Some(format!("〔{step}转〕")),
                };
                if words.is_none() {
                    self.converted.push(mark.id);
                } else if self.converted.contains(&mark.id) {
                    self.seen[3] += 1;
                }
                self.book.turn(mark.id, words.as_deref());
            }
            11 | 12 => {
                let (start, end) = self.random.range(&one.text);
                let range = ai7_text::TextRange::new(start, end);
                let removes = self.random.one_in(2);
                if removes && range.slice(&one.text).unwrap().contains('〔') {
                    return;
                }
                let covered = |anchor: &Anchor| match anchor.what {
                    Anchored::Hidden { end, .. } => anchor.at < start && start < end,
                    _ => false,
                };
                let text = match one.anchors().unwrap().iter().any(covered) {
                    _ if removes => "",
                    true => HIDDEN[self.random.below(HIDDEN.len())],
                    false => SEEN[self.random.below(SEEN.len())],
                };
                self.commit(vec![EditChange::Text(TextChange {
                    paragraph: one.id,
                    start,
                    end: if removes { end } else { start },
                    text: text.into(),
                    before_anchors: false,
                })]);
                self.typed();
            }
            13 | 14 => {
                // 改上去的字整个剪到另一段。
                let from = now.paragraphs.iter().find_map(|one| {
                    let start = one.text.find('〔')?;
                    let end = start + one.text[start..].find('〕')? + '〕'.len_utf8();
                    let words = one.text[start..end].to_owned();
                    let start = ai7_text::utf16_len(&one.text[..start]);
                    Some((one.id, start, words))
                });
                let Some((from, start, words)) = from.filter(|from| from.0 != one.id) else {
                    return;
                };
                let end = start + ai7_text::utf16_len(&words);
                let at = self.random.spot(&one.text);
                let behind = at + ai7_text::utf16_len(&words);
                let put = |paragraph, start, end, text: String| {
                    EditChange::Text(TextChange {
                        paragraph,
                        start,
                        end,
                        text,
                        before_anchors: false,
                    })
                };
                // 一步做完，撤销时也一起撤。
                let mut changes = vec![
                    put(from, start, end, String::new()),
                    put(one.id, at, at, words),
                ];
                if self.random.one_in(2) {
                    changes.push(split(one.id, behind, self.random.id()));
                }
                self.commit(changes);
            }
            15 => {
                let (at, new) = (self.random.spot(&one.text), self.random.id());
                self.commit(vec![split(one.id, at, new)]);
            }
            16 if some > 1 => {
                let front = now.paragraphs[some - 1].id;
                let kept = [Half::Front, Half::Rear][self.random.below(2)];
                let rear = one.id;
                self.commit(vec![EditChange::Merge { front, rear, kept }]);
            }
            17 => self.versions.push(self.book.save("随手")),
            18 | 19 => {
                let version = self.versions[self.random.below(self.versions.len())];
                if self.book.preview(version).paragraphs == 0 {
                    return;
                }
                let letters = self.letters();
                let restore = self.book.restore(version);
                self.typed();
                self.restores.push((restore, letters, false));
                self.seen[0] += 1;
                self.decided = false;
            }
            20..23 => {
                let Some((restore, letters, typed)) = self.restores.pop() else {
                    return;
                };
                self.book.go_back(restore);
                self.seen[1] += 1;
                self.seen[2] += u32::from(self.decided);
                if !typed {
                    assert_eq!(self.letters(), letters, "返回以后作者的字对不上");
                }
            }
            23 => {
                // 转成了批注的，怎么处置都不动稿面。
                marks.retain(|one| one.replacement.is_none());
                if let Some(mark) = any(&mut self.random, &marks) {
                    let states = [State::Open, State::Resolved, State::Rejected];
                    let state = states[self.random.below(3)];
                    self.book.decide(mark.id, state, None).unwrap();
                }
            }
            _ => {
                if self.book.history().undo.is_some() {
                    self.book.undo_last().unwrap();
                    self.typed();
                }
            }
        }
    }

    /// 稿面上作者的字，加上改上去的字顶掉的原文。
    fn letters(&self) -> Letters {
        let mut letters = Letters::new();
        let now = self.book.everything();
        let mut add = |text: &str, inside: &mut bool| {
            for one in text.chars() {
                *inside |= one == '〔';
                if !*inside {
                    *letters.entry(one).or_default() += 1;
                }
                *inside &= one != '〕';
            }
        };
        for one in &now.paragraphs {
            add(&one.text, &mut false);
        }
        for (mark, used) in &self.used {
            let there = |words: &String| now.paragraphs.iter().any(|one| one.text.contains(words));
            if used.iter().any(there) {
                add(&self.quotes[mark], &mut false);
            }
        }
        letters
    }

    fn check(&self) {
        let now = self.book.everything();
        for (id, used) in &self.used {
            let count = |words: &&String| -> usize {
                let all = now.paragraphs.iter();
                all.map(|one| one.text.matches(words.as_str()).count())
                    .sum()
            };
            let there: Vec<_> = used.iter().filter(|words| count(words) > 0).collect();
            let copies: usize = used.iter().map(|words| count(&words)).sum();
            let mut lines = now.marks.iter();
            let line = lines.find(|one| one.starts_with(&format!("[\"{id}\"")));
            // 加上它的那一步撤销过的，没有了。
            let Some(line) = line else { continue };
            assert!(copies <= 1, "稿面上有 {copies} 份：{line}");
            let mark: Value = serde_json::from_str(line).unwrap();
            let source: Value = serde_json::from_str(mark[10].as_str().unwrap()).unwrap();
            let words = there.first().map(|one| one.as_str());
            assert_eq!(
                source["words"].as_str(),
                words,
                "记的不是稿面上的字：{line}"
            );
            if !mark[7].is_null() {
                let accepted = mark[9] == "accepted";
                assert_eq!(accepted, words.is_some(), "处置和稿面不合：{line}");
            }
        }
        for one in &now.paragraphs {
            let covered: Vec<_> = one
                .anchors()
                .unwrap()
                .into_iter()
                .filter_map(|anchor| match anchor.what {
                    Anchored::Hidden { end, .. } => Some(anchor.at..end),
                    _ => None,
                })
                .collect();
            let (mut at, mut inside) = (0, false);
            for letter in one.text.chars() {
                inside |= letter == '〔';
                let hidden = covered.iter().any(|range| range.contains(&at));
                let mut buffer = [0; 4];
                let should = HIDDEN.contains(&&*letter.encode_utf8(&mut buffer));
                assert!(
                    inside || hidden == should,
                    "“{letter}”在 {at} 看{}见：{} {}",
                    if hidden { "不" } else { "得" },
                    one.text,
                    one.attrs
                );
                inside &= letter != '〕';
                at += letter.len_utf16() as u32;
            }
        }
    }
}

pub(super) fn split(paragraph: ParagraphId, at: u32, new: ParagraphId) -> EditChange {
    EditChange::Split {
        paragraph,
        at,
        new,
        kept: Half::Front,
        before_anchors: false,
    }
}

/// 看得见的和看不见的字一截隔一截，各有几个。
fn paragraph(random: &mut Random) -> Paragraph {
    let (mut text, mut anchors) = (String::new(), Vec::new());
    for _ in 0..random.below(3) + 1 {
        for _ in 0..random.below(4) + 1 {
            text.push_str(SEEN[random.below(SEEN.len())]);
        }
        let at = ai7_text::utf16_len(&text);
        for _ in 0..random.below(4) {
            text.push_str(HIDDEN[random.below(HIDDEN.len())]);
        }
        let end = ai7_text::utf16_len(&text);
        let why = HiddenWhy::SameColour;
        if end > at {
            anchors.push(Anchor {
                at,
                what: Anchored::Hidden { end, why },
            });
        }
    }
    let mut one = Paragraph::body(text);
    one.set_anchors(&anchors).unwrap();
    one
}

#[test]
fn words_accepted_are_on_the_page_once_whatever_comes_after() {
    let seen = std::thread::scope(|scope| {
        let all = SEEDS.map(|seed| scope.spawn(move || Walk::new(seed).walk()));
        all.map(|one| one.join().unwrap())
    });
    for (nth, what) in ["恢复", "返回", "改判过再返回", "转成批注又转回来"]
        .into_iter()
        .enumerate()
    {
        let times: u32 = seen.iter().map(|one| one[nth]).sum();
        assert!(times > 1, "{what}只走到 {times} 次");
    }
}

#[test]
fn what_is_exported_is_kept_as_it_was_read() {
    std::thread::scope(|scope| {
        for seed in SENT {
            scope.spawn(move || Walk::new(seed).sent());
        }
    });
}
