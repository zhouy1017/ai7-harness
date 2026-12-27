//! 复核查出来的几类错，一类一组。紧挨着的建议走一遍真导出、真导入。

use ai7_docx::{
    export::ExportOptions,
    import::{self, Exported, RevisionChoice},
    model::Document,
};
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{Answer, Place, Report, RevisionFate, Row, Sent};

use super::support::*;
use crate::word_export::{Book, make};

const HARBOR: &str = "渡口的船工每天天不亮就起来修补渔网。";
const BRIDGE: &str = "石桥头的老樟树下摆着一张旧棋盘。";
const SCHOOL: &str = "放学的孩子沿着河堤一路追着风筝跑。";
const MARKET: &str = "集市上卖豆腐的阿婆总是多给半勺卤汁。";

/// 导出一份，一个字不动又读回来。返回照账搭好的一例和读回来的文件。
fn round_trip(paragraphs: &[&str], setup: impl FnOnce(&mut Book)) -> (Case, Document) {
    let body: String = paragraphs.iter().map(|one| make::plain(one)).collect();
    let mut book = Book::open(make::docx(&body, &[]), RevisionChoice::IntoText);
    setup(&mut book);
    let built = book.export(ExportOptions {
        suggestions: true,
        comments: true,
        notes: false,
        show_edits: true,
    });
    assert!(built.left_out.is_empty());
    let back = import::open("返稿.docx", &built.bytes).unwrap();
    let texts: Vec<&str> = book.paragraphs.iter().map(|one| &*one.text).collect();
    let mut case = Case::new(&texts);
    case.ids = book.paragraphs.iter().map(|one| one.id).collect();
    case.signers = vec!["编辑".into(), "AI7（高档模型）".into()];
    case.ledger = built
        .ledger
        .into_iter()
        .map(|row| Row {
            mark: Some(row.mark),
            reply: None,
            paragraph: row.paragraph,
            comment: row.comment.map(|one| Sent {
                written: Exported {
                    number: Some(one.number),
                    para_id: Some(one.hex()),
                    durable_id: Some(one.hex()),
                    signed_by: Some(one.signed_by.clone()),
                    digest: one.digest.clone(),
                },
                code: one.code,
            }),
            quote: row.quote,
            before: row.before,
            after: row.after,
            removed: row.removed,
            inserted: row.inserted,
        })
        .collect();
    (case, back.document().clone())
}

/// 作者一个字没动：几条建议都是没处理，新稿就是导出的那一版。
fn untouched(paragraph: &str, suggestions: &[(&str, &str)], edit: Option<(&str, &str)>) {
    for noted in [false, true] {
        let (case, document) = round_trip(&[paragraph, BRIDGE], |book| {
            if let Some((old, new)) = edit {
                book.replace(0, old, new);
            }
            for &(words, replacement) in suggestions {
                let mark = book.suggest(0, words, replacement);
                mark.body = noted.then(|| "这里改一下".into());
            }
        });
        let (report, new) = case.run(&document);
        assert_eq!(new, case.old, "{suggestions:?}");
        for response in &report.responses {
            assert_eq!(response.answer, Answer::Pending, "{suggestions:?}");
        }
        assert_eq!(report.responses.len(), suggestions.len());
        let mut named: Vec<MarkId> = Vec::new();
        for fate in &report.revisions {
            let RevisionFate::Own { marks } = fate else {
                panic!("{suggestions:?} {:?}", report.revisions)
            };
            named.extend(marks);
        }
        for response in &report.responses {
            assert!(named.contains(&response.mark), "{:?}", report.revisions);
        }
    }
}

#[test]
fn suggestions_side_by_side_that_nobody_touched_are_all_pending() {
    let lamp = "渡口的灯亮了一夜。风从河面上吹过来。船工把缆绳收好，回屋睡下了。";
    untouched(
        lamp,
        &[("渡口的灯亮了一夜。", ""), ("风从河面上吹过来。", "")],
        None,
    );
    untouched(
        "船工们非常十分疲倦地走回村里。",
        &[("非常", ""), ("十分疲倦", "疲惫")],
        None,
    );
    untouched(HARBOR, &[("每天", ""), ("天不亮", "拂晓前")], None);
    untouched(HARBOR, &[("天不亮", "拂晓前"), ("就", "匆匆就")], None);
    untouched(HARBOR, &[("天不亮", "拂晓前"), ("就起来", "便起身")], None);
    // 编辑直接删掉前一句，紧跟着一条删除建议。
    untouched(
        lamp,
        &[("风从河面上吹过来。", "")],
        Some(("渡口的灯亮了一夜。", "")),
    );
}

/// 一条建议“天不亮→拂晓前”，返稿的那一段写成什么样。
fn answered(pieces: Vec<Piece>) -> (Answer, String) {
    let mut case = Case::new(&[HARBOR, BRIDGE]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], HARBOR, 7, "天不亮", "拂晓前")];
    let (report, new) = case.run(&document(&[pieces, vec![t(BRIDGE)]], Vec::new()));
    (report.responses[0].answer.clone(), new[0].clone())
}

#[test]
fn a_suggestion_clicked_only_halfway_loses_no_words_and_is_not_called_done() {
    let head = "渡口的船工每天";
    let tail = "就起来修补渔网。";
    // 只拒绝了插的那一半。
    let (answer, new) = answered(vec![t(head), del(EDITOR, "天不亮"), t(tail)]);
    assert_eq!((answer, &*new), (Answer::Unsure, HARBOR));
    // 只接受了删的那一半。
    let (answer, new) = answered(vec![t(head), ins(EDITOR, "拂晓前"), t(tail)]);
    assert_eq!(answer, Answer::Unsure);
    assert_eq!(new, "渡口的船工每天拂晓前就起来修补渔网。");
    // 只接受了删掉头一个字。
    let (answer, new) = answered(vec![
        t(head),
        del(EDITOR, "不亮"),
        ins(EDITOR, "拂晓前"),
        t(tail),
    ]);
    assert_eq!(answer, Answer::Unsure);
    assert_eq!(new, "渡口的船工每天不亮就起来修补渔网。");
    // 署着我们的名、账上拆不出来的修订碰着它：不说已照改、另改。
    let (answer, _) = answered(vec![
        t(head),
        t("拂晓前"),
        del(EDITOR, "赶紧"),
        ins(EDITOR, "连忙"),
        t(tail),
    ]);
    assert_eq!(answer, Answer::Unsure);
}

/// 整题换掉、短对白改了字，又挪了地方：段还在，不说原处已删。
#[test]
fn a_moved_and_rewritten_paragraph_is_not_called_deleted() {
    for (title, wanted) in [
        ("第一章 夜航", "第一章 夜航"),
        ("第一章 回家的路", "第一章 回家的路"),
        ("第一章 归途", "第一章 归途"),
    ] {
        let old = ["第一章 渔火", HARBOR, BRIDGE, "第二章 归途", SCHOOL, MARKET];
        let new = [title, SCHOOL, MARKET, "第一章 渔火", HARBOR, BRIDGE];
        not_gone(&old, &new, 3, "第二章 归途", wanted);
    }
    let old = [HARBOR, BRIDGE, "走吧。", SCHOOL, MARKET];
    let new = [HARBOR, "走啊。", BRIDGE, SCHOOL, MARKET];
    not_gone(&old, &new, 2, "走吧", "走啊");
    let new = [HARBOR, BRIDGE, SCHOOL, MARKET, "走啊。"];
    not_gone(&old, &new, 2, "走吧", "走啊");
    let new = ["走啊。", HARBOR, BRIDGE, SCHOOL, MARKET];
    not_gone(&old, &new, 2, "走吧", "走啊");
}

fn suggesting(old: &[&str], at: usize, quote: &str, replacement: &str, new: &[&str]) -> Report {
    let mut case = Case::new(old);
    let mark = MarkId::random();
    let from = old[at][..old[at].find(quote).unwrap()].chars().count();
    case.ledger = vec![suggested(
        mark,
        case.ids[at],
        old[at],
        from,
        quote,
        replacement,
    )];
    case.held = vec![held(mark, span(case.ids[at], old[at], quote))];
    let pieces: Vec<Vec<Piece>> = new.iter().map(|one| vec![t(one)]).collect();
    case.run(&document(&pieces, Vec::new())).0
}

fn not_gone(old: &[&str], new: &[&str], at: usize, quote: &str, replacement: &str) {
    let report = suggesting(old, at, quote, replacement, new);
    let answer = &report.responses[0].answer;
    assert!(
        matches!(answer, Answer::Done | Answer::Unsure),
        "{new:?} {answer:?}"
    );
    assert_ne!(report.held[0].place, Place::Gone, "{new:?}");
}

/// 原段照改了，原来那句在别处又原样出现一次：不说没有改，标记不带过去。
#[test]
fn a_copy_typed_elsewhere_does_not_take_the_place_of_the_edited_original() {
    let done = "渡口的船工每天拂晓前就起来修补渔网。";
    let nod = "他点了点头，没有说话。";
    let nodded = "他应了一声，没有说话。";
    for (old, new, quote, replacement) in [
        (
            vec![HARBOR, BRIDGE, SCHOOL, MARKET],
            vec![done, BRIDGE, SCHOOL, MARKET, HARBOR],
            "天不亮",
            "拂晓前",
        ),
        (
            vec![nod, BRIDGE, SCHOOL, MARKET],
            vec![nodded, BRIDGE, SCHOOL, nod, MARKET],
            "他点了点头",
            "他应了一声",
        ),
        // 抄本紧挨着原处。
        (
            vec![HARBOR, BRIDGE, SCHOOL],
            vec![done, HARBOR, BRIDGE, SCHOOL],
            "天不亮",
            "拂晓前",
        ),
    ] {
        let report = suggesting(&old, 0, quote, replacement, &new);
        let answer = &report.responses[0].answer;
        assert!(
            matches!(answer, Answer::Done | Answer::Unsure),
            "{new:?} {answer:?}"
        );
        let place = report.held[0].place;
        assert!(matches!(place, Place::Relocate { .. }), "{new:?} {place:?}");
    }
}

/// 只照改、没做别的：换上的字和旁边的字一样，也是已照改。
#[test]
fn an_accepted_suggestion_beside_the_same_character_is_done() {
    type Change<'a> = (usize, &'a str, &'a str);
    let cases: [(&str, &[Change], &str); 6] = [
        (
            "他慢地推开门，把灯放在桌子上。",
            &[(2, "", "慢"), (10, "桌子", "窗台")],
            "他慢慢地推开门，把灯放在窗台上。",
        ),
        (
            "林嫂笑，笑得直不起腰，把盆都碰翻了。",
            &[(3, "，", "笑"), (11, "把盆", "把木盆")],
            "林嫂笑笑笑得直不起腰，把木盆都碰翻了。",
        ),
        (
            "他推开门，把伞靠在墙边，坐下来喝茶。",
            &[(4, "，", "把")],
            "他推开门把把伞靠在墙边，坐下来喝茶。",
        ),
        (
            "钱也不出，力也没有。",
            &[(1, "也不出，", "不出，也"), (6, "也", "")],
            "钱不出，也力没有。",
        ),
        (
            "他毕业了才回到村里。",
            &[(2, "业", "业了")],
            "他毕业了了才回到村里。",
        ),
        (
            "天黑了，，人散了。",
            &[(3, "", "，")],
            "天黑了，，，人散了。",
        ),
    ];
    for (old, changes, new) in cases {
        let mut case = Case::new(&[old, BRIDGE]);
        for &(from, quote, replacement) in changes {
            let (mark, id) = (MarkId::random(), case.ids[0]);
            let row = suggested(mark, id, old, from, quote, replacement);
            case.ledger.push(row);
        }
        let (report, _) = case.run(&document(&[vec![t(new)], vec![t(BRIDGE)]], Vec::new()));
        for response in &report.responses {
            assert_eq!(response.answer, Answer::Done, "{new} {response:?}");
        }
    }
    // 别处另打了字，这一处照改了的还是已照改。
    let old = "他慢地推开门，把灯放在桌子上。";
    let mut case = Case::new(&[old, BRIDGE]);
    let mark = MarkId::random();
    case.ledger = vec![suggested(mark, case.ids[0], old, 2, "", "慢")];
    let new = "他慢慢地推开门，把灯轻轻放在桌子上。";
    let (report, _) = case.run(&document(&[vec![t(new)], vec![t(BRIDGE)]], Vec::new()));
    assert_eq!(report.responses[0].answer, Answer::Done);
}
