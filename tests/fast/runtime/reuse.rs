//! 以前做成的什么时候照用，改了稿以后怎么放行，剩下的只发哪几处。

use ai7_protocol::{
    ids::{AttemptId, ParagraphId},
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        keys::Vote,
        order::{GapWhy, Span, Work, WorkOrder},
        status::{Denial, SendOutcome},
        terms::{Artifact, Operator},
    },
};
use ai7_runtime::{
    gate::{Change, text_digest},
    guard::{self, Answered, Piece, Updating},
};

use super::desk::{Desk, denied, go, receipt, request, span, through};

const LINE: &str = "甲模型";

#[track_caller]
fn reuses<T: std::fmt::Debug>(answered: Answered<T>, artifact: AttemptId) {
    let same = matches!(&answered, Answered::Reuse { artifact: found, .. } if *found == artifact.to_string());
    assert!(same, "{answered:?}");
}

/// 拦下了，说的是哪一份旧结果。
#[track_caller]
fn stale<T: std::fmt::Debug>(answered: Answered<T>, artifact: AttemptId) {
    match answered {
        Answered::Refused { refused, old } => {
            assert_eq!(refused.denial, Denial::StaleResult);
            assert_eq!(old, Some(artifact.to_string()));
        }
        other => panic!("{other:?}"),
    }
}

/// 照改动更新那一份：改的是第几段，从什么改成了现在这样。
fn updating(desk: &Desk, piece: &mut Piece, old: AttemptId, changed: &[(usize, &str)]) {
    let draft = desk.draft();
    let change = |&(at, before): &(usize, &str)| Change {
        paragraph: draft[at].id,
        before: Some(text_digest(before)),
        after: Some(draft[at].text),
    };
    let result = ResultRef::Artifact {
        artifact: old.to_string(),
    };
    piece.update = Some(Updating {
        old: vec![(result, text_digest("[]"))],
        changes: changed.iter().map(change).collect(),
    });
}

/// 换任务、换模型、换账号都直接用；换了问的话、换了一票、编辑要重做的，再发。
#[test]
fn the_same_question_is_answered_once() {
    let desk = Desk::new();
    let line = through(LINE);
    let asking = |words: &str| {
        let words = words.to_owned();
        desk.whole(&desk.open_as(1, |order| order.asked = Some(words)))
    };
    let done = desk.done(&asking("林舟的怀表去哪儿了？"), &line);
    let same = asking("林舟的怀表去哪儿了？");
    reuses(desk.look(&same, &through("乙模型")), done);
    reuses(desk.register(&same, &through("乙模型")), done);
    // 第二问拿不到第一问的答案。
    go(desk.look(&asking("船几点来？"), &line));
    let mut second = same.clone();
    second.vote = Vote::FIRST.next().unwrap();
    go(desk.look(&second, &line));
    let mut redo = same.clone();
    redo.redo = true;
    assert!(
        go(desk.look(&redo, &line)).resends == Some(done),
        "同一把键，写明替哪一次"
    );
}

/// 稿件改过以后，照比下来的那一档放行；还没有比过的不放，也不当成核过的。
#[test]
fn after_an_edit_each_verdict_opens_its_own_door() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let done = desk.done(&desk.whole(&desk.open(1)), &line);
    let before = desk.texts[4].clone();
    desk.edit(4, "第四天，渡船来了。");
    let piece = desk.whole(&desk.open(1));
    // 还没有比过：先在本机比，不花钱。
    stale(desk.register(&piece, &line), done);

    desk.compared(done, "keep");
    reuses(desk.register(&piece, &line), done);

    desk.compared(done, "redo");
    let open = go(desk.look(&piece, &line));
    assert_eq!(open.not_reused.unwrap().denial, Denial::StaleResult);

    // 该更新的：原样来问，只剩改过的那一段要发；带着旧结论和改动来的，另是一把键。
    desk.compared(done, "update");
    let draft = desk.draft();
    let Answered::Narrow { spans } = desk.register(&piece, &line) else {
        panic!("没有改过的九段还算核过");
    };
    assert_eq!(spans, [span(&draft, (4, 0), (4, u32::MAX))]);
    let mut update = piece.clone();
    updating(&desk, &mut update, done, &[(4, &before)]);
    let open = go(desk.look(&update, &line));
    assert_eq!((open.resends, open.old), (None, Some(done.to_string())));
    let keys = |piece: &Piece| piece.keys(&line).unwrap().result;
    assert_ne!(keys(&update), keys(&piece));
    let updated = desk.done(&update, &line);
    // 同一次更新不做第二遍；更新出来的对着的就是现在这一版，原样来问也用它。
    reuses(desk.register(&update, &through("乙模型")), updated);
    reuses(desk.register(&piece, &line), updated);

    // 又改了一稿，以前比的不作数。
    desk.compared(done, "keep");
    desk.edit(5, "第五天，渡船也来了。");
    stale(desk.register(&desk.whole(&desk.open(1)), &line), updated);
}

/// 改稿以后原样再问，不当成“只改了几段”去裁；没有改过的那几窗照旧直接用。
#[test]
fn untouched_windows_are_reused_as_they_are() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(2);
    let (first, second) = (desk.window(&order, 0, 0, 4), desk.window(&order, 1, 5, 9));
    let done = [desk.done(&first, &line), desk.done(&second, &line)];
    desk.edit(2, "第二天，渡船来了。");
    let order = desk.open(2);
    // 同一章的两窗，各找各的旧结论。
    stale(desk.register(&desk.window(&order, 0, 0, 4), &line), done[0]);
    reuses(desk.register(&desk.window(&order, 1, 5, 9), &line), done[1]);
    // 只问改过的那一段：整窗的旧结论顶替不了它，照发。
    desk.compared(done[0], "update");
    let only = desk.window(&order, 0, 2, 2);
    assert!(go(desk.look(&only, &line)).old.is_none());
}

/// 中间插了一段：旧结论还是这一处的，可是新插的那一段没有查过，不能当成没有变。
#[test]
fn an_inserted_paragraph_is_a_change() {
    let mut desk = Desk::new();
    let line = through(LINE);
    desk.save_version();
    let done = desk.done(&desk.whole(&desk.open(1)), &line);
    // 照着输入表比，十段都没有变。
    let place = "SELECT place + 1 FROM paragraphs WHERE id = '段0-4'";
    desk.sql(&format!(
        "INSERT INTO paragraphs (id, manuscript, place, text) VALUES ('段0-10', '稿0', ({place}), '船上下来一个人。')"
    ));
    desk.texts.push("船上下来一个人。".into());
    desk.version = ai7_protocol::ids::VersionId::random();
    desk.compared(done, "keep");
    let order = desk.open(1);
    let mut piece = desk.whole(&order);
    // 新插的排在第四段后面。
    let new = piece.draft.pop().unwrap();
    piece.draft.insert(5, new);
    piece.spans = vec![span(&piece.draft, (0, 0), (10, u32::MAX))];
    let Answered::Narrow { spans } = desk.register(&piece, &line) else {
        panic!("新插的那一段没有查过");
    };
    assert_eq!(spans, [span(&piece.draft, (5, 0), (5, u32::MAX))]);
    piece.update = Some(Updating {
        old: vec![(
            ResultRef::Artifact {
                artifact: done.to_string(),
            },
            text_digest("[]"),
        )],
        changes: vec![Change {
            paragraph: new.id,
            before: None,
            after: Some(new.text),
        }],
    });
    assert_eq!(go(desk.look(&piece, &line)).old, Some(done.to_string()));
}

/// 那时候就有、只是没有问的那一段，不算新插的：小一点的旧结论顶替不了大一点的一处。那一版没有存下来、
/// 说不清的，也不算。
#[test]
fn a_smaller_place_does_not_answer_for_a_bigger_one() {
    for saved in [true, false] {
        let desk = Desk::new();
        let line = through(LINE);
        if saved {
            desk.save_version();
        }
        let order = desk.open(2);
        desk.done(&desk.window(&order, 0, 0, 1), &line);
        // 三段里两段核过了，还剩三分之一，照发。
        let open = go(desk.look(&desk.window(&order, 1, 0, 2), &line));
        assert!(open.old.is_none(), "{saved}");
    }
}

/// 编辑要全部重读的整份发，这个任务刚核过的几段也不减；整包撤回了的，它核过的地方不算核过。
#[test]
fn some_things_are_never_trimmed() {
    let desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(3);
    desk.done(&desk.window(&order, 0, 0, 8), &line);
    let mut ask = desk.whole(&order);
    let trimmed = desk.look(&ask, &line);
    assert!(matches!(trimmed, Answered::Narrow { .. }), "{trimmed:?}");
    let mut now = desk.now();
    now.revoked.insert("整包".into());
    go(guard::look(&desk.store().read().unwrap(), &ask, &line, &now).unwrap());
    ask.redo = true;
    go(desk.look(&ask, &line));
}

/// 比下来照用的，里面找到的那几条说的位置也要还指得准；指不准的不照用，改掉、舍弃了的不管。
#[test]
fn a_kept_result_must_still_point_somewhere() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let done = desk.done(&desk.whole(&desk.open(1)), &line);
    desk.sql(&format!(
        "INSERT INTO findings (id, task, step, work, category, version, paragraph, range_start, range_end,
                quote, reason, sureness, low, mechanical)
            SELECT '找到的', task, step, 'close_check', 'typo', version, '段0-4', 0, 3, '第4天', '自拟', 'likely', 0, 0
            FROM artifacts WHERE id = '{done}'"
    ));
    desk.edit(5, "第五天，渡船来了。");
    desk.compared(done, "keep");
    let piece = desk.whole(&desk.open(1));
    reuses(desk.look(&piece, &line), done);
    // 引的那几个字没有了。
    desk.edit(4, "渡船没有来。");
    desk.compared(done, "keep");
    let piece = desk.whole(&desk.open(1));
    let open = go(desk.look(&piece, &line));
    assert_eq!(open.old, Some(done.to_string()));
    assert_eq!(open.not_reused.unwrap().why, Some(GapWhy::Unplaced {}));
    desk.sql("UPDATE findings SET fate = 'dropped'");
    reuses(desk.look(&piece, &line), done);
}

/// 存结果要拿登记时的那两把键；没有答完的存不成结果，写到上限的要说写完了哪几处。
#[test]
fn only_its_own_answer_becomes_a_result() {
    let desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(2);
    let (piece, other) = (desk.window(&order, 0, 0, 4), desk.window(&order, 1, 5, 9));
    let keep = |attempt, piece: &Piece, checked: Option<Vec<Span>>| {
        let keys = piece.keys(&line).unwrap();
        let version = piece.order.grant.version;
        desk.store().run(move |write| {
            let made = guard::Made {
                kind: Artifact::FindingList,
                version,
                seen: &[],
                body: "[]",
                checked: checked.as_deref(),
            };
            guard::keep(write, attempt, &keys, &made)
        })
    };
    let answered = desk.send(&piece, &line).attempt();
    // 回执还没有存下。
    keep(answered, &piece, None).unwrap_err();
    desk.receive(answered, receipt(SendOutcome::Completed));
    keep(answered, &other, None).unwrap_err();
    keep(answered, &piece, Some(piece.spans.clone())).unwrap_err();
    let unknown = desk.send(&other, &line).attempt();
    desk.receive(unknown, receipt(SendOutcome::Unknown));
    keep(unknown, &other, None).unwrap_err();
    assert_eq!(desk.count("SELECT count(*) FROM artifacts"), 0);
    assert_eq!(keep(answered, &piece, None).unwrap(), answered.to_string());
}

/// 选了同一段里的两句，分别改写：各是一件事，改了第一句，第二句的旧结论不串给它。
#[test]
fn two_sentences_of_one_paragraph_are_two_questions() {
    let mut desk = Desk::with(&["渡口的灯还亮着。船来了，没有人下来。", "天亮了。"]);
    let line = through(LINE);
    let rewrite = |order: &mut WorkOrder| {
        let standard = order.work.standard().unwrap().clone();
        order.work = Work::RewriteSelection { standard };
        let step = order.steps.iter_mut().find(|one| one.id == "find").unwrap();
        step.op = Operator::LlmRunSkill;
    };
    let chosen = |desk: &Desk, from: u32, to: u32| {
        let order = desk.open_as(1, rewrite);
        let mut piece = desk.window(&order, 0, 0, 0);
        piece.spans = vec![span(&piece.draft, (0, from), (0, to))];
        piece
    };
    let first = desk.done(&chosen(&desk, 0, 8), &line);
    let second = desk.done(&chosen(&desk, 8, 18), &line);
    reuses(desk.register(&chosen(&desk, 0, 8), &line), first);
    reuses(desk.register(&chosen(&desk, 8, 18), &line), second);
    // 多选一个字，是另一处。
    assert!(go(desk.look(&chosen(&desk, 0, 9), &line)).old.is_none());
    // 别的段改了，两把键都不变，照样各用各的。
    desk.edit(1, "天还没有亮。");
    reuses(desk.register(&chosen(&desk, 0, 8), &line), first);
    // 这一段改了：哪一句对着哪一句说不清，都另问。
    desk.edit(0, "渡口的灯灭了。船来了，没有人下来。");
    for (from, to) in [(0, 7), (7, 17)] {
        assert!(go(desk.look(&chosen(&desk, from, to), &line)).old.is_none());
    }
}

/// 同一把结果键下有好几份：给还算数的那一份，不是最近的那一份。
#[test]
fn among_several_results_the_one_that_still_counts_is_used() {
    let desk = Desk::new();
    let line = through(LINE);
    let piece = desk.whole(&desk.open(1));
    let first = desk.done(&piece, &line);
    let mut again = desk.whole(&desk.open(1));
    again.redo = true;
    let second = desk.done(&again, &line);
    reuses(desk.look(&piece, &line), second);
    desk.sql(&format!(
        "DROP TRIGGER tasks_keep; UPDATE tasks SET bundle = '退掉的' WHERE id = '{}'",
        again.order.task
    ));
    let mut now = desk.now();
    now.revoked.insert("退掉的".into());
    let store = desk.store();
    reuses(
        guard::look(&store.read().unwrap(), &piece, &line, &now).unwrap(),
        first,
    );
    now.revoked.insert("整包".into());
    let open = go(guard::look(&store.read().unwrap(), &piece, &line, &now).unwrap());
    assert_eq!(open.not_reused.unwrap().denial, Denial::RolledBack);
}

/// 来源过期了的不再用。隔了很久原样再做的一份，从它自己那次算起。
#[test]
fn an_expired_source_is_asked_again() {
    let desk = Desk::new();
    let line = through(LINE);
    let mut piece = desk.whole(&desk.open(1));
    let now = desk.now();
    piece.valid_until = Some(now.at + 1000);
    let done = desk.done(&piece, &line);
    reuses(desk.look(&piece, &line), done);
    let store = desk.store();
    let look = |after: i64| {
        let mut later = now.clone();
        later.at += after;
        guard::look(&store.read().unwrap(), &piece, &line, &later).unwrap()
    };
    reuses(look(900), done);
    let open = go(look(1001));
    assert_eq!(open.not_reused.unwrap().denial, Denial::StaleResult);
    assert_eq!(open.resends, Some(done));
    // 五百秒以后原样再做了一份。
    desk.sql(&format!(
        "DROP TRIGGER attempts_forward; UPDATE attempts SET at = at + 500 WHERE id = '{done}'"
    ));
    reuses(look(1400), done);
    go(look(1501));
}

/// 核过的减掉：不到两成新的只发新的，全核过的不发，多的照发。
#[test]
fn only_what_was_not_checked_goes_out() {
    let desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(4);
    let first = desk.done(&desk.window(&order, 0, 0, 4), &line);
    let whole = desk.whole(&order);
    let half = desk.register(&desk.window(&order, 1, 0, 9), &line);
    // 还剩一半，照整窗发。登记了一次，取消掉。
    go(half).cancel(&desk.store()).unwrap();
    let second = desk.done(&desk.window(&order, 1, 5, 8), &line);
    let Answered::Narrow { spans } = desk.register(&whole, &line) else {
        panic!("只剩一段没有核过");
    };
    let draft = desk.draft();
    assert_eq!(spans, [span(&draft, (9, 0), (9, u32::MAX))]);
    let rest = Piece {
        spans,
        ..desk.window(&order, 2, 9, 9)
    };
    let third = desk.done(&rest, &line);
    let Answered::Covered { artifacts } = desk.register(&whole, &line) else {
        panic!("都核过了");
    };
    let mut all = [first, second, third].map(|one| one.to_string());
    let mut found = artifacts;
    all.sort_unstable();
    found.sort_unstable();
    assert_eq!(found, all);
    // 编辑要全部重读的，不裁。
    let redo = desk.open(1);
    let mut redo = desk.whole(&redo);
    redo.redo = true;
    go(desk.look(&redo, &line));
}

/// 写到上限的：写完的几段存下，原样再问不行，只补缺的那几处。
#[test]
fn a_cut_off_answer_is_only_filled_in() {
    let desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(2);
    let piece = desk.whole(&order);
    let sent = desk.send(&piece, &line).attempt();
    desk.receive(sent, receipt(SendOutcome::Truncated));
    let collected = desk.register(&piece, &line);
    assert!(matches!(collected, Answered::Collect { attempt } if attempt == sent));
    // 写完了三段，第四段写了一半。
    let draft = desk.draft();
    let written = vec![span(&draft, (0, 0), (3, 5))];
    desk.keep(&piece, &line, sent, Some(written));
    let Answered::Refused { refused, old } = desk.register(&piece, &line) else {
        panic!("原样再问也是半截");
    };
    assert_eq!(refused.denial, Denial::AlreadyDone);
    assert!(matches!(refused.why, Some(GapWhy::Refused { .. })) && old.is_none());
    let store = desk.store();
    let checked = guard::progress(&store.read().unwrap(), &order, &draft, &desk.now()).unwrap();
    let left = checked.left(&draft, &piece.spans).unwrap();
    assert_eq!(
        left,
        [span(&draft, (3, 0), (9, u32::MAX))],
        "写了一半的那一段不算"
    );
    let rest = Piece {
        spans: left,
        ..desk.window(&order, 1, 0, 0)
    };
    desk.done(&rest, &line);
    let checked = guard::progress(&store.read().unwrap(), &order, &draft, &desk.now()).unwrap();
    assert!(checked.left(&draft, &piece.spans).unwrap().is_empty());
    let weights =
        "SELECT weight || ' ' || count(*) FROM result_inputs WHERE input_kind = 'paragraph'
        GROUP BY result, weight
        ORDER BY (SELECT rowid FROM artifacts WHERE id = result_inputs.result), weight";
    assert_eq!(
        desk.all(weights),
        ["decisive 3", "reference 7", "decisive 7"]
    );
}

/// 只作参考的变了，照用旧结果，说得出变的是哪一样；决定性的变了不照用。
#[test]
fn a_changed_reference_is_noted_and_reused() {
    let desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(1);
    let with = |weight, notes: &str| {
        let mut piece = desk.whole(&order);
        let read = Seen::Fact {
            fact: "条目/1".into(),
            digest: text_digest(notes),
        };
        piece.read = vec![Input { read, weight }];
        piece
    };
    let done = desk.done(&with(Weight::Reference, "林舟，三十岁"), &line);
    let Answered::Reuse { artifact, differs } =
        desk.register(&with(Weight::Reference, "林舟，三十一岁"), &line)
    else {
        panic!("只作参考的变了，不重做");
    };
    assert_eq!(artifact, done.to_string());
    assert!(matches!(&differs[..], [Seen::Fact { fact, .. }] if fact == "条目/1"));
    let Answered::Reuse { differs, .. } =
        desk.register(&with(Weight::Reference, "林舟，三十岁"), &line)
    else {
        panic!("一样的");
    };
    assert!(differs.is_empty());
    stale(
        desk.register(&with(Weight::Decisive, "林舟，三十一岁"), &line),
        done,
    );
}

/// 结果不明以后换了分窗、改了稿：两把键都变了，可是同一步在沾着的地方还没有处理，照样挂着。
#[test]
fn an_unknown_result_is_not_washed_off_by_new_windows_or_edits() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(3);
    let lost = desk.send(&desk.window(&order, 0, 0, 4), &line).attempt();
    desk.receive(lost, receipt(SendOutcome::Unknown));
    let hangs = |desk: &Desk, piece: &Piece| {
        assert_eq!(
            denied(desk.register(piece, &through("乙模型"))),
            Denial::ResultUnknown
        );
        let mut agreed = piece.clone();
        agreed.agreed = vec![lost];
        go(desk.look(&agreed, &line));
    };
    // 换了分窗：沾着的挂起，不沾着的照发。
    hangs(&desk, &desk.window(&order, 1, 3, 6));
    go(desk.look(&desk.window(&order, 1, 5, 9), &line));
    // 改了稿。
    desk.edit(0, "第零天，渡船来了。");
    let mut order = order;
    order.grant.version = desk.version;
    hangs(&desk, &desk.window(&order, 0, 0, 4));
    hangs(&desk, &desk.window(&order, 2, 0, 0));
    // 同一步里别的窗问的是另一件事，各等各的；还是这一窗，问的事变了也挂着。
    let voted = |place| {
        let mut piece = desk.window(&order, place, 0, 4);
        piece.vote = Vote::FIRST.next().unwrap();
        piece
    };
    go(desk.look(&voted(1), &line));
    hangs(&desk, &voted(0));
    // 编辑同意以后重发，发成了：核过的地方直接用它的结果。沾着的别的地方，要一直带着编辑同意过的那几次来，
    // 键变了，表里记不下是谁替了谁。
    let mut agreed = desk.window(&order, 0, 0, 4);
    agreed.agreed = vec![lost];
    let done = desk.done(&agreed, &line);
    reuses(desk.look(&desk.window(&order, 2, 0, 0), &line), done);
    hangs(&desk, &desk.window(&order, 1, 3, 6));
}

/// 读过哪几段，照输入表找得到，也只有那几段的；材料记着哪个模型、什么标签、正文的摘要。
#[test]
fn inputs_name_the_paragraphs_that_were_read() {
    let desk = Desk::new();
    let line = through(LINE);
    let piece = desk.window(&desk.open(1), 0, 2, 4);
    let done = desk.done(&piece, &line);
    let read = "SELECT input FROM result_inputs WHERE input_kind = 'paragraph' ORDER BY input";
    let ids: Vec<ParagraphId> = desk
        .all(read)
        .iter()
        .map(|id| id.parse().unwrap())
        .collect();
    assert_eq!(
        ids,
        desk.draft()[2..5]
            .iter()
            .map(|one| one.id)
            .collect::<Vec<_>>()
    );
    let whole = format!(
        "SELECT (SELECT count(*) FROM result_inputs WHERE result = '{done}') || ' ' || model || ' ' || tags || ' '
            || lower(hex(digest)) FROM artifacts"
    );
    let digest = text_digest("[]");
    // 三段正文，另有审阅标准。
    assert_eq!(
        desk.all(&whole),
        [format!("4 甲模型 [\"derived_summary\"] {digest}")]
    );
}

/// 发送账里记得下是哪一步、走哪条线路、问的是哪几处；没有账号，没有任务号，也没有稿件里的字。
#[test]
fn the_ledger_says_what_was_asked_without_the_words() {
    let desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(1);
    let piece = desk.window(&order, 0, 1, 3);
    let permit = go(desk.register(&piece, &line));
    let sent = permit.depart(&desk.store(), &line, &request(), 0).unwrap();
    assert_eq!(sent.step(), format!("{}/check-1/find/0", order.task));
    assert_eq!(sent.through(), &line);
    let spans: Vec<Span> = piece.spans;
    let store = desk.store();
    let body: String = store
        .read()
        .unwrap()
        .query_row("SELECT body FROM repeat_guard_keys", [], |row| row.get(0))
        .unwrap();
    let body: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(body["key"]["spans"], serde_json::to_value(&spans).unwrap());
    let text = body.to_string();
    for never in [
        order.task.to_string(),
        line.route.account.to_string(),
        "渡船".into(),
    ] {
        assert!(!text.contains(&never), "{never}");
    }
}
