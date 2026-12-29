use std::fs;

use ai7_protocol::{
    error::{DocumentRefused, ErrorKind, ServiceError},
    ids::{BookId, DocumentId, TaskId},
    ops::documents::{Block, DocumentAt, DocumentBody, Section},
    work::{
        order::OrderKey,
        standard::SetBy,
        terms::{Channel, DocumentKind},
    },
};
use ai7_store::{
    migrate::{self, BOOK},
    not_written,
    queue::DataDir,
};
use rusqlite::params;

use super::{
    Draft, Goal, Written, begin, latest, pending, save_edit, version_for_task, versions,
    versions::finish,
};

fn draft(title: &str) -> Draft {
    Draft {
        title: title.into(),
        body: DocumentBody {
            sections: vec![Section {
                key: "opening".into(),
                title: None,
                set_by: SetBy::Ai7,
                blocks: vec![Block::Paragraph {
                    text: "甲\r\n乙\r丙".into(),
                }],
                entry: None,
            }],
        },
    }
}

#[test]
fn cancelled_or_conflicting_writes_preserve_editor_text() {
    let path = ai7_tests::new_data_dir();
    let area = DataDir::lock(&path).unwrap();
    let book = BookId::random();
    let db = area.book(book);
    fs::create_dir_all(db.parent().unwrap()).unwrap();
    migrate::open(
        &migrate::Target {
            path: &db,
            copies: &path,
            low_water: 0,
        },
        &BOOK,
        Some(&book.to_string()),
        &mut |_| {},
    )
    .unwrap();
    let mut writer = area.open_book(book, &mut |_| {}).unwrap();
    let document = DocumentId::random();
    let first = TaskId::random();
    let revise = TaskId::random();
    let other = TaskId::random();
    let order = OrderKey("write".into());
    let add = |write: &ai7_store::queue::Write<'_>,
               task: TaskId,
               target: DocumentId|
     -> Result<(), ServiceError> {
        write.execute("INSERT INTO tasks (id, kind, title, state, frozen) VALUES (?1, 'document', '审稿报告', 'running', '{}')", [task.to_string()]).map_err(not_written)?;
        write.execute("INSERT INTO work_orders (task, key, place, kind, target, state, body) VALUES (?1, 'write', 0, 'report', ?2, 'running', ?3)", params![task.to_string(), target.to_string(), serde_json::json!({"target": {"on":"document","document":target}}).to_string()]).map_err(not_written)?;
        Ok(())
    };
    let started = writer
        .transaction(|write| {
            add(write, first, document)?;
            begin(
                write,
                book,
                first,
                &order,
                document,
                Goal::New {
                    kind: DocumentKind::EditorialReport,
                    channel: Channel::Internal,
                    audience: None,
                },
                50,
            )
        })
        .unwrap();
    let first_version = writer
        .transaction(|write| {
            assert_eq!(
                pending(write)?,
                [(
                    document,
                    first,
                    DocumentAt {
                        version: 0,
                        edits: 0
                    }
                )]
            );
            let outcome = finish(write, &started, &draft("初版"), None, 50)?;
            assert!(pending(write)?.is_empty());
            write
                .execute(
                    "UPDATE work_orders SET state = 'cancelled' WHERE task = ?1",
                    [first.to_string()],
                )
                .map_err(not_written)?;
            Ok(outcome)
        })
        .unwrap();
    assert!(matches!(
        first_version,
        Written::Saved {
            version: 1,
            beside: false
        }
    ));
    let base = DocumentAt {
        version: 1,
        edits: 0,
    };
    let edited = writer
        .transaction(|write| save_edit(write, book, document, base, &draft("手改"), 60))
        .unwrap();
    let error = writer
        .transaction(|write| {
            add(write, revise, document)?;
            begin(
                write,
                book,
                revise,
                &order,
                document,
                Goal::Revise(base),
                40,
            )
        })
        .err()
        .unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::DocumentRefused(DocumentRefused::Moved { current: edited })
    );
    let started = writer
        .transaction(|write| {
            add(write, revise, document)?;
            begin(
                write,
                book,
                revise,
                &order,
                document,
                Goal::Revise(edited),
                40,
            )
        })
        .unwrap();
    let error = writer
        .transaction(|write| {
            add(write, other, document)?;
            begin(write, book, other, &order, document, Goal::Revise(base), 40)
        })
        .err()
        .unwrap();
    assert_eq!(
        error.kind,
        ErrorKind::DocumentRefused(DocumentRefused::Writing { task: revise })
    );
    let failed = writer.transaction(|write| {
        write
            .execute_batch(
                "CREATE TEMP TRIGGER inject_failure BEFORE INSERT ON document_versions
                             BEGIN SELECT RAISE(ABORT, 'test rollback'); END;",
            )
            .map_err(not_written)?;
        finish(write, &started, &draft("没能写成"), None, 40)
    });
    assert!(failed.is_err());
    writer.transaction(|write| {
        let (at, active, _) = latest(write, document)?.unwrap();
        assert_eq!(at, DocumentAt { version: 2, edits: 0 });
        assert_eq!(active.title, "手改");
        assert_eq!(active.body.sections[0].blocks, [Block::Paragraph { text: "甲\n乙\n丙".into() }]);
        // 另一台电脑的编辑版本并入，写稿时的基线不再是最新。
        write.execute("INSERT INTO document_versions (id, document, made_by, title, digest, at, content) SELECT ?1, document, 'editor', '合并的手改', digest, at, content FROM document_versions WHERE document = ?2 ORDER BY seq DESC LIMIT 1",
            params![ai7_protocol::ids::VersionId::random().to_string(), document.to_string()]).map_err(not_written)?;
        let result = finish(write, &started, &draft("旁存"), None, 30)?;
        assert!(matches!(result, Written::Saved { version: 4, beside: true }));
        let list = versions(write, document)?;
        assert_eq!(list.last().unwrap().version.at, 60);
        assert!(list.last().unwrap().beside);
        assert_eq!(version_for_task(write, document, revise)?.unwrap().version.number, 4);
        assert_eq!(latest(write, document)?.unwrap().1.title, "合并的手改");
        write.execute("UPDATE tasks SET state = 'cancelled', page = 'finished', grant_epoch = grant_epoch + 1 WHERE id = ?1", [revise.to_string()]).map_err(not_written)?;
        assert_eq!(finish(write, &started, &draft("迟到结果"), None, 70)?, Written::Closed);
        assert_eq!(versions(write, document)?.len(), 4);
        Ok(())
    }).unwrap();
    writer.transaction(|write| {
        let next = DocumentId::random();
        let wrong = DocumentId::random();
        add(write, other, next)?;
        let goal = Goal::New { kind: DocumentKind::EditorialReport, channel: Channel::Internal, audience: None };
        assert!(begin(write, book, other, &order, wrong, goal.clone(), 70).is_err());
        let started = begin(write, book, other, &order, next, goal, 70)?;
        assert_eq!(pending(write)?[0].0, next);
        write.execute("UPDATE tasks SET state = 'cancelled', page = 'finished', grant_epoch = grant_epoch + 1 WHERE id = ?1", [other.to_string()]).map_err(not_written)?;
        assert!(pending(write)?.is_empty());
        assert_eq!(finish(write, &started, &draft("首篇迟到"), None, 70)?, Written::Closed);
        assert!(versions(write, next)?.is_empty());
        assert_eq!(latest(write, document)?.unwrap().1.title, "合并的手改");
        Ok(())
    }).unwrap();
    drop(writer);
    drop(area);
    fs::remove_dir_all(path).unwrap();
}

use ai7_protocol::ids::VersionId;
use ai7_store::queue::Write;

fn scenario(
    test: impl FnOnce(&mut Write<'_>, BookId, DocumentId, TaskId) -> Result<(), ServiceError>,
) {
    let path = ai7_tests::new_data_dir();
    let area = DataDir::lock(&path).unwrap();
    let book = BookId::random();
    let db = area.book(book);
    fs::create_dir_all(db.parent().unwrap()).unwrap();
    migrate::open(
        &migrate::Target {
            path: &db,
            copies: &path,
            low_water: 0,
        },
        &BOOK,
        Some(&book.to_string()),
        &mut |_| {},
    )
    .unwrap();
    let mut writer = area.open_book(book, &mut |_| {}).unwrap();
    writer
        .transaction(|w| test(w, book, DocumentId::random(), TaskId::random()))
        .unwrap();
    drop(writer);
    drop(area);
    fs::remove_dir_all(path).unwrap();
}

fn order(
    w: &Write<'_>,
    doc: DocumentId,
    t: TaskId,
    key: &str,
    place: u32,
    state: &str,
) -> Result<OrderKey, ServiceError> {
    w.execute("INSERT OR IGNORE INTO tasks (id, kind, title, state, frozen) VALUES (?1, 'document', '测试', 'running', '{}')",[t.to_string()]).map_err(not_written)?;
    w.execute("INSERT INTO work_orders (task,key,place,kind,target,state,body) VALUES (?1,?2,?3,'report',?4,?5,?6)",params![t.to_string(),key,place,doc.to_string(),state,serde_json::json!({"target":{"on":"document","document":doc}}).to_string()]).map_err(not_written)?;
    Ok(OrderKey(key.into()))
}

fn new_goal() -> Goal {
    Goal::New {
        kind: DocumentKind::EditorialReport,
        channel: Channel::Internal,
        audience: None,
    }
}

fn initial(
    w: &mut Write<'_>,
    b: BookId,
    d: DocumentId,
    t: TaskId,
) -> Result<super::Started, ServiceError> {
    let key = order(w, d, t, "one", 0, "running")?;
    let started = begin(w, b, t, &key, d, new_goal(), 20)?;
    finish(w, &started, &draft("初稿"), None, 20)?;
    w.execute(
        "UPDATE work_orders SET state='done',receipt='{}' WHERE task=?1 AND key='one'",
        [t.to_string()],
    )
    .map_err(not_written)?;
    Ok(started)
}

fn merge_version(w: &Write<'_>, d: DocumentId, at: i64) -> Result<(), ServiceError> {
    w.execute("INSERT INTO document_versions (id, document, made_by, title, digest, at, content) SELECT ?1, document, 'editor', '外来版', digest, ?3, content FROM document_versions WHERE document = ?2 LIMIT 1",
    params![VersionId::random().to_string(),d.to_string(),at]).map_err(not_written)?;
    Ok(())
}

#[test]
fn merge_draft_is_visible_and_saved_beside_before_edit() {
    scenario(|w, b, d, t| {
        initial(w, b, d, t)?;
        save_edit(w, b, d, latest(w, d)?.unwrap().0, &draft("未存版"), 25)?;
        merge_version(w, d, 30)?;
        let at = latest(w, d)?.unwrap().0;
        assert_eq!(at.version, 2);
        assert_eq!(latest(w, d)?.unwrap().2.unwrap().title, "未存版");
        assert_eq!(
            versions(w, d)?[0].detached.as_ref().unwrap().title,
            "未存版"
        );
        assert_eq!(versions(w, d)?.len(), 2);
        save_edit(w, b, d, at, &draft("新手改"), 32)?;
        assert_eq!(latest(w, d)?.unwrap().1.title, "新手改");
        assert!(versions(w, d)?[2].beside);
        Ok(())
    });
}

#[test]
fn merge_two_orders_replay_and_renumber() {
    for conflict in [false, true] {
        scenario(|w, b, d, t| {
            let first = initial(w, b, d, t)?;
            let key = order(w, d, t, "two", 1, "running")?;
            let second = begin(w, b, t, &key, d, Goal::Revise(latest(w, d)?.unwrap().0), 21)?;
            if conflict {
                merge_version(w, d, 23)?;
            }
            let n = if conflict { 3 } else { 2 };
            assert_eq!(
                finish(w, &second, &draft("第二稿"), None, 30)?,
                Written::Saved {
                    version: n,
                    beside: conflict
                }
            );
            merge_version(w, d, 10)?;
            assert_eq!(
                finish(w, &first, &draft("初稿"), None, 35)?,
                Written::Saved {
                    version: 2,
                    beside: false
                }
            );
            assert_eq!(
                finish(w, &second, &draft("第二稿"), None, 35)?,
                Written::Saved {
                    version: n + 1,
                    beside: conflict
                }
            );
            assert_eq!(versions(w, d)?.len(), (n + 1) as usize);
            let title:String=w.query_row("SELECT title FROM document_versions WHERE document=?1 ORDER BY at DESC,seq DESC LIMIT 1",[d.to_string()],|r|r.get(0)).map_err(ai7_store::unreadable)?;
            assert_eq!(title, "第二稿");
            Ok(())
        });
    }
}

#[test]
fn merge_later_waiting_order_does_not_lock_its_predecessor() {
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "two", 1, "waiting")?;
        initial(w, b, d, t)?;
        w.execute(
            "UPDATE work_orders SET state='running' WHERE task=?1 AND key='two'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let at = latest(w, d)?.unwrap().0;
        let second = begin(w, b, t, &key, d, Goal::Revise(at), 22)?;
        let other = TaskId::random();
        let third = order(w, d, other, "other", 1, "running")?;
        let err = begin(w, b, other, &third, d, Goal::Revise(at), 23)
            .err()
            .unwrap();
        assert_eq!(
            err.kind,
            ErrorKind::DocumentRefused(DocumentRefused::Writing { task: t })
        );
        w.execute(
            "UPDATE tasks SET state='cancelled',page='finished' WHERE id=?1",
            [other.to_string()],
        )
        .map_err(not_written)?;
        assert_eq!(
            finish(w, &second, &draft("新稿"), None, 24)?,
            Written::Saved {
                version: 2,
                beside: false
            }
        );
        Ok(())
    });
}

#[test]
fn merge_done_order_replays_original_receipt() {
    scenario(|w, b, d, t| {
        let first = initial(w, b, d, t)?;
        assert_eq!(
            finish(w, &first, &draft("初稿"), None, 24)?,
            Written::Saved {
                version: 1,
                beside: false
            }
        );
        Ok(())
    });
}

#[test]
fn merge_resume_after_freezing_edits() {
    scenario(|w, b, d, t| {
        initial(w, b, d, t)?;
        let at = save_edit(w, b, d, latest(w, d)?.unwrap().0, &draft("手改"), 25)?;
        let key = order(w, d, t, "two", 1, "running")?;
        let first = begin(w, b, t, &key, d, Goal::Revise(at), 30)?;
        let retry = begin(w, b, t, &key, d, Goal::Revise(at), 31)?;
        assert_eq!(first.from(), retry.from());
        assert_eq!(versions(w, d)?.len(), 2);
        Ok(())
    });
}

#[test]
fn merge_interrupted_task_does_not_displace_current_writer() {
    scenario(|w, b, d, t| {
        initial(w, b, d, t)?;
        let at = latest(w, d)?.unwrap().0;
        let key = order(w, d, t, "two", 1, "running")?;
        let a = begin(w, b, t, &key, d, Goal::Revise(at), 30)?;
        w.execute(
            "UPDATE tasks SET state='interrupted',page='needs_editor' WHERE id=?1",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let other = TaskId::random();
        let key = order(w, d, other, "one", 0, "running")?;
        let active = begin(w, b, other, &key, d, Goal::Revise(at), 31)?;
        assert!(super::can_resume(w, &a).is_err());
        w.execute(
            "UPDATE tasks SET state='running',page='running' WHERE id=?1",
            [t.to_string()],
        )
        .map_err(not_written)?;
        assert_eq!(
            finish(w, &a, &draft("续做"), None, 32)?,
            Written::Saved {
                version: 2,
                beside: true
            }
        );
        assert_eq!(
            finish(w, &active, &draft("在写"), None, 33)?,
            Written::Saved {
                version: 3,
                beside: false
            }
        );
        Ok(())
    });
}

#[test]
fn merge_shelved_during_writing_is_reported() {
    for shelf in ["archived", "deleted"] {
        scenario(|w, b, d, t| {
            initial(w, b, d, t)?;
            let other = TaskId::random();
            let key = order(w, d, other, "one", 0, "running")?;
            let a = begin(
                w,
                b,
                other,
                &key,
                d,
                Goal::Revise(latest(w, d)?.unwrap().0),
                30,
            )?;
            w.execute(
                "INSERT INTO document_shelves(id,document,shelf) VALUES(?1,?2,?3)",
                params![VersionId::random().to_string(), d.to_string(), shelf],
            )
            .map_err(not_written)?;
            assert!(matches!(
                finish(w, &a, &draft("收起"), None, 31)?,
                Written::Shelved {
                    version: 2,
                    beside: false,
                    ..
                }
            ));
            assert_eq!(versions(w, d)?.len(), 2);
            Ok(())
        });
    }
}
