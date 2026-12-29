//! 编辑推翻过的扣分依据，模型重写一次以后怎么算：分、推翻的标记、提不提示，一格一格列全。

use ai7_documents::calc::{Answer, Fine, Method, Note, Scored, change, score};
use ai7_protocol::ops::documents::{Grade, ScoreChange, ScoreEvidence};

use super::{KEYS, Words, crucial, e4, evidence, fresh, item, needs_rejudge, of, said};

const FIRST: &str = KEYS[0];

/// E-4 的答复，第一项换成这一档，依据是一条好的 1 号加这几条。
fn answer(grade: Grade, fine: Fine, deductions: &[ScoreEvidence]) -> Answer {
    let mut answer = e4();
    answer.items[0] = item(FIRST, grade, fine);
    answer.items[0].evidence.truncate(1);
    answer.items[0].evidence.extend_from_slice(deductions);
    answer
}

fn mark(scored: &Scored, number: u32, overruled: bool) -> Scored {
    let one = ScoreChange::Evidence {
        item: FIRST.to_owned(),
        number,
        overruled,
    };
    change(&Method::builtin(), scored, &[one]).unwrap()
}

fn rewrite(answer: &Answer, previous: &Scored) -> Scored {
    score(&Method::builtin(), answer, Some(previous))
}

fn computed(scored: &Scored) -> Option<u32> {
    of(scored, FIRST).computed
}

fn struck(scored: &Scored) -> Vec<u32> {
    let evidence = of(scored, FIRST).evidence.iter();
    let struck = evidence.filter(|one| one.overruled);
    struck.map(|one| one.number).collect()
}

fn unsure(scored: &Scored) -> Vec<u32> {
    let notes = scored.notes.iter();
    let numbers = notes.filter_map(|note| match note {
        Note::Unsure { item, number, .. } if item == FIRST => Some(*number),
        _ => None,
    });
    numbers.collect()
}

/// 原话对得怎样，2 号和 5 号各引的，说法相同的六格，说法不同的六格。
type Row<'a> = (
    &'a str,
    &'a [Words<'a>],
    &'a [Words<'a>],
    [&'a str; 6],
    [&'a str; 6],
);

/// 推翻过的 2 号 × 这一次的 5 号。
///
/// 上一版推翻 2 号以后重判得 140；这次模型给薄弱低位 60。格子里是分、5 号推翻了没有、
/// 有没有请编辑看它：140 是站得住的依据没变、照旧档，60 是多了一条算数的、照这次给的。
/// 六列先分 2 号这次还照原样列着没有，再分有没有别的一条和 2 号引同一句：
/// 没有；有一条是上一版就在、照原样列着的；有一条是这次新来的。
#[test]
fn every_way_a_struck_deduction_can_meet_a_new_one() {
    const LONG: Words = (2, 0, "他走了很久。他才三岁。");
    const ELSEWHERE: Words = (7, 0, "他今年才两岁。");
    let same_line = &[LONG][..];
    // 列：不在了 × 没有、旧的、新的；还在 × 没有、旧的、新的。
    let kept = [
        "140 推翻",
        "140 推翻",
        "60 推翻",
        "140 推翻",
        "140 推翻",
        "60 推翻",
    ];
    let looked = ["60 算数 看"; 6];
    let near = [
        "140 推翻 看",
        "140 推翻 看",
        "60 算数 看",
        "60 算数 看",
        "140 算数 看",
        "60 算数 看",
    ];
    let mut exact = near;
    // 新来的那条和 5 号都只对得上原话，排在前面的 5 号认走。
    exact[2] = "60 推翻 看";
    let blind = [
        "60 算数 看",
        "60 算数 看",
        "60 算数 看",
        "60 算数",
        "60 算数",
        "60 算数",
    ];
    let table: [Row; 8] = [
        ("一字不差", same_line, same_line, kept, exact),
        ("重叠", same_line, &[(2, 6, "他才三岁。后来呢")], kept, near),
        ("包含", same_line, &[(2, 6, "他才三岁。")], kept, near),
        (
            "两处只碰上一处",
            &[LONG, (5, 0, "他已成年。")],
            same_line,
            looked,
            looked,
        ),
        ("不沾边", same_line, &[ELSEWHERE], looked, ["60 算数"; 6]),
        ("这次没引", same_line, &[], looked, blind),
        ("那次没引", &[], &[ELSEWHERE], looked, blind),
        ("两次都没引", &[], &[], kept, blind),
    ];

    let rest = said(3, "结尾仓促", &[(9, 0, "天亮了。")]);
    let mut wrong = Vec::new();
    for (words, before, now, same, different) in table {
        for (says, row) in [
            ("年龄前后矛盾。", same),
            ("主角名字和前文不一样", different),
        ] {
            for (column, expected) in row.into_iter().enumerate() {
                let (listed, other) = (column >= 3, column % 3);
                let two = said(2, "年龄前后矛盾", before);
                let old_other = said(4, "渡河的日子对不上", before);
                let mut old = vec![two.clone(), rest.clone()];
                if other == 1 {
                    old.push(old_other.clone());
                }
                let first = fresh(&answer(Grade::Adequate, Fine::Low, &old));
                let stuck = mark(&first, 2, true);
                assert!(needs_rejudge(&stuck, FIRST));
                let settled = rewrite(&answer(Grade::Good, Fine::Low, &old), &stuck);
                assert_eq!((computed(&settled), unsure(&settled)), (Some(140), vec![]));

                let mut new = vec![said(5, says, now), rest.clone()];
                if listed {
                    new.insert(0, two);
                }
                match other {
                    1 => new.push(old_other),
                    2 => new.push(said(6, "这一段太长", before)),
                    _ => {}
                }
                let again = rewrite(&answer(Grade::Weak, Fine::Low, &new), &settled);
                let mut got =
                    computed(&again).map_or("没有分".to_owned(), |one| one.to_string());
                got += if struck(&again).contains(&5) {
                    " 推翻"
                } else {
                    " 算数"
                };
                got += if unsure(&again).contains(&5) {
                    " 看"
                } else {
                    ""
                };
                // 上一版就在、照原样列着的，编辑都见过，不提示。
                let seen = unsure(&again).iter().any(|one| *one < 5);
                if got != expected || seen {
                    wrong.push(format!("{words}，{says}，第 {} 列：{got}", column + 1));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// 推翻过的那条被引同一句的另一件事认走，原来的说法换了一处原话又回来。
#[test]
fn a_struck_statement_that_comes_back_on_another_sentence_is_pointed_out() {
    let (river, dawn) = ((2, 0, "他三岁那年独自渡河。"), (4, 0, "天亮了。"));
    let two = said(2, "年龄前后矛盾", &[river]);
    let three = said(3, "结尾仓促", &[dawn]);
    let taker = said(2, "主角名字和前文不一样", &[river]);
    let back = said(4, "年龄前后矛盾", &[(7, 0, "他今年才两岁。")]);
    for rest in [vec![three], vec![]] {
        let mut old = vec![two.clone()];
        old.extend(rest.clone());
        let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &old)), 2, true);
        assert_eq!(computed(&after), None);
        let mut new = vec![taker.clone()];
        new.extend(rest);
        new.push(back.clone());
        let again = rewrite(&answer(Grade::Weak, Fine::Low, &new), &after);
        assert_eq!((computed(&again), struck(&again)), (Some(60), vec![2]));
        // 认走的那条编辑没见过，回来的这条又扣了分，两条都要看。
        assert_eq!(unsure(&again), [2, 4]);
    }
}

/// 推翻过的改过一次，换了说法或者只少引了一截，再下一次原来的样子才回来，一样要提示。
/// 推翻以后有分没分都一样。
#[test]
fn a_struck_statement_is_remembered_after_it_was_reworded_or_requoted() {
    let line = (2, 0, "他走了很久。他才三岁。");
    let rest = said(3, "结尾仓促", &[]);
    let base = [said(2, "年龄前后矛盾", &[line]), rest.clone()];
    for (says, asked) in [("三岁写成了大人", vec![2]), ("年龄前后矛盾", vec![])] {
        let shorter = said(2, says, &[(2, 6, "他才三岁。")]);
        let changed = answer(Grade::Good, Fine::Low, &[shorter.clone(), rest.clone()]);
        for (caps, left) in [(vec![], None), (vec![crucial("q1", &[2])], Some(175))] {
            let mut base = answer(Grade::Good, Fine::High, &base);
            base.items[0].crucial = caps;
            let after = mark(&fresh(&base), 2, true);
            assert_eq!(computed(&after), left);
            let first = rewrite(&changed, &after);
            assert_eq!((struck(&first), unsure(&first)), (vec![2], asked.clone()));
            // 中间隔一次照抄的重写也不忘。
            let same = rewrite(&changed, &first);
            assert!(unsure(&same).is_empty());
            for back in [
                said(4, "年龄前后矛盾", &[(7, 0, "他今年才两岁。")]),
                // 原来那一条引过、后来不引了的一句。
                said(4, "这一句多余", &[(2, 0, "他走了很久。")]),
            ] {
                let next = [shorter.clone(), rest.clone(), back];
                let again = rewrite(&answer(Grade::Weak, Fine::Low, &next), &same);
                assert_eq!((struck(&again), unsure(&again)), (vec![2], vec![4]));
                assert_eq!(computed(&again), Some(60));
            }
        }
    }
}

/// 稿子改过，位置挪了、中间添了字、段拆开换了段号，推翻过的原话换个说法又来扣分，还是要提示。
/// 只有几个字碰巧一样的不提示。
#[test]
fn a_struck_quote_is_still_met_after_the_manuscript_was_changed() {
    let short = "他走了很久。他才三岁。";
    let long = "他走了很久。他才三岁。后来他独自渡河。";
    let rest = said(3, "结尾仓促", &[(9, 0, "天亮了。")]);
    for (before, now, met) in [
        // 段前加了三个字。
        (short, (2, 9, "他才三岁。后来他独自渡河。"), true),
        // 句子中间添了两个字。
        (short, (2, 0, "他走了很久很久。他才三岁。"), true),
        // 段拆开，后一半换了段号；引文跨过拆开的地方也一样。
        (short, (12, 0, short), true),
        (long, (12, 0, "他才三岁。后来他独自渡河。天亮了。"), true),
        // 同一段里连着四个字，别的段里连着八个字，少一个都不算。
        (short, (2, 40, "他才三岁的妹妹"), true),
        (short, (2, 40, "刚才三岁的妹妹"), false),
        (short, (12, 0, "走了很久，他才三岁的妹妹"), true),
        (short, (12, 0, "走了很久，他才三十"), false),
    ] {
        let old = [said(2, "年龄前后矛盾", &[(2, 0, before)]), rest.clone()];
        let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &old)), 2, true);
        let settled = rewrite(&answer(Grade::Good, Fine::Low, &old), &after);
        assert_eq!(computed(&settled), Some(140));
        let next = [rest.clone(), said(4, "三岁的孩子渡不了河", &[now])];
        let again = rewrite(&answer(Grade::Weak, Fine::Low, &next), &settled);
        assert_eq!((computed(&again), struck(&again)), (Some(60), vec![]));
        let expected = if met { vec![4] } else { vec![] };
        assert_eq!(unsure(&again), expected, "{before} {now:?}");
    }
}

/// 推翻过的那条已经不列了，留下的换个说法还是它自己，分不动；说法认不准，提一声。
#[test]
fn a_listed_deduction_is_recognised_before_one_that_is_gone() {
    let line = (2, 0, "他三岁那年独自渡河。");
    let base = [
        said(2, "年龄前后矛盾", &[line]),
        said(3, "渡河写得太快", &[line]),
    ];
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &base)), 2, true);
    let good = |says| answer(Grade::Good, Fine::Low, &[said(3, says, &[line])]);
    let alone = rewrite(&good("渡河写得太快"), &after);
    assert_eq!((computed(&alone), unsure(&alone)), (Some(140), vec![]));
    let mut lower = good("渡河这一段太赶");
    lower.items[0].grade = Some(Grade::Weak);
    let again = rewrite(&lower, &alone);
    assert_eq!((computed(&again), struck(&again)), (Some(140), vec![]));
    assert_eq!(unsure(&again), [3]);
}

/// 两条都像、又都列着的，先认推翻过的那条。
#[test]
fn of_two_listed_look_alikes_the_struck_one_is_recognised_first() {
    let line = (2, 0, "他三岁那年独自渡河。");
    let base = [
        said(2, "渡河写得太快", &[line]),
        said(3, "年龄前后矛盾", &[line]),
    ];
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &base)), 3, true);
    let one = answer(
        Grade::Weak,
        Fine::Low,
        &[said(2, "这么小的孩子过不了河", &[line])],
    );
    let again = rewrite(&one, &after);
    assert_eq!((struck(&again), unsure(&again)), (vec![2], vec![2]));
}

/// 引文重叠的，先认一字不差的，再认重叠最多的，和先后无关。
#[test]
fn overlapping_quotes_go_to_the_closest_deduction() {
    let long = (2, 0, "他走了很久。他才三岁。");
    let short = (2, 6, "他才三岁。");
    let base = [
        said(2, "这一段太长", &[long]),
        said(3, "年龄前后矛盾", &[short]),
    ];
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &base)), 2, true);
    let new = [
        said(4, "三岁写成了大人", &[short]),
        said(5, "拖沓", &[long]),
    ];
    let again = rewrite(&answer(Grade::Good, Fine::Low, &new), &after);
    assert_eq!(struck(&again), [5]);
    // 短的那句两条都包得住，一字不差的才是它。
    let again = rewrite(&answer(Grade::Good, Fine::Low, &new[..1]), &after);
    assert_eq!((struck(&again), unsure(&again)), (vec![], vec![4]));
    // 说法也一样的，还是认一字不差的那条。
    let twins = [said(2, "拖沓", &[long]), said(3, "拖沓", &[short])];
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &twins)), 2, true);
    let again = rewrite(&answer(Grade::Good, Fine::Low, &twins[1..]), &after);
    assert_eq!((struck(&again), unsure(&again)), (vec![], vec![]));

    // 甲推翻过，引第一、二句；乙引第二、三句。这次两条的边界都动了。
    let base = [
        said(2, "甲", &[(2, 0, "他走了很久。他才三岁。")]),
        said(3, "乙", &[(2, 6, "他才三岁。后来他独自渡河。")]),
    ];
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &base)), 2, true);
    let mut new = vec![
        said(4, "丙", &[(2, 7, "才三岁。后来他独自渡河。天亮了")]),
        said(5, "丁", &[(2, 1, "走了很久。他才")]),
    ];
    for _ in 0..2 {
        let again = rewrite(&answer(Grade::Good, Fine::Low, &new), &after);
        assert_eq!(struck(&again), [5]);
        assert_eq!(computed(&again), Some(140));
        new.reverse();
    }
}

/// 同样的字在别的段里是另一处；段前加了字、位置往后挪了，多抄少抄几个字也还是同一处。
#[test]
fn the_same_words_are_the_same_place_only_inside_one_paragraph() {
    let rest = said(3, "结尾仓促", &[]);
    let base = [said(2, "笑得没来由", &[(2, 0, "他笑了。")]), rest.clone()];
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &base)), 2, true);
    let next = |one| {
        rewrite(
            &answer(Grade::Good, Fine::Low, &[one, rest.clone()]),
            &after,
        )
    };
    // 只重合了一个句号的，也是另一处。
    for quote in [(5, 0, "他笑了。"), (2, 3, "。天亮了。")] {
        let elsewhere = next(said(2, "这一笔多余", &[quote]));
        assert_eq!((struck(&elsewhere), unsure(&elsewhere)), (vec![], vec![]));
    }
    // 整句的字都在，只是标点改过、位置也挪了：不当成同一条，但要提示。
    let marked = next(said(2, "这一笔多余", &[(2, 30, "他笑了！天亮了。")]));
    assert_eq!((struck(&marked), unsure(&marked)), (vec![], vec![2]));
    for quote in ["他笑了。天亮了。", "笑了"] {
        let moved = next(said(2, "笑得没来由", &[(2, 30, quote)]));
        assert_eq!(
            (struck(&moved), unsure(&moved)),
            (vec![2], vec![]),
            "{quote}"
        );
    }
}

/// 说法和原话都照旧、上一版就没推翻的那条，不因为旁边有推翻过的就反复提示。
#[test]
fn a_deduction_the_editor_left_standing_is_not_questioned_again() {
    let line = (2, 0, "他三岁那年独自渡河。");
    let base = [
        said(2, "年龄前后矛盾", &[line]),
        said(3, "渡河写得太快", &[line]),
    ];
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &base)), 2, true);
    for listed in [&base[..], &base[1..]] {
        let again = rewrite(&answer(Grade::Good, Fine::Low, listed), &after);
        assert!(unsure(&again).is_empty());
        assert_eq!(computed(&again), Some(140));
    }
}

/// 推翻封顶的依据还回来的分，同一档换个细位重写也不许动。
#[test]
fn points_returned_from_a_cap_do_not_move_with_the_fine_position() {
    let cited = [said(2, "甲", &[(2, 0, "他才三岁。")]), said(3, "乙", &[])];
    let mut capped = answer(Grade::Good, Fine::High, &cited);
    capped.items[0].crucial = vec![crucial("q1", &[2])];
    let first = fresh(&capped);
    assert_eq!(computed(&first), Some(135));
    let lifted = mark(&first, 2, true);
    assert_eq!(computed(&lifted), Some(175));
    for fine in [Fine::Low, Fine::Mid] {
        capped.items[0].fine = fine;
        assert_eq!(computed(&rewrite(&capped, &lifted)), Some(175), "{fine:?}");
        // 没推翻的，依据没变，细位照这次的。
        let mut plain = answer(Grade::Good, Fine::High, &cited);
        let old = fresh(&plain);
        plain.items[0].fine = fine;
        assert_ne!(computed(&rewrite(&plain, &old)), Some(175), "{fine:?}");
    }
}

/// 推翻与否只认编辑的，模型自己写上去的不算。
#[test]
fn the_model_cannot_strike_out_its_own_evidence() {
    let mut own = answer(Grade::Outstanding, Fine::Low, &[said(2, "甲", &[])]);
    own.items[0].crucial = vec![crucial("q1", &[2])];
    own.items[0].evidence[1].overruled = true;
    let first = fresh(&own);
    assert_eq!((computed(&first), struck(&first)), (Some(135), vec![]));
    let again = rewrite(&own, &first);
    assert_eq!((computed(&again), struck(&again)), (Some(135), vec![]));
}

/// 解开的只有一道封顶，推翻的另一条是还封着的那道所用的，不照模型原来的档。
#[test]
fn striking_the_evidence_of_a_cap_that_still_holds_lifts_nothing() {
    let cited = [2, 3, 4].map(|number| evidence(number, false));
    let mut twice = answer(Grade::Outstanding, Fine::Low, &cited);
    twice.items[0].crucial = vec![crucial("q1", &[2]), crucial("q2", &[3, 4])];
    let first = fresh(&twice);
    assert_eq!(computed(&first), Some(95));
    let one = mark(&first, 2, true);
    assert_eq!(computed(&one), Some(135));
    assert_eq!(computed(&mark(&one, 3, true)), None);
}

/// 推翻封顶的依据以后，中间有一次没列它，再列回来、撤回推翻，封顶照旧回来。
#[test]
fn the_record_keeps_what_one_rewrite_left_out() {
    let cited = [2, 3].map(|number| evidence(number, false));
    let mut capped = answer(Grade::Outstanding, Fine::Low, &cited);
    capped.items[0].crucial = vec![crucial("q1", &[2])];
    let lifted = mark(&fresh(&capped), 2, true);
    let without = answer(Grade::Outstanding, Fine::Low, &cited[1..]);
    let left_out = rewrite(&without, &lifted);
    assert_eq!(computed(&left_out), Some(180));
    let listed = rewrite(&capped, &left_out);
    assert_eq!((computed(&listed), struck(&listed)), (Some(180), vec![2]));
    assert_eq!(computed(&mark(&listed, 2, false)), Some(135));
}

/// 几条引文互相重叠、边界又都改过，对不上哪条是哪条的，也算依据没变：档照旧，分不丢。
#[test]
fn quotes_that_cross_each_other_keep_the_old_grade() {
    let old = [
        said(2, "甲", &[(2, 3, "渡河的那天早上风很大")]),
        said(3, "乙", &[(2, 3, "渡河")]),
    ];
    let new = [
        said(2, "丙", &[(2, 0, "他独自渡河的那天早")]),
        said(3, "丁", &[(2, 10, "风很大")]),
    ];
    // 封过顶的，封顶也照旧。
    for (caps, points) in [(vec![], 140), (vec![crucial("q1", &[2])], 135)] {
        let mut base = answer(Grade::Good, Fine::Low, &old);
        base.items[0].crucial = caps;
        let again = rewrite(&answer(Grade::Weak, Fine::Low, &new), &fresh(&base));
        assert_eq!(computed(&again), Some(points));
        assert!(again.notes.contains(&Note::Held {
            item: FIRST.to_owned(),
            offered: Grade::Weak,
        }));
    }
}

/// 同一句话上多列一条、少列一条都不算依据变了；推翻过的封顶依据撤回来，封顶照旧回来。
#[test]
fn listing_more_or_less_on_the_same_words_keeps_the_record() {
    let line = (3, 0, "他三岁那年独自渡河。");
    let cited = [
        evidence(2, false),
        said(3, "年龄前后矛盾", &[line]),
        said(4, "渡河写得太快", &[line]),
    ];
    let mut capped = answer(Grade::Outstanding, Fine::Low, &cited);
    capped.items[0].crucial = vec![crucial("q1", &[2])];
    let lifted = mark(&fresh(&capped), 2, true);
    assert_eq!(computed(&lifted), Some(180));
    let mut more = cited.to_vec();
    more.push(said(5, "这么小的孩子过不了河", &[line]));
    for listed in [&more[..], &cited[..2]] {
        let again = rewrite(&answer(Grade::Weak, Fine::Low, listed), &lifted);
        assert_eq!(computed(&again), Some(180));
        assert_eq!(computed(&mark(&again, 2, false)), Some(135));
    }
    // 真少了一处的，依据就变了。
    let fewer = rewrite(
        &answer(Grade::Weak, Fine::Low, &cited[..1]),
        &fresh(&capped),
    );
    assert_eq!(computed(&fewer), Some(60));
}

/// 重判时推翻过的那条没算进去：换细位不动分；撤回来要重判，哪怕旁边有一条引同一句的算进去了。
#[test]
fn a_rejudged_item_remembers_what_was_left_out_of_it() {
    let line = (2, 0, "他三岁那年独自渡河。");
    let says = |two, three| [said(2, two, &[line]), said(3, three, &[line])];
    let base = says("年龄前后矛盾", "渡河写得太快");
    let after = mark(&fresh(&answer(Grade::Adequate, Fine::Low, &base)), 2, true);
    let rejudged = rewrite(&answer(Grade::Good, Fine::Low, &base), &after);
    assert_eq!(computed(&rejudged), Some(140));
    let higher = rewrite(&answer(Grade::Good, Fine::High, &base), &rejudged);
    assert_eq!(computed(&higher), Some(140));
    let reworded = says("三岁写成了大人", "渡河这一段太赶");
    let reworded = rewrite(&answer(Grade::Good, Fine::Low, &reworded), &rejudged);
    assert_eq!(
        (computed(&reworded), struck(&reworded)),
        (Some(140), vec![2])
    );
    for scored in [rejudged, reworded] {
        let back = mark(&scored, 2, false);
        assert_eq!(computed(&back), None);
        assert!(needs_rejudge(&back, FIRST));
    }
}

/// 提示过的每一条：哪一项，几号。
fn asked(scored: &Scored) -> Vec<(&str, u32)> {
    let notes = scored.notes.iter();
    let asked = notes.filter_map(|note| match note {
        Note::Unsure { item, number, .. } => Some((item.as_str(), *number)),
        _ => None,
    });
    asked.collect()
}

const OTHER: &str = KEYS[2];

#[test]
fn a_legacy_overrule_keeps_its_origin_and_notice_until_handled() {
    let method = Method::builtin();
    let old = said(2, "年龄前后矛盾", &[(2, 0, "他才三岁。")]);
    let one = all_good(2, std::slice::from_ref(&old));
    let legacy = Scored::from_sheet(fresh(&one).sheet);
    let struck = strike_in(&method, &legacy, OTHER, 2, true);
    let mut renamed = Method::builtin();
    renamed.items[2].key = "structure".into();
    let mut reply = one.clone();
    reply.items[2].key = "structure".into();
    let moved = score(&renamed, &reply, Some(&struck));
    let note = moved.pending.first().expect("请编辑看一眼");
    let Note::Unsure {
        item,
        number,
        prior,
        current,
    } = note
    else {
        panic!("需要来历")
    };
    assert_eq!((item.as_str(), *number), ("structure", 2));
    assert_eq!((prior[0].item.as_str(), prior[0].number), (OTHER, Some(2)));
    assert_eq!(prior[0].cited.says, old.says);
    assert_eq!(current.says, old.says);
    let edited = change(
        &renamed,
        &moved,
        &[ScoreChange::Score {
            item: FIRST.into(),
            score: Some(100),
        }],
    )
    .unwrap();
    let again = score(&renamed, &reply, Some(&edited));
    assert_eq!(again.pending, moved.pending);
    let mut handled = again.clone();
    handled.acknowledge(note);
    assert!(handled.pending.is_empty());
    let unlisted = again.states.iter().find(|one| one.key == OTHER).unwrap();
    let chosen = unlisted.rejected.first().unwrap();
    let recalled = ai7_documents::calc::withdraw_rejected(&renamed, &again, OTHER, chosen).unwrap();
    assert!(
        recalled
            .states
            .iter()
            .find(|one| one.key == OTHER)
            .unwrap()
            .rejected
            .is_empty()
    );
    let back = rewrite(&one, &recalled);
    assert!(!of(&back, OTHER).evidence[1].overruled);
}

/// 五项都是优秀低位，`at` 那一项的依据是一条好的 1 号加这几条。
fn all_good(at: usize, deductions: &[ScoreEvidence]) -> Answer {
    let mut answer = e4();
    for one in &mut answer.items {
        one.grade = Some(Grade::Good);
    }
    answer.items[at].evidence.truncate(1);
    answer.items[at].evidence.extend_from_slice(deductions);
    answer
}

fn strike_in(method: &Method, scored: &Scored, item: &str, number: u32, overruled: bool) -> Scored {
    let one = ScoreChange::Evidence {
        item: item.to_owned(),
        number,
        overruled,
    };
    change(method, scored, &[one]).unwrap()
}

/// “结构”那一项里推翻过的，重写时换到“文学品质”下面又来扣分：说法或者原话碰得上的要提示，
/// 不替编辑在这一项里也推翻。
#[test]
fn a_struck_deduction_listed_under_another_item_is_pointed_out() {
    let builtin = Method::builtin();
    let line = (2, 0, "他走了很久。他才三岁。");
    let two = said(2, "年龄前后矛盾", &[line]);
    let rest = said(3, "结尾仓促", &[(9, 0, "天亮了。")]);
    let first = fresh(&all_good(2, &[two.clone(), rest.clone()]));
    let after = strike_in(&builtin, &first, OTHER, 2, true);
    let mut praise = said(4, "年龄前后矛盾", &[line]);
    praise.good = true;
    // “结构”那一项这次照样列着、不列了、改了说法和引文，都一样。
    let shorter = said(2, "三岁写成了大人", &[(2, 6, "他才三岁。")]);
    for left in [
        vec![two, rest.clone()],
        vec![rest.clone()],
        vec![shorter, rest],
    ] {
        let kept = rewrite(&all_good(2, &left), &after);
        // 有时中间隔一次重写才换过去。
        for previous in [&after, &kept] {
            for (one, met) in [
                (said(4, "年龄前后矛盾", &[line]), true),
                (said(4, "这么小的孩子走不了夜路", &[line]), true),
                (said(4, "年龄前后矛盾。", &[(7, 0, "他今年才两岁。")]), true),
                (said(4, "年龄前后矛盾", &[]), true),
                // 稿子改过，换了段号。
                (
                    said(4, "这一句多余", &[(12, 3, "他走了很久。他才三岁。")]),
                    true,
                ),
                (said(4, "对白太长", &[(7, 0, "他今年才两岁。")]), false),
                (said(4, "全书没交代凶器去向", &[]), false),
                (praise.clone(), false),
            ] {
                let mut moved = all_good(2, &left);
                moved.items[0].grade = Some(Grade::Weak);
                moved.items[0].evidence.push(one.clone());
                let again = rewrite(&moved, previous);
                let expected = if met { vec![(FIRST, 4)] } else { vec![] };
                let here = asked(&again).into_iter().filter(|one| one.0 == FIRST);
                assert_eq!(here.collect::<Vec<_>>(), expected, "{one:?}");
                assert_eq!((computed(&again), struck(&again)), (Some(60), vec![]));
                // 照抄的下一次，编辑见过了，不反复提示。
                assert_eq!(asked(&rewrite(&moved, &again)), vec![]);
            }
        }
    }
}

/// 同一处硬伤两项里都写着，只推翻了其中一项的：另一项照原样列着的那条编辑见过，不提示，照样扣分。
#[test]
fn the_same_deduction_left_standing_in_another_item_is_not_questioned() {
    let two = said(2, "年龄前后矛盾", &[(2, 0, "他才三岁。")]);
    let mut both = all_good(2, std::slice::from_ref(&two));
    both.items[0].evidence = both.items[2].evidence.clone();
    let after = strike_in(&Method::builtin(), &fresh(&both), OTHER, 2, true);
    let again = rewrite(&both, &after);
    assert_eq!((asked(&again), struck(&again)), (vec![], vec![]));
    assert_eq!(computed(&again), Some(140));
    // 说法改了的，认得出是它自己，可是也碰得上推翻过的，要提示。
    both.items[0].evidence[1].says = "三岁写成了大人".to_owned();
    assert_eq!(asked(&rewrite(&both, &after)), [(FIRST, 2)]);
}

/// 换了评估方案，这一项改了代号或者没有了，推翻过的也不忘：在新的项里碰得上的要提示，
/// 隔几次重写也一样；换回来还是推翻的。
#[test]
fn a_struck_deduction_is_remembered_through_a_change_of_method() {
    let builtin = Method::builtin();
    let mut renamed = Method::builtin();
    renamed.name = "本社方案".to_owned();
    renamed.items[2].key = "structure".to_owned();
    let mut fewer = renamed.clone();
    fewer.items.remove(2);

    let line = (2, 0, "他走了很久。他才三岁。");
    let two = said(2, "年龄前后矛盾", &[line]);
    let rest = said(3, "结尾仓促", &[(9, 0, "天亮了。")]);
    let listed = all_good(2, &[two.clone(), rest.clone()]);
    let first = fresh(&listed);
    let after = strike_in(&builtin, &first, OTHER, 2, true);
    let shorter = said(2, "三岁写成了大人", &[(2, 6, "他才三岁。")]);
    let reworded = rewrite(&all_good(2, &[shorter, rest.clone()]), &after);
    let gone = rewrite(&all_good(2, std::slice::from_ref(&rest)), &after);
    let under = |method: &Method, mut answer: Answer| {
        if method.items.len() < answer.items.len() {
            answer.items.remove(2);
        }
        for (item, spec) in answer.items.iter_mut().zip(&method.items) {
            item.key.clone_from(&spec.key);
        }
        answer
    };
    let mut elsewhere = all_good(2, std::slice::from_ref(&rest));
    elsewhere.items[0]
        .evidence
        .push(said(4, "年龄前后矛盾", &[line]));

    // 换方案的时候，那一条正列着、已经不列了、列着改过的样子。改过的换回来认得出，说法对不上，要问。
    let changed = vec![(OTHER, 2)];
    for (old, on_return) in [(&after, vec![]), (&gone, vec![]), (&reworded, changed)] {
        let same = score(&renamed, &under(&renamed, listed.clone()), Some(old));
        assert_eq!(asked(&same), [("structure", 2)]);
        assert!(!of(&same, "structure").evidence[1].overruled);
        assert_eq!(of(&same, "structure").computed, Some(140));

        for method in [&renamed, &fewer] {
            let quiet = under(method, all_good(2, std::slice::from_ref(&rest)));
            let mut last = score(method, &quiet, Some(old));
            assert_eq!(asked(&last), vec![]);
            for _ in 0..2 {
                last = score(method, &quiet, Some(&last));
                assert_eq!(asked(&last), vec![]);
            }
            let moved = score(method, &under(method, elsewhere.clone()), Some(&last));
            assert_eq!(asked(&moved), [(FIRST, 4)]);
            assert!(struck(&moved).is_empty());
            // 换回来，在原来那一项里还是推翻的。
            let back = score(&builtin, &listed, Some(&last));
            assert!(of(&back, OTHER).evidence[1].overruled);
            assert_eq!(asked(&back), on_return);
        }
    }

    // 撤回了推翻的，换方案以后不提示。
    let taken_back = strike_in(&builtin, &after, OTHER, 2, false);
    let same = score(&renamed, &under(&renamed, listed), Some(&taken_back));
    assert_eq!(asked(&same), vec![]);
}

/// 不该提示的：说的是优点、旁边没有推翻过的、换了说法但认得出是没推翻的那一条。
#[test]
fn nothing_is_pointed_out_without_a_struck_deduction_nearby() {
    let line = (2, 0, "他三岁那年独自渡河。");
    let base = [
        said(2, "渡河写得太快", &[line]),
        said(3, "全书没交代凶器去向", &[]),
    ];
    let first = fresh(&answer(Grade::Good, Fine::Low, &base));
    let reworded = [said(2, "渡河这一段太赶", &[line]), base[1].clone()];
    let again = rewrite(&answer(Grade::Good, Fine::Low, &reworded), &first);
    assert_eq!((struck(&again), unsure(&again)), (vec![], vec![]));

    // 推翻的是没引原话的 3 号，这次不列了；2 号认得出是它自己。
    let after = mark(&first, 3, true);
    let again = rewrite(&answer(Grade::Good, Fine::Low, &reworded[..1]), &after);
    assert_eq!((struck(&again), unsure(&again)), (vec![], vec![]));

    // 推翻的是 2 号，这次同一句话、同样的字当优点写。
    let after = mark(&first, 2, true);
    let mut praise = base[0].clone();
    praise.good = true;
    let again = rewrite(&answer(Grade::Good, Fine::Low, &[praise]), &after);
    assert_eq!((struck(&again), unsure(&again)), (vec![], vec![]));
}

/// 一字不差列了两遍的，推翻其中哪一遍都还有一遍算数，分不动；照样重写也不动。
#[test]
fn striking_one_of_two_identical_entries_changes_nothing() {
    let twins = [evidence(2, false), {
        let mut twin = evidence(2, false);
        twin.number = 3;
        twin
    }];
    let base = answer(Grade::Good, Fine::Mid, &twins);
    for number in [2, 3] {
        let after = mark(&fresh(&base), number, true);
        assert_eq!(computed(&after), Some(155), "{number}");
        let again = rewrite(&base, &after);
        assert_eq!(computed(&again), Some(155), "{number}");
        // 两遍都推翻了才要重判。
        assert_eq!(computed(&mark(&after, 5 - number, true)), None);
    }
}
