//! 复核查出来的几类错，一类一组。紧挨着的建议走一遍真导出、真导入。

use ai7_docx::{
    export::ExportOptions,
    import::{self, Exported, RevisionChoice},
    model::{Document, View},
};
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{Answer, Place, Report, RevisionFate, Row, Sent};

use super::support::*;
use crate::word_export::{Book, make};

#[test]
fn draft_keeps_import_layout_across_plain_and_joined_paragraphs() {
    use ai7_docx::model::{Part, TableCell};
    use ai7_reading::returned::Draft;
    let mut source = document(
        &[
            vec![t("甲"), t("乙")],
            vec![del("作者", "旧"), ins("作者", "新")],
            vec![t("𠀀"), Piece::Start(0)],
            vec![t("丙"), Piece::End(0)],
            vec![],
            vec![],
            vec![Piece::Start(1), Piece::End(1)],
            vec![
                t("丁𠀀\u{200b}"),
                Piece::Start(2),
                t("\u{301}"),
                Piece::End(2),
            ],
            vec![t("左")],
            vec![t("右")],
            vec![t("注一")],
            vec![t("注二")],
        ],
        vec![
            comment(1, "作者", "核对"),
            comment(2, "作者", "留锚"),
            comment(3, "作者", "位置"),
        ],
    );
    source.paragraphs[2].mark.deleted = Some(0);
    source.paragraphs[5].numbering = Some("第三章".into());
    source.paragraphs[7].level = 2;
    for column in 0..2 {
        source.paragraphs[8 + column].cell = Some(TableCell {
            table: 0,
            rows: 1,
            columns: 2,
            row: 0,
            column: column as u32,
            row_span: 1,
            column_span: 1,
        });
        let note = &mut source.paragraphs[10 + column];
        note.part = Part::Footnote;
        note.note = Some((column + 1).to_string());
    }
    source.paragraphs[8].mark.deleted = Some(0);
    source.paragraphs[10].mark.deleted = Some(0);
    let expected = source.lay_out(View::Clean);
    let draft = Draft::new(&source, &[], &[], &[]);
    assert_eq!(draft.laid(), expected);
    assert_eq!(source.lay_out(View::Clean), expected);
}

#[test]
fn unresolved_deletion_in_joined_paragraph_preserves_original_and_anchor_offsets() {
    use ai7_docx::model::{Anchor, Inline};
    use ai7_reading::returned::{Draft, OldParagraph};
    let text = "小船靠岸。";
    let case = Case::new(&[text]);
    let id = case.ids[0];
    let ledger = [suggested(MarkId::random(), id, text, 1, "船", "艇")];
    let mut source = document(
        &[
            vec![t("𠀀\u{200b}")],
            vec![
                t("小"),
                del("匿名", "船"),
                Piece::Start(0),
                t("靠岸。"),
                Piece::End(0),
            ],
        ],
        vec![comment(1, "作者", "位置")],
    );
    source.revisions[0].author = None;
    source.paragraphs[0].mark.deleted = Some(0);
    // 删除来源不明，预览保留原字。段落标记仍按正常采纳处理。
    let mut preview = source.clone();
    let Inline::Text(run) = &mut preview.paragraphs[1].content[1] else {
        unreachable!()
    };
    run.revised.deleted = None;
    let draft = Draft::new(
        &source,
        &[OldParagraph { id, text }],
        &ledger,
        &case.signers,
    );
    assert_eq!(draft.pending_revisions(), [0]);
    assert_eq!(draft.laid(), preview.lay_out(View::Clean));
    assert_eq!(
        draft.laid()[0].anchors,
        [(5, Anchor::CommentStart(0)), (8, Anchor::CommentEnd(0))]
    );
}

const HARBOR: &str = "渡口的船工每天天不亮就起来修补渔网。";
const BRIDGE: &str = "石桥头的老樟树下摆着一张旧棋盘。";
const SCHOOL: &str = "放学的孩子沿着河堤一路追着风筝跑。";
const MARKET: &str = "集市上卖豆腐的阿婆总是多给半勺卤汁。";

/// 导出一份，一个字不动又读回来。返回照账搭好的一例和读回来的文件。
pub(super) fn round_trip(paragraphs: &[&str], setup: impl FnOnce(&mut Book)) -> (Case, Document) {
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

/// 两条建议的引文相同，前后文连起来都是原段。第二处的位置要算上开头的增补平面汉字。
#[test]
fn whole_paragraph_context_distinguishes_repeated_quotes_in_utf16() {
    let text = "𠀀旧灯门前旧灯。";
    let mut case = Case::new(&[text]);
    for from in [1, 5] {
        case.ledger.push(suggested(
            MarkId::random(),
            case.ids[0],
            text,
            from,
            "旧灯",
            "新灯",
        ));
    }
    let (report, _) = case.run(&document(&[vec![t("𠀀新灯门前旧灯。")]], vec![]));
    let responses = &report.responses;
    assert_eq!(responses.len(), 2);
    assert_eq!(responses[0].answer, Answer::Done);
    assert_eq!(responses[1].answer, Answer::Kept);
    for (answer, start) in responses.iter().zip([2, 6]) {
        let at = answer.at.unwrap();
        assert_eq!(at.paragraph, 0);
        assert_eq!(at.range, ai7_text::TextRange::new(start, start + 2));
    }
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

const LAMP: &str = "渡口的灯亮了一夜。风从河面上吹过来。船工把缆绳收好，回屋睡下了。";

/// 一段返稿，账上是照旧稿的几处建议。返回回应和新稿的头一段。
fn answers(old: &str, changes: &[(&str, &str)], pieces: Vec<Piece>) -> (Vec<Answer>, String) {
    let mut case = Case::new(&[old, BRIDGE]);
    for &(quote, replacement) in changes {
        let from = old[..old.find(quote).unwrap()].chars().count();
        let (mark, id) = (MarkId::random(), case.ids[0]);
        let row = suggested(mark, id, old, from, quote, replacement);
        case.ledger.push(row);
    }
    let (report, new) = case.run(&document(&[pieces, vec![t(BRIDGE)]], Vec::new()));
    let all = report.responses.into_iter().map(|one| one.answer);
    (all.collect(), new[0].clone())
}

fn held_back(answer: &Answer) -> bool {
    matches!(answer, Answer::Pending | Answer::Unsure)
}

/// 三条挨着、两头照改、中间没碰：没点头的删除一个字都不少。
#[test]
fn an_untouched_deletion_survives_when_both_its_neighbours_changed() {
    let wind = "风从河面上吹过来。";
    let (all, new) = answers(
        LAMP,
        &[("亮了一夜。", "亮到天明。"), (wind, ""), ("船工", "老周")],
        vec![
            t("渡口的灯亮到天明。"),
            del(EDITOR, wind),
            t("老周把缆绳收好，回屋睡下了。"),
        ],
    );
    assert_eq!(
        new,
        "渡口的灯亮到天明。风从河面上吹过来。老周把缆绳收好，回屋睡下了。"
    );
    assert!(held_back(&all[1]), "{all:?}");

    let (all, new) = answers(
        HARBOR,
        &[("每天", ""), ("天不亮", "拂晓前"), ("就起来", "便起身")],
        vec![
            t("渡口的船工"),
            del(EDITOR, "天不亮"),
            ins(EDITOR, "拂晓前"),
            t("便起身修补渔网。"),
        ],
    );
    assert_eq!(new, "渡口的船工天不亮便起身修补渔网。");
    assert!(held_back(&all[1]), "{all:?}");

    // 只有一条建议，两边是作者自己改的。
    let (all, new) = answers(
        HARBOR,
        &[("天不亮", "")],
        vec![
            t("渡口的船工天天"),
            del(EDITOR, "天不亮"),
            t("忙着修补渔网。"),
        ],
    );
    assert_eq!(new, "渡口的船工天天天不亮忙着修补渔网。");
    assert!(held_back(&all[0]), "{all:?}");
}

/// 开着修订把我们插的字整个划掉、没在那里另写字：只处理了一半，原字不丢。
#[test]
fn striking_out_our_insertion_keeps_the_words_we_would_delete() {
    for (quote, replacement) in [
        ("天不亮", "拂晓前"),
        ("每天天不亮就起来修补渔网。", "日日早起。"),
    ] {
        let from = HARBOR.find(quote).unwrap();
        let struck = Piece::Both(EDITOR.into(), "作者".into(), replacement.into());
        let pieces = vec![
            t(&HARBOR[..from]),
            del(EDITOR, quote),
            struck,
            t(&HARBOR[from + quote.len()..]),
        ];
        let (all, new) = answers(HARBOR, &[(quote, replacement)], pieces);
        assert_eq!(new, HARBOR);
        assert!(matches!(all[0], Answer::Kept | Answer::Unsure), "{all:?}");
    }
}

/// Word 删除个人信息以后，一条没处理的返稿不能说成已照改。
#[test]
fn a_manuscript_with_its_signatures_removed_is_not_taken_as_accepted() {
    for name in [Some("作者"), None] {
        let (case, mut document) = round_trip(&[LAMP, BRIDGE], |book| {
            book.suggest(0, "风从河面上吹过来。", "").body = Some("这句多了".into());
            book.suggest(0, "船工", "老周");
        });
        for one in &mut document.revisions {
            one.author = name.map(str::to_string);
        }
        for one in &mut document.comments {
            one.author = name.map(str::to_string);
        }
        let (report, new) = case.run(&document);
        assert_eq!(new, case.old, "{name:?}");
        for response in &report.responses {
            assert!(held_back(&response.answer), "{name:?} {response:?}");
        }
        for fate in &report.revisions {
            assert!(matches!(fate, RevisionFate::Unsettled { .. }), "{fate:?}");
        }
    }
}

/// 挨着的几条照账拼，同一段别处另改了字不连累它们。
#[test]
fn a_change_elsewhere_in_the_paragraph_does_not_blur_neighbouring_suggestions() {
    let old = "渡口的船工每天天不亮就起来修补渔网，太阳出来才回家吃饭。";
    let dawn = "就起来修补渔网，太阳出来才回家用饭。";
    // 加字的建议没有原文，说清加在哪个词前面。
    let run = |changes: &[(&str, &str, &str)], new: &str| {
        let mut case = Case::new(&[old, BRIDGE]);
        for &(at, quote, replacement) in changes {
            let from = old[..old.find(at).unwrap()].chars().count();
            let (mark, id) = (MarkId::random(), case.ids[0]);
            let row = suggested(mark, id, old, from, quote, replacement);
            case.ledger.push(row);
        }
        let (report, _) = case.run(&document(&[vec![t(new)], vec![t(BRIDGE)]], Vec::new()));
        let all = report.responses.into_iter().map(|one| one.answer);
        all.collect::<Vec<_>>()
    };
    let every = ("每天", "每天", "");
    let dawn_word = ("天不亮", "天不亮", "拂晓前");
    let all = run(&[every, dawn_word], &format!("渡口的船工拂晓前{dawn}"));
    assert_eq!(all, [Answer::Done, Answer::Done]);
    let always = ("天不亮", "", "总是");
    let all = run(&[every, always], &format!("渡口的船工总是天不亮{dawn}"));
    assert_eq!(all, [Answer::Done, Answer::Done]);
    let wind = ("就起来", "", "，顶着风，");
    let all = run(&[dawn_word, wind], &format!("渡口的船工每天拂晓前{dawn}"));
    assert_eq!(all, [Answer::Done, Answer::Kept]);
}

/// 短句改过、紧挨着又写了一句原样的：标记不带到抄的那一句上。
#[test]
fn a_short_sentence_typed_again_beside_the_original_does_not_take_its_mark() {
    let nod = "他点了点头。";
    let old = [HARBOR, BRIDGE, nod, SCHOOL];
    for (quote, replacement, pieces) in [
        // 建议没碰，修订还挂着。
        (
            "头",
            "脑袋",
            vec![
                vec![t(nod)],
                vec![
                    t("林嫂低下"),
                    del(EDITOR, "头"),
                    ins(EDITOR, "脑袋"),
                    t("。"),
                ],
            ],
        ),
        (
            "他点了点头",
            "林嫂没有应声",
            vec![vec![t(nod)], vec![t("林嫂没有应声。")]],
        ),
    ] {
        for apart in [false, true] {
            let mut case = Case::new(&old);
            let mark = MarkId::random();
            let from = nod[..nod.find(quote).unwrap()].chars().count();
            case.ledger = vec![suggested(mark, case.ids[2], nod, from, quote, replacement)];
            case.held = vec![held(mark, span(case.ids[2], nod, quote))];
            let new = match apart {
                false => [
                    vec![vec![t(HARBOR)], vec![t(BRIDGE)]],
                    pieces.clone(),
                    vec![vec![t(SCHOOL)]],
                ]
                .concat(),
                true => vec![
                    vec![t(HARBOR)],
                    pieces[0].clone(),
                    vec![t(BRIDGE)],
                    pieces[1].clone(),
                    vec![t(SCHOOL)],
                ],
            };
            let (report, _) = case.run(&document(&new, Vec::new()));
            let answer = &report.responses[0].answer;
            assert!(held_back(answer), "{quote} {apart} {answer:?}");
            let place = report.held[0].place;
            let typed = if apart { 1 } else { 2 };
            assert!(
                !matches!(place, Place::Kept(at) if at.paragraph == typed),
                "{quote} {apart} {place:?}"
            );
        }
    }
}

/// 改过的短对白并进前一段、旧稿里的前邻又挪走了：那句还在。
#[test]
fn a_line_merged_away_is_not_called_deleted_when_its_neighbour_moved() {
    let old = [HARBOR, SCHOOL, "算了吧。", BRIDGE, MARKET];
    let joined = format!("{HARBOR}“罢了吧。”");
    let new = [&*joined, BRIDGE, MARKET, SCHOOL];
    let report = suggesting(&old, 2, "算了", "罢了", &new);
    let answer = &report.responses[0].answer;
    assert!(
        matches!(answer, Answer::Done | Answer::Unsure),
        "{answer:?}"
    );
    assert_ne!(report.held[0].place, Place::Gone);
}

/// 短句照改以后，作者在附近又写了一句原样的：不说没有改。
#[test]
fn an_accepted_short_sentence_typed_again_nearby_is_not_called_untouched() {
    for (line, quote, replacement, done) in [
        ("他点了点头。", "点了点头", "应了一声", "他应了一声。"),
        ("天已经黑了。", "已经黑了", "擦黑", "天擦黑。"),
        ("老周没有说话。", "没有说话", "一声不响", "老周一声不响。"),
    ] {
        let old = [HARBOR, line, SCHOOL, MARKET, BRIDGE];
        for new in [
            [line, HARBOR, done, SCHOOL, MARKET, BRIDGE],
            [HARBOR, line, done, SCHOOL, MARKET, BRIDGE],
            [HARBOR, done, line, SCHOOL, MARKET, BRIDGE],
        ] {
            let report = suggesting(&old, 1, quote, replacement, &new);
            let answer = &report.responses[0].answer;
            assert!(
                matches!(answer, Answer::Done | Answer::Unsure),
                "{new:?} {answer:?}"
            );
            let place = report.held[0].place;
            assert!(!matches!(place, Place::Kept(_)), "{new:?} {place:?}");
        }
    }
}

/// 整本公开样书只改一成：没改、没挪、全书只有一份的段上，标记几乎全部给出新位置。
#[test]
fn marks_on_untouched_paragraphs_of_a_whole_book_keep_their_places() {
    let bytes = crate::word_export::sample("SampleBooks/luxun-nahan.docx");
    let book = import::open("呐喊.docx", &bytes).unwrap();
    let body: Vec<String> = book
        .document()
        .lay_out(View::Clean)
        .into_iter()
        .map(|one| one.text)
        .filter(|one| !one.trim().is_empty())
        .collect();
    let old: Vec<&str> = body.iter().map(String::as_str).collect();
    let mut case = Case::new(&old);
    let mut new: Vec<String> = Vec::new();
    let mut steady = Vec::new();
    for (at, one) in body.iter().enumerate() {
        match at % 33 {
            // 删掉。
            5 => continue,
            // 改字。
            8 | 18 | 28 => new.push(format!("又说{one}")),
            _ => {
                let long = one.chars().count() >= 2;
                if long && old.iter().filter(|other| *other == one).count() == 1 {
                    steady.push((at, new.len()));
                }
                new.push(one.clone());
            }
        }
        // 添一段。
        if at % 33 == 13 {
            new.push(format!("这一段是后来添上的第{at}处。"));
        }
    }
    for &(at, _) in &steady {
        let quote: String = body[at].chars().take(2).collect();
        let span = span(case.ids[at], &body[at], &quote);
        case.held.push(held(MarkId::random(), span));
    }
    let pieces: Vec<Vec<Piece>> = new.iter().map(|one| vec![t(one)]).collect();
    let (report, _) = case.run(&document(&pieces, Vec::new()));
    let mut lost = 0;
    for (carried, &(at, to)) in report.held.iter().zip(&steady) {
        match carried.place {
            Place::Kept(found) => assert_eq!(found.paragraph, to, "{at}"),
            _ => lost += 1,
        }
    }
    assert!(steady.len() > 500, "{}", steady.len());
    assert!(lost * 100 < steady.len(), "{lost}/{}", steady.len());
}
