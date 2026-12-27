//! 十万段、两千条标记：除段落配对以外一秒内算完。

use std::time::Instant;

use ai7_docx::{export::comment_digest, model::Comment};
use ai7_protocol::ids::{MarkId, ParagraphId};
use ai7_reading::returned::{Answer, Chapter, Draft, Grade, Input, OldParagraph, Row, reconcile};
use ai7_text::pair;

use super::support::*;

const PARAGRAPHS: usize = 100_000;
const MARKS: usize = 2_000;

/// 每段不同的一句自拟话。
fn sentence(number: usize) -> String {
    let each = (0..8).map(|at| {
        let one = (number.wrapping_mul(31).wrapping_add(at * 977)) % 2_000;
        char::from_u32(0x4e00 + one as u32).unwrap()
    });
    format!("第{number}条记录说{}。", each.collect::<String>())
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
    let document = document(&pieces, comments);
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
    let draft = Draft::new(&document, &ledger, &signers);
    let drafted = began.elapsed();
    let new = draft.texts();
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
    // 卡上说的一秒是打包出来的程序。测试是不优化的编译，慢二十倍上下，这里只拦住成倍变慢的写法。
    let limit = match cfg!(debug_assertions) {
        true => 8.0,
        false => 1.0,
    };
    assert!(took.as_secs_f64() < limit, "{took:?}");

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
    assert_eq!(report.chapters.len(), PARAGRAPHS / 100);
}
