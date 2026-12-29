//! 推翻、撤回、改分、复核、定结论和重写乱着来几千回，几条规矩一次也不许破。种子固定，每次跑的一样。
//!
//! 对不对由这里自己判：只看写出去的说法、原话的位置和编辑点过什么，不看程序怎么认的。

use std::collections::{BTreeMap, BTreeSet};

use ai7_documents::calc::{Answer, Cited, Fine, ItemAnswer, Method, Note, Scored, change, score};
use ai7_protocol::{
    ops::documents::{Conclusion, Grade, RiskLevel, ScoreChange, ScoreEvidence},
    position::Position,
    work::standard::Quoted,
};

use super::{KEYS, crucial, e4, fresh, of, paragraph, risk};

const FIRST: &str = KEYS[0];
const FINES: [Fine; 3] = [Fine::Low, Fine::Mid, Fine::High];
/// 依据在哪两项之间挪。后一项换方案时改代号。
const PLACES: [usize; 2] = [0, 2];

/// 每条规矩试几回，一回里改几次、重写几次。
const ROUNDS: u32 = 1000;

/// 算得出来的骰子（splitmix64）。
struct Dice(u64);

impl Dice {
    fn below(&mut self, sides: u32) -> u32 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut one = self.0;
        one = (one ^ (one >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        one = (one ^ (one >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((one ^ (one >> 31)) % u64::from(sides)) as u32
    }

    fn one_in(&mut self, sides: u32) -> bool {
        self.below(sides) == 0
    }

    fn pick<'a, T>(&mut self, from: &'a [T]) -> &'a T {
        &from[self.below(from.len() as u32) as usize]
    }

    fn shuffle<T>(&mut self, list: &mut [T]) {
        for at in (1..list.len()).rev() {
            list.swap(at, self.below(at as u32 + 1) as usize);
        }
    }

    /// 随便挑几个，可能一个也没有。
    fn some(&mut self, from: &[u32], sides: u32) -> BTreeSet<u32> {
        from.iter()
            .copied()
            .filter(|_| self.one_in(sides))
            .collect()
    }
}

/// 三段各二十四个字，个个不同，每六个字一个句号。
const PARAGRAPHS: u32 = 3;
const LENGTH: u32 = 24;
/// 第一段的第一个字。
const FIRST_LETTER: u32 = 0x4E00;

fn quote(at: u32, start: u32, end: u32) -> Quoted {
    let letter = |one: u32| match one % 6 {
        5 => '。',
        _ => char::from_u32(FIRST_LETTER + at * LENGTH + one).unwrap(),
    };
    Quoted {
        at: Position {
            paragraph: paragraph(at),
            start,
            end,
        },
        quote: (start..end).map(letter).collect(),
    }
}

/// 稿子现在的样子：每段前面加过几个字，换过几次段号。依据先照没改过的稿子写，交上去时再换。
#[derive(Default)]
struct Book {
    pushed: [u32; PARAGRAPHS as usize],
    renamed: [u32; PARAGRAPHS as usize],
}

impl Book {
    /// 编辑有时改一段。
    fn edit(&mut self, dice: &mut Dice) {
        let at = dice.below(PARAGRAPHS) as usize;
        match dice.below(6) {
            0..2 => self.pushed[at] += 1 + dice.below(8),
            2 => self.renamed[at] += 1,
            _ => {}
        }
    }

    fn placed(&self, item: &ItemAnswer) -> ItemAnswer {
        let mut item = item.clone();
        for seen in item.evidence.iter_mut().flat_map(|one| &mut one.seen) {
            let at = (0..PARAGRAPHS).find(|&at| paragraph(at) == seen.at.paragraph);
            let at = at.unwrap();
            let (pushed, renamed) = (self.pushed[at as usize], self.renamed[at as usize]);
            seen.at = Position {
                paragraph: paragraph(at + PARAGRAPHS * renamed),
                start: seen.at.start + pushed,
                end: seen.at.end + pushed,
            };
        }
        item
    }
}

/// 随便一处原话，至少两个字，免得只剩一个句号。
fn anywhere(dice: &mut Dice) -> Quoted {
    let start = dice.below(LENGTH - 2);
    let end = start + 2 + dice.below((LENGTH - start - 1).min(10));
    quote(dice.below(PARAGRAPHS), start, end.min(LENGTH))
}

/// 同一处，前后伸一点或缩一点，至少还有两个字是原来的。
fn stretched(dice: &mut Dice, old: &Quoted) -> Quoted {
    let (start, end) = (old.at.start, old.at.end);
    let (from, to) = if dice.one_in(2) {
        (
            start.saturating_sub(dice.below(5)),
            (end + dice.below(5)).min(LENGTH),
        )
    } else {
        let from = start + dice.below(end - start - 1);
        (from, from + 2 + dice.below(end - from - 1))
    };
    let at = (0..PARAGRAPHS).find(|&at| paragraph(at) == old.at.paragraph);
    quote(at.unwrap(), from, to)
}

/// 没说过的一句，后面有时多个句号。
struct Sayings(u32);

impl Sayings {
    fn fresh(&mut self, dice: &mut Dice) -> String {
        self.0 += 1;
        let tail = if dice.one_in(5) { "。" } else { "" };
        format!("说法{}{tail}", self.0)
    }

    /// 说过的里面随便一句。
    fn old(&self, dice: &mut Dice) -> String {
        format!("说法{}", 1 + dice.below(self.0))
    }
}

/// 好的还是坏的，说的是什么。句号不算。
fn said(one: &ScoreEvidence) -> (bool, String) {
    (one.good, one.says.trim_end_matches('。').to_owned())
}

fn deduction(dice: &mut Dice, sayings: &mut Sayings) -> ScoreEvidence {
    ScoreEvidence {
        number: 0,
        good: dice.one_in(6),
        says: sayings.fresh(dice),
        seen: match dice.below(8) {
            0 => Vec::new(),
            1 => vec![anywhere(dice), anywhere(dice)],
            _ => vec![anywhere(dice)],
        },
        // 模型交上来的不算数，乱写也没关系。
        overruled: dice.one_in(3),
    }
}

/// 打乱先后，重新编号；要害题、沿用旧稿的、核不上的都跟着改号。
fn renumbered(dice: &mut Dice, mut item: ItemAnswer) -> ItemAnswer {
    dice.shuffle(&mut item.evidence);
    let mut numbers: Vec<u32> = (1..=item.evidence.len() as u32 + 2).collect();
    dice.shuffle(&mut numbers);
    let mut moved = BTreeMap::new();
    for (one, number) in item.evidence.iter_mut().zip(numbers) {
        moved.insert(one.number, number);
        one.number = number;
    }
    let follow = |old: &u32| moved.get(old).copied();
    item.stale = item.stale.iter().filter_map(follow).collect();
    item.unverified = item.unverified.iter().filter_map(follow).collect();
    for no in &mut item.crucial {
        no.evidence = no.evidence.iter().filter_map(follow).collect();
    }
    item
}

/// 除了依据，这一项的别的都随便给。核不核得上、复没复核过，跟着原话在哪一段走。
fn judged(dice: &mut Dice, evidence: Vec<ScoreEvidence>) -> ItemAnswer {
    let numbers: Vec<u32> = evidence.iter().map(|one| one.number).collect();
    let mut resting = |sides: u32| -> BTreeSet<u32> {
        let bad = paragraph(dice.below(PARAGRAPHS * sides));
        let on = |one: &&ScoreEvidence| one.seen.iter().any(|seen| seen.at.paragraph == bad);
        let evidence = evidence.iter().filter(on);
        evidence.map(|one| one.number).collect()
    };
    let (stale, unverified) = (resting(5), resting(5));
    let mut asked = Vec::new();
    for question in ["q1", "q2"] {
        if dice.one_in(3) {
            let on: Vec<u32> = dice.some(&numbers, 2).into_iter().collect();
            asked.push(crucial(question, &on));
        }
    }
    ItemAnswer {
        key: FIRST.to_owned(),
        grade: (!dice.one_in(20)).then(|| *dice.pick(&Grade::ALL)),
        fine: *dice.pick(&FINES),
        comment: "评语".to_owned(),
        stale,
        unverified,
        crucial: asked,
        evidence,
    }
}

/// 一份全新的，一条好的加几条扣分的。
fn first(dice: &mut Dice, sayings: &mut Sayings) -> ItemAnswer {
    let count = 2 + dice.below(4);
    let mut evidence: Vec<_> = (0..count).map(|_| deduction(dice, sayings)).collect();
    for (one, number) in evidence.iter_mut().zip(1..) {
        one.number = number;
    }
    judged(dice, evidence)
}

/// 照着上一份重写几条依据：照抄、换说法、换引文长短、挪地方、少列、添新的，随便来。
fn relisted(dice: &mut Dice, sayings: &mut Sayings, old: &[ScoreEvidence]) -> Vec<ScoreEvidence> {
    let mut evidence = Vec::new();
    for one in old {
        if dice.one_in(6) {
            continue;
        }
        let mut one = one.clone();
        one.overruled = dice.one_in(3);
        match dice.below(9) {
            0..3 => one.says = sayings.fresh(dice),
            3 => one.says = sayings.old(dice),
            _ => {}
        }
        match dice.below(12) {
            0..3 => {
                for seen in &mut one.seen {
                    *seen = stretched(dice, seen);
                }
            }
            3 => one.seen = vec![anywhere(dice)],
            4 => one.seen.clear(),
            5 => one.seen.truncate(1),
            _ => {}
        }
        evidence.push(one);
    }
    while dice.one_in(2) {
        let mut one = deduction(dice, sayings);
        if dice.one_in(3) {
            one.says = sayings.old(dice);
        }
        if !old.is_empty() && dice.one_in(2) {
            one.seen.clone_from(&dice.pick(old).seen);
        }
        evidence.push(one);
    }
    evidence
}

/// 这几条依据编上号，别的都随便给。
fn given(dice: &mut Dice, mut evidence: Vec<ScoreEvidence>) -> ItemAnswer {
    for (one, number) in evidence.iter_mut().zip(1..) {
        one.number = number;
    }
    let next = judged(dice, evidence);
    renumbered(dice, next)
}

fn rewritten(dice: &mut Dice, sayings: &mut Sayings, old: &ItemAnswer) -> ItemAnswer {
    let evidence = relisted(dice, sayings, &old.evidence);
    given(dice, evidence)
}

/// 两项各重写一遍，有的依据换到另一项下面，有的两项都列。
fn both_rewritten(
    dice: &mut Dice,
    sayings: &mut Sayings,
    old: &[ItemAnswer; 2],
) -> [ItemAnswer; 2] {
    let mut lists = [Vec::new(), Vec::new()];
    for (at, item) in old.iter().enumerate() {
        for one in relisted(dice, sayings, &item.evidence) {
            let to = if dice.one_in(5) { 1 - at } else { at };
            if dice.one_in(10) {
                lists[1 - to].push(one.clone());
            }
            lists[to].push(one);
        }
    }
    lists.map(|evidence| given(dice, evidence))
}

/// 一字不差列了两遍的只留一遍：编辑推翻其中一遍、下次又各换各的说法，分不清是哪一遍。
fn without_twins(mut item: ItemAnswer) -> ItemAnswer {
    let mut listed = Vec::new();
    item.evidence.retain(|one| {
        let one = (said(one), one.seen.clone());
        let new = !listed.contains(&one);
        if new {
            listed.push(one);
        }
        new
    });
    item
}

/// 同样的几条依据：换说法和编号，`stretch` 的再换引文长短。没引原话的不换说法，那就是另一条了。
fn reworded(dice: &mut Dice, sayings: &mut Sayings, old: &ItemAnswer, stretch: bool) -> ItemAnswer {
    let mut next = old.clone();
    for one in &mut next.evidence {
        if !one.seen.is_empty() && dice.one_in(2) {
            one.says = sayings.fresh(dice);
        }
        if stretch && dice.one_in(3) {
            for seen in &mut one.seen {
                *seen = stretched(dice, seen);
            }
        }
    }
    renumbered(dice, next)
}

fn whole(item: &ItemAnswer) -> Answer {
    let mut answer = e4();
    answer.items[0] = item.clone();
    answer
}

/// 本社方案：后一项换了代号。
fn house() -> Method {
    let mut method = Method::builtin();
    method.name = "本社方案".to_owned();
    method.items[PLACES[1]].key = "structure".to_owned();
    method
}

/// 两项都换成这两份，代号照这个方案的。
fn placed(method: &Method, items: &[ItemAnswer; 2]) -> Answer {
    let mut answer = e4();
    for (at, item) in PLACES.into_iter().zip(items) {
        answer.items[at] = item.clone();
    }
    for (item, spec) in answer.items.iter_mut().zip(&method.items) {
        item.key.clone_from(&spec.key);
    }
    answer
}

fn rewrite(method: &Method, answer: &Answer, previous: &Scored) -> Scored {
    let next = score(method, answer, Some(previous));
    assert_eq!(next, score(method, answer, Some(previous)));
    next
}

fn strike(item: &str, number: u32, overruled: bool) -> ScoreChange {
    ScoreChange::Evidence {
        item: item.to_owned(),
        number,
        overruled,
    }
}

fn numbers(scored: &Scored, wanted: impl Fn(&ScoreEvidence) -> bool) -> Vec<u32> {
    let evidence = of(scored, FIRST).evidence.iter();
    evidence
        .filter(|one| wanted(one))
        .map(|one| one.number)
        .collect()
}

/// 出了错时看的：这一项每条依据一行，后面是打分记录。
fn brief(scored: &Scored, at: usize) -> String {
    let (item, state) = (&scored.sheet.items[at], &scored.states[at]);
    let mut lines = vec![format!(
        "{} {:?} {:?}，用的是 {:?}，不能算数 {:?}",
        item.key, item.grade, item.computed, state.judged, state.unusable
    )];
    for one in &item.evidence {
        let seen = one.seen.iter().map(|seen| {
            let paragraph = seen.at.paragraph.to_string();
            let number: u32 = paragraph[24..].parse().unwrap();
            let letters = letters(seen);
            format!("段{number} {}-{} {letters:?}", seen.at.start, seen.at.end)
        });
        lines.push(format!(
            "  {}{}{} {} {:?}",
            one.number,
            if one.good { " 好" } else { " 坏" },
            if one.overruled { " 推翻" } else { "" },
            one.says,
            seen.collect::<Vec<_>>(),
        ));
    }
    let says = |all: &mut dyn Iterator<Item = &Cited>| {
        let all: Vec<_> = all.map(|one| one.says.clone()).collect();
        all.join("、")
    };
    lines.push(format!("  靠着 {}", says(&mut state.basis.iter())));
    lines.push(format!("  没算进去 {}", says(&mut state.set_aside.iter())));
    lines.push(format!("  没列着的 {}", says(&mut state.rejected.iter())));
    lines.push(format!("  原来的样子 {}", says(&mut state.former.iter())));
    for no in &state.crucial {
        lines.push(format!(
            "  {} {}",
            no.question,
            says(&mut no.evidence.iter())
        ));
    }
    lines.push(format!("  {:?}", scored.notes));
    lines.join("\n")
}

/// 引的是没改过的稿子里的哪几个字，句号不算。
fn letters(seen: &Quoted) -> Vec<u32> {
    let letters = seen.quote.chars().filter(|one| *one != '。');
    letters.map(|one| u32::from(one) - FIRST_LETTER).collect()
}

/// 有一处原话碰得上。稿里的字个个不同，字一样就是同一处。位置也对得齐的，有一个字就算；
/// 段前加过字、对不齐的，要短的那一处整个在里面，或者有四个字；换了段号的，要八个字。
fn touches(a: &ScoreEvidence, b: &ScoreEvidence) -> bool {
    // 引的第一个字现在的位置，比没改过的稿子靠后多少。
    let pushed = |one: &Quoted| {
        let lead = u32::from(one.quote.starts_with('。'));
        one.at.start + lead - letters(one)[0] % LENGTH
    };
    a.seen.iter().any(|x| {
        b.seen.iter().any(|y| {
            let (mine, its) = (letters(x), letters(y));
            let enough = if x.at.paragraph != y.at.paragraph {
                8
            } else if pushed(x) == pushed(y) {
                1
            } else {
                mine.len().min(its.len()).min(4)
            };
            mine.iter().filter(|one| its.contains(one)).count() >= enough
        })
    })
}

/// 哪一项里的哪一句，见 [`said`]。
type Place = (String, (bool, String));

fn place(item: &str, one: &ScoreEvidence) -> Place {
    (item.to_owned(), said(one))
}

/// 编辑点过的，和写出去过的。
#[derive(Default)]
struct Record {
    /// 标过推翻的说法。
    ever: BTreeSet<Place>,
    /// 其中没有撤回的，连着标着推翻的时候写成过的每一个样子。
    struck: BTreeMap<Place, Vec<ScoreEvidence>>,
    edited: BTreeMap<String, u32>,
    /// 复核过的风险：哪一类，说明是什么。
    reviewed: BTreeSet<(String, String)>,
}

impl Record {
    fn mark(&mut self, scored: &Scored) {
        for item in &scored.sheet.items {
            for one in item.evidence.iter().filter(|one| one.overruled) {
                let place = place(&item.key, one);
                self.ever.insert(place.clone());
                self.struck.entry(place).or_default().push(one.clone());
            }
        }
    }

    /// 不管走到哪一步都得对的。
    fn check(&self, scored: &Scored) {
        for item in &scored.sheet.items {
            assert_eq!(item.edited, self.edited.get(&item.key).copied());
        }
        let marked = |key: &str| scored.sheet.risks.iter().any(|one| one.key == key);
        let open = scored.sheet.risks.iter().any(|one| {
            one.level == RiskLevel::High
                && !self.reviewed.contains(&(one.key.clone(), one.note.clone()))
        });
        if open || !marked("facts-and-sources") || !marked("law-rights-ethics-policy") {
            assert_ne!(scored.sheet.conclusion, Some(Conclusion::Recommend));
        }
    }

    /// 重写了一次：推翻过的不许悄悄又算数，换到另一项下面也一样；也不许悄悄替编辑推翻一条新的。
    /// 交回只碰得上另一项里推翻过的有几条。
    fn check_rewrite(&self, before: &Scored, after: &Scored) -> u32 {
        let mut crossed = 0;
        for at in PLACES {
            let item = &after.sheet.items[at];
            let mut olds = before.sheet.items.iter();
            let olds = olds.find(|old| old.key == item.key);
            let olds = olds.map_or(&[][..], |old| &old.evidence);
            for one in &item.evidence {
                // 上一版这一项里就这么说、引的也是这一处、没有推翻的，编辑见过了。
                let seen_before = olds.iter().any(|old| {
                    !old.overruled
                        && said(old) == said(one)
                        && (touches(old, one) || old.seen.is_empty() && one.seen.is_empty())
                });
                let near = |wanted: &dyn Fn(&str) -> bool| {
                    let mut struck = self.struck.iter().filter(|(place, _)| wanted(&place.0));
                    struck.any(|(place, olds)| {
                        place.1.0 == one.good
                            && (place.1 == said(one) || olds.iter().any(|old| touches(old, one)))
                    })
                };
                let doubtful = if one.overruled {
                    !self.ever.contains(&place(&item.key, one))
                } else {
                    !one.good && !seen_before && near(&|_| true)
                };
                let noted = after.notes.iter().any(|note| matches!(
                    note, Note::Unsure { item: key, number, .. } if *key == item.key && *number == one.number
                ));
                assert!(
                    !doubtful || noted,
                    "{} 第 {} 条\n{}\n{}\n{}\n{}\n推翻过的 {:?}",
                    item.key,
                    one.number,
                    brief(before, PLACES[0]),
                    brief(before, PLACES[1]),
                    brief(after, PLACES[0]),
                    brief(after, PLACES[1]),
                    self.struck.keys()
                );
                crossed += u32::from(doubtful && !near(&|key| key == item.key));
            }
        }
        crossed
    }
}

#[test]
fn nothing_the_editor_decided_is_ever_undone_in_silence() {
    let mut dice = Dice(435);
    let mut crossed = 0;
    for _ in 0..ROUNDS {
        let (mut method, mut other) = (Method::builtin(), house());
        let mut sayings = Sayings(0);
        let mut record = Record::default();
        let mut book = Book::default();
        let mut items = [(); 2].map(|()| first(&mut dice, &mut sayings));
        let mut scored = fresh(&placed(&method, &items));
        record.mark(&scored);
        assert!(record.struck.is_empty());
        for _ in 0..6 {
            // 编辑先改几处。
            let mut changes = Vec::new();
            for item in PLACES.map(|at| &scored.sheet.items[at]) {
                for one in &item.evidence {
                    if dice.one_in(4) {
                        changes.push(strike(&item.key, one.number, !one.overruled));
                        if one.overruled {
                            record.struck.remove(&place(&item.key, one));
                        }
                    }
                }
            }
            if dice.one_in(4) {
                let key = dice.pick(&scored.sheet.items).key.as_str();
                let set = (!dice.one_in(3)).then(|| dice.below(201));
                match set {
                    Some(set) => record.edited.insert(key.to_owned(), set),
                    None => record.edited.remove(key),
                };
                changes.push(ScoreChange::Score {
                    item: key.to_owned(),
                    score: set,
                });
            }
            for one in &scored.sheet.risks {
                if dice.one_in(3) {
                    let what = (one.key.clone(), one.note.clone());
                    let reviewed = !record.reviewed.remove(&what);
                    if reviewed {
                        record.reviewed.insert(what);
                    }
                    changes.push(ScoreChange::Risk {
                        risk: one.key.clone(),
                        reviewed,
                    });
                }
            }
            scored = change(&method, &scored, &changes).unwrap();
            record.mark(&scored);
            record.check(&scored);
            if dice.one_in(3) {
                let recommend = ScoreChange::Conclude {
                    conclusion: Conclusion::Recommend,
                };
                if let Ok(done) = change(&method, &scored, &[recommend]) {
                    record.check(&done);
                    scored = done;
                }
            }

            // 稿子有时改了，评估方案有时换了，模型再重写一份。
            book.edit(&mut dice);
            if dice.one_in(4) {
                std::mem::swap(&mut method, &mut other);
                // 放不回去的分列着等编辑看，不再算在这一项上。
                let specs = &method.items;
                let stays = |key: &str| specs.iter().any(|spec| spec.key == key);
                record.edited.retain(|key, _| stays(key));
            }
            items = both_rewritten(&mut dice, &mut sayings, &items);
            let sent = [book.placed(&items[0]), book.placed(&items[1])];
            let mut answer = placed(&method, &sent);
            answer.risks.clear();
            for key in ["facts-and-sources", "law-rights-ethics-policy", "law"] {
                if !dice.one_in(6) {
                    let mut one = risk(key, *dice.pick(&RiskLevel::ALL));
                    one.note = format!("说明{}", dice.below(2));
                    answer.risks.push(one);
                }
            }
            answer.conclusion = dice.one_in(2).then_some(Conclusion::Recommend);
            let next = rewrite(&method, &answer, &scored);
            record.check(&next);
            crossed += record.check_rewrite(&scored, &next);
            // 高低变了的要重新复核。
            for one in &next.sheet.risks {
                if !one.reviewed {
                    record.reviewed.remove(&(one.key.clone(), one.note.clone()));
                }
            }
            scored = next;
            record.mark(&scored);
        }
    }
    assert!(crossed > ROUNDS, "{crossed}");
}

#[test]
fn new_words_and_numbers_for_the_same_evidence_move_no_points() {
    let method = Method::builtin();
    let mut dice = Dice(4350);
    let mut held = 0;
    for _ in 0..ROUNDS {
        let mut sayings = Sayings(0);
        let mut item = first(&mut dice, &mut sayings);
        let mut scored = fresh(&whole(&item));
        for _ in 0..4 {
            let listed = numbers(&scored, |_| true);
            let changes: Vec<_> = dice
                .some(&listed, 3)
                .into_iter()
                .map(|number| strike(FIRST, number, !dice.one_in(4)))
                .collect();
            scored = change(&method, &scored, &changes).unwrap();
            if let Some(kept) = scored.states[0].judged
                && of(&scored, FIRST).computed.is_some()
            {
                item = reworded(&mut dice, &mut sayings, &item, false);
                // 这次给什么档都一样；同一档里换细位的另有说法，不在这里试。
                item.grade = Some(*dice.pick(&Grade::ALL));
                item.fine = *dice.pick(&FINES);
                if item.grade == Some(kept.0) {
                    item.fine = kept.1;
                }
                let next = rewrite(&method, &whole(&item), &scored);
                let points = |one: &Scored| (of(one, FIRST).grade, of(one, FIRST).computed);
                assert_eq!(
                    points(&next),
                    points(&scored),
                    "{}\n{}",
                    brief(&scored, 0),
                    brief(&next, 0)
                );
                scored = next;
                held += 1;
            }
            item = without_twins(rewritten(&mut dice, &mut sayings, &item));
            scored = rewrite(&method, &whole(&item), &scored);
        }
    }
    assert!(held > ROUNDS, "{held}");
}

#[test]
fn taking_every_overrule_back_and_rewriting_the_same_returns_the_points() {
    let method = Method::builtin();
    let mut dice = Dice(43500);
    for _ in 0..ROUNDS {
        let mut sayings = Sayings(0);
        let item = first(&mut dice, &mut sayings);
        let start = fresh(&whole(&item));
        let mut last = item.clone();
        let mut scored = start.clone();
        for _ in 0..3 {
            let listed = numbers(&scored, |_| true);
            let changes: Vec<_> = dice
                .some(&listed, 2)
                .into_iter()
                .map(|number| strike(FIRST, number, true))
                .collect();
            scored = change(&method, &scored, &changes).unwrap();
            if dice.one_in(2) {
                last = reworded(&mut dice, &mut sayings, &last, true);
                scored = rewrite(&method, &whole(&last), &scored);
            }
        }
        let back: Vec<_> = numbers(&scored, |one| one.overruled)
            .into_iter()
            .map(|number| strike(FIRST, number, false))
            .collect();
        scored = change(&method, &scored, &back).unwrap();
        scored = rewrite(&method, &whole(&item), &scored);
        let points = |one: &Scored| (of(one, FIRST).grade, of(one, FIRST).computed);
        assert_eq!(
            points(&scored),
            points(&start),
            "{}\n{}",
            brief(&start, 0),
            brief(&scored, 0)
        );
    }
}
