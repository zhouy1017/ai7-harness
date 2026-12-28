//! 一条条问的分成几批：复审候选、核矛盾、专项查词、报告里核评分依据。重新分批以后，有一条还没有下落的都拦得住；
//! 一条也不一样的两批各走各的。

use ai7_protocol::{
    ids::{AttemptId, MarkId},
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        order::{Work, WorkOrder},
        standard::ReviewStandard,
        status::{Denial, SendOutcome},
        terms::Operator,
    },
};
use ai7_runtime::{
    gate::text_digest,
    guard::{Answered, Piece, Through},
};

use super::desk::{Desk, denied, go, receipt, span, through};

const LINE: &str = "甲模型";

/// 只拿这几样来问。
fn asking(mut piece: Piece, read: impl IntoIterator<Item = Seen>) -> Piece {
    let decisive = |read| Input {
        read,
        weight: Weight::Decisive,
    };
    piece.read = read.into_iter().map(decisive).collect();
    piece
}

fn candidate(at: usize) -> Seen {
    Seen::Result {
        result: ResultRef::Artifact {
            artifact: format!("候选{at}"),
        },
        digest: text_digest("候选的内容"),
    }
}

fn word(word: &str) -> Seen {
    Seen::Word {
        word: word.into(),
        digest: text_digest("全部命中"),
    }
}

fn fact(name: &str, says: &str) -> Seen {
    Seen::Fact {
        fact: name.into(),
        digest: text_digest(says),
    }
}

/// 开一张这类工作的单，问模型的那一步用这个算子。
fn open(desk: &Desk, work: fn(ReviewStandard) -> Work, op: Operator) -> WorkOrder {
    desk.open_as(4, |order| {
        order.work = work(order.work.standard().unwrap().clone());
        let step = order.steps.iter_mut().find(|one| one.id == "find").unwrap();
        step.op = op;
    })
}

/// 第几批，问第几条到第几条。每两条引同一段原文。
fn batch(desk: &Desk, order: &WorkOrder, place: u32, first: usize, last: usize) -> Piece {
    let piece = desk.window(order, place, first / 2, last / 2);
    asking(piece, (first..=last).map(candidate))
}

fn no_text(piece: Piece) -> Piece {
    Piece {
        spans: vec![],
        ..piece
    }
}

#[track_caller]
fn waits<T: std::fmt::Debug>(answered: Answered<T>, on: AttemptId) {
    assert!(
        matches!(answered, Answered::Wait { attempt } if attempt == on),
        "{answered:?}"
    );
}

#[track_caller]
fn collects<T: std::fmt::Debug>(answered: Answered<T>, from: AttemptId) {
    assert!(
        matches!(answered, Answered::Collect { attempt } if attempt == from),
        "{answered:?}"
    );
}

fn sends(desk: &Desk) -> i64 {
    desk.count("SELECT count(*) FROM attempts WHERE stage <> 'cancelled'")
}

fn recheck(standard: ReviewStandard) -> Work {
    Work::Recheck { standard }
}

fn reconcile(standard: ReviewStandard) -> Work {
    Work::Reconcile { standard }
}

fn scan(standard: ReviewStandard) -> Work {
    Work::Scan { standard }
}

fn report(standard: ReviewStandard) -> Work {
    Work::Report { standard }
}

fn close_check(standard: ReviewStandard) -> Work {
    Work::CloseCheck { standard }
}

/// 前一批发出去了，软件关掉以前以后各来问一遍：`held` 的都拦得住，`free` 的都照发。
fn holds(
    work: fn(ReviewStandard) -> Work,
    op: Operator,
    make: impl Fn(&Desk, &WorkOrder) -> (Piece, Vec<Piece>, Vec<Piece>),
) {
    let mut desk = Desk::new();
    let (line, other) = (through(LINE), through("乙模型"));
    let order = open(&desk, work, op);
    let (before, held, free) = make(&desk, &order);
    let sent = desk.send(&before, &line).attempt();
    for (at, piece) in held.iter().enumerate() {
        println!("{:?} 在路上，该等的第 {at} 种", order.work.kind());
        waits(desk.look(piece, &line), sent);
        waits(desk.register(piece, &other), sent);
    }
    let all_free = |desk: &Desk| {
        for (at, piece) in free.iter().enumerate() {
            println!("{:?} 照发的第 {at} 种", order.work.kind());
            go(desk.look(piece, &line));
        }
    };
    all_free(&desk);
    desk.restart();
    for (at, piece) in held.iter().enumerate() {
        println!("{:?} 不明，该挂起的第 {at} 种", order.work.kind());
        // 收拾以前以后一样。
        assert_eq!(denied(desk.look(piece, &line)), Denial::ResultUnknown);
        assert_eq!(denied(desk.register(piece, &other)), Denial::ResultUnknown);
        let mut agreed = piece.clone();
        agreed.agreed = vec![sent];
        assert_eq!(denied(desk.look(&agreed, &line)), Denial::ResultUnknown);
    }
    all_free(&desk);
    assert_eq!(sends(&desk), 1);
}

/// 前几批漏了几条，剩下的候选重新分批：成员和窗号都挪了，沾着一条就等、就挂起。
#[test]
fn candidates_in_new_batches_are_held_with_their_old_one() {
    let make = |desk: &Desk, order: &WorkOrder| {
        let held = vec![
            batch(desk, order, 0, 4, 11),
            batch(desk, order, 2, 8, 14),
            batch(desk, order, 0, 15, 19),
            // 这一回不给原文，还是那几条。
            no_text(batch(desk, order, 2, 8, 9)),
            // 内容改过，还是那一条。
            asking(
                desk.window(order, 0, 9, 9),
                [Seen::Result {
                    result: ResultRef::Artifact {
                        artifact: "候选8".into(),
                    },
                    digest: text_digest("改过的内容"),
                }],
            ),
        ];
        let free = vec![
            batch(desk, order, 0, 0, 7),
            batch(desk, order, 2, 16, 19),
            // 引的原文都在那一批里，问的是另外几条。
            Piece {
                spans: desk.window(order, 0, 4, 7).spans,
                ..batch(desk, order, 2, 16, 19)
            },
        ];
        (batch(desk, order, 1, 8, 15), held, free)
    };
    holds(recheck, Operator::LlmJudgeBatch, make);
    holds(recheck, Operator::LlmRunSkill, make);
    // 别的工作里分批判定的那一步也一样。
    holds(report, Operator::LlmJudgeBatch, make);
    holds(close_check, Operator::LlmJudgeBatch, make);
}

/// 核矛盾不读正文，换了批照样认得出。两批凭的是同一条事实，核的是不同的几处，不算沾着。
#[test]
fn conflicts_in_new_batches_are_held_with_their_old_one() {
    let conflicts = |names: &[&str]| -> Vec<Seen> {
        let conflict = |name: &&str| Seen::Result {
            result: ResultRef::Conflict {
                conflict: (*name).into(),
            },
            digest: text_digest("两处对不上"),
        };
        names.iter().map(conflict).collect()
    };
    holds(reconcile, Operator::LlmRunSkill, |desk, order| {
        let piece = |place, names: &[&str]| {
            let read = conflicts(names).into_iter();
            asking(
                no_text(desk.window(order, place, 0, 0)),
                read.chain([fact("林舟/3", "三十岁")]),
            )
        };
        (
            piece(0, &["一", "二", "三"]),
            vec![piece(1, &["三", "四"]), piece(2, &["二"])],
            vec![piece(1, &["四", "五"])],
        )
    });
}

/// 专项一窗窗地找词：词和地方都沾着才算同一处。
#[test]
fn words_in_new_windows_are_held_with_their_old_one() {
    holds(scan, Operator::LlmRunSkill, |desk, order| {
        let piece = |place, words: &[&str], first, last| {
            let read = words.iter().map(|one| word(one));
            asking(desk.window(order, place, first, last), read)
        };
        let gone = Seen::NotFound {
            word: "渡船".into(),
        };
        (
            piece(0, &["怀表", "渡船"], 0, 4),
            vec![
                piece(1, &["渡船", "灯"], 3, 7),
                piece(2, &["怀表"], 4, 4),
                // 当时搜到了、现在搜不到了，查的还是那个词。
                asking(desk.window(order, 1, 2, 5), [gone]),
            ],
            vec![piece(1, &["灯"], 3, 7), piece(1, &["怀表", "渡船"], 5, 9)],
        )
    });
}

/// 规则分几批查的也一样：停用了一条、换了窗号，查的还有那几条，就拦着；新启用的另成一批，照发。中途改了简报、
/// 多了一条豁免，还是那一步在问那几段。
#[test]
fn rules_in_new_batches_are_held_with_their_old_one() {
    holds(close_check, Operator::LlmRunSkill, |desk, order| {
        let piece = |place, rules: &[&str], first, last| Piece {
            rules: rules.iter().map(|one| text_digest(one)).collect(),
            ..desk.window(order, place, first, last)
        };
        let brief = Seen::Brief {
            digest: text_digest("改过的简报"),
        };
        let exempt = Seen::Exemption {
            mark: MarkId::random(),
            digest: text_digest("这里就这样写"),
        };
        (
            piece(0, &["年份", "书名号", "晓得"], 0, 4),
            vec![
                piece(1, &["年份", "书名号"], 3, 7),
                asking(piece(1, &["年份", "书名号", "晓得"], 3, 7), [brief, exempt]),
            ],
            vec![
                piece(1, &["破折号"], 0, 4),
                piece(1, &["年份", "书名号"], 5, 9),
            ],
        )
    });
}

/// 把那一次的应答取来存下，再来问。
fn take(desk: &Desk, piece: &Piece, line: &Through, attempt: AttemptId) {
    collects(desk.look(piece, line), attempt);
    collects(desk.register(piece, line), attempt);
    desk.keep(piece, attempt, None);
}

fn key_sent(desk: &Desk, attempt: AttemptId) -> i64 {
    desk.count(&format!(
        "SELECT count(*) FROM attempts WHERE stage <> 'cancelled'
            AND send_key = (SELECT send_key FROM attempts WHERE id = '{attempt}')"
    ))
}

/// 报告里分批核评分依据，两批各核各的几条：第 0 批答了还没有取用，第 1 批不必替它取，也不等它。哪一批的应答都
/// 用得上，一次也不多发。
#[test]
fn batches_of_a_report_do_not_stand_in_each_others_way() {
    for quoting in [true, false] {
        let mut desk = Desk::new();
        let line = through(LINE);
        let order = open(&desk, report, Operator::LlmJudgeBatch);
        // 引的原文有一段是一样的，或者两批都不给原文。
        let make = |desk: &Desk, place, first| {
            let piece = asking(
                desk.window(&order, place, 3, 5),
                (first..first + 8).map(candidate),
            );
            if quoting { piece } else { no_text(piece) }
        };
        let (zero, one) = (make(&desk, 0, 0), make(&desk, 1, 8));
        let sent = desk.send(&zero, &line).attempt();
        go(desk.look(&one, &line));
        desk.receive(sent, receipt(SendOutcome::Completed));
        desk.restart();
        let other = desk.done(&one, &line);
        take(&desk, &zero, &line, sent);
        assert_eq!((key_sent(&desk, sent), sends(&desk)), (1, 2));

        // 存下以后各用各的，谁也拿不到另一批的答案；没有问过的第三批照发。
        for (piece, kept) in [(&zero, sent), (&one, other)] {
            let reused = desk.register(piece, &line);
            assert!(
                matches!(&reused, Answered::Reuse { artifact, .. } if *artifact == kept.to_string()),
                "{reused:?}"
            );
        }
        let third = go(desk.look(&make(&desk, 2, 16), &line));
        assert!(third.old.is_none() && third.not_reused.is_none());
    }
}

/// 分批判定的一步问的是那几条，不是那几段：引的原文别的批都读过了，也不当成核过，不裁成只剩没有读过的几段。
#[test]
fn a_batch_is_not_trimmed_by_the_paragraphs_it_quotes() {
    let desk = Desk::new();
    let line = through(LINE);
    let order = open(&desk, close_check, Operator::LlmJudgeBatch);
    let quoting = |place, last, items: [usize; 2]| {
        asking(desk.window(&order, place, 0, last), items.map(candidate))
    };
    desk.done(&quoting(0, 8, [0, 1]), &line);
    go(desk.look(&quoting(1, 8, [2, 3]), &line));
    go(desk.look(&quoting(1, 9, [0, 1]), &line));
}

/// 前一批答了没有取用，软件重启过、又重新分了批：取得来、存得成，说得出那一批问的是哪几条，不用把它们再问一遍。
#[test]
fn an_answer_for_an_old_batch_is_taken_by_a_new_one() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let order = open(&desk, recheck, Operator::LlmJudgeBatch);
    let old = batch(&desk, &order, 0, 0, 7);
    let sent = desk.send(&old, &line).attempt();
    waits(desk.look(&batch(&desk, &order, 0, 4, 11), &line), sent);
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    let new = batch(&desk, &order, 0, 4, 11);
    take(&desk, &new, &line, sent);
    let read = "SELECT input FROM result_inputs WHERE input_kind = 'result' ORDER BY input";
    let candidates: Vec<_> = (0..8).map(|at| format!("artifact/候选{at}")).collect();
    assert_eq!(desk.all(read), candidates);
    // 去掉答了的那几条再来。
    go(desk.look(&batch(&desk, &order, 0, 8, 11), &line));
    // 一条也不沾的那一批，从头到尾都不用管它。
    assert_eq!(sends(&desk), 1);
}

/// 查的词是稿件里的字，发送账里只有摘要。来取的手里有那几个词，才叫它取；缺一个，那一次凭的是什么就写不全，
/// 不叫它取。
#[test]
fn the_ledger_never_spells_out_the_words() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let order = open(&desk, scan, Operator::LlmRunSkill);
    let asks = |desk: &Desk, words: &[&str], last| {
        let person = Seen::Person {
            name: "周家二姐".into(),
            digest: text_digest("她的全部事实"),
        };
        let words = words.iter().map(|one| word(one));
        asking(desk.window(&order, 0, 0, last), words.chain([person]))
    };
    let sent = desk.send(&asks(&desk, &["怀表", "渡船"], 4), &line);
    let sent = sent.attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    for written in desk.all("SELECT body FROM repeat_guard_keys UNION SELECT route FROM attempts") {
        for never in ["怀表", "渡船", "周家"] {
            assert!(!written.contains(never), "{written}");
        }
    }
    go(desk.look(&asks(&desk, &["渡船", "灯"], 5), &line));
    take(&desk, &asks(&desk, &["渡船", "灯", "怀表"], 5), &line, sent);
    let read = "SELECT input_kind || ' ' || input FROM result_inputs
        WHERE input_kind IN ('word', 'person') ORDER BY input";
    assert_eq!(
        desk.all(read),
        ["person 周家二姐", "word 怀表", "word 渡船"]
    );
}

/// 应答存下以后重启，凭的事实变了：叫取的一定存得成，存下的写明凭的是那时候的事实。
#[test]
fn an_answer_resting_on_older_facts_can_still_be_kept() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(1);
    let resting = |desk: &Desk, says| asking(desk.whole(&order), [fact("林舟/3", says)]);
    let sent = desk.send(&resting(&desk, "三十岁"), &line).attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    let now = resting(&desk, "三十一岁");
    take(&desk, &now, &line, sent);
    let rested = "SELECT lower(hex(digest)) FROM result_inputs WHERE input_kind = 'fact'";
    assert_eq!(desk.all(rested), [text_digest("三十岁").to_string()]);
    // 和别的旧结论一样，先在本机比过，才说得出要不要重问。
    let Answered::Refused { refused, old } = desk.register(&now, &line) else {
        panic!("还没有比过");
    };
    assert_eq!(refused.denial, Denial::StaleResult);
    assert_eq!(old, Some(sent.to_string()));
    desk.compared(sent, "redo");
    go(desk.look(&now, &line));
    assert_eq!(sends(&desk), 1);
}

/// 应答存下以后稿件改过、分窗也换了：照样存得成。存下的是那时候的那几段，依据的是那时候的那一版。
#[test]
fn an_answer_about_the_older_draft_can_still_be_kept() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let mut order = desk.open(2);
    let before = desk.window(&order, 0, 0, 4);
    let sent = desk.send(&before, &line).attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    let version = desk.version;
    desk.edit(2, "第二天，渡船来了。");
    order.grant.version = desk.version;
    take(&desk, &desk.window(&order, 1, 2, 7), &line, sent);
    assert_eq!(
        desk.all("SELECT version FROM artifacts"),
        [version.to_string()]
    );
    let read = "SELECT lower(hex(digest)) FROM result_inputs WHERE input_kind = 'paragraph'";
    let read = desk.all(read);
    assert_eq!(read.len(), 5);
    for para in &before.draft[..5] {
        assert!(read.contains(&para.text.to_string()));
    }
    // 改过的那一段没有核过，别的几段算。
    desk.compared(sent, "update");
    let Answered::Narrow { spans } = desk.register(&desk.window(&order, 0, 0, 4), &line) else {
        panic!("只剩改过的那一段");
    };
    let draft = desk.draft();
    assert_eq!(spans, [span(&draft, (2, 0), (2, u32::MAX))]);
}

#[test]
fn report_batch_and_skill_make_distinct_materials() {
    let desk = Desk::new();
    let line = through(LINE);
    let ask = |op| asking(desk.whole(&open(&desk, report, op)), (0..8).map(candidate));
    let batch = ask(Operator::LlmJudgeBatch);
    let skill = ask(Operator::LlmRunSkill);
    let first = desk.done(&batch, &line);
    let second = desk.done(&skill, &line);
    assert_ne!(first, second);
    assert!(
        matches!(desk.look(&skill, &line), Answered::Reuse { artifact, .. } if artifact == second.to_string())
    );
}
