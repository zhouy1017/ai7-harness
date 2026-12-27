//! 拿一份稿子自己造返稿：改字、拆并段、挪章、删段、重复段、换编号、去掉编号、改署名、复制批注。
//! 真实对应关系是知道的，一万份里认错的必须是 0，认不出的比例打印出来。

use std::collections::HashSet;

use ai7_docx::model::{Comment, Inline};
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{Answer, CommentFate, HeldId, Place, RevisionFate};
use ai7_text::utf16_len;

use super::support::*;

struct Dice(u64);

impl Dice {
    fn roll(&mut self, below: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % below as u64) as usize
    }
    fn chance(&mut self, percent: usize) -> bool {
        self.roll(100) < percent
    }
    /// 原文、换上的字和作者打的字都从同一套常用字里取，会碰上叠字。
    fn words(&mut self, count: usize) -> String {
        (0..count)
            .map(|_| match self.roll(20) {
                0 => '了',
                1 => '，',
                _ => common(self.roll(COMMON)),
            })
            .collect()
    }
}

const COMMON: usize = 150;

fn common(nth: usize) -> char {
    char::from_u32(0x4e00 + nth as u32).unwrap()
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Action {
    Leave,
    Accept,
    Reject,
    Modify,
    Tracked,
    /// 只点了一半：删的那一半还挂着（插的被拒绝），或者插的那一半还挂着（删的被接受）。
    KeptDeletion,
    KeptInsertion,
}

struct Marked {
    id: MarkId,
    paragraph: usize,
    from: usize,
    quote: String,
    replacement: Option<String>,
    action: Action,
    sent: Comment,
}

/// 返稿里的一小截。
#[derive(Clone)]
enum Bit {
    Plain(String),
    /// 第几条标记带建议的那一处。
    Spot(usize),
    Start(usize),
    End(usize),
}

fn text_of(bit: &Bit, marks: &[Marked]) -> String {
    match bit {
        Bit::Plain(text) => text.clone(),
        Bit::Spot(mark) => {
            let one = &marks[*mark];
            match one.action {
                Action::Leave | Action::Reject | Action::KeptDeletion => one.quote.clone(),
                Action::Accept | Action::KeptInsertion => one.replacement.clone().unwrap(),
                Action::Modify | Action::Tracked => {
                    format!("改{}", one.quote.chars().rev().collect::<String>())
                        .chars()
                        .map(|c| common((c as usize * 7 + 3) % COMMON))
                        .collect()
                }
            }
        }
        Bit::Start(_) | Bit::End(_) => String::new(),
    }
}

#[derive(Default)]
struct Tally {
    comments: usize,
    comments_missed: usize,
    answers: usize,
    answers_missed: usize,
    held: usize,
    held_missed: usize,
    revisions: usize,
    revisions_missed: usize,
    stray: usize,
    wrong: Vec<String>,
}

fn one_case(seed: u64, tally: &mut Tally) {
    let dice = &mut Dice(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    let count = 3 + dice.roll(7);
    let mut old: Vec<String> = Vec::new();
    for _ in 0..count {
        if !old.is_empty() && dice.chance(6) {
            let again = old[dice.roll(old.len())].clone();
            old.push(again);
        } else {
            let length = 8 + dice.roll(20);
            old.push(format!("{}。", dice.words(length)));
        }
    }

    // 标记：每段从头到尾不重叠地圈几处。
    let mut marks: Vec<Marked> = Vec::new();
    let mut code = 0;
    for (paragraph, words) in old.iter().enumerate() {
        let letters: Vec<char> = words.chars().collect();
        let mut from = dice.roll(4);
        while from + 4 < letters.len() && marks.len() < 8 && dice.chance(45) {
            let length = 2 + dice.roll(2);
            let quote: String = letters[from..from + length].iter().collect();
            let replacement = dice.chance(60).then(|| {
                let next = letters[from + length];
                match dice.roll(6) {
                    // 只删。
                    0 => String::new(),
                    // 换上的字和旁边的字一样。
                    1 => format!("{quote}{next}"),
                    2 => format!("{next}{quote}"),
                    3 => format!("{quote}了"),
                    _ => dice.words(1 + length),
                }
            });
            code += 1;
            let body = match dice.roll(4) {
                0 => "请核实".to_string(),
                1 => "这里语气偏重".to_string(),
                _ => dice.words(6),
            };
            // 有时账里是两次导出，短号撞在一起。
            let shown = match dice.chance(8) {
                true => 1,
                false => code,
            };
            let number = 0x1000_0000 + 17 * code;
            let sent = comment(number, EDITOR, &format!("{body}〔{shown}〕"));
            let action = match replacement {
                Some(ref words) => {
                    let all = [
                        Action::Leave,
                        Action::Accept,
                        Action::Reject,
                        Action::Modify,
                        Action::Tracked,
                        Action::KeptDeletion,
                        Action::KeptInsertion,
                    ];
                    // 只删的建议没有“一半”。
                    all[dice.roll(if words.is_empty() { 5 } else { 7 })]
                }
                None => Action::Reject,
            };
            marks.push(Marked {
                id: MarkId::random(),
                paragraph,
                from,
                quote,
                replacement,
                action,
                sent,
            });
            from += length + dice.roll(5);
        }
    }

    // 返稿的段：每段是一串小截。批注先都在原处。
    let mut paragraphs: Vec<Vec<Bit>> = Vec::new();
    let mut removed = HashSet::new();
    for (paragraph, words) in old.iter().enumerate() {
        let letters: Vec<char> = words.chars().collect();
        let mut bits = Vec::new();
        let mut at = 0;
        for (nth, mark) in marks.iter().enumerate() {
            if mark.paragraph != paragraph {
                continue;
            }
            bits.push(Bit::Plain(letters[at..mark.from].iter().collect()));
            bits.push(Bit::Start(nth));
            at = mark.from + mark.quote.chars().count();
            match mark.replacement {
                Some(_) => bits.push(Bit::Spot(nth)),
                None => bits.push(Bit::Plain(mark.quote.clone())),
            }
            bits.push(Bit::End(nth));
        }
        bits.push(Bit::Plain(letters[at..].iter().collect()));
        // 标记以外打几个字。
        if dice.chance(25) {
            let length = 1 + dice.roll(3);
            let typed = Bit::Plain(dice.words(length));
            match dice.chance(50) {
                true => bits.insert(0, typed),
                false => bits.push(typed),
            }
        }
        paragraphs.push(bits);
    }
    let twins: HashSet<usize> = (0..count)
        .filter(|&at| old.iter().filter(|one| **one == old[at]).count() > 1)
        .collect();
    // 删段。重复的段删哪一份从字上看不出来，不删。
    for at in 0..count {
        if !twins.contains(&at) && dice.chance(8) {
            removed.insert(at);
        }
    }
    let mut order: Vec<Vec<Bit>> = Vec::new();
    let mut origin: Vec<usize> = Vec::new();
    for (at, bits) in paragraphs.into_iter().enumerate() {
        if removed.contains(&at) {
            continue;
        }
        // 并段：接到前一段后面。
        if !order.is_empty() && dice.chance(8) {
            order.last_mut().unwrap().extend(bits);
            continue;
        }
        // 拆段：只在两条批注之间的字上拆。
        if dice.chance(10) {
            let mut open = 0;
            let breaks: Vec<usize> = bits
                .iter()
                .enumerate()
                .filter_map(|(nth, bit)| {
                    match bit {
                        Bit::Start(_) => open += 1,
                        Bit::End(_) => open -= 1,
                        _ => {}
                    }
                    (open == 0 && matches!(bit, Bit::End(_))).then_some(nth + 1)
                })
                .collect();
            if !breaks.is_empty() {
                let cut = breaks[dice.roll(breaks.len())];
                order.push(bits[..cut].to_vec());
                origin.push(at);
                order.push(bits[cut..].to_vec());
                origin.push(at);
                continue;
            }
        }
        order.push(bits);
        origin.push(at);
    }
    // 挪一块。
    if order.len() > 2 && dice.chance(25) {
        let from = dice.roll(order.len());
        let block = order.remove(from);
        let to = dice.roll(order.len() + 1);
        order.insert(to, block);
    }
    // 整段抄一份（不带批注）。
    if !order.is_empty() && dice.chance(6) {
        let from = dice.roll(order.len());
        let copy: Vec<Bit> = order[from]
            .iter()
            .filter(|bit| !matches!(bit, Bit::Start(_) | Bit::End(_)))
            .cloned()
            .collect();
        order.insert(dice.roll(order.len() + 1), copy);
    }

    // 照改过的那一段，原来那一句在别处又原样出现一次。
    let done: Vec<usize> = (0..count)
        .filter(|&at| {
            let mine = || marks.iter().filter(move |one| one.paragraph == at);
            !removed.contains(&at)
                && mine().any(|one| one.action == Action::Accept)
                && mine().all(|one| matches!(one.action, Action::Accept | Action::Reject))
        })
        .collect();
    if !done.is_empty() && dice.chance(10) {
        let of = done[dice.roll(done.len())];
        let at = dice.roll(order.len() + 1);
        order.insert(at, vec![Bit::Plain(old[of].clone())]);
    }

    // 批注：换编号、去掉编号、改署名、删掉、复制、作者自己写的。
    let ids = dice.roll(4);
    let mut comments: Vec<Comment> = Vec::new();
    // 返稿第几条批注是哪条标记的；复制出来的另记。
    let mut truth: Vec<Option<(usize, bool)>> = Vec::new();
    for (nth, mark) in marks.iter().enumerate() {
        let mut one = mark.sent.clone();
        match ids {
            0 => {}
            1 => {
                one.id = nth.to_string();
                one.para_id = Some(format!("{:08X}", 0x2000 + nth));
                one.durable_id = None;
            }
            2 => {
                one.id = nth.to_string();
                one.para_id = None;
                one.durable_id = None;
            }
            // 编号串到别的批注上。
            _ => {
                let other = &marks[(nth + 1) % marks.len()].sent;
                // 串到文字一样的批注上，就和原来的分不开了，账上认它是对的。
                let other = match other.text == mark.sent.text {
                    true => &mark.sent,
                    false => other,
                };
                one.id = other.id.clone();
                one.para_id = other.para_id.clone();
                one.durable_id = other.durable_id.clone();
            }
        }
        if dice.chance(10) {
            one.author = Some("作者".into());
        }
        comments.push(one);
        truth.push(Some((nth, false)));
    }
    if !marks.is_empty() && !order.is_empty() {
        let alive: Vec<usize> = (0..marks.len())
            .filter(|&nth| !removed.contains(&marks[nth].paragraph))
            .collect();
        if !alive.is_empty() && dice.chance(20) {
            let of = alive[dice.roll(alive.len())];
            let mut copy = marks[of].sent.clone();
            copy.id = "77".into();
            copy.para_id = Some("00000077".into());
            copy.durable_id = Some("00000077".into());
            let nth = comments.len();
            comments.push(copy);
            truth.push(Some((of, true)));
            let place = dice.roll(order.len());
            order[place].push(Bit::Start(nth));
            order[place].push(Bit::Plain("。".into()));
            order[place].push(Bit::End(nth));
        }
        if dice.chance(30) {
            let text = match dice.chance(50) {
                true => "请核实".to_string(),
                false => dice.words(5),
            };
            let nth = comments.len();
            comments.push(comment(88, "作者", &text));
            truth.push(None);
            let place = dice.roll(order.len());
            order[place].insert(0, Bit::Start(nth));
            order[place].insert(1, Bit::Plain("又".into()));
            order[place].insert(2, Bit::End(nth));
        }
    }

    // 拼出返稿，顺手记下每条标记的字在新稿哪里。
    let mut pieces: Vec<Vec<Piece>> = Vec::new();
    let mut texts: Vec<String> = Vec::new();
    let mut spots: Vec<Vec<(usize, u32)>> = vec![Vec::new(); marks.len()];
    let mut pending: Vec<usize> = Vec::new();
    // 带着修订的每一截是哪条标记的，作者自己改的空着；照先后。
    let mut signed: Vec<Option<usize>> = Vec::new();
    for bits in &order {
        let mut mine = Vec::new();
        let mut text = String::new();
        for bit in bits {
            match bit {
                Bit::Start(one) => {
                    mine.push(Piece::Start(*one));
                    if let Some((mark, false)) = truth[*one] {
                        spots[mark].push((texts.len(), utf16_len(&text)));
                    }
                }
                Bit::End(one) => mine.push(Piece::End(*one)),
                Bit::Plain(words) => mine.push(t(words)),
                Bit::Spot(nth) => {
                    let mark = &marks[*nth];
                    let new = mark.replacement.clone().unwrap();
                    let mut sides: Vec<(Piece, Option<usize>)> = Vec::new();
                    match mark.action {
                        Action::Leave => {
                            sides.push((del(EDITOR, &mark.quote), Some(*nth)));
                            sides.push((ins(EDITOR, &new), Some(*nth)));
                            pending.push(*nth);
                        }
                        Action::KeptDeletion => {
                            sides.push((del(EDITOR, &mark.quote), Some(*nth)));
                        }
                        Action::KeptInsertion => {
                            sides.push((ins(EDITOR, &new), Some(*nth)));
                        }
                        Action::Tracked => {
                            sides.push((del("作者", &mark.quote), None));
                            sides.push((ins("作者", &text_of(bit, &marks)), None));
                        }
                        _ => mine.push(t(&text_of(bit, &marks))),
                    }
                    for (piece, whose) in sides {
                        // 一个字也没有的不成一截修订。
                        if matches!(&piece, Piece::Del(_, x) | Piece::Ins(_, x) if x.is_empty()) {
                            continue;
                        }
                        mine.push(piece);
                        signed.push(whose);
                    }
                }
            }
            text.push_str(&text_of(bit, &marks));
        }
        pieces.push(mine);
        texts.push(text);
    }

    let mut case = Case::new(&old.iter().map(String::as_str).collect::<Vec<_>>());
    // 账上两条标记的批注一模一样（两次导出撞了短号）也照记。
    for mark in &marks {
        let id = case.ids[mark.paragraph];
        if let Some(replacement) = &mark.replacement {
            let row = suggested(
                mark.id,
                id,
                &old[mark.paragraph],
                mark.from,
                &mark.quote,
                replacement,
            );
            let comment = noted(mark.id, id, &mark.sent).comment;
            case.ledger
                .push(ai7_reading::returned::Row { comment, ..row });
        } else {
            case.ledger.push(noted(mark.id, id, &mark.sent));
        }
        let start = utf16_len(
            &old[mark.paragraph]
                .chars()
                .take(mark.from)
                .collect::<String>(),
        );
        case.held.push(held(
            mark.id,
            ai7_reading::returned::Span {
                paragraph: id,
                range: ai7_text::TextRange::new(start, start + utf16_len(&mark.quote)),
                quote: mark.quote.clone(),
            },
        ));
    }
    let file = document(&pieces, comments.clone());
    let mut revisions: Vec<Vec<Option<usize>>> = vec![Vec::new(); file.revisions.len()];
    let runs = file.paragraphs.iter().flat_map(|one| &one.content);
    let revised = runs.filter_map(|one| match one {
        Inline::Text(run) => run.revised.deleted.or(run.revised.inserted),
        Inline::Anchor(_) => None,
    });
    for (revision, whose) in revised.zip(&signed) {
        revisions[revision].push(*whose);
    }
    let (report, new) = case.run(&file);
    // 拆出来的一截照删完一个字不剩，排出来就没有这一段，下面按段对不上，这样的不算。
    if texts.iter().any(String::is_empty) {
        return;
    }
    // 建议的两边都被改掉、挪走时认不出它还没处理：那一处按采纳排出来。这样的必须说成说不准。
    let stray = new != texts;
    if stray {
        tally.stray += 1;
        let lost = report.responses.iter().any(|response| {
            let waiting = marks.iter().any(|mark| {
                let waiting = matches!(mark.action, Action::Leave | Action::KeptDeletion);
                mark.id == response.mark && waiting
            });
            waiting && response.answer == Answer::Unsure
        });
        if !lost {
            let diff: Vec<_> = new.iter().zip(&texts).filter(|(a, b)| a != b).collect();
            let shown: Vec<_> = marks
                .iter()
                .map(|m| (m.paragraph, m.from, &m.quote, &m.replacement, m.action))
                .collect();
            for one in &pieces {
                let shown: Vec<String> = one
                    .iter()
                    .map(|p| match p {
                        Piece::Text(x) => format!("t:{x}"),
                        Piece::Del(b, x) => format!("-{b}:{x}"),
                        Piece::Ins(b, x) => format!("+{b}:{x}"),
                        _ => String::new(),
                    })
                    .filter(|x| !x.is_empty() && x != "t:")
                    .collect();
                println!("{shown:?}");
            }
            println!(
                "seed {seed}\n diff {diff:?}\n {shown:?}\n {:?}",
                report.responses
            );
        }
        assert!(lost, "seed {seed}: 排出来的段不对，却没有一条说不准");
    }

    let wrong = |tally: &mut Tally, what: String| tally.wrong.push(format!("seed {seed}: {what}"));
    // 一条标记的字在新稿哪几处（抄过整段的不带批注锚点，按整段文字认）。那一处改过以后
    // 引文还原样在里面的（换上的字包着原文），落在它上面也对。
    let true_place = |mark: usize, at: ai7_reading::returned::At| {
        let one = &marks[mark];
        let written: Vec<u16> = text_of(&Bit::Spot(mark), &marks).encode_utf16().collect();
        let quote: Vec<u16> = one.quote.encode_utf16().collect();
        let within = one.replacement.is_some();
        spots[mark].iter().any(|&(paragraph, start)| {
            let Some(offset) = at.range.start.checked_sub(start) else {
                return false;
            };
            new[at.paragraph] == texts[paragraph]
                && (offset == 0
                    || within
                        && written
                            .get(offset as usize..)
                            .is_some_and(|x| x.starts_with(&quote)))
        })
    };
    let mut claimed = HashSet::new();
    for (nth, fate) in report.comments.iter().enumerate() {
        let source = truth[nth];
        if matches!(source, Some((mark, false)) if !removed.contains(&marks[mark].paragraph)) {
            tally.comments += 1;
        }
        let CommentFate::Own { mark, .. } = fate else {
            if matches!(source, Some((mark, false)) if !removed.contains(&marks[mark].paragraph)) {
                tally.comments_missed += 1;
            }
            continue;
        };
        if !claimed.insert(*mark) {
            wrong(tally, format!("一条标记认了两次 {mark}"));
        }
        let found = marks.iter().position(|one| one.id == *mark).unwrap();
        match source {
            None => wrong(tally, format!("作者的批注 {nth} 认成了标记 {found}")),
            Some((of, copy)) => {
                if of != found {
                    wrong(tally, format!("批注 {nth} 是 {of} 的，认成了 {found}"));
                }
                // 复制出来的只有落在原处才分不清。
                let anchor = comments[nth].id == "77";
                if copy && anchor {
                    let home = texts.iter().enumerate().any(|(paragraph, _)| {
                        spots[of].iter().any(|one| one.0 == paragraph)
                            && pieces[paragraph]
                                .iter()
                                .any(|piece| matches!(piece, Piece::Start(one) if *one == nth))
                    });
                    if !home {
                        wrong(tally, format!("别处抄来的批注认成了标记 {of}"));
                    }
                }
            }
        }
    }

    for response in &report.responses {
        let nth = marks
            .iter()
            .position(|one| one.id == response.mark)
            .unwrap();
        let mark = &marks[nth];
        let gone = removed.contains(&mark.paragraph);
        tally.answers += 1;
        let right = match &response.answer {
            Answer::Unsure => {
                // 只点了一半的，说不准就是对的。
                let half = matches!(mark.action, Action::KeptDeletion | Action::KeptInsertion);
                tally.answers_missed += usize::from(!half);
                true
            }
            Answer::Gone => gone,
            Answer::Pending => !gone && mark.action == Action::Leave,
            Answer::Done => !gone && mark.action == Action::Accept,
            Answer::Kept => {
                // 作者自己改的字里原样包着引文的，看起来就是紧挨着打了字。
                let wrapped = matches!(mark.action, Action::Modify | Action::Tracked)
                    && text_of(&Bit::Spot(nth), &marks).contains(&mark.quote);
                !gone && (mark.action == Action::Reject || wrapped)
            }
            Answer::Other { now, .. } => {
                // 照删了、又在原地另打了字，看起来和另改一样。
                let retyped = mark.action == Action::Accept
                    && mark.replacement.as_deref() == Some("")
                    && !now.is_empty();
                !gone && (matches!(mark.action, Action::Modify | Action::Tracked) || retyped)
            }
        };
        if !right {
            wrong(
                tally,
                format!(
                    "建议 {nth} 实际 {:?}（删段 {gone}），说成 {:?}",
                    mark.action, response.answer
                ),
            );
        }
    }

    for carried in &report.held {
        let HeldId::Mark(id) = carried.id else {
            unreachable!()
        };
        let nth = marks.iter().position(|one| one.id == id).unwrap();
        let mark = &marks[nth];
        let gone = removed.contains(&mark.paragraph);
        let there = !gone
            && (mark.replacement.is_none()
                || matches!(
                    mark.action,
                    Action::Leave | Action::Reject | Action::KeptDeletion
                ));
        let holds = !gone
            && mark.replacement.is_some()
            && text_of(&Bit::Spot(nth), &marks).contains(&mark.quote);
        tally.held += usize::from(there);
        match carried.place {
            Place::Kept(at) => {
                if !there && !holds || !stray && !true_place(nth, at) {
                    wrong(tally, format!("标记 {nth} 带错了地方 {at:?}"));
                }
            }
            Place::Gone => {
                if !gone {
                    wrong(tally, format!("标记 {nth} 的段还在，说成删了"));
                }
            }
            Place::Relocate { .. } => tally.held_missed += usize::from(there),
        }
    }

    assert_eq!(report.revisions.len(), revisions.len(), "seed {seed}");
    for (fate, truth) in report.revisions.iter().zip(&revisions) {
        tally.revisions += 1;
        let ours: Vec<MarkId> = truth.iter().flatten().map(|&nth| marks[nth].id).collect();
        let right = match fate {
            RevisionFate::Unsettled { .. } => {
                tally.revisions_missed += 1;
                true
            }
            RevisionFate::Own { marks: found } => {
                // 原样没处理的一条都不能漏。
                let all = truth.iter().flatten().all(|&nth| {
                    marks[nth].action != Action::Leave || found.contains(&marks[nth].id)
                });
                !ours.is_empty() && found.iter().all(|one| ours.contains(one)) && all
            }
            RevisionFate::Author { .. } => ours.is_empty(),
        };
        if !right {
            wrong(tally, format!("修订 {truth:?} 认成 {fate:?}"));
        }
    }
}

#[test]
fn ten_thousand_returned_manuscripts_are_never_matched_wrongly() {
    let mut tally = Tally::default();
    for seed in 1..=10_000 {
        one_case(seed, &mut tally);
    }
    let rate = |missed: usize, all: usize| 100.0 * missed as f64 / all as f64;
    println!(
        "认不出：批注 {:.2}%（{}），回应 {:.2}%（{}），带标记 {:.2}%（{}），修订 {:.2}%（{}）",
        rate(tally.comments_missed, tally.comments),
        tally.comments,
        rate(tally.answers_missed, tally.answers),
        tally.answers,
        rate(tally.held_missed, tally.held),
        tally.held,
        rate(tally.revisions_missed, tally.revisions),
        tally.revisions,
    );
    println!("排出来和实际不一样的 {} 份", tally.stray);
    assert!(tally.stray < 50);
    let shown: Vec<_> = tally.wrong.iter().take(15).collect();
    assert!(
        tally.wrong.is_empty(),
        "认错 {}：{shown:#?}",
        tally.wrong.len()
    );
    // 样本要够，认得出的也要够多，什么都不认不算过。
    assert!(tally.comments > 10_000 && tally.answers > 5_000);
    assert!(rate(tally.comments_missed, tally.comments) < 3.0);
    assert!(rate(tally.answers_missed, tally.answers) < 18.0);
    assert!(rate(tally.held_missed, tally.held) < 14.0);
}
