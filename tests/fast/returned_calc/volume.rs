//! 十万段、两千条标记、两成的段上有编辑直接改的字：除段落配对以外一秒内算完。

use std::time::Instant;

use ai7_docx::{export::comment_digest, model::Comment};
use ai7_protocol::ids::{MarkId, ParagraphId};
use ai7_reading::returned::{
    Answer, Chapter, Draft, Grade, Input, OldParagraph, Place, RevisionFate, Row, reconcile,
};
use ai7_text::pair;

use super::support::*;

const PARAGRAPHS: usize = 100_000;
const MARKS: usize = 2_000;

fn mixed(one: usize) -> usize {
    let mut x = (one as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    x ^= x >> 29;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    (x ^ (x >> 32)) as usize
}

fn letters(seed: usize, count: usize) -> String {
    let each = (0..count).map(|at| {
        let one = mixed(seed * 64 + at) % 3_000;
        char::from_u32(0x4e00 + one as u32).unwrap()
    });
    each.collect()
}

/// 一成是翻来覆去的短对白，别的每段不同。句子自拟。
fn sentence(number: usize) -> String {
    match number % 10 {
        3 => format!("{}。", letters(1_000_000 + mixed(number) % 300, 3)),
        _ => format!(
            "{}说{}。",
            letters(number * 2, 6),
            letters(number * 2 + 1, 9)
        ),
    }
}

#[test]
fn a_hundred_thousand_paragraphs_take_under_a_second_besides_pairing() {
    let old: Vec<String> = (0..PARAGRAPHS).map(sentence).collect();
    let ids: Vec<ParagraphId> = old.iter().map(|_| ParagraphId::random()).collect();
    let mut pieces: Vec<Vec<Piece>> = old.iter().map(|one| vec![t(one)]).collect();
    let (mut ledger, mut marks, mut comments) = (Vec::new(), Vec::new(), Vec::<Comment>::new());
    for nth in 0..MARKS {
        let at = nth * (PARAGRAPHS / MARKS);
        let text = &old[at];
        let letters: Vec<char> = text.chars().collect();
        let from = letters.iter().position(|&one| one == '说').unwrap() + 1;
        let quote: String = letters[from..from + 3].iter().collect();
        let (head, tail): (String, String) = (
            letters[..from].iter().collect(),
            letters[from + 3..].iter().collect(),
        );
        let mark = MarkId::random();
        let sent = comment(
            0x1000_0000 + nth as u32,
            EDITOR,
            &format!("请核实〔{}〕", nth + 1),
        );
        let row = suggested(mark, ids[at], text, from, &quote, "另一说");
        let noted = noted(mark, ids[at], &sent).comment;
        ledger.push(Row {
            comment: noted,
            ..row
        });
        marks.push(held(mark, span(ids[at], text, &quote)));
        let mut middle = match nth % 4 {
            0 => vec![del(EDITOR, &quote), ins(EDITOR, "另一说")],
            1 => vec![t("另一说")],
            2 => vec![t(&quote)],
            _ => vec![del("作者", &quote), ins("作者", "又一说")],
        };
        middle.insert(0, Piece::Start(comments.len()));
        middle.push(Piece::End(comments.len()));
        comments.push(sent);
        pieces[at] = [vec![t(&head)], middle, vec![t(&tail)]].concat();
    }
    // 约百分之五新加、百分之五删掉、百分之十改了字。带标记的段不动。
    let mut returned = Vec::with_capacity(PARAGRAPHS);
    for (at, mine) in pieces.into_iter().enumerate() {
        let marked = at % (PARAGRAPHS / MARKS) == 0;
        match at % 20 {
            7 if !marked => {}
            _ if !marked && mixed(at).is_multiple_of(10) => {
                returned.push(vec![t(&format!("{}又{}", letters(at, 2), old[at]))]);
            }
            // 编辑直接改的字：采纳了正是旧稿。账上没有它们的行。
            _ if !marked && at % 5 == 2 => {
                let all: Vec<char> = old[at].chars().collect();
                let cut = |from: usize, to: usize| -> String { all[from..to].iter().collect() };
                returned.push(vec![
                    t(&cut(0, 1)),
                    del(EDITOR, "原先"),
                    ins(EDITOR, &cut(1, 3)),
                    t(&cut(3, all.len())),
                ]);
            }
            _ => returned.push(mine),
        }
        if at % 20 == 11 {
            returned.push(vec![t(&sentence(PARAGRAPHS + at))]);
        }
    }
    let document = document(&returned, comments);
    let chapters: Vec<Chapter> = (0..PARAGRAPHS / 100)
        .map(|nth| Chapter {
            number: Some(nth as u32 + 1),
            volume: 0,
            paragraphs: nth * 100..(nth + 1) * 100,
        })
        .collect();
    let paragraphs: Vec<OldParagraph<'_>> = ids
        .iter()
        .zip(&old)
        .map(|(&id, text)| OldParagraph { id, text })
        .collect();
    let signers = [EDITOR.to_string()];

    let began = Instant::now();
    let draft = Draft::new(&document, &paragraphs, &ledger, &signers);
    let new = draft.texts();
    let drafted = began.elapsed();
    let texts: Vec<&str> = old.iter().map(String::as_str).collect();
    let pairing = pair(&texts, &new);
    let began = Instant::now();
    let report = reconcile(
        &Input {
            old: &paragraphs,
            old_chapters: &chapters,
            new_chapters: &chapters,
            held: &marks,
            digest: comment_digest,
            grade: &|_, _| Grade::Minor,
        },
        &draft,
        &pairing,
    );
    let took = drafted + began.elapsed();
    println!("除配对以外 {took:?}（其中排新稿 {drafted:?}）");
    assert!(took.as_secs_f64() < 1.0, "{took:?}");

    assert_eq!(report.responses.len(), MARKS);
    let count = |wanted: fn(&Answer) -> bool| {
        let all = report.responses.iter();
        all.filter(|one| wanted(&one.answer)).count()
    };
    assert_eq!(count(|one| *one == Answer::Pending), MARKS / 4);
    assert_eq!(count(|one| *one == Answer::Done), MARKS / 4);
    assert_eq!(count(|one| *one == Answer::Kept), MARKS / 4);
    assert_eq!(count(|one| matches!(one, Answer::Other { .. })), MARKS / 4);
    assert_eq!(report.comments.len(), MARKS);
    let edited = report.revisions.iter();
    let edited =
        edited.filter(|one| matches!(one, RevisionFate::Own { marks } if marks.is_empty()));
    assert!(edited.count() > PARAGRAPHS / 10);
    assert!(new.iter().all(|one| !one.contains("原先")));
    assert_eq!(report.chapters.len(), PARAGRAPHS / 100);
}

#[test]
fn a_long_deleted_interval_is_processed_under_the_same_budget() {
    let old: Vec<_> = (0..PARAGRAPHS).map(sentence).collect();
    let paragraphs: Vec<_> = old
        .iter()
        .map(|text| OldParagraph {
            id: ParagraphId::random(),
            text,
        })
        .collect();
    let marks: Vec<_> = (1..PARAGRAPHS - 1)
        .step_by(PARAGRAPHS / MARKS)
        .map(|at| {
            held(
                MarkId::random(),
                span(paragraphs[at].id, &old[at], &old[at]),
            )
        })
        .collect();
    assert_eq!(marks.len(), MARKS);
    let last = PARAGRAPHS - 1;
    let document = document(&[vec![t(&old[0])], vec![t(&old[last])]], Vec::new());
    let texts: Vec<_> = old.iter().map(String::as_str).collect();
    let began = Instant::now();
    let draft = Draft::new(&document, &paragraphs, &[], &[]);
    let new = draft.texts();
    let drafted = began.elapsed();
    let pairing = pair(&texts, &new);
    let began = Instant::now();
    let report = reconcile(
        &Input {
            old: &paragraphs,
            old_chapters: &[],
            new_chapters: &[],
            held: &marks,
            digest: comment_digest,
            grade: &|_, _| Grade::Minor,
        },
        &draft,
        &pairing,
    );
    let took = drafted + began.elapsed();
    println!("连续删段除配对以外 {took:?}");
    assert!(took.as_secs_f64() < 1.0, "{took:?}");
    assert_eq!(report.held.len(), MARKS);
    assert!(report.held.iter().all(|one| one.place == Place::Gone));
}
