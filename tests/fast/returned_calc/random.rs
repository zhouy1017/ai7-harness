//! 拿一份稿子自己造返稿：改字、拆并段、挪章、删段、重复段、换编号、去掉编号、改署名、复制批注。
//! 真实对应关系是知道的，一万份里认错的必须是 0，认不出的比例打印出来。

use std::collections::HashSet;

use ai7_docx::model::{Comment, Inline};
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{Answer, CommentFate, HeldId, Place, RevisionFate, Why};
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
    /// 开着修订把我们插的字整个划掉，删的那一半还挂着。
    Struck,
}

struct Marked {
    id: MarkId,
    paragraph: usize,
    from: usize,
    quote: String,
    replacement: Option<String>,
    action: Action,
    sent: Comment,
    /// 作者紧挨着这一处另打了字。
    typed_beside: bool,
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
                Action::Leave | Action::Reject | Action::KeptDeletion | Action::Struck => {
                    one.quote.clone()
                }
                Action::Accept | Action::KeptInsertion => one.replacement.clone().unwrap(),
                Action::Modify | Action::Tracked => {
                    let typed: String =
                        format!("改{}", one.quote.chars().rev().collect::<String>())
                            .chars()
                            .map(|c| common((c as usize * 7 + 3) % COMMON))
                            .collect();
                    // 和建议一字不差的另打，从文件里看和照改分不开，不造。
                    match one.replacement.as_deref() {
                        Some(words) if !words.is_empty() && typed.contains(words) => "了了".into(),
                        _ => typed,
                    }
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
    conflicts: usize,
    answers: usize,
    answers_missed: usize,
    /// 只加字的建议另数：没有原字可认，作者在旁边动过手的只能说不准。
    added: usize,
    added_missed: usize,
    added_unsure: usize,
    added_wrong: usize,
    // 原段已删单列，余下按实际动作拆分漏认。
    missed_by_action: [usize; 6],
    held: usize,
    held_missed: usize,
    revisions: usize,
    revisions_missed: usize,
    text_errors: Vec<String>,
    empty_paragraphs: usize,
    wrong: Vec<String>,
}

fn one_case(seed: u64, tally: &mut Tally) {
    let dice = &mut Dice(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    // Word 删除个人信息：修订和批注的署名都换成一个。
    let renamed = dice.chance(8);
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
            // 有的建议只加字，不删字。
            let length = match dice.chance(12) {
                true => 0,
                false => 2 + dice.roll(2),
            };
            let quote: String = letters[from..from + length].iter().collect();
            let replacement = (length == 0 || dice.chance(60)).then(|| {
                let next = letters[from + length];
                if length == 0 {
                    let added = 1 + dice.roll(3);
                    return dice.words(added);
                }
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
                        Action::Struck,
                    ];
                    // 只删、只加的建议没有“一半”。
                    let halved = !words.is_empty() && !quote.is_empty();
                    all[dice.roll(if halved { 8 } else { 5 })]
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
                typed_beside: false,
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
        let size = letters.len();
        if dice.chance(25) {
            let length = 1 + dice.roll(3);
            let typed = Bit::Plain(dice.words(length));
            let first = dice.chance(50);
            match first {
                true => bits.insert(0, typed),
                false => bits.push(typed),
            }
            for mark in marks.iter_mut().filter(|one| one.paragraph == paragraph) {
                let end = mark.from + mark.quote.chars().count();
                mark.typed_beside |= first && mark.from == 0 || !first && end == size;
            }
        }
        // 同一段别处改一个字。
        if dice.chance(20) {
            let plain: Vec<usize> = (0..bits.len())
                .filter(|&nth| matches!(&bits[nth], Bit::Plain(x) if !x.is_empty()))
                .filter(|&nth| !matches!(bits.get(nth.wrapping_sub(1)), Some(Bit::Start(_))))
                .collect();
            if !plain.is_empty() {
                let nth = plain[dice.roll(plain.len())];
                let Bit::Plain(text) = &bits[nth] else {
                    unreachable!()
                };
                let mut all: Vec<char> = text.chars().collect();
                let at = dice.roll(all.len());
                let length = 1 + dice.roll(2);
                let typed: Vec<char> = dice.words(length).chars().collect();
                let edge = (at == 0, at + 1 == all.len());
                all.splice(at..=at, typed);
                bits[nth] = Bit::Plain(all.into_iter().collect());
                let mut near = Vec::new();
                for (other, bit) in bits.iter().enumerate() {
                    if let Bit::Spot(mark) = bit
                        && (edge.0 && other < nth && nth - other <= 3
                            || edge.1 && other > nth && other - nth <= 3)
                    {
                        near.push(*mark);
                    }
                }
                for mark in near {
                    marks[mark].typed_beside = true;
                }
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
                // 两半都要留着几个原字：单把加的字拆出去再挪走，从原处看不出来。
                .filter(|&cut| {
                    let plain = |bits: &[Bit]| {
                        bits.iter()
                            .any(|bit| matches!(bit, Bit::Plain(x) if x.chars().count() > 1))
                    };
                    plain(&bits[..cut]) && plain(&bits[cut..])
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
    let mut conflicts = HashSet::new();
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
                if other.text != one.text {
                    conflicts.insert(nth);
                }
            }
        }
        if dice.chance(10) || renamed {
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
            if renamed {
                copy.author = Some("作者".into());
            }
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

    // 作者的批注、抄来的批注带进的几个字，旁边那条建议上另打的字，都算紧挨着打了字。
    {
        let written: Vec<&Bit> = order
            .iter()
            .flatten()
            .filter(|bit| !text_of(bit, &marks).is_empty() || matches!(bit, Bit::Spot(_)))
            .collect();
        let mut near = Vec::new();
        for two in written.windows(2) {
            for (spot, other) in [(two[0], two[1]), (two[1], two[0])] {
                let Bit::Spot(nth) = spot else { continue };
                let typed = match other {
                    Bit::Plain(x) => x == "又" || x == "。",
                    Bit::Spot(one) => {
                        matches!(marks[*one].action, Action::Modify | Action::Tracked)
                    }
                    _ => false,
                };
                if typed {
                    near.push(*nth);
                }
            }
        }
        for nth in near {
            marks[nth].typed_beside = true;
        }
    }

    if dice.chance(10) {
        order.insert(dice.roll(order.len() + 1), Vec::new());
    }
    // 拼出返稿，顺手记下每条标记的字在新稿哪里。
    let mut pieces: Vec<Vec<Piece>> = Vec::new();
    let mut texts: Vec<String> = Vec::new();
    let mut laid_number = Vec::new();
    let mut expected = Vec::new();
    let mut spots: Vec<Vec<(usize, u32)>> = vec![Vec::new(); marks.len()];
    // 带着修订的每一截是哪条标记的，作者自己改的空着；照先后。
    let mut signed: Vec<Option<usize>> = Vec::new();
    let editor = if renamed { "作者" } else { EDITOR };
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
                            sides.push((del(editor, &mark.quote), Some(*nth)));
                            sides.push((ins(editor, &new), Some(*nth)));
                        }
                        Action::KeptDeletion => {
                            sides.push((del(editor, &mark.quote), Some(*nth)));
                        }
                        Action::KeptInsertion => {
                            sides.push((ins(editor, &new), Some(*nth)));
                        }
                        Action::Struck => {
                            sides.push((del(editor, &mark.quote), Some(*nth)));
                            let struck = Piece::Both(editor.into(), "作者".into(), new.clone());
                            sides.push((struck, Some(*nth)));
                        }
                        Action::Tracked => {
                            sides.push((del("作者", &mark.quote), None));
                            sides.push((ins("作者", &text_of(bit, &marks)), None));
                        }
                        _ => mine.push(t(&text_of(bit, &marks))),
                    }
                    for (piece, whose) in sides {
                        // 一个字也没有的不成一截修订。
                        if matches!(
                            &piece,
                            Piece::Del(_, x) | Piece::Ins(_, x) | Piece::Both(_, _, x) if x.is_empty()
                        ) {
                            continue;
                        }
                        mine.push(piece);
                        signed.push(whose);
                    }
                }
            }
            text.push_str(&text_of(bit, &marks));
        }
        let anchored = mine
            .iter()
            .any(|piece| matches!(piece, Piece::Start(_) | Piece::End(_)));
        laid_number.push((!text.is_empty() || anchored).then_some(expected.len()));
        tally.empty_paragraphs += usize::from(text.is_empty());
        if !text.is_empty() || anchored {
            expected.push(text.clone());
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
        if mark.quote.is_empty() {
            continue;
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
        Inline::Text(run) => run.revised.inserted.or(run.revised.deleted),
        Inline::Anchor(_) => None,
    });
    for (revision, whose) in revised.zip(&signed) {
        revisions[revision].push(*whose);
    }
    let (report, new) = case.run(&file);
    if new != expected {
        tally
            .text_errors
            .push(format!("seed {seed}: 得到 {new:?}，应为 {expected:?}"));
    }

    let wrong = |tally: &mut Tally, what: String| tally.wrong.push(format!("seed {seed}: {what}"));
    // 逐段核对原件的坐标。改过后引文仍在换上的字里，也要对回那一处。
    let true_place = |mark: usize, at: ai7_reading::returned::At| {
        let one = &marks[mark];
        let written: Vec<u16> = text_of(&Bit::Spot(mark), &marks).encode_utf16().collect();
        let quote: Vec<u16> = one.quote.encode_utf16().collect();
        let within = one.replacement.is_some();
        spots[mark].iter().any(|&(paragraph, start)| {
            let Some(offset) = at.range.start.checked_sub(start) else {
                return false;
            };
            laid_number[paragraph] == Some(at.paragraph)
                && new
                    .get(at.paragraph)
                    .and_then(|text| at.range.slice(text).ok())
                    == Some(one.quote.as_str())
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
        if conflicts.contains(&nth) {
            tally.conflicts += 1;
            if !matches!(
                fate,
                CommentFate::Unsettled {
                    why: Why::TextChanged,
                    ..
                }
            ) {
                wrong(tally, format!("同号异文的批注 {nth} 报作 {fate:?}"));
            }
            continue;
        }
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

    // 从生成的建议取分母。每个标记恰好返回一次，不能少一个又重一个。
    let mut expected_marks: HashSet<_> = marks
        .iter()
        .filter(|m| m.replacement.is_some())
        .map(|m| m.id)
        .collect();
    tally.added += marks
        .iter()
        .filter(|m| m.replacement.is_some() && m.quote.is_empty())
        .count();
    for response in &report.responses {
        assert!(
            expected_marks.remove(&response.mark),
            "seed {seed} 重复或意外回应"
        );
        let nth = marks
            .iter()
            .position(|one| one.id == response.mark)
            .unwrap();
        let mark = &marks[nth];
        let gone = removed.contains(&mark.paragraph);
        let added = mark.quote.is_empty();
        tally.answers += usize::from(!added);
        let right = match &response.answer {
            Answer::Unsure => {
                // 只点了一半的、换过署名还挂着的，说不准就是对的。
                let half = matches!(
                    mark.action,
                    Action::KeptDeletion | Action::KeptInsertion | Action::Struck
                ) || renamed && mark.action == Action::Leave;
                tally.answers_missed += usize::from(!half && !added);
                tally.added_missed += usize::from(!half && added);
                tally.added_unsure += usize::from(added);
                if !half && added {
                    let group = match mark.action {
                        _ if gone => 0,
                        Action::Accept => 1,
                        Action::Reject => 2,
                        Action::Leave => 3,
                        Action::Tracked => 4,
                        Action::Modify => 5,
                        _ => unreachable!(),
                    };
                    tally.missed_by_action[group] += 1;
                }
                true
            }
            Answer::Gone => gone,
            Answer::Pending => !gone && mark.action == Action::Leave,
            Answer::Done => !gone && mark.action == Action::Accept,
            Answer::Kept => {
                // 作者自己改的字里原样包着引文的，看起来就是紧挨着打了字。
                let wrapped = matches!(mark.action, Action::Modify | Action::Tracked)
                    && !mark.quote.is_empty()
                    && text_of(&Bit::Spot(nth), &marks).contains(&mark.quote);
                !gone && (matches!(mark.action, Action::Reject | Action::Struck) || wrapped)
            }
            Answer::Other { now, .. } => {
                // 照删了、又在原地另打了字，看起来和另改一样。
                let retyped = mark.action == Action::Accept
                    && mark.typed_beside
                    && mark.replacement.as_deref() == Some("")
                    && !now.is_empty();
                !gone && (matches!(mark.action, Action::Modify | Action::Tracked) || retyped)
            }
        };
        // 另写必须连圈住的字和坐标一起命中，不能只对上动作。
        let right = right
            && match &response.answer {
                Answer::Other {
                    was,
                    suggested,
                    now,
                } if added => {
                    was.is_empty()
                        && Some(suggested) == mark.replacement.as_ref()
                        && *now == text_of(&Bit::Spot(nth), &marks)
                        && response.at.is_some_and(|at| {
                            spots[nth].iter().any(|&(paragraph, start)| {
                                laid_number[paragraph] == Some(at.paragraph)
                                    && at.range.start == start
                                    && at.range.end == start + utf16_len(now)
                            })
                        })
                }
                _ => true,
            };
        tally.added_wrong += usize::from(added && !right);
        if !right {
            let kind = match &response.answer {
                Answer::Other { .. } => "Other",
                Answer::Done => "Done",
                Answer::Kept => "Kept",
                Answer::Pending => "Pending",
                _ => "x",
            };
            println!(
                "CAT q0={} r0={} {:?} {kind} typed={} renamed={renamed} seed={seed} nth={nth}",
                mark.quote.is_empty(),
                mark.replacement.as_deref() == Some(""),
                mark.action,
                mark.typed_beside
            );
            wrong(
                tally,
                format!(
                    "建议 {nth} 实际 {:?}（删段 {gone}），说成 {:?}",
                    mark.action, response.answer
                ),
            );
        }
    }

    assert!(expected_marks.is_empty(), "seed {seed} 建议缺少回应");

    for carried in &report.held {
        let HeldId::Mark(id) = carried.id else {
            unreachable!()
        };
        let nth = marks.iter().position(|one| one.id == id).unwrap();
        let mark = &marks[nth];
        let gone = removed.contains(&mark.paragraph);
        // 换过署名时，作者另打的改动里带着和只删的建议一字不差的删除，从文件里分不开。
        if renamed && mark.action == Action::Tracked && mark.replacement.as_deref() == Some("") {
            continue;
        }
        let there = !gone
            && (mark.replacement.is_none()
                || matches!(
                    mark.action,
                    Action::Leave | Action::Reject | Action::KeptDeletion | Action::Struck
                ));
        let holds = !gone
            && mark.replacement.is_some()
            && text_of(&Bit::Spot(nth), &marks).contains(&mark.quote);
        tally.held += usize::from(there);
        match carried.place {
            Place::Kept(at) => {
                if !there && !holds || !true_place(nth, at) {
                    println!(
                        "CAT place renamed={renamed} {:?} q0={} seed={seed}",
                        mark.action,
                        mark.quote.is_empty()
                    );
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
    println!(
        "只加字的建议认不出 {:.2}%（{}）",
        rate(tally.added_missed, tally.added),
        tally.added
    );
    println!(
        "无锚空段及留锚空段合计 {}，同号异文列待对回 {}",
        tally.empty_paragraphs, tally.conflicts
    );
    println!(
        "INSERTIONS synthetic {} {} {} {} {} missed[deleted,accept,reject,leave,tracked,modify]={:?}",
        tally.added,
        tally.added - tally.added_unsure - tally.added_wrong,
        tally.added_unsure,
        tally.added_wrong,
        tally.text_errors.len(),
        tally.missed_by_action
    );
    let few: Vec<_> = tally.text_errors.iter().take(8).collect();
    let shown: Vec<_> = tally.wrong.iter().take(15).collect();
    assert!(
        tally.text_errors.is_empty() && tally.wrong.is_empty(),
        "正文不同 {} 份：{few:#?}\n认错 {}：{shown:#?}",
        tally.text_errors.len(),
        tally.wrong.len()
    );
    // 样本要够，认得出的也要够多，什么都不认不算过。
    assert!(tally.comments > 10_000 && tally.answers > 5_000);
    assert!(tally.empty_paragraphs > 0 && tally.conflicts > 0);
    assert!(rate(tally.comments_missed, tally.comments) < 3.0);
    assert!(rate(tally.answers_missed, tally.answers) < 18.0);
    assert!(rate(tally.held_missed, tally.held) < 14.0);
}
