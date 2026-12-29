use super::desk::{Desk, through};
use ai7_protocol::{
    ids::TaskId,
    ops::tasks::{TaskKind, TaskRequest},
    work::order::OrderKey,
};
use ai7_runtime::gate::{Batch, text_digest};
use ai7_store::{queue::Target, relay};
use ai7_tasks::engine::{self, Engine, Start};

#[test]
fn starting_freezes_one_view_and_never_relays_editor_text_or_runs_closed_work() {
    let d = Desk::new();
    let mut a = d.order();
    a.task = TaskId::random();
    let id = a.task;
    a.key = OrderKey("a".into());
    let secret = "合成保密段落不应出现在本社库";
    a.asked = Some(secret.into());
    a.why = secret.into();
    let mut b = a.clone();
    b.key = OrderKey("b".into());
    b.depends_on = vec![a.key.clone()];
    let library = d.machine.shelf().library();
    let e = Engine::new(library, d.process);
    let line = through("m-1");
    let versions = vec![text_digest("技能版本")];
    let root = Start {
        kind: TaskKind::Scan,
        request: TaskRequest::Scan {
            asked: secret.into(),
            chapters: vec![],
        },
        orders: vec![a.clone(), b],
        routes: vec![],
        lines: vec![line.clone()],
        versions: versions.clone(),
        bundle: None,
        resend: vec![],
    };
    e.start(&d.store(), |_, _| Ok(root)).unwrap();
    assert_eq!(d.count("SELECT count(*) FROM tasks WHERE json_array_length(frozen,'$.versions')=1 AND json_array_length(frozen,'$.lines')=1"),1);
    assert_eq!(
        d.count(
            "SELECT count(*) FROM work_orders WHERE (key='b' AND place=1) OR (key='a' AND place=0)"
        ),
        2
    );
    assert_eq!(
        d.count("SELECT count(*) FROM run_steps WHERE order_key='b' AND state='ready'"),
        0
    );

    assert!(e.same_origin(&d.store(), id).unwrap());
    library
        .run(|w| {
            w.execute("DELETE FROM settings WHERE id='engine.origin'", [])
                .unwrap();
            Ok(())
        })
        .unwrap();
    assert!(!e.same_origin(&d.store(), id).unwrap());
    assert!(d.write(move |w| engine::reorder(
        w,
        id,
        &[OrderKey("b".into()), OrderKey("a".into())]
    )));
    assert_eq!(
        d.count("SELECT count(*) FROM work_orders WHERE key='a' AND place=1"),
        1
    );
    d.sql("UPDATE work_orders SET state='done',receipt='{}' WHERE key='a'");
    assert!(!d.write(move |w| engine::reorder(
        w,
        id,
        &[OrderKey("a".into()), OrderKey("b".into())]
    )));
    d.sql("UPDATE tasks SET state='done',page='finished'");
    assert!(d.write(move |w| engine::pick(w, 100)).is_none());
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
    relay::deliver(
        &d.store(),
        (library, Target::Library),
        ai7_runtime::listing::apply,
    )
    .unwrap();
    assert!(d.machine.in_library("SELECT title FROM task_list WHERE instr(title||coalesce(why,'')||detail,'合成保密段落不应出现在本社库')>0").is_empty());
}

#[test]
fn one_tally_per_place_after_all_rule_groups_arrive() {
    let d = Desk::new();
    let order = d.open(2);
    let id = order.task;
    let key = order.key;
    for i in [0, 1, 2] {
        if i < 2 {
            d.sql(&format!(
                "UPDATE run_steps SET state='done' WHERE place={i}"
            ));
        }
        let key = key.clone();
        let got = d.write(move |w| {
            engine::finish_batch(
                w,
                id,
                &key,
                "find",
                &Batch {
                    newly_checked: 0,
                    items: &Default::default(),
                    demands: 0,
                    spins: 0,
                },
            )
        });
        assert_eq!(got.is_some(), i == 1);
    }
    assert_eq!(d.count("SELECT stalled FROM work_orders"), 1);
    assert_eq!(d.count("SELECT count(*) FROM attempts"), 0);
}
