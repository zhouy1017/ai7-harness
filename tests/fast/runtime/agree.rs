//! 轻门的判断和发送账的登记，穷举对照：两边各写了一遍“能不能再发”，说法不一就是错。
//!
//! 以前至多发过两次，每一次可能停在哪里、用的是不是同一个模型、写没写明替前一次、发它的进程在不在，都来一遍；
//! 再问一次，分同一个模型和另一个模型、同一个任务和另一个任务、编辑同意过重发没有、旧结果作废了没有。
//!
//! 1. 轻门放行的，照它说的登记，表一定收。
//! 2. 另一个模型的在途请求、本机应答、已存半截和过期的同意，表不能替轻门把关。
//! 3. 有结果不明、还没有处理的，表的视图和轻门说的一样。
//! 4. 上一个进程没收尾的，收拾以前和收拾以后，轻门说的一样。
//! 5. 从库里取出来判的，和照手里这份历史直接判的一样。
//! 6. 同一步换了分窗、重新分了批再问，两把键都变了，表一概肯收，全靠轻门：问到过一样的，没有收尾的一样等着、
//!    挂起、先取用；不沾着的正常发，但不能带着别的请求的重发同意。

use ai7_protocol::{
    ids::{AttemptId, TaskId},
    ops::findings::Standing,
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        order::Work,
        status::{AttemptStage, Denial, SendOutcome, UnknownWhy},
    },
};
use ai7_runtime::{
    gate::{Answer, Ask, Kept, Keys, Sent, Verdict, decide, send_text, text_digest},
    guard::{self, Answered, Now, Open, Piece, Through},
};
use ai7_store::queue::Write;
use rusqlite::{Connection, params};

use AttemptStage::{Cancelled, MaybeSent, Received, Registered};

use super::desk::{Desk, go, through};

/// 以前的一次外发，停在哪里。
#[derive(Debug, Clone, Copy)]
struct Past {
    other_model: bool,
    /// 登记时写着替第一次重发。
    again: bool,
    stage: AttemptStage,
    outcome: Option<SendOutcome>,
    answer: Answer,
    gone: bool,
}

/// 一次外发能停在的每一种样子：没收尾的分进程在不在，有应答的分取用了没有。
fn every_ending() -> Vec<Past> {
    let one = |stage, outcome, answer, gone| Past {
        other_model: false,
        again: false,
        stage,
        outcome,
        answer,
        gone,
    };
    let mut all = vec![one(Cancelled, None, Answer::Unread, false)];
    for stage in [Registered, MaybeSent] {
        all.extend([false, true].map(|gone| one(stage, None, Answer::Unread, gone)));
    }
    for outcome in SendOutcome::ALL {
        let answers: &[Answer] = match outcome {
            SendOutcome::Completed | SendOutcome::Truncated => &[
                Answer::Unread,
                Answer::Taken,
                Answer::Malformed,
                Answer::Passed,
            ],
            _ => &[Answer::Unread],
        };
        let received = |answer: &Answer| one(Received, Some(outcome), *answer, false);
        all.extend(answers.iter().map(received));
    }
    assert_eq!(all.len(), 1 + 4 + 5 + 8);
    all
}

/// 至多两次的全部历史。第一次没有可替的。
fn histories() -> Vec<Vec<Past>> {
    let mut all = vec![vec![]];
    for first in every_ending() {
        for other_model in [false, true] {
            let first = Past {
                other_model,
                ..first
            };
            all.push(vec![first]);
            for second in every_ending() {
                for (other_model, again) in
                    [(false, false), (false, true), (true, false), (true, true)]
                {
                    all.push(vec![
                        first,
                        Past {
                            other_model,
                            again,
                            ..second
                        },
                    ]);
                }
            }
        }
    }
    all
}

/// 一个场面：两个任务、两个模型，问的是同一件事。
struct Scene {
    other_task: bool,
    pieces: [Piece; 2],
    lines: [Through; 2],
    /// 走哪个模型的两把键，两个任务都一样。
    keys: [Keys; 2],
    now: Now,
    /// 早就不在了的那个进程。
    gone: String,
    /// 第一个任务的这一步，历史都是它发的。
    step: String,
}

/// 和 `register` 登记时写的一样。
fn insert(
    write: &Connection,
    id: AttemptId,
    key: &str,
    resends: Option<AttemptId>,
    (step, process): (&str, &str),
) -> rusqlite::Result<usize> {
    let sql =
        "INSERT INTO attempts (id, send_key, number, resends, step, process, stage, route, sent)
         VALUES (?1, ?2, (SELECT count(*) + 1 FROM attempts WHERE send_key = ?2), ?3, ?4, ?5,
            'registered', '{}', '[]')";
    let resends = resends.map(|id| id.to_string());
    let mut query = write.prepare_cached(sql)?;
    query.execute(params![id.to_string(), key, resends, step, process])
}

impl Scene {
    fn key(&self, other_model: bool) -> String {
        send_text(&self.keys[usize::from(other_model)].send)
    }

    /// 照这段历史往表里记。表不收的，不会有这种历史。
    fn lay(&self, write: &Connection, history: &[Past]) -> rusqlite::Result<Option<Vec<Sent>>> {
        let mut sent: Vec<Sent> = Vec::new();
        for past in history {
            let id = AttemptId::random();
            let resends = past.again.then(|| sent[0].attempt);
            let process = if past.gone {
                self.gone.clone()
            } else {
                self.now.process.to_string()
            };
            let key = self.key(past.other_model);
            if insert(write, id, &key, resends, (&self.step, &process)).is_err() {
                return Ok(None);
            }
            self.settle(write, id, past)?;
            sent.push(Sent {
                attempt: id,
                task: self.pieces[0].order.task,
                same_send: !past.other_model,
                stage: past.stage,
                outcome: past.outcome,
                why: (past.outcome == Some(SendOutcome::Unknown)).then_some(UnknownWhy::NoEnding),
                sender_gone: past.gone,
                resends,
                answer: past.answer,
            });
        }
        Ok(Some(sent))
    }

    /// 往前走到它停下的地方。
    fn settle(&self, write: &Connection, id: AttemptId, past: &Past) -> rusqlite::Result<()> {
        let id = id.to_string();
        let run = |sql: &str| write.prepare_cached(sql)?.execute([&id]).map(drop);
        match past.stage {
            Registered => return Ok(()),
            Cancelled => return run("UPDATE attempts SET stage = 'cancelled' WHERE id = ?1"),
            MaybeSent | Received => run("UPDATE attempts SET stage = 'maybe_sent' WHERE id = ?1")?,
        }
        let Some(outcome) = past.outcome else {
            return Ok(());
        };
        let outcome = serde_json::to_value(outcome).unwrap();
        write
            .prepare_cached(
                "UPDATE attempts SET stage = 'received', outcome = ?2, receipt = '{}',
                    why = CASE WHEN ?2 = 'unknown' THEN '\"no_ending\"' END WHERE id = ?1",
            )?
            .execute([&id, outcome.as_str().unwrap()])?;
        let task = self.pieces[0].order.task.to_string();
        let noted = match past.answer {
            Answer::Unread => return Ok(()),
            Answer::Malformed => "unusable",
            Answer::Passed => "forgiven",
            Answer::Taken => {
                return write
                    .prepare_cached(
                        "INSERT INTO artifacts (id, task, step, kind, result_key, version, tags, digest, body)
                            SELECT ?1, ?2, ?3, 'finding_list', key.result_key, ?4, '[]', x'01', '[]'
                            FROM attempts JOIN repeat_guard_keys AS key ON key.key = send_key WHERE id = ?1",
                    )?
                    .execute([&id, &task, &self.step, &self.pieces[0].order.grant.version.to_string()])
                    .map(drop);
            }
        };
        write
            .prepare_cached(
                "INSERT INTO failure_counts (scope, what, times) VALUES (?1, ?2 || ' ' || ?3, 1)",
            )?
            .execute([&task, noted, &id])
            .map(drop)
    }
}

/// 再问的这一次。
#[derive(Debug, Clone, Copy)]
struct Next {
    other_model: bool,
    other_task: bool,
    agreed: bool,
    void: bool,
}

/// 再问一次的每一种。历史里没有结果不明的，同意重发过没有都一样；没有做成的，旧结果作废没有也一样：不重复跑。
fn every_next(sent: &[Sent], other_task: bool) -> impl Iterator<Item = Next> {
    let unclear = |one: &Sent| {
        one.outcome == Some(SendOutcome::Unknown) || (one.stage == MaybeSent && one.sender_gone)
    };
    let unclear = sent.iter().any(unclear);
    let taken = sent.iter().any(|one| one.answer == Answer::Taken);
    let every = (0..8).map(move |at| Next {
        other_model: at & 1 != 0,
        other_task,
        agreed: at & 2 != 0,
        void: at & 4 != 0,
    });
    every.filter(move |next| (unclear || !next.agreed) && (taken || !next.void))
}

/// 轻门的答复，只留要对照的。
fn told(answered: &Answered<Open>) -> String {
    match answered {
        Answered::Go(open) => format!("发 {:?}", open.resends),
        Answered::Reuse { .. } => "用旧的".into(),
        Answered::Wait { attempt } => format!("等 {attempt:?}"),
        Answered::Collect { attempt } => format!("取 {attempt:?}"),
        Answered::Refused { refused, .. } => format!("不行 {refused:?}"),
        other => format!("{other:?}"),
    }
}

fn said(verdict: &Verdict) -> String {
    match verdict {
        Verdict::Send { resends, .. } => format!("发 {resends:?}"),
        Verdict::Reuse => "用旧的".into(),
        Verdict::Wait { attempt } => format!("等 {attempt:?}"),
        Verdict::Collect { attempt } => format!("取 {attempt:?}"),
        Verdict::Refused(refused) => format!("不行 {refused:?}"),
    }
}

/// 在保存点里做一次，做完退掉。
fn apart<T>(write: &mut Write<'_>, change: impl FnOnce(&mut Write<'_>) -> T) -> T {
    write.execute_batch("SAVEPOINT apart").unwrap();
    let done = change(write);
    write
        .execute_batch("ROLLBACK TO apart; RELEASE apart")
        .unwrap();
    done
}

/// 说法不一的地方，一处一句。交回对照了几种。
fn compare(write: &mut Write<'_>, scene: &Scene, wrong: &mut Vec<String>) -> usize {
    let mut compared = 0;
    for history in histories() {
        apart(write, |write| {
            let Some(sent) = scene.lay(write, &history).unwrap() else {
                return;
            };
            for next in every_next(&sent, scene.other_task) {
                compared += 1;
                let why = |what: &str| format!("{what}：{history:?}，{next:?}");
                apart(write, |write| {
                    if let Err(what) = agree(write, scene, &sent, next) {
                        wrong.push(why(&what));
                    }
                });
            }
        });
    }
    compared
}

fn agree(write: &mut Write<'_>, scene: &Scene, sent: &[Sent], next: Next) -> Result<(), String> {
    let mut piece = scene.pieces[usize::from(next.other_task)].clone();
    if next.agreed {
        piece.agreed = sent.iter().map(|one| one.attempt).collect();
    }
    let line = &scene.lines[usize::from(next.other_model)];
    let mut now = scene.now.clone();
    if next.void {
        now.revoked.insert("整包".into());
    }
    let look = |write: &Write<'_>| guard::look(write, &piece, line, &now).unwrap();

    let after = if sent.iter().any(|one| one.sender_gone) {
        let before = look(write);
        guard::settle(write, now.process).unwrap();
        let after = look(write);
        if told(&before) != told(&after) {
            let (before, after) = (told(&before), told(&after));
            return Err(format!("收拾前后不一样，{before} 变成 {after}"));
        }
        after
    } else {
        look(write)
    };

    // 照手里这份历史直接判。
    let keys = &scene.keys[usize::from(next.other_model)];
    let taken =
        |one: &&Sent| one.answer == Answer::Taken && one.outcome == Some(SendOutcome::Completed);
    let kept = sent.iter().find(taken).map(|one| Kept {
        same_key: true,
        purpose: keys.purpose.clone(),
        grounds: keys.grounds.clone(),
        task: one.task,
        scope: piece.order.grant.scope.clone(),
        standing: Some(Standing::Keep),
        placed: true,
        valid_until: None,
        rolled_back: next.void,
    });
    let mine: Vec<Sent> = sent
        .iter()
        .map(|one| Sent {
            same_send: one.same_send != next.other_model,
            ..*one
        })
        .collect();
    let verdict = decide(&Ask {
        task: piece.order.task,
        purpose: &keys.purpose,
        grounds: &keys.grounds,
        redo: false,
        frozen: &piece.order.grant,
        now: &piece.order.grant,
        at: now.at,
        kept: kept.as_ref(),
        sent: &mine,
        agreed: &piece.agreed,
    });
    if said(&verdict) != told(&after) {
        return Err(format!(
            "取数和直接判的不一样，{} 和 {}",
            told(&after),
            said(&verdict)
        ));
    }

    let unhandled: Vec<String> = {
        let find = "SELECT id FROM attempts WHERE outcome = 'unknown'
            AND NOT EXISTS (SELECT 1 FROM attempts_replaced AS again WHERE again.id = attempts.id)";
        let mut query = write.prepare_cached(find).unwrap();
        let rows = query.query_map([], |row| row.get(0)).unwrap();
        rows.collect::<Result<_, _>>().unwrap()
    };
    let hung = matches!(&after, Answered::Refused { refused, .. } if refused.denial == Denial::ResultUnknown);
    let consented = |id: &String| piece.agreed.iter().any(|one| one.to_string() == *id);
    let waiting = unhandled.iter().any(|id| {
        !consented(id)
            || mine
                .iter()
                .any(|one| one.attempt.to_string() == *id && !one.same_send)
    });
    let spent = next.agreed && unhandled.is_empty();
    let quiet = matches!(after, Answered::Wait { .. } | Answered::Reuse { .. });
    if (waiting && !quiet && !hung)
        || (hung && !waiting && !spent)
        || (spent && matches!(after, Answered::Go(_)))
    {
        return Err(format!("视图里还有 {unhandled:?}，轻门说 {}", told(&after)));
    }

    let key = scene.key(next.other_model);
    let mut takes = |resends: Option<AttemptId>| {
        let process = now.process.to_string();
        apart(write, |write| {
            insert(
                write,
                AttemptId::random(),
                &key,
                resends,
                (&scene.step, &process),
            )
            .is_ok()
        })
    };
    let elsewhere = |attempt: &AttemptId| {
        mine.iter()
            .any(|one| one.attempt == *attempt && !one.same_send)
    };
    match &after {
        Answered::Go(open) => {
            if !takes(open.resends) {
                return Err(format!("轻门放行，表不收：替 {:?}", open.resends));
            }
        }
        Answered::Wait { attempt } | Answered::Collect { attempt } => {
            if takes(None) && !elsewhere(attempt) {
                return Err(format!("表肯收，轻门说 {}", told(&after)));
            }
        }
        // 旧结果直接用、按同样的错停下的，表不知道。别的都要拦得住。
        Answered::Reuse { .. } => {}
        Answered::Refused { .. } if spent && hung => {}
        Answered::Refused { refused, .. } if refused.denial == Denial::AlreadyDone => {
            let cut = mine.iter().any(|one| {
                one.task == piece.order.task
                    && one.answer == Answer::Taken
                    && one.outcome == Some(SendOutcome::Truncated)
                    && !one.same_send
            });
            if takes(None) && !cut {
                return Err(format!("表肯收且没有异键截断结果，轻门说 {}", told(&after)));
            }
        }
        other => {
            if takes(None) {
                return Err(format!("表肯收，轻门说 {}", told(other)));
            }
        }
    }
    Ok(())
}

/// 换了分窗再问，该是哪一种答复。照历史从头推一遍，不借轻门的判断。
fn elsewhere(sent: &[Sent], agreed: bool) -> &'static str {
    let dropped = |one: &Sent| match one.stage {
        Cancelled => true,
        Registered => one.sender_gone,
        MaybeSent => false,
        Received => !matches!(
            one.outcome,
            Some(SendOutcome::Completed | SendOutcome::Truncated | SendOutcome::Unknown)
        ),
    };
    let replaced = |one: &Sent| {
        let by = |again: &Sent| again.resends == Some(one.attempt) && !dropped(again);
        sent.iter().any(by)
    };
    let left = || sent.iter().filter(|one| !dropped(one) && !replaced(one));
    if left().any(|one| one.stage != Received && !one.sender_gone) {
        return "等";
    }
    let unclear = |one: &Sent| one.stage == MaybeSent || one.outcome == Some(SendOutcome::Unknown);
    if left().any(unclear) {
        return "不行";
    }
    if left().any(|one| !unclear(one) && one.answer == Answer::Unread) {
        return "取";
    }
    if agreed && !sent.is_empty() {
        "不行"
    } else {
        "发"
    }
}

/// 换了分窗：还是这一窗少问几段，另一窗沾着几段，另一窗一段也不沾。
#[test]
fn new_windows_do_not_slip_past_what_is_unfinished() {
    let desk = Desk::new();
    let order = desk.open(2);
    let window = |place, first, last| desk.window(&order, place, first, last);
    let again = [
        (window(0, 0, 6), true),
        (window(1, 5, 9), true),
        (window(1, 8, 9), false),
    ];
    never_slips(&desk, &window(0, 0, 7), again);
}

/// 重新分了批：还是这一批换了几条，另一批沾着几条，另一批引着同样的几段、问的一条也不一样。
#[test]
fn new_batches_do_not_slip_past_what_is_unfinished() {
    let desk = Desk::new();
    let order = desk.open_as(2, |order| {
        let standard = order.work.standard().unwrap().clone();
        order.work = Work::Recheck { standard };
    });
    let batch = |place, first: usize, last: usize| {
        let candidate = |at| Input {
            read: Seen::Result {
                result: ResultRef::Artifact {
                    artifact: format!("候选{at}"),
                },
                digest: text_digest("候选的内容"),
            },
            weight: Weight::Decisive,
        };
        let mut piece = desk.window(&order, place, 2, 5);
        piece.read = (first..=last).map(candidate).collect();
        piece
    };
    let again = [
        (batch(0, 4, 11), true),
        (batch(1, 7, 14), true),
        (batch(1, 8, 15), false),
    ];
    never_slips(&desk, &batch(0, 0, 7), again);
}

/// 前一次问的是 `whole`，走过每一种历史以后再问这几种，各问到过一样的没有。发它的模型换不换都一样。
fn never_slips(desk: &Desk, whole: &Piece, pieces: [(Piece, bool); 3]) {
    let whole = whole.clone();
    let lines = ["甲模型", "乙模型"].map(through);
    for line in &lines {
        let permit = go(desk.register(&whole, line));
        permit.cancel(&desk.store()).unwrap();
    }
    let now = desk.now();
    let step = format!("{}/check-1/find/0", whole.order.task);
    let (compared, wrong) = desk.write(move |write| {
        let scene = Scene {
            other_task: false,
            pieces: [whole.clone(), whole.clone()],
            keys: lines.each_ref().map(|line| whole.keys(line).unwrap()),
            lines: lines.clone(),
            now: now.clone(),
            gone: TaskId::random().to_string(),
            step: step.clone(),
        };
        let mut wrong = Vec::new();
        let mut compared = 0;
        for history in histories() {
            apart(write, |write| {
                let Some(sent) = scene.lay(write, &history).unwrap() else {
                    return;
                };
                for ((piece, same), agreed) in
                    pieces.iter().flat_map(|one| [(one, false), (one, true)])
                {
                    let mut piece = piece.clone();
                    if agreed {
                        piece.agreed = sent.iter().map(|one| one.attempt).collect();
                    }
                    let look = |write: &Write<'_>| {
                        told(&guard::look(write, &piece, &scene.lines[0], &scene.now).unwrap())
                    };
                    let wanted = if *same {
                        elsewhere(&sent, agreed)
                    } else if agreed && !sent.is_empty() {
                        "不行"
                    } else {
                        "发"
                    };
                    let before = look(write);
                    let after = apart(write, |write| {
                        guard::settle(write, scene.now.process).unwrap();
                        look(write)
                    });
                    compared += 1;
                    if before != after || !after.starts_with(wanted) {
                        let at = piece.place;
                        wrong.push(format!(
                            "第 {at} 窗该{wanted}，{before}，{after}：{history:?}，{agreed}"
                        ));
                    }
                }
            });
        }
        Ok((compared, wrong))
    });
    assert!(
        wrong.is_empty(),
        "{} 处：\n{}",
        wrong.len(),
        wrong[..wrong.len().min(5)].join("\n")
    );
    assert!(compared > 3_000, "{compared}");
}

#[test]
fn the_gate_and_the_ledger_agree_within_a_task() {
    never_disagree(false);
}

#[test]
fn the_gate_and_the_ledger_agree_across_tasks() {
    never_disagree(true);
}

fn never_disagree(other_task: bool) {
    let desk = Desk::new();
    let orders = [desk.open(1), desk.open(1)];
    let pieces = orders.each_ref().map(|order| desk.whole(order));
    let lines = ["甲模型", "乙模型"].map(through);
    // 两把键都用真的登记写进去。登记过又取消的，不影响后面。
    for line in &lines {
        let permit = go(desk.register(&pieces[0], line));
        permit.cancel(&desk.store()).unwrap();
    }
    let step = format!("{}/check-1/find/0", orders[0].task);
    let now = desk.now();
    let (compared, wrong) = desk.write(move |write| {
        let scene = Scene {
            other_task,
            pieces: pieces.clone(),
            keys: lines.each_ref().map(|line| pieces[0].keys(line).unwrap()),
            lines: lines.clone(),
            now: now.clone(),
            gone: TaskId::random().to_string(),
            step: step.clone(),
        };
        let mut wrong = Vec::new();
        let compared = compare(write, &scene, &mut wrong);
        Ok((compared, wrong))
    });
    assert!(
        wrong.is_empty(),
        "{} 处：\n{}",
        wrong.len(),
        wrong[..wrong.len().min(5)].join("\n")
    );
    // 真的一种种走到了：两次的历史表肯收的有一多半。
    assert!(compared > 3_500, "{compared}");
}
