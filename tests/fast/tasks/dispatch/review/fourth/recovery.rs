use super::*;
use ai7_protocol::{ids::VersionId, ops::backup::BackupScope};
use ai7_store::backup::Scope;

pub(super) async fn restore_once() {
    let mut d = Desk::new();
    let l = through("m-1");
    let p = start_one(
        &d,
        &Engine::new(d.machine.shelf().library(), d.process),
        &l,
        vec![],
    );
    let task = p.order.task;
    let book = crate::restore::book(0);
    let pack = d.machine.backup(Scope::Book { book });
    let calls = Arc::new(AtomicUsize::new(0));
    let step = take(&d, 100).unwrap();
    chain::success(&d, &p, &l, &calls).await;
    assert!(close(&d, &p, None));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    d.machine
        .restore(&pack, BackupScope::Book { book })
        .unwrap();
    let check = |d: &Desk| {
        assert!(take(d, 100).is_none());
        assert_eq!(d.count("SELECT count(*) FROM tasks WHERE state='interrupted' AND page='needs_editor' AND json_extract(why,'$.kind')='restored'"),1);
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
    };
    check(&d);
    assert!(reset(&mut d).ready.is_empty());
    check(&d);
    let other = through("m-1");
    chain::change_line(&d, &p, &other);
    check(&d);
    let e = Engine::new(d.machine.shelf().library(), d.process);
    assert!(matches!(
        run(&e, &d, p.clone(), &other, http::prepare(request()).unwrap()).await,
        Dispatch::Blocked(Blocked::Halted)
    ));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    check(&d);
    assert!(d.write(move |w| engine::resume_restored(w, task)));
    assert!(!d.write(move |w| engine::resume_restored(w, task)));
    assert_eq!(take(&d, 100), Some(step));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
}

#[tokio::test]
async fn backup_does_not_authorize_a_second_payment() {
    restore_once().await;
}

#[test]
fn receipt_and_close_dont_wake_an_interrupted_root() {
    for why in [
        None,
        Some("restored"),
        Some("no_progress"),
        Some("outside_grant"),
        Some("storage_failed"),
        Some("same_error"),
        Some("withdrawn"),
    ] {
        let mut d = Desk::new();
        let l = through("m-1");
        let p = orders(&d, &Engine::new(d.machine.shelf().library(), d.process), &l);
        let id = d.send(&p[0], &l).attempt();
        list_receipt(&d, id, "[]".into(), false);
        let reason = why.map_or("NULL".into(), |k| format!("json_object('kind','{k}')"));
        d.sql(&format!(
            "UPDATE tasks SET state='interrupted',page='needs_editor',why={reason}"
        ));
        let check = |d: &Desk| {
            assert_eq!(d.count(&format!("SELECT count(*) FROM tasks WHERE state='interrupted' AND page='needs_editor' AND why IS {reason}")),1,"{why:?}");
            assert!(take(d, 100).is_none());
        };
        reset(&mut d);
        check(&d);
        assert_eq!(collect(&d, &p[0], &l, id), Delivery::Done);
        check(&d);
        assert!(close(&d, &p[0], None));
        check(&d);
        chain::change_line(&d, &p[1], &through("m-1"));
        check(&d);
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    }
}

pub(super) async fn versions(cancel: bool, cut: bool) {
    let mut d = Desk::new();
    let l = through("m-1");
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let mut order = d.order();
    order.steps.retain(|s| s.id == "find");
    order.steps[0].takes.clear();
    let a = start_orders(&d, &e, &l, vec![order.clone()]).pop().unwrap();
    order.task = ai7_protocol::ids::TaskId::random();
    order.grant.version = VersionId::random();
    let b = start_orders(&d, &e, &l, vec![order]).pop().unwrap();
    let task = b.order.task;
    for _ in 0..2 {
        assert!(e.pick(&d.store()).unwrap().is_some());
    }
    drop(e);
    let id = d.send(&a, &l).attempt();
    assert!(matches!(d.register(&b, &l), Answered::Wait { .. }));
    if cancel {
        let owner = a.order.task;
        assert!(d.write(move |w| engine::cancel(w, owner)).is_empty());
    }
    let mut span = a.spans[0];
    span.to.paragraph = a.draft[8].id;
    let body = if cut {
        format!("[{},", serde_json::to_string(&span).unwrap())
    } else {
        "[]".into()
    };
    list_receipt(&d, id, body, cut);
    let first = (!cancel).then(|| collect(&d, &a, &l, id));
    assert_eq!(reset(&mut d).collect.len(), 1);
    if cut {
        let e = Engine::new(d.machine.shelf().library(), d.process);
        assert!(
            matches!(without_confirmation(&e,&d,b.clone(),&l).await,Dispatch::Local(Answered::Collect{attempt}) if attempt==id)
        );
        let second = collect(&d, &b, &l, id);
        assert_eq!(Some(&second), first.as_ref());
        assert!(matches!(second, Delivery::Missing(_)));
        for piece in [&a, &b] {
            let t = piece.order.task;
            d.write(move |w| engine::cancel(w, t));
        }
    } else {
        let got = crate::tasks::restart::deliver_to(&d, &b, &l, id);
        assert_eq!(got, Delivery::Done);
        assert_eq!(
            d.count(&format!(
                "SELECT count(*) FROM coverage WHERE task='{task}'"
            )),
            10
        );
        if !cancel {
            assert!(close(&d, &a, None));
        }
        assert!(close(&d, &b, None));
    }
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE page='finished'"),
        2
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    assert_eq!(
        d.count(&format!(
            "SELECT count(*) FROM artifacts WHERE version='{}'",
            a.order.grant.version
        )),
        1
    );
}

#[tokio::test]
async fn newer_subscriber_receives_paid_version() {
    versions(false, false).await;
}
#[tokio::test]
async fn newer_subscriber_after_sender_cancel() {
    versions(true, false).await;
}
#[tokio::test]
async fn newer_subscriber_collects_partial() {
    versions(false, true).await;
}

pub(super) async fn last_window(reuse: bool) {
    let mut d = Desk::new();
    let l = through("m-1");
    let mut a = d.whole(&d.open_with(2, &[&l]));
    let mut b = a.clone();
    b.place = 1;
    a.spans[0].to.paragraph = a.draft[2].id;
    b.spans[0].from.paragraph = b.draft[5].id;
    wrong(&d, &a, &l);
    if reuse {
        let mut from = d.whole(&d.open_with(1, &[&l]));
        from.spans.clone_from(&b.spans);
        ok(&d, &from, &l);
        assert!(close(&d, &from, None));
        let e = Engine::new(d.machine.shelf().library(), d.process);
        assert!(matches!(
            without_confirmation(&e, &d, b, &l).await,
            Dispatch::Local(Answered::Reuse { .. })
        ));
    } else {
        ok(&d, &b, &l);
    }
    let check = |d: &Desk| {
        assert_eq!(d.count("SELECT count(*) FROM tasks WHERE page='needs_editor' AND json_extract(why,'$.kind')='bad_answer'"),1)
    };
    check(&d);
    reset(&mut d);
    check(&d);
    assert!(close(&d, &a, Some(GapWhy::BadAnswer {})));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 3);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
}
#[tokio::test]
async fn last_delivery_shows_parked_branch() {
    last_window(false).await;
}
#[tokio::test]
async fn last_reuse_shows_parked_branch() {
    last_window(true).await;
}

#[tokio::test]
async fn newer_whole_result_supersedes_empty_partial() {
    let d = Desk::new();
    let l = through("m-1");
    let other = through("m-2");
    let a = d.whole(&d.open_with(1, &[&l]));
    let b = d.whole(&d.open_with(1, &[&l]));
    let c = d.whole(&d.open_with(1, &[&other]));
    let id = d.send(&a, &l).attempt();
    assert!(matches!(d.register(&b, &l), Answered::Wait { .. }));
    list_receipt(&d, id, "[".into(), true);
    assert!(matches!(collect(&d, &a, &l, id), Delivery::Missing(_)));
    ok(&d, &c, &other);
    let e = Engine::new(d.machine.shelf().library(), d.process);
    assert!(matches!(
        without_confirmation(&e, &d, b.clone(), &l).await,
        Dispatch::Local(Answered::Reuse { .. })
    ));
    assert!(close(&d, &b, None));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 2);
    assert_eq!(
        d.count("SELECT count(*) FROM subscriptions WHERE delivery='waiting'"),
        0
    );
}
#[test]
fn paused_root_still_rechecks_revocation() {
    for revoke in [true, false] {
        let d = Desk::new();
        let l = through("m-1");
        let p = d.whole(&d.open(1));
        let id = d.send(&p, &l).attempt();
        list_receipt(&d, id, "[]".into(), false);
        d.sql("UPDATE tasks SET state='interrupted',why=json_object('kind','restored'),page='needs_editor'");
        let mut now = d.now();
        if revoke {
            now.revocation += 1;
        } else {
            d.sql("UPDATE tasks SET grant_epoch=grant_epoch+1");
        }
        assert_eq!(
            d.write(move |w| engine::deliver_list(
                w,
                &p,
                &l,
                &now,
                id,
                Artifact::FindingList,
                |_| None
            )),
            Delivery::Inactive
        );
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
        assert_eq!(
            d.count("SELECT count(*) FROM run_steps WHERE state='cancelled'"),
            1
        );
    }
}

#[tokio::test]
async fn cancel_sleeping_parked_or_uncertain() {
    for state in ["held", "parked", "unknown"] {
        let mut d = Desk::new();
        let l = through("m-1");
        let e = Engine::new(d.machine.shelf().library(), d.process);
        let calls = Arc::new(AtomicUsize::new(0));
        let p = start_one(&d, &e, &l, vec![]);
        let task = p.order.task;
        let n = match state {
            "parked" => {
                chain::malformed(&d, &p, &l, &calls, Delivery::AskAgain).await;
                chain::malformed(&d, &p, &l, &calls, Delivery::Paused).await;
                2
            }
            "held" => {
                attempt(
                    run(
                        &e,
                        &d,
                        p,
                        &l,
                        fake_with_header(
                            429,
                            r#"{"error":{"code":"slow_down"}}"#,
                            "retry-after: 20\r\n",
                            &calls,
                        ),
                    )
                    .await,
                );
                1
            }
            _ => {
                attempt(run(&e, &d, p, &l, fake(200, "data: {", &calls)).await);
                1
            }
        };
        drop(e);
        reset(&mut d);
        assert_eq!(
            d.count(&format!(
                "SELECT count(*) FROM run_steps WHERE state='{state}'"
            )),
            1
        );
        assert!(d.write(move |w| engine::cancel(w, task)).is_empty());
        reset(&mut d);
        assert!(take(&d, 100).is_none());
        assert_eq!(
            d.count(
                "SELECT count(*) FROM run_steps WHERE state='cancelled' AND not_before IS NULL"
            ),
            1
        );
        assert_eq!(
            d.count("SELECT count(*) FROM tasks WHERE state='cancelled' AND page='finished'"),
            1
        );
        assert_eq!(d.count("SELECT count(*) FROM attempts"), n);
        assert_eq!(calls.load(Ordering::SeqCst), n as usize);
        assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
    }
}

pub(super) async fn consent() {
    // 只构造请求，在已取消的任务上核验同意；没有可用的发送许可。
    let d = Desk::new();
    let mut l = through("mistral-large-4");
    l.route.provider = "mistral".into();
    let ask = |session: &str| {
        let r = request();
        http::prepare_for(http::ProviderRequest {
            provider: l.route.provider.clone(),
            format: r.format,
            key: r.key,
            model: l.route.model.clone(),
            effort: None,
            fixed: r.fixed,
            text: r.text,
            max_output_tokens: r.max_output_tokens,
            timeouts: r.timeouts,
            session_id: session.into(),
        })
        .unwrap()
    };
    let first = ask("one");
    let second = ask("two");
    assert_ne!(first.digest(), second.digest());
    assert_eq!(first.consent_digest(), second.consent_digest());
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let p = start_one(&d, &e, &l, vec![]);
    let id = d.send(&p, &l).attempt();
    d.receive(
        id,
        crate::tasks::desk::receipt(ai7_protocol::work::status::SendOutcome::Unknown),
    );
    let body = serde_json::to_string(&first.consent_digest()).unwrap();
    d.write(move|w|{
        w.execute("INSERT INTO checkpoints(id,task,order_key,kind,body) SELECT 'request/'||?1,task,order_key,'request',?2 FROM run_steps",[id.to_string(),body.clone()]).unwrap();
        Ok(())
    });
    let next = start_one(&d, &e, &l, vec![id]);
    let task = next.order.task;
    d.write(move |w| engine::cancel(w, task));
    // 摘要核对先于活动状态检查。用完整请求摘要会误判 OutsideGrant。
    let sending = Sending {
        request: second.digest(),
        sent: vec![],
        used: vec![],
    };
    assert!(matches!(
        e.send(&d.store(), next, l, sending, d.now(), second)
            .await
            .unwrap(),
        Dispatch::Blocked(Blocked::Halted)
    ));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        1
    );
}

#[tokio::test]
async fn engine_consent_matches_new_session_before_checking_active_state() {
    consent().await;
}

// 同一工单仍开着，不能靠整单状态掩盖误领 unknown。
pub(super) async fn sibling_window() {
    let mut d = Desk::new();
    let l = through("m-1");
    let mut a = d.whole(&d.open_with(2, &[&l]));
    let mut b = a.clone();
    a.spans[0].to.paragraph = a.draft[4].id;
    b.place = 1;
    b.spans[0].from.paragraph = b.draft[5].id;
    let calls = Arc::new(AtomicUsize::new(0));
    let e = Engine::new(d.machine.shelf().library(), d.process);
    attempt(run(&e, &d, a.clone(), &l, fake(200, "data: {", &calls)).await);
    drop(e);
    reset(&mut d);
    assert_eq!(
        take(&d, 100),
        Some(format!("{}/{}/find/1", a.order.task, a.order.key.0))
    );
    assert!(take(&d, 100).is_none());
    chain::success(&d, &b, &l, &calls).await;
    assert!(close(&d, &a, Some(GapWhy::ResultUnknown {})));
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='unknown'"),
        1
    );
}

pub(super) fn interrupted_with_stale_ready() {
    let mut d = Desk::new();
    let l = through("m-1");
    let p = d.whole(&d.open(1));
    wrong(&d, &p, &l);
    // 模拟合并后收到旧的步骤快照，根任务仍等编辑。重启不做分支重算。
    d.sql("UPDATE run_steps SET state='ready',why=NULL WHERE state='parked'");
    reset(&mut d);
    assert!(take(&d, 100).is_none());
    assert_eq!(d.count("SELECT count(*) FROM tasks WHERE state='interrupted' AND json_extract(why,'$.kind')='bad_answer'"),1);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
    let t = p.order.task;
    d.write(move |w| engine::cancel(w, t));
}

#[test]
fn continuing_a_backup_is_not_resend_consent() {
    let mut d = Desk::new();
    let l = through("m-1");
    let p = start_one(
        &d,
        &Engine::new(d.machine.shelf().library(), d.process),
        &l,
        vec![],
    );
    let task = p.order.task;
    let book = crate::restore::book(0);
    assert!(take(&d, 100).is_some());
    let _sent = d.send(&p, &l);
    let pack = d.machine.backup(Scope::Book { book });
    d.machine
        .restore(&pack, BackupScope::Book { book })
        .unwrap();
    reset(&mut d);
    assert!(take(&d, 100).is_none());
    assert!(d.write(move |w| engine::resume_restored(w, task)));
    assert!(take(&d, 100).is_none());
    assert_eq!(
        d.count("SELECT count(*) FROM attempts WHERE outcome='unknown'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='unknown'"),
        1
    );
    assert!(close(&d, &p, Some(GapWhy::Restored {})));
    assert_eq!(
        d.count("SELECT count(*) FROM tasks WHERE state='done_with_gaps' AND page='finished'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
}

#[test]
fn unchanged_route_does_not_reset_the_format_limit() {
    let d = Desk::new();
    let l = through("m-1");
    let p = start_one(
        &d,
        &Engine::new(d.machine.shelf().library(), d.process),
        &l,
        vec![],
    );
    wrong(&d, &p, &l);
    let t = p.order.task;
    let _ = d.write(move |w| engine::change_routes(w, t, &routes(&l), std::slice::from_ref(&l)));
    assert!(take(&d, 100).is_none());
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='parked'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 2);
}

async fn resume_refusal(rate: bool) {
    let d = Desk::new();
    let l = through("m-1");
    let clock = AtomicU64::new(1_000_000);
    let tick = || Duration::from_secs(clock.load(Ordering::SeqCst));
    let e = Engine::using_clock(d.machine.shelf().library(), d.process, &tick);
    let p = start_one(&d, &e, &l, vec![]);
    let calls = Arc::new(AtomicUsize::new(0));
    let step = e.pick(&d.store()).unwrap().unwrap();
    let refusals = if rate {
        let limited = || {
            fake_with_header(
                429,
                r#"{"error":{"code":"slow_down"}}"#,
                "retry-after: 30\r\n",
                &calls,
            )
        };
        attempt(run(&e, &d, p.clone(), &l, limited()).await);
        let deadline = d.count("SELECT not_before FROM run_steps WHERE state='held'");
        clock.store(deadline as u64, Ordering::SeqCst);
        assert_eq!(e.pick(&d.store()).unwrap(), Some(step.clone()));
        assert!(matches!(
            run(&e, &d, p.clone(), &l, limited()).await,
            Dispatch::Sent {
                next: Next::Suspend,
                ..
            }
        ));
        2
    } else {
        attempt(run(&e, &d, p.clone(), &l, fake(402, "{}", &calls)).await);
        1
    };
    assert_eq!(d.count("SELECT count(*) FROM run_steps WHERE state='parked' AND json_extract(why,'$.kind')='refused'"),1);
    assert!(e.pick(&d.store()).unwrap().is_none());
    e.resume(&l).unwrap();
    chain::change_line(&d, &p, &l);
    assert_eq!(e.pick(&d.store()).unwrap(), Some(step));
    let id = attempt(run(&e, &d, p.clone(), &l, fake(200, SUCCESS, &calls)).await);
    assert_eq!(collect(&d, &p, &l, id), Delivery::Done);
    assert!(close(&d, &p, None));
    assert_eq!(calls.load(Ordering::SeqCst), refusals + 1);
    assert_eq!(
        d.count("SELECT count(*) FROM attempts"),
        refusals as i64 + 1
    );
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 1);
    assert_eq!(d.count("SELECT count(*) FROM tasks WHERE state='done'"), 1);
}

#[tokio::test]
async fn same_line_after_top_up() {
    resume_refusal(false).await;
}

#[tokio::test]
async fn same_line_after_two_rate_limits() {
    resume_refusal(true).await;
}

#[tokio::test]
async fn same_line_keeps_unknown_and_format_limit() {
    let d = Desk::new();
    let l = through("m-1");
    let e = Engine::new(d.machine.shelf().library(), d.process);
    let p = orders(&d, &e, &l);
    let calls = Arc::new(AtomicUsize::new(0));
    attempt(run(&e, &d, p[0].clone(), &l, fake(200, "data: {", &calls)).await);
    chain::malformed(&d, &p[1], &l, &calls, Delivery::AskAgain).await;
    chain::change_line(&d, &p[1], &l);
    chain::malformed(&d, &p[1], &l, &calls, Delivery::Paused).await;
    chain::change_line(&d, &p[1], &l);
    assert!(e.pick(&d.store()).unwrap().is_none());
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE state='unknown' AND order_key='a'"),
        1
    );
    assert_eq!(
        d.count("SELECT count(*) FROM subscriptions WHERE delivery='waiting'"),
        1
    );
    assert_eq!(d.count("SELECT count(*) FROM run_steps WHERE state='parked' AND json_extract(why,'$.kind')='bad_answer'"),1);
    assert_eq!(
        d.count("SELECT count(*) FROM failure_counts WHERE what LIKE 'unusable %'"),
        2
    );
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 3);
    assert_eq!(d.count("SELECT count(*) FROM artifacts"), 0);
}

#[tokio::test]
async fn restored_receipt_survives_model_change_on_either_side_of_resume() {
    for resume_first in [true, false] {
        let mut d = Desk::new();
        let l = through("m-1");
        let e = Engine::new(d.machine.shelf().library(), d.process);
        let mut order = d.order();
        order
            .steps
            .retain(|s| matches!(s.id.as_str(), "find" | "seam"));
        order.steps[0].takes.clear();
        order.steps[1].takes = vec!["find".into()];
        let p = start_orders(&d, &e, &l, vec![order]).pop().unwrap();
        let task = p.order.task;
        let calls = Arc::new(AtomicUsize::new(0));
        assert!(e.pick(&d.store()).unwrap().unwrap().contains("/find/"));
        let id = attempt(run(&e, &d, p.clone(), &l, fake(200, SUCCESS, &calls)).await);
        drop(e);
        let book = crate::restore::book(0);
        let pack = d.machine.backup(Scope::Book { book });
        d.machine
            .restore(&pack, BackupScope::Book { book })
            .unwrap();
        reset(&mut d);
        let new = through("m-2");
        chain::change_line(&d, &p, &new);
        assert!(take(&d, 100).is_none());
        let resume = |d: &Desk| assert!(d.write(move |w| engine::resume_restored(w, task)));
        if resume_first {
            resume(&d);
        }
        assert_eq!(
            collect(&d, &p, &new, id),
            Delivery::Done,
            "resume_first={resume_first}"
        );
        assert_eq!(
            d.count("SELECT count(*) FROM run_steps WHERE state='cancelled'"),
            0
        );
        if !resume_first {
            assert!(take(&d, 100).is_none());
            assert_eq!(d.count("SELECT count(*) FROM tasks WHERE state='interrupted' AND json_extract(why,'$.kind')='restored'"),1);
            resume(&d);
        }
        local(&d, &p, "seam");
        assert!(close(&d, &p, None));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(d.count("SELECT count(*) FROM attempts"), 1);
        assert_eq!(
            d.count("SELECT count(*) FROM artifacts WHERE model='m-1'"),
            1
        );
        assert_eq!(
            d.count("SELECT count(*) FROM subscriptions WHERE delivery='received'"),
            1
        );
        assert_eq!(d.count("SELECT count(*) FROM tasks WHERE state='done'"), 1);
    }
}
