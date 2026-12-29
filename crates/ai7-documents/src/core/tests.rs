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

use super::{Draft, Goal, Written, begin, latest, pending, save_edit, versions, versions::finish};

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
        assert_eq!(super::result_version(write, &started)?.unwrap().version.number, 4);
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
    with_writer(|writer, book| {
        writer
            .transaction(|w| test(w, book, DocumentId::random(), TaskId::random()))
            .unwrap();
    });
}

fn with_writer(test: impl FnOnce(&mut ai7_store::queue::Writer, BookId)) {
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
    test(&mut writer, book);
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
    w.execute("INSERT INTO tasks (id, kind, title, state, frozen) VALUES (?1, 'document', '测试', 'running', '{}') ON CONFLICT(id) DO NOTHING",[t.to_string()]).map_err(not_written)?;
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
            assert_ne!(
                super::result_version(w, &first)?.unwrap().id,
                super::result_version(w, &second)?.unwrap().id
            );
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

use crate::{
    calc::{self, Fine, Method},
    check,
};
use ai7_protocol::{
    ids::{FindingId, ManuscriptId, ParagraphId},
    ops::{
        documents::{Conclusion, DocumentSource, Grade, MadeWith, RiskLevel},
        manuscript::Paragraph,
    },
};
use ai7_runtime::ops::shown::Shown;

fn shown(text: &str) -> Shown {
    Shown::of(&Paragraph {
        id: ParagraphId::random(),
        text: text.into(),
        level: 0,
        chapter: None,
        anchors: vec![],
        cell: None,
    })
}

fn prepared(lines: &[(&str, &str)]) -> super::PreparedDraft {
    super::prepare_draft(
        super::DraftReply {
            comments: vec![],
            title: "测试".into(),
            sections: lines
                .iter()
                .map(|(key, text)| super::DraftSection {
                    relies: Some(Default::default()),
                    key: key.to_string(),
                    title: None,
                    paragraphs: vec![text.to_string()],
                })
                .collect(),
        },
        &[],
        true,
    )
}

#[test]
fn document_refresh_and_local_rewrite_are_conservative() {
    use super::{ChangedParagraph, Refresh, refresh};
    use ai7_archive::BookVerdict;
    let before = shown("甲");
    let after = shown("乙");
    let diff = [ChangedParagraph {
        old: Some(&before),
        new: Some(&after),
    }];
    assert_eq!(refresh(BookVerdict::Keep, &[], &diff), Refresh::Keep);
    assert_eq!(refresh(BookVerdict::Redo, &[], &diff), Refresh::Reread);
    let Refresh::Update(value) = refresh(BookVerdict::Update, &[("k", "意见")], &diff) else {
        panic!()
    };
    assert_eq!(
        value,
        serde_json::json!({"old":[{"id":"k","conclusion":"意见"}],"changed":[{"old":{"paragraph":before.paragraph(),"text":"甲"},"new":{"paragraph":after.paragraph(),"text":"乙"}}]})
    );
    let mut old = prepared(&[("a", "旧"), ("b", "未答"), ("c", "手改"), ("d", "撤销")]).draft;
    old.body.sections[2].set_by = SetBy::Editor;
    let next = super::revise(
        &old,
        &diff,
        &[
            ("a".into(), calc::Update::Revise),
            ("c".into(), calc::Update::Withdraw),
            ("d".into(), calc::Update::Withdraw),
        ],
        prepared(&[("a", "新")]),
    );
    assert_eq!(next.unreviewed, ["b".into(), "c".into()].into());
    assert_eq!(next.prepared.draft.body.sections.len(), 3);
    assert_eq!(next.prepared.draft.body.sections[2], old.body.sections[2]);
    assert!(
        next.prepared
            .notices()
            .iter()
            .any(|one| one.section == "b" && one.reason.contains("未复核"))
    );
    assert_eq!(
        next.prepared.draft.body.sections[1].title,
        old.body.sections[1].title
    );
    let method = Method::builtin();
    let start = calc::score(&method, &calc::Answer::default(), None);
    let mut end = start.clone();
    end.sheet.items[0].edited = Some(110);
    let relies = [
        (
            "a".into(),
            calc::Relies {
                items: [method.items[0].key.clone()].into(),
                ..Default::default()
            },
        ),
        ("b".into(), calc::Relies::default()),
        ("d".into(), calc::Relies::default()),
    ]
    .into();
    let updated = super::rewrite_comments(
        &old,
        &relies,
        &start,
        &end,
        prepared(&[("a", "新"), ("b", "越界"), ("c", "越界")]),
    );
    assert_eq!(updated.draft.body.sections[1..], old.body.sections[1..]);
    assert_eq!(
        updated.draft.body.sections[0].blocks,
        [Block::Paragraph { text: "新".into() }]
    );
}

#[test]
fn document_groups_keep_conflicting_and_omitted_ids() {
    let ids = [
        FindingId::random(),
        FindingId::random(),
        FindingId::random(),
    ];
    let group = |key: &str| calc::Point {
        title: key.into(),
        ids: ids[..2].to_vec(),
    };
    let reply = || prepared(&[("a", "意见")]);
    assert!(super::group_findings(reply(), &ids, &[group("a"), group("b")]).is_err());
    let next = super::group_findings(reply(), &ids, &[group("a")]).unwrap();
    let sections = &next.draft.body.sections;
    let mut first = sections[0].entry.as_ref().unwrap().findings.clone();
    first.sort();
    let mut expected = ids[..2].to_vec();
    expected.sort();
    assert_eq!(first, expected);
    assert_eq!(sections[1].entry.as_ref().unwrap().findings, ids[2..]);
    assert!(sections[1].title.as_ref().unwrap().contains("漏列"));
}

fn context() -> super::ReviewContext<'static> {
    super::ReviewContext {
        channel: Channel::Internal,

        people: None,
        titles: &[],
        manuscript: Some(&[]),
        sources: None,
        secrets: None,
        materials: Some(&[]),
        examples: None,
    }
}

fn grade(method: &Method, p: &Shown, high: bool) -> super::ScoreReply {
    let links: Vec<_> = method
        .items
        .iter()
        .map(|one| super::EvidenceLink {
            item: one.key.clone(),
            number: 4,
            origin: super::Origin::New,
        })
        .collect();
    super::ScoreReply {
        links,
        items: method
            .items
            .iter()
            .map(|item| super::GradeReply {
                key: item.key.clone(),
                grade: Some(Grade::Good),
                fine: Fine::Mid,
                comment: "评语".into(),
                evidence: vec![super::EvidenceReply {
                    number: 4,
                    good: true,
                    says: "依据".into(),
                    quotes: vec![format!("{{{{quote:{}:s1}}}}", p.paragraph())],
                }],
                crucial: vec![],
            })
            .collect(),
        risks: method
            .risks
            .iter()
            .map(|risk| super::RiskReply {
                key: risk.key.clone(),
                level: if high {
                    RiskLevel::High
                } else {
                    RiskLevel::Low
                },
                note: "风险说明".into(),
            })
            .collect(),
        conclusion: Some(Conclusion::Recommend),
    }
}

#[test]
fn document_score_and_version_are_one_write_and_clock_safe() {
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let started = begin(w, b, t, &key, d, new_goal(), 20)?;
        let method = Method::builtin();
        let samples = [shown("甲。")];
        let links: Vec<_> = method
            .items
            .iter()
            .map(|one| super::EvidenceLink {
                item: one.key.clone(),
                number: 4,
                origin: super::Origin::New,
            })
            .collect();
        let used = MadeWith {
            task: t,
            skills: vec![],
            model: "replay".into(),
            method: Some(method.name.clone()),
        };
        let made = super::Made {
            manuscript: None,
            used: &used,
        };
        let body = prepared(&[("a", "意见")]);
        let stale = Default::default();
        let delivery = |high| super::Delivery {
            prepared: &body,
            context: context(),
            spoiler_answers: &[],
            made: &made,
            rating: super::Rating::Rate {
                method: &method,
                reply: grade(&method, &samples[0], high),
                paragraphs: &samples,
                stale: &stale,
            },
        };
        assert!(matches!(
            super::publish(w, &started, delivery(true), 40)?,
            super::Published::ScoreNeeded
        ));
        assert!(latest(w, d)?.is_none());
        assert!(matches!(
            super::publish(w, &started, delivery(false), 40)?,
            super::Published::Written {
                outcome: Written::Saved { version: 1, .. },
                ..
            }
        ));
        let id = versions(w, d)?[0].id;
        let mut score = super::read_score(w, id)?.unwrap();
        assert!(score.sheet.total.is_some());
        score.states.push(calc::ItemState {
            key: "retired".into(),
            rejected: [calc::Cited::of(&score.sheet.items[0].evidence[0])].into(),
            ..Default::default()
        });
        score.states.reverse();
        score = calc::change(
            &method,
            &score,
            &[ai7_protocol::ops::documents::ScoreChange::Score {
                item: method.items[0].key.clone(),
                score: Some(105),
            }],
        )
        .unwrap();
        super::record_score(w, b, d, id, DocumentSource::Editor, &score, 18)?;
        assert_eq!(super::read_score(w, id)?.unwrap(), score);
        let mut next = super::calculate(
            &method,
            grade(&method, &samples[0], false),
            &samples,
            &stale,
            Some(&score),
        );
        assert!(super::scoring::reconcile(&mut next, &links));
        assert!(next.notes.iter().any(|n| matches!(
            n,
            calc::Note::OriginMismatch {
                recognized: Some(4),
                ..
            }
        )));
        assert_eq!(next.sheet.items[0].edited, Some(105));
        let input = super::writing_material(super::WritingInput {
            directions: "写法",
            channel: Channel::Internal,
            read_through: true,
            materials: &[],
            current: Some(&next),
            findings: &[],
        });
        assert!(input.get("previous_evidence").is_none());
        let rating = super::score_request(
            super::SCORE_INSTRUCTIONS,
            &method,
            super::ScoreInput {
                notes: &[],
                synopsis: "梗概",
                samples: &samples,
            },
            Some(&score),
        );
        assert_eq!(rating["previous_evidence"][0]["number"], 4);
        assert_eq!(rating["previous_evidence"][0]["says"], "依据");
        assert_eq!(rating["previous_evidence"][0]["quotes"][0]["quote"], "甲。");
        Ok(())
    });
}

#[test]
fn document_window_full_step_and_checkpoint() {
    use ai7_marks::findings::{Batch, Covered, Disposal, NewFinding, Unit};
    use ai7_protocol::{
        ops::findings::{CoverageStage, CoverageState, FindingCategory, Sureness},
        work::order::{GapWhy, WorkKind},
    };
    with_writer(|writer, b| {
        let (manuscript, id) = writer.transaction(|w| {
            let d=DocumentId::random();
            let t=TaskId::random();
            order(w, d, t, "one", 0, "running")?;
            let manuscript = ManuscriptId::random();
            w.execute(
                "INSERT INTO manuscripts(id,book) VALUES(?1,?2)",
                params![manuscript.to_string(), b.to_string()],
            )
            .map_err(not_written)?;
            let unit = Unit::Volume {
                first: None,
                last: None,
                texts: &[],
            };
            super::register_volumes(w, manuscript, t, &[unit], &GapWhy::NoModel {})?;
            let count =
                |w: &Write<'_>, sql: &str| w.query_row(sql, [], |r| r.get::<_, u32>(0)).unwrap();
            let gap = "SELECT count(*) FROM coverage WHERE state='unchecked' AND why IS NOT NULL";
            assert_eq!(count(w, gap), 1);
            let full = format!("{t}/one/look/0");
            w.execute("INSERT INTO run_steps(id,task,order_key,step,place,op,state) VALUES(?1,?2,'one','look',0,'scan','running')",params![full,t.to_string()]).map_err(not_written)?;
            let mut batch = Batch {
                task: t,
                step: "look".into(),
                work: WorkKind::Scan,
                model: None,
                version: VersionId::random(),
                findings: vec![NewFinding {
                    category: FindingCategory::Typo,
                    seen: None,
                    near: None,
                    related: vec![],
                    reason: "合成".into(),
                    fix: None,
                    basis: None,
                    standard: None,
                    sureness: Sureness::Likely,
                    inferred: false,
                    mechanical: false,
                    loose: false,
                    replaces: None,
                }],
            };
            let checked = [Covered {
                stage: CoverageStage::CrossCheck,
                unit,
                state: CoverageState::Checked,
                why: None,
            }];
            assert!(super::commit_window(w, manuscript, &batch, &checked, |_, _| Ok(())).is_err());
            batch.step = full;
            w.execute_batch("SAVEPOINT window_test")
                .map_err(not_written)?;
            let result = super::commit_window(w, manuscript, &batch, &checked, |w, ids| {
                assert_eq!(ids.len(), 1);
                assert_eq!(count(w, "SELECT count(*) FROM findings"), 1);
                assert_eq!(count(w, gap), 0);
                Err(ai7_manuscript::record::refused("存盘失败"))
            });
            assert!(result.is_err());
            w.execute_batch("ROLLBACK TO window_test; RELEASE window_test")
                .map_err(not_written)?;
            assert_eq!(count(w, "SELECT count(*) FROM findings"), 0);
            assert_eq!(count(w, gap), 1);
            let ids = super::commit_window(w, manuscript, &batch, &checked, |w, _| {
                w.execute(
                    "UPDATE run_steps SET state='done' WHERE id=?1",
                    [&batch.step],
                )
                .map_err(not_written)?;
                Ok(())
            })?;
            super::dispose_finding(w, manuscript, ids[0], &Disposal::Withdrawn { reason: None })?;
            assert_eq!(count(w, "SELECT count(*) FROM finding_fates"), 1);
            assert_eq!(
                count(
                    w,
                    "SELECT count(*) FROM partition_versions WHERE area='documents'"
                ),
                1
            );
            Ok((manuscript,ids[0]))
        }).unwrap();
        writer
            .transaction(|w| {
                let version = |w: &Write<'_>| {
                    w.query_row(
                        "SELECT version FROM partition_versions WHERE area='documents'",
                        [],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap()
                };
                let before = version(w);
                super::dispose_finding(w, manuscript, id, &Disposal::Listed)?;
                assert_eq!(version(w), before + 1);
                Ok(())
            })
            .unwrap();
    });
}

#[test]
fn document_external_review_is_bound_to_this_text_and_uses_all_aliases() {
    use ai7_protocol::{ids::ChapterId, work::archive::Reveal};
    let chapter = ChapterId::random();
    let reveal = Reveal {
        secret: "身份".into(),
        chapter,
        at: None,
    };
    let names = check::Person {
        names: &["周北", "阿北"],
    };
    let secret = check::Secret {
        reveal: &reveal,
        who: &[check::Person { names: &["周北"] }],
        outcome: check::Outcome::Is,
        words: &["凶手"],
        told_in: &[],
    };
    let cx = super::ReviewContext {
        channel: Channel::External,
        people: Some(&[names]),
        sources: Some(check::Sources {
            grounds: &[],
            claims: &[],
            answers: Some(&[
                check::Answer {
                    at: check::SentenceAt {
                        passage: 1,
                        sentence: 0,
                    },
                    said: "支持",
                },
                check::Answer {
                    at: check::SentenceAt {
                        passage: 1,
                        sentence: 1,
                    },
                    said: "支持",
                },
            ]),
        }),
        secrets: Some(check::Secrets {
            list: &[secret],
            chapters: &[chapter],
        }),
        ..context()
    };
    let old = prepared(&[("a", "阿北回来了。真凶已经落网。")]);
    let checked = super::screen_draft(old.draft(), cx);
    assert!(matches!(
        checked.items[&check::Check::Grounds],
        check::State::Done(_)
    ));
    let questions = super::spoiler_questions(old.draft(), cx, &checked);
    assert_eq!(questions.len(), 1);
    assert!(!questions[0].spots.is_empty());
    let next = prepared(&[("a", "阿北就是凶手。")]);
    let checked_next = super::screen_draft(next.draft(), cx);
    assert!(!checked_next.blocks.is_empty());
    assert!(checked_next.blocks[0].says.contains("第1句"));
    for people in [&[][..], &[names, names][..]] {
        let screened = super::screen_draft(
            old.draft(),
            super::ReviewContext {
                people: Some(people),
                ..cx
            },
        );
        assert!(
            matches!(&screened.items[&check::Check::Spoilers],check::State::Partly(s) if s.contains("人物表"))
        );
    }
    assert_ne!(
        questions[0].id,
        super::spoiler_questions(next.draft(), cx, &checked_next)[0].id
    );
    assert!(
        checked
            .stamps()
            .iter()
            .all(|stamp| !stamp.holds_article(cx.channel, &super::writing::passages(next.draft())))
    );
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let started = begin(
            w,
            b,
            t,
            &key,
            d,
            Goal::New {
                kind: DocumentKind::Press,
                channel: Channel::External,
                audience: None,
            },
            20,
        )?;
        let made = super::Made {
            manuscript: Some((ai7_protocol::ids::RoundId::random(), VersionId::random())),
            used: &MadeWith {
                task: t,
                skills: vec![],
                model: "replay".into(),
                method: None,
            },
        };
        let submit = |cx: super::ReviewContext<'_>,
                      w: &mut Write<'_>,
                      draft: &super::PreparedDraft,
                      answers: &[(String, bool)]| {
            super::publish(
                w,
                &started,
                super::Delivery {
                    prepared: draft,
                    context: cx,
                    spoiler_answers: answers,
                    made: &made,
                    rating: super::Rating::Keep,
                },
                21,
            )
        };
        for missing in [
            super::ReviewContext {
                sources: None,
                ..cx
            },
            super::ReviewContext {
                secrets: None,
                ..cx
            },
        ] {
            assert!(
                matches!(submit(missing,w,&old,&[])?,super::Published::Missing(m) if !m.is_empty())
            );
        }
        let run = |w: &mut Write<'_>,
                   prepared: &super::PreparedDraft,
                   answers: &[(String, bool)]| submit(cx, w, prepared, answers);
        assert!(matches!(
            run(w, &old, &[])?,
            super::Published::ReviewNeeded(_)
        ));
        let answers = [(questions[0].id.clone(), false)];
        assert!(matches!(
            run(w, &next, &answers)?,
            super::Published::Blocked(_)
        ));
        assert!(matches!(
            run(w, &prepared(&[("a", "换了说法。")]), &answers)?,
            super::Published::ReviewNeeded(_)
        ));
        assert!(latest(w, d)?.is_none());
        let incomplete = super::ReviewContext {
            secrets: Some(check::Secrets {
                list: &[secret],
                chapters: &[],
            }),
            ..cx
        };
        assert!(matches!(
            submit(incomplete, w, &old, &answers)?,
            super::Published::ReviewNeeded(_)
        ));
        let checked = super::screen_draft(old.draft(), incomplete);
        let questions = super::spoiler_questions(old.draft(), incomplete, &checked);
        assert_eq!(questions.len(), 1);
        assert!(matches!(
            submit(incomplete, w, &old, &[(questions[0].id.clone(), false)])?,
            super::Published::Written { .. }
        ));
        let id = versions(w, d)?[0].id;
        let saved = super::read_checks(w, id)?.unwrap();
        assert!(saved.lines.iter().any(|s| s.contains("缺揭底章，未查全")));
        assert_eq!(saved.spoiler_reviews, 1);
        assert!(matches!(
            submit(context(), w, &old, &[])?,
            super::Published::Written {
                outcome: Written::Saved { version: 1, .. },
                ..
            }
        ));
        assert!(allowed(w, id, Channel::External)?);
        let n:i64=w.query_row("SELECT count(*) FROM checks c JOIN document_versions v ON c.digest=v.digest AND c.version=v.version WHERE v.id=?1 AND c.seal NOT LIKE 'note:%'",[id.to_string()],|r|r.get(0)).map_err(ai7_store::unreadable)?;
        assert_eq!(n, 3);
        // 同一份正文再查一遍，补齐了揭底章，不应改掉上次检查的说明。
        w.execute(
            "UPDATE work_orders SET state='done',receipt='{}' WHERE task=?1 AND key='one'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let two = order(w, d, t, "two", 1, "running")?;
        let second = begin(w, b, t, &two, d, Goal::Revise(latest(w, d)?.unwrap().0), 22)?;
        let second_result = super::publish(
            w,
            &second,
            super::Delivery {
                prepared: &old,
                context: cx,
                spoiler_answers: &answers,
                made: &made,
                rating: super::Rating::Keep,
            },
            23,
        )?;
        assert!(matches!(second_result, super::Published::Written { .. }));
        let second_id = versions(w, d)?[1].id;
        assert!(
            super::read_checks(w, second_id)?
                .unwrap()
                .lines
                .iter()
                .all(|line| !line.contains("缺揭底章"))
        );
        assert!(
            super::read_checks(w, id)?
                .unwrap()
                .lines
                .iter()
                .any(|line| line.contains("缺揭底章"))
        );
        Ok(())
    });
}

#[test]
fn document_writing_filters_channels_and_rejects_forged_quotes() {
    use ai7_protocol::work::terms::{Tag, Tags};
    let tags = Tags::of([Tag::InternalOnly]);
    let sample = shown("这是原稿里确实写过的原话。");
    let materials = [super::WritingMaterial::Paragraph {
        text: &sample,
        tags: &tags,
    }];
    for channel in [
        Channel::Internal,
        Channel::Tool,
        Channel::Author,
        Channel::External,
    ] {
        let data = super::writing_material(super::WritingInput {
            directions: "初稿",
            channel,
            read_through: false,
            materials: &materials,
            current: None,
            findings: &[],
        });
        assert_eq!(
            data["materials"].as_array().unwrap().len(),
            usize::from(channel == Channel::Internal)
        );
    }
    let reply = super::DraftReply {
        comments: vec![],
        title: "标题".into(),
        sections: vec![super::DraftSection {
            relies: Some(Default::default()),
            key: "a".into(),
            title: None,
            paragraphs: vec!["“这是原稿里确实写过的原话。”".into()],
        }],
    };
    assert_eq!(
        super::prepare_draft(reply, &[sample], true).retry_sections(),
        ["a"]
    );
    assert!(
        serde_json::from_value::<super::DraftSection>(
            serde_json::json!({"key":"a","paragraphs":["甲"],"verified":true,"at":null})
        )
        .is_err()
    );
    assert!(
        serde_json::from_value::<super::ScoreReply>(
            serde_json::json!({"items":[],"risks":[],"total":100})
        )
        .is_err()
    );
}

#[test]
fn document_new_piece_is_independent_and_scoring_has_no_writing_inputs() {
    scenario(|w, b, d, t| {
        initial(w, b, d, t)?;
        let other = DocumentId::random();
        let second = TaskId::random();
        let key = order(w, other, second, "one", 0, "running")?;
        let started = begin(w, b, second, &key, other, new_goal(), 30)?;
        finish(w, &started, &draft("另一篇"), None, 31)?;
        assert_eq!(latest(w, d)?.unwrap().1.title, "初稿");
        assert_eq!(versions(w, d)?.len(), 1);
        assert_eq!(latest(w, other)?.unwrap().1.title, "另一篇");
        Ok(())
    });
    let sample = [shown("甲。")];
    let method = Method::builtin();
    let request = super::score_request(
        super::SCORE_INSTRUCTIONS,
        &method,
        super::ScoreInput {
            notes: &["笔记"],
            synopsis: "梗概",
            samples: &sample,
        },
        None,
    );
    assert_eq!(request["grades"].as_object().unwrap().len(), 5);
    assert_eq!(request["fine"].as_object().unwrap().len(), 3);
    let keys: std::collections::BTreeSet<_> = request["material"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, ["notes", "synopsis", "samples"].into());
    assert!(
        request["instructions"]
            .as_str()
            .unwrap()
            .contains("高风险未经人工复核")
    );
    let mut response = grade(&method, &sample[0], false);
    response.items[0].comment = "全书没有某个问题。".into();
    let score = super::calculate(&method, response, &sample, &Default::default(), None);
    assert!(!super::scoring::complete(&score, false));
    assert!(super::scoring::complete(&score, true));
}

fn submit(
    w: &mut Write<'_>,
    started: &super::Started,
    text: &str,
    now: i64,
) -> Result<Written, ServiceError> {
    let method = Method::builtin();
    let sample = [shown("甲。")];
    let made = MadeWith {
        task: started.task(),
        skills: vec![],
        model: "replay".into(),
        method: Some(method.name.clone()),
    };
    let delivery = super::Delivery {
        prepared: &prepared(&[("a", text)]),
        context: context(),
        spoiler_answers: &[],
        made: &super::Made {
            manuscript: None,
            used: &made,
        },
        rating: super::Rating::Rate {
            method: &method,
            reply: grade(&method, &sample[0], false),
            paragraphs: &sample,
            stale: &Default::default(),
        },
    };
    let super::Published::Written { outcome, .. } = super::publish(w, started, delivery, now)?
    else {
        panic!("交稿未写入")
    };
    Ok(outcome)
}

#[test]
fn review_second_order_after_beside_keeps_own_score_and_receipt() {
    scenario(|w, b, d, t| {
        initial(w, b, d, TaskId::random())?;
        let one = order(w, d, t, "one", 0, "running")?;
        let two = order(w, d, t, "two", 1, "waiting")?;
        let base = latest(w, d)?.unwrap().0;
        let first = begin(w, b, t, &one, d, Goal::Revise(base), 23)?;
        w.execute(
            "UPDATE tasks SET state='interrupted',page='needs_editor' WHERE id=?1",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let edited = save_edit(w, b, d, base, &draft("手改"), 24)?;
        super::save_version(w, b, d, edited, None, 25)?;
        w.execute(
            "UPDATE tasks SET state='running',page='running' WHERE id=?1",
            [t.to_string()],
        )
        .map_err(not_written)?;
        assert_eq!(
            submit(w, &first, "旁稿", 26)?,
            Written::Saved {
                version: 3,
                beside: true
            }
        );
        w.execute(
            "UPDATE work_orders SET state='done',receipt='{}' WHERE task=?1 AND key='one'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        w.execute(
            "UPDATE work_orders SET state='running' WHERE task=?1 AND key='two'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let base = latest(w, d)?.unwrap().0;
        assert_eq!(base.version, 2);
        let second = begin(w, b, t, &two, d, Goal::Revise(base), 27)?;
        assert_eq!(
            submit(w, &second, "新稿", 28)?,
            Written::Saved {
                version: 4,
                beside: false
            }
        );
        let list = versions(w, d)?;
        assert_eq!(list.len(), 4);
        assert_eq!(
            latest(w, d)?.unwrap().1.body.sections[0].blocks,
            [Block::Paragraph {
                text: "新稿".into()
            }]
        );
        for one in &list[2..] {
            assert!(super::read_score(w, one.id)?.is_some());
        }
        assert_eq!(
            submit(w, &first, "旁稿", 29)?,
            Written::Saved {
                version: 3,
                beside: true
            }
        );
        assert_eq!(
            submit(w, &second, "新稿", 29)?,
            Written::Saved {
                version: 4,
                beside: false
            }
        );
        assert_eq!(versions(w, d)?.len(), 4);
        merge_version(w, d, 10)?;
        assert_eq!(
            submit(w, &first, "旁稿", 30)?,
            Written::Saved {
                version: 4,
                beside: true
            }
        );
        assert_eq!(
            submit(w, &second, "新稿", 30)?,
            Written::Saved {
                version: 5,
                beside: false
            }
        );
        let count: i64 = w
            .query_row("SELECT count(*) FROM scores", [], |r| r.get(0))
            .map_err(ai7_store::unreadable)?;
        assert_eq!(count, 2);
        Ok(())
    });
}

#[test]
fn review_waiting_before_its_dependency_is_not_a_writer() {
    scenario(|w, b, d, t| {
        let later = order(w, d, t, "b", 0, "waiting")?;
        let first = order(w, d, t, "a", 1, "running")?;
        let started = begin(w, b, t, &first, d, new_goal(), 1)?;
        assert_eq!(
            finish(w, &started, &draft("一"), None, 2)?,
            Written::Saved {
                version: 1,
                beside: false
            }
        );
        w.execute(
            "UPDATE work_orders SET state='running' WHERE task=?1 AND key='b'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let at = latest(w, d)?.unwrap().0;
        assert!(matches!(
            begin(w, b, t, &later, d, Goal::Revise(at), 3)
                .err()
                .unwrap()
                .kind,
            ErrorKind::DocumentRefused(DocumentRefused::Writing { .. })
        ));
        w.execute(
            "UPDATE work_orders SET state='done',receipt='{}' WHERE task=?1 AND key='a'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let next = begin(w, b, t, &later, d, Goal::Revise(at), 4)?;
        let u = TaskId::random();
        let other = order(w, d, u, "c", 0, "running")?;
        let err = begin(w, b, u, &other, d, Goal::Revise(at), 5)
            .err()
            .unwrap();
        assert_eq!(
            err.kind,
            ErrorKind::DocumentRefused(DocumentRefused::Writing { task: t })
        );
        w.execute(
            "UPDATE tasks SET state='cancelled',page='finished' WHERE id=?1",
            [u.to_string()],
        )
        .map_err(not_written)?;
        assert_eq!(
            finish(w, &next, &draft("二"), None, 6)?,
            Written::Saved {
                version: 2,
                beside: false
            }
        );
        Ok(())
    });
}

#[test]
fn review_named_detached_draft() {
    scenario(|w, b, d, t| {
        initial(w, b, d, t)?;
        save_edit(w, b, d, latest(w, d)?.unwrap().0, &draft("待存版"), 21)?;
        merge_version(w, d, 22)?;
        let id = super::save_version(w, b, d, latest(w, d)?.unwrap().0, Some("手改版本名"), 23)?;
        let list = versions(w, d)?;
        assert!(list[2].beside);
        assert_eq!(list[2].id, id);
        assert_eq!(list[2].version.name.as_deref(), Some("手改版本名"));
        Ok(())
    });
}

#[test]
fn review_debug_hides_draft_and_version_text() {
    scenario(|w, b, d, t| {
        initial(w, b, d, t)?;
        let test = draft("标题不可打印");
        save_edit(w, b, d, latest(w, d)?.unwrap().0, &test, 21)?;
        merge_version(w, d, 22)?;
        let list = versions(w, d)?;
        assert!(list[0].detached.is_some());
        for text in [format!("{test:?}"), format!("{list:?}")] {
            assert!(!text.contains("标题不可打印") && !text.contains('丙'));
        }
        Ok(())
    });
}

#[test]
fn review_score_insert_failure_rolls_back_frozen_draft_and_publication() {
    with_writer(|writer, b| {
        let d = DocumentId::random();
        let t = TaskId::random();
        let at = writer
            .transaction(|w| {
                initial(w, b, d, t)?;
                save_edit(w, b, d, latest(w, d)?.unwrap().0, &draft("手改"), 21)
            })
            .unwrap();
        let failed=writer.transaction(|w|{
            let key=order(w,d,t,"two",1,"running")?;
            let started=begin(w,b,t,&key,d,Goal::Revise(at),22)?;
            w.execute_batch("CREATE TEMP TRIGGER reject_score BEFORE INSERT ON scores BEGIN SELECT RAISE(ABORT,'test rollback'); END;").map_err(not_written)?;
            submit(w,&started,"新稿",23)
        });
        assert!(failed.is_err());
        writer
            .transaction(|w| {
                assert_eq!(versions(w, d)?.len(), 1);
                let (base, hand, _) = latest(w, d)?.unwrap();
                assert_eq!(base, at);
                assert_eq!(hand.title, "手改");
                let count: i64 = w
                    .query_row("SELECT count(*) FROM scores", [], |r| r.get(0))
                    .map_err(ai7_store::unreadable)?;
                assert_eq!(count, 0);
                Ok(())
            })
            .unwrap();
    });
}

#[test]
fn review_manual_score_survives_publishing_second_version() {
    scenario(|w, b, d, t| {
        let one = order(w, d, t, "one", 0, "running")?;
        let started = begin(w, b, t, &one, d, new_goal(), 1)?;
        submit(w, &started, "初稿", 2)?;
        let id = versions(w, d)?[0].id;
        let method = Method::builtin();
        let score = calc::change(
            &method,
            &super::read_score(w, id)?.unwrap(),
            &[ai7_protocol::ops::documents::ScoreChange::Score {
                item: method.items[0].key.clone(),
                score: Some(105),
            }],
        )
        .unwrap();
        super::record_score(w, b, d, id, DocumentSource::Editor, &score, 3)?;
        w.execute(
            "UPDATE work_orders SET state='done',receipt='{}' WHERE task=?1 AND key='one'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let two = order(w, d, t, "two", 1, "running")?;
        let next = begin(w, b, t, &two, d, Goal::Revise(latest(w, d)?.unwrap().0), 4)?;
        assert_eq!(
            submit(w, &next, "新稿", 5)?,
            Written::Saved {
                version: 2,
                beside: false
            }
        );
        let saved = super::read_score(w, versions(w, d)?[1].id)?.unwrap();
        assert_eq!(saved.sheet.items[0].edited, Some(105));
        assert_eq!(saved.sheet.total, score.sheet.total);
        Ok(())
    });
}

#[test]
fn review_short_concepts_are_not_failed_quotes() {
    let short = prepared(&[("a", "结论为“修改后再议”。")]);
    assert!(short.retry_sections().is_empty());
    assert!(short.notices().iter().any(|n| n.reason.contains("看一眼")));
    assert_eq!(
        prepared(&[("b", "“不符合要求的长引文内容”")]).retry_sections(),
        ["b"]
    );
}

#[test]
fn review_repeated_grouping_is_idempotent_and_survives_revision() {
    let ids = [FindingId::random(), FindingId::random()];
    let groups = [calc::Point {
        title: "a".into(),
        ids: vec![ids[0]],
    }];
    let grouped = super::group_findings(prepared(&[("a", "旧稿")]), &ids, &groups).unwrap();
    let next = super::group_findings(grouped, &ids, &groups).unwrap();
    let count = |draft: &Draft| {
        draft
            .body
            .sections
            .iter()
            .flat_map(|s| &s.entry)
            .flat_map(|e| &e.findings)
            .count()
    };
    assert_eq!(count(next.draft()), 2);
    let changed = super::revise(
        next.draft(),
        &[],
        &[("a".into(), calc::Update::Revise)],
        prepared(&[("a", "新稿")]),
    );
    assert_eq!(count(changed.prepared.draft()), 2);
    let mut actual: Vec<_> = changed
        .prepared
        .draft()
        .body
        .sections
        .iter()
        .flat_map(|s| &s.entry)
        .flat_map(|entry| &entry.findings)
        .copied()
        .collect();
    actual.sort();
    let mut expected = ids;
    expected.sort();
    assert_eq!(actual, expected);
}

#[test]
fn review_remaining_sections_lose_stale_verification() {
    let p = shown("天亮了。");
    let quote = format!("{{{{quote:{}:s1}}}}", p.paragraph());
    let old = super::prepare_draft(
        super::DraftReply {
            comments: vec![],
            title: "报告".into(),
            sections: vec![super::DraftSection {
                relies: Some(Default::default()),
                key: "a".into(),
                title: None,
                paragraphs: vec![quote, "全书没有某个问题。".into()],
            }],
        },
        std::slice::from_ref(&p),
        true,
    );
    let mut reply = prepared(&[]);
    reply.read_through = false;
    let next = super::revise(
        old.draft(),
        &[super::ChangedParagraph {
            old: Some(&p),
            new: None,
        }],
        &[("a".into(), calc::Update::Keep)],
        reply,
    );
    assert!(matches!(
        next.prepared.draft().body.sections[0].blocks[0],
        Block::Quote {
            verified: false,
            ..
        }
    ));
    assert_eq!(next.prepared.retry_sections(), ["a"]);
    let mut editor = old.draft;
    editor.body.sections[0].set_by = SetBy::Editor;
    let mut answer = prepared(&[]);
    answer.read_through = false;
    let result = super::revise(
        &editor,
        &[super::ChangedParagraph {
            old: Some(&p),
            new: None,
        }],
        &[("a".into(), calc::Update::Withdraw)],
        answer,
    );
    assert!(result.prepared.retry_sections().is_empty());
    assert!(result.editor_kept.contains("a"));
    assert!(
        result
            .prepared
            .notices()
            .iter()
            .any(|n| n.section == "a" && n.reason.contains("引文核不上") && !n.sentence.is_empty())
    );
    assert!(
        matches!(&result.prepared.draft().body.sections[0].blocks[0],Block::Quote{verified:false,text,..} if text=="天亮了。")
    );
    assert!(
        result.prepared.draft().body.sections[0].blocks[1] == editor.body.sections[0].blocks[1]
    );
    let replaced = super::revise(
        next.prepared.draft(),
        &[],
        &[("a".into(), calc::Update::Revise)],
        prepared(&[("a", "新结论")]),
    );
    assert!(replaced.prepared.notices().is_empty());
    assert!(replaced.prepared.draft().body.sections[0].title.is_none());
}

#[test]
fn review_author_does_not_receive_evidence() {
    let method = Method::builtin();
    let p = shown("甲。");
    let score = super::calculate(
        &method,
        grade(&method, &p, false),
        &[p],
        &Default::default(),
        None,
    );
    let data = super::writing_material(super::WritingInput {
        directions: "方向",
        channel: Channel::Author,
        read_through: true,
        materials: &[],
        current: Some(&score),
        findings: &[],
    });
    assert!(data.get("previous_evidence").is_none() && data.get("current_evidence").is_none());
    assert!(data.to_string().contains("文学品质"));
    assert!(!data.to_string().contains("评语"));
    assert!(data.get("total").is_none() && data.get("risks").is_none());
    let internal = super::writing_material(super::WritingInput {
        directions: "写法",
        channel: Channel::Internal,
        read_through: true,
        materials: &[],
        current: Some(&score),
        findings: &[],
    });
    assert!(internal["risks"].is_array() && internal["total"].is_number());
}

#[test]
fn review_id_fragments_with_short_last_group_do_not_survive() {
    let result = calc::fill("见1234-abcd-abcd-12:s1尾", &Default::default());
    assert_eq!(result.text, "见尾");
    assert_eq!(result.dropped, 1);
    let result = calc::fill("20261228：S1线", &Default::default());
    assert_eq!(result.text, "20261228：S1线");
    assert_eq!(
        calc::fill("2026-12-28：S1线", &Default::default()).text,
        "2026-12-28：S1线"
    );
}

#[test]
fn review_round_trip_dependencies_comments_conclusion_and_origins() {
    scenario(|w, b, d, t| {
        use super::{Published, Rating};
        let one = order(w, d, t, "one", 0, "running")?;
        let first = begin(w, b, t, &one, d, new_goal(), 1)?;
        let method = Method::builtin();
        let samples = [shown("甲。")];
        let made = super::Made {
            manuscript: None,
            used: &MadeWith {
                task: t,
                model: "replay".into(),
                skills: vec![],
                method: None,
            },
        };
        let run = |w: &mut Write<'_>,
                   start: &super::Started,
                   doc: &super::PreparedDraft,
                   rating: Rating<'_>| {
            super::publish(
                w,
                start,
                super::Delivery {
                    prepared: doc,
                    context: context(),
                    spoiler_answers: &[],
                    made: &made,
                    rating,
                },
                5,
            )
        };
        let stale = Default::default();
        let rate = |reply| Rating::Rate {
            method: &method,
            reply,
            paragraphs: &samples,
            stale: &stale,
        };
        let answer = || grade(&method, &samples[0], false);
        let draft = |name: &str, first: &str| {
            let model = serde_json::json!({
                "title": "报告",
                "sections": [
                    {"key":"a","paragraphs":[first],"relies":{"items":[name]}},
                    {"key":"b","paragraphs":["未改"],"relies":{"items":[method.items[1].name]}}
                ]
            });
            super::prepare_draft(serde_json::from_value(model).unwrap(), &[], true)
        };
        let name = &method.items[0].name;
        let mut doc = draft(name, "推荐本书出版。");
        let mut missing = draft(name, "评估");
        missing.relies.remove("a");
        assert!(
            matches!(run(w,&first,&missing,rate(answer()))?,Published::RewriteNeeded(ns) if ns.iter().any(|n|n.section=="a"))
        );
        let mut r = answer();
        r.links.pop();
        assert!(matches!(
            run(w, &first, &doc, rate(r))?,
            Published::ScoreNeeded
        ));
        let mut r = answer();
        r.items[0].evidence[0].says = "前句。这里有“不在稿件里的长引文内容”。".into();
        assert!(
            matches!(run(w,&first,&doc,rate(r))?,Published::ScoreCorrection(ns) if ns.iter().any(|n| n.sentence.starts_with("这里") &&n.reason.contains("引文")))
        );
        assert!(matches!(
            run(w, &first, &draft("错项", "评估"), rate(answer()))?,
            Published::RewriteNeeded(_)
        ));
        let revise = || super::ScoreReply {
            conclusion: Some(Conclusion::ReviseFirst),
            ..answer()
        };
        assert!(
            matches!(run(w,&first,&doc,rate(revise()))?,Published::RewriteNeeded(ns) if ns.iter().any(|n|n.section=="a"))
        );
        let ids = [FindingId::random(), FindingId::random()];
        doc = super::group_findings(
            draft(name, "目前不能推荐出版。"),
            &ids,
            &[calc::Point {
                title: "a".into(),
                ids: vec![ids[0]],
            }],
        )
        .unwrap();
        let mut r = revise();
        r.items[0].evidence[0].says = "可以叫作“转折”。".into();
        assert!(
            matches!(run(w,&first,&doc,rate(r))?,Published::Written{internal_notices,..} if internal_notices.iter().any(|n|n.reason.contains("看一眼")))
        );
        let id = versions(w, d)?[0].id;
        let before = super::read_score(w, id)?.unwrap();
        let item = &method.items[0].key;
        assert!(before.relies["a"].items.contains(item));
        let now = calc::change(
            &method,
            &before,
            &[ai7_protocol::ops::documents::ScoreChange::Score {
                item: item.clone(),
                score: Some(105),
            }],
        )
        .unwrap();
        super::record_score(w, b, d, id, DocumentSource::Editor, &now, 6)?;
        w.execute(
            "UPDATE work_orders SET state='done',receipt='{}' WHERE task=?1 AND key='one'",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let two = order(w, d, t, "two", 1, "running")?;
        let (at, old, _) = latest(w, d)?.unwrap();
        let second = begin(w, b, t, &two, d, Goal::Revise(at), 7)?;
        let mut reply = draft(name, "改后");
        reply.draft.body.sections[1].blocks.clear();
        reply.comments = vec![
            (method.items[0].name.clone(), "新评语".into()),
            (method.items[1].key.clone(), "不能带入".into()),
        ];
        let next = super::rewrite_comments(&old, &before.relies, &before, &now, reply);
        assert!(next.retry_sections().is_empty());
        assert!(matches!(
            run(w, &second, &next, Rating::Keep)?,
            Published::Written { .. }
        ));
        let saved = super::read_score(w, versions(w, d)?[1].id)?.unwrap();
        assert!(saved.sheet.items[0].comment == "新评语");
        assert!(saved.sheet.items[1] == before.sheet.items[1]);
        let body = latest(w, d)?.unwrap().1.body;
        assert!(body.sections[1] == old.body.sections[1]);
        assert!(body.sections[0] != old.body.sections[0]);
        assert_eq!(
            body.sections
                .iter()
                .flat_map(|s| &s.entry)
                .flat_map(|e| &e.findings)
                .copied()
                .collect::<Vec<_>>(),
            ids
        );
        Ok(())
    });
}

#[test]
fn review_editor_section_with_different_conclusion_only_warns() {
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let first = begin(w, b, t, &key, d, new_goal(), 1)?;
        let method = Method::builtin();
        let samples = [shown("甲。")];
        let mut doc = prepared(&[("a", "目前不能推荐出版。")]);
        doc.draft.body.sections[0].set_by = SetBy::Editor;
        let result = super::publish(
            w,
            &first,
            super::Delivery {
                prepared: &doc,
                context: context(),
                spoiler_answers: &[],
                made: &super::Made {
                    manuscript: None,
                    used: &MadeWith {
                        task: t,
                        model: "replay".into(),
                        skills: vec![],
                        method: None,
                    },
                },
                rating: super::Rating::Rate {
                    method: &method,
                    reply: grade(&method, &samples[0], false),
                    paragraphs: &samples,
                    stale: &Default::default(),
                },
            },
            2,
        )?;
        assert!(
            matches!(result,super::Published::Written{notices,..} if notices.iter().any(|n|n.section=="a"&&n.reason.contains("结论")))
        );
        Ok(())
    })
}

#[test]
fn review_rewrite_clears_the_previous_title_marker() {
    let mut old = prepared(&[("a", "原判断"), ("b", "编辑定稿")]).draft;
    for s in &mut old.body.sections {
        s.title = Some("沿用旧稿结论，未复核 结构".into());
    }
    old.body.sections[1].set_by = SetBy::Editor;
    let result = super::revise(
        &old,
        &[],
        &[
            ("a".into(), calc::Update::Revise),
            ("b".into(), calc::Update::Revise),
        ],
        prepared(&[("a", "新判断")]),
    );
    let sections = &result.prepared.draft().body.sections;
    assert!(sections[0].title.as_deref() == Some("结构"));
    assert!(sections[1] == old.body.sections[1]);
}

#[test]
fn third_interrupted_order_does_not_claim_another_orders_result() {
    scenario(|w, b, d, t| {
        initial(w, b, d, TaskId::random())?;
        let at = latest(w, d)?.unwrap().0;
        let a = order(w, d, t, "a", 0, "running")?;
        let first = begin(w, b, t, &a, d, Goal::Revise(at), 25)?;
        w.execute(
            "UPDATE work_orders SET state='interrupted' WHERE key='a'",
            [],
        )
        .map_err(not_written)?;
        let key = order(w, d, t, "b", 1, "running")?;
        let other = begin(w, b, t, &key, d, Goal::Revise(at), 26)?;
        assert_eq!(
            submit(w, &other, "第二单", 27)?,
            Written::Saved {
                version: 2,
                beside: false
            }
        );
        w.execute_batch("UPDATE work_orders SET state='done',receipt='{}' WHERE key='b';UPDATE work_orders SET state='running' WHERE key='a'").map_err(not_written)?;
        assert!(super::result_version(w, &first)?.is_none());
        assert!(super::resume(w, &first).is_err());
        w.execute(
            "UPDATE tasks SET grant_epoch=grant_epoch+1 WHERE id=?1",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let super::Resumed::Continue(resumed) = super::resume(w, &first)? else {
            panic!()
        };
        assert_eq!(submit(w, &first, "迟到", 28)?, Written::Closed);
        assert_eq!(
            submit(w, &resumed, "第一单", 28)?,
            Written::Saved {
                version: 3,
                beside: true
            }
        );
        assert!(
            matches!(&latest(w,d)?.unwrap().1.body.sections[0].blocks[0], Block::Paragraph{text} if text=="第二单")
        );
        assert!(matches!(
            super::resume(w, &resumed)?,
            super::Resumed::Finished(Written::Saved {
                version: 3,
                beside: true
            })
        ));
        assert_eq!(versions(w, d)?.len(), 3);
        Ok(())
    })
}

fn allowed(w: &Write<'_>, id: VersionId, channel: Channel) -> Result<bool, ServiceError> {
    use ai7_protocol::work::{
        order::Work,
        samples::sample,
        terms::{Artifact, Operator},
    };
    use ai7_runtime::exit::{self, Content};
    let mut order = sample("normal").order;
    order.work = Work::DerivedDocument {};
    order.document = Some(DocumentKind::Press);
    order.channel = channel;
    let (body, basis): (String, String) = w
        .query_row(
            "SELECT content,coalesce(version,id) FROM document_versions WHERE id=?1",
            [id.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(ai7_store::unreadable)?;
    Ok(exit::allow(
        w,
        &order,
        Operator::EmitDocument,
        &[Content {
            kind: Artifact::DraftDoc,
            body: &body,
            version: basis.parse().unwrap(),
            replaces: false,
        }],
    )?
    .is_ok())
}

#[test]
fn third_notes_without_stamps_survive_unchanged_edits() {
    scenario(|w, b, d, t| {
        let one = order(w, d, t, "one", 0, "running")?;
        let started = begin(
            w,
            b,
            t,
            &one,
            d,
            Goal::New {
                kind: DocumentKind::Press,
                channel: Channel::Internal,
                audience: None,
            },
            1,
        )?;
        let made = super::Made {
            manuscript: None,
            used: &MadeWith {
                task: t,
                skills: vec![],
                model: "replay".into(),
                method: None,
            },
        };
        let doc = prepared(&[("a", "说明")]);
        let result = super::publish(
            w,
            &started,
            super::Delivery {
                prepared: &doc,
                context: super::ReviewContext {
                    manuscript: None,
                    ..context()
                },
                spoiler_answers: &[],
                rating: super::Rating::Keep,
                made: &made,
            },
            2,
        )?;
        assert!(matches!(result, super::Published::Written { .. }));
        let id = versions(w, d)?[0].id;
        let saved = super::read_checks(w, id)?.unwrap();
        assert!(!allowed(w, id, Channel::Internal)?);
        assert_eq!(
            w.query_row("SELECT count(*) FROM checks", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        w.execute(
            "UPDATE work_orders SET state='done',receipt='{}' WHERE task=?1",
            [t.to_string()],
        )
        .map_err(not_written)?;
        let (at, mut draft, _) = latest(w, d)?.unwrap();
        draft.title = "另取名".into();
        let edited = save_edit(w, b, d, at, &draft, 3)?;
        let copy = super::save_version(w, b, d, edited, None, 4)?;
        assert!(super::read_checks(w, copy)?.unwrap().lines == saved.lines);
        draft.body.sections[0].blocks.clear();
        let edited = save_edit(w, b, d, latest(w, d)?.unwrap().0, &draft, 5)?;
        let changed = super::save_version(w, b, d, edited, None, 6)?;
        assert!(super::read_checks(w, changed)?.is_none());
        Ok(())
    })
}

#[test]
fn third_unanswered_facts_and_partial_people_do_not_pass_exit() {
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let first = begin(
            w,
            b,
            t,
            &key,
            d,
            Goal::New {
                kind: DocumentKind::Press,
                channel: Channel::External,
                audience: None,
            },
            1,
        )?;
        let doc = prepared(&[("a", "前句。后句。")]);
        let made = super::Made {
            manuscript: Some((ai7_protocol::ids::RoundId::random(), VersionId::random())),
            used: &MadeWith {
                task: t,
                skills: vec![],
                model: "replay".into(),
                method: None,
            },
        };
        let at = |sentence| check::SentenceAt {
            passage: 1,
            sentence,
        };
        let answers = [
            check::Answer {
                at: at(0),
                said: "支持",
            },
            check::Answer {
                at: at(1),
                said: "支持",
            },
        ];
        let claims = [
            check::Claim {
                at: at(0),
                basis: check::Basis::Grounds(&["g"]),
            },
            check::Claim {
                at: at(1),
                basis: check::Basis::Grounds(&["g"]),
            },
        ];
        let run = |w: &mut Write<'_>, answers| {
            super::publish(
                w,
                &first,
                super::Delivery {
                    prepared: &doc,
                    context: super::ReviewContext {
                        sources: Some(check::Sources {
                            grounds: &[],
                            claims: &claims,
                            answers,
                        }),
                        secrets: Some(check::Secrets {
                            list: &[],
                            chapters: &[],
                        }),
                        ..context()
                    },
                    spoiler_answers: &[],
                    rating: super::Rating::Keep,
                    made: &made,
                },
                2,
            )
        };
        assert!(
            matches!(run(w,Some(&answers[..1]))?,super::Published::FactsNeeded(missing) if missing==[at(1)])
        );
        assert!(latest(w, d)?.is_none());
        assert!(matches!(
            run(w, Some(&answers))?,
            super::Published::Written { .. }
        ));
        let id = versions(w, d)?[0].id;
        assert!(super::read_checks(w, id)?.is_some());
        assert!(!allowed(w, id, Channel::External)?);
        Ok(())
    })
}

#[test]
fn third_publication_checks_every_structured_quote() {
    use ai7_protocol::{ops::documents::EntryDetail, work::standard::Quoted};
    let real = "确实在原稿里的这句话";
    let fake = "伪造出来的一句长引文";
    let p = shown(real);
    let at = p
        .place(ai7_text::TextRange::new(0, ai7_text::utf16_len(real)))
        .unwrap();
    for channel in [Channel::External, Channel::Internal] {
        scenario(|w, b, d, t| {
            let key = order(w, d, t, "one", 0, "running")?;
            let first = begin(
                w,
                b,
                t,
                &key,
                d,
                Goal::New {
                    kind: DocumentKind::Press,
                    channel,
                    audience: None,
                },
                1,
            )?;
            let made = super::Made {
                manuscript: Some((ai7_protocol::ids::RoundId::random(), VersionId::random())),
                used: &MadeWith {
                    task: t,
                    skills: vec![],
                    model: "replay".into(),
                    method: None,
                },
            };
            let facts = [check::Answer {
                at: check::SentenceAt {
                    passage: 1,
                    sentence: 0,
                },
                said: "支持",
            }];
            let run = |w: &mut Write<'_>, doc: &super::PreparedDraft| {
                super::publish(
                    w,
                    &first,
                    super::Delivery {
                        prepared: doc,
                        context: super::ReviewContext {
                            sources: Some(check::Sources {
                                grounds: &[],
                                claims: &[],
                                answers: Some(&facts),
                            }),
                            secrets: Some(check::Secrets {
                                list: &[],
                                chapters: &[],
                            }),
                            ..context()
                        },
                        spoiler_answers: &[],
                        rating: super::Rating::Keep,
                        made: &made,
                    },
                    2,
                )
            };
            let quoted = |s: &str| Quoted {
                quote: s.into(),
                at,
            };
            let item = |text: &str, s: &str| Block::Item {
                text: text.into(),
                finding: FindingId::random(),
                seen: Some(quoted(s)),
            };
            let structured = |block: Block, s: &str| {
                let mut doc = draft("结构稿");
                doc.body.sections[0].blocks = vec![block];
                doc.body.sections[0].entry = Some(EntryDetail {
                    seen: vec![quoted(s)],
                    ..Default::default()
                });
                super::PreparedDraft::structured(doc, std::slice::from_ref(&p), true)
            };
            let bad = format!("“{fake}”");
            for doc in [
                structured(Block::Paragraph { text: bad.clone() }, real),
                structured(
                    Block::List {
                        items: vec![bad.clone()],
                    },
                    real,
                ),
                structured(
                    Block::Table {
                        columns: vec![bad.clone()],
                        rows: vec![],
                    },
                    real,
                ),
                structured(item(&bad, real), real),
                structured(item("判断", fake), real),
                structured(item("判断", real), fake),
            ] {
                assert!(matches!(run(w, &doc)?, super::Published::RewriteNeeded(_)));
                assert!(versions(w, d)?.is_empty());
            }
            let good = structured(
                Block::Paragraph {
                    text: format!("“{real}”"),
                },
                real,
            );
            assert!(matches!(run(w, &good)?, super::Published::Written { .. }));
            Ok(())
        })
    }
}

#[test]
fn third_concepts_and_direct_speech_are_distinct_and_located() {
    for line in [
        "他说“我亲手，”又说“杀了他”。",
        "她写道：‘归乡’。",
        "他问，“转折”",
        "“三个，四个”",
    ] {
        assert_eq!(prepared(&[("a", line)]).retry_sections(), ["a"]);
    }
    let doc = prepared(&[("a", "归乡。并列“修改后再议”“归乡”“转折”。")]);
    assert!(doc.retry_sections().is_empty());
    assert_eq!(doc.notices().len(), 3);
    assert!(doc.notices().iter().all(|n| n.sentence.starts_with("并列")));
    let p = shown("证据。");
    let answer = super::DraftReply {
        title: "标题".into(),
        comments: vec![],
        sections: vec![super::DraftSection {
            key: "a".into(),
            title: None,
            relies: None,
            paragraphs: vec![format!(
                "前句{{{{quote:{}:s1}}}}。后句{{{{quote:{}:s9}}}}。",
                p.paragraph(),
                p.paragraph()
            )],
        }],
    };
    let doc = super::prepare_draft(answer, &[p], true);
    assert!(doc.notices()[0].sentence.starts_with("后句"));
}

#[test]
fn third_structured_findings_and_new_findings() {
    let ids = [FindingId::random(), FindingId::random()];
    let mut old = prepared(&[("a", "旧节"), ("b", "重复")]).draft;
    for s in &mut old.body.sections {
        s.entry.as_mut().unwrap().findings = vec![ids[0]];
    }
    assert!(
        !super::PreparedDraft::structured(old.clone(), &[], true)
            .retry_sections()
            .is_empty()
    );
    old.body.sections.pop();
    let mut answer = prepared(&[("c", "新增")]);
    answer.draft.body.sections[0]
        .entry
        .as_mut()
        .unwrap()
        .findings = vec![ids[1]];
    let next = super::revise(&old, &[], &[("a".into(), calc::Update::Withdraw)], answer);
    let mut actual: Vec<_> = next
        .prepared
        .draft()
        .body
        .sections
        .iter()
        .flat_map(|s| &s.entry)
        .flat_map(|e| &e.findings)
        .copied()
        .collect();
    let mut expected = ids;
    actual.sort();
    expected.sort();
    assert_eq!(actual, expected);
}

#[test]
fn third_conclusion_only_change_rewrites_explicit_conclusion() {
    let method = Method::builtin();
    let mut before = calc::score(&method, &Default::default(), None);
    before.sheet.conclusion = Some(Conclusion::Recommend);
    let mut now = before.clone();
    now.sheet.conclusion = Some(Conclusion::ReviseFirst);
    let old = prepared(&[("a", "推荐本书出版。"), ("b", "建议出版社核对地名。")]);
    assert_eq!(
        super::comment_sections(
            old.draft(),
            &old.relies,
            &calc::changed(&before.sheet, &now.sheet),
            &now
        ),
        ["a".into()].into()
    );
    let next = super::rewrite_comments(
        &old.draft,
        &old.relies,
        &before,
        &now,
        prepared(&[("a", "修改后再议。")]),
    );
    assert!(next.retry_sections().is_empty());
    assert!(next.draft.body.sections[0] != old.draft.body.sections[0]);
    assert!(next.draft.body.sections[1] == old.draft.body.sections[1]);
}

#[test]
fn third_author_retry_never_includes_scoring_text() {
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let first = begin(
            w,
            b,
            t,
            &key,
            d,
            Goal::New {
                kind: DocumentKind::AuthorReport,
                channel: Channel::Author,
                audience: None,
            },
            1,
        )?;
        let method = Method::builtin();
        let p = [shown("样段。")];
        let made = super::Made {
            manuscript: None,
            used: &MadeWith {
                task: t,
                skills: vec![],
                model: "replay".into(),
                method: None,
            },
        };
        let run = |w: &mut Write<'_>, doc: &super::PreparedDraft, r| {
            super::publish(
                w,
                &first,
                super::Delivery {
                    prepared: doc,
                    context: context(),
                    spoiler_answers: &[],
                    made: &made,
                    rating: super::Rating::Rate {
                        method: &method,
                        reply: r,
                        paragraphs: &p,
                        stale: &Default::default(),
                    },
                },
                2,
            )
        };
        let answer = || {
            let mut r = grade(&method, &p[0], false);
            r.items[0].evidence[0].says = "内部扣分“转折”。".into();
            r
        };
        let bad = prepared(&[("a", "不推荐。")]);
        let super::Published::RewriteNeeded(notes) = run(w, &bad, answer())? else {
            panic!()
        };
        assert!(!notes.iter().any(|n| n.sentence.contains("内部扣分")));
        let good = prepared(&[("a", "推荐出版。")]);
        let mut r = answer();
        r.items[0].comment = "前句。评语中“找不到的伪造长引文”。".into();
        r.risks[0].note = "前句。风险中“找不到的伪造长引文”。".into();
        let super::Published::ScoreCorrection(notes) = run(w, &good, r)? else {
            panic!()
        };
        assert!(
            notes
                .iter()
                .any(|n| n.section == method.items[0].key && n.sentence.starts_with("评语中"))
        );
        assert!(
            notes
                .iter()
                .any(|n| n.section == method.risks[0].key && n.sentence.starts_with("风险中"))
        );
        let mut r = answer();
        r.items[0].comment = "评语中“转折”。".into();
        r.risks[0].note = "风险中“转折”。".into();
        assert!(matches!(
            run(w, &good, r)?,
            super::Published::Written { .. }
        ));
        let saved = super::read_checks(w, versions(w, d)?[0].id)?.unwrap();
        assert!(
            !saved
                .notices
                .iter()
                .any(|n| n.sentence.contains("内部扣分"))
        );
        assert!(saved.notices.iter().any(|n| n.reason.contains("没有列明")));
        for label in ["内部扣分", "评语中", "风险中"] {
            assert!(
                saved
                    .internal_notices
                    .iter()
                    .any(|n| n.sentence.contains(label))
            );
        }
        assert!(saved.lines.iter().any(|s| s.contains("意思没有查")));
        Ok(())
    })
}

#[test]
fn third_seen_and_merged_passages_block_spoilers() {
    use ai7_protocol::{
        ids::ChapterId,
        work::{archive::Reveal, standard::Quoted},
    };
    let chapter = ChapterId::random();
    let reveal = Reveal {
        secret: "结局".into(),
        chapter,
        at: None,
    };
    let names = [check::Person { names: &["林明"] }];
    let secrets = [check::Secret {
        reveal: &reveal,
        who: &names,
        outcome: check::Outcome::Is,
        words: &["凶手"],
        told_in: &[],
    }];
    let cx = super::ReviewContext {
        channel: Channel::External,
        people: Some(&names),
        secrets: Some(check::Secrets {
            list: &secrets,
            chapters: &[chapter],
        }),
        sources: Some(check::Sources {
            grounds: &[],
            claims: &[],
            answers: Some(&[]),
        }),
        ..context()
    };
    let p = shown("林明是凶手。");
    let q = Quoted {
        at: p
            .place(ai7_text::TextRange::new(0, ai7_text::utf16_len(p.text())))
            .unwrap(),
        quote: p.text().into(),
    };
    let old = prepared(&[("a", "引介")]);
    let checked = super::screen_draft(old.draft(), cx);
    let id = super::spoiler_questions(old.draft(), cx, &checked)[0]
        .id
        .clone();
    for kind in 0..3 {
        let mut body = old.draft.clone();
        let section = &mut body.body.sections[0];
        let entry = section.entry.as_mut().unwrap();
        match kind {
            0 => {
                section.blocks = vec![Block::Item {
                    finding: FindingId::random(),
                    text: "引介".into(),
                    seen: Some(q.clone()),
                }]
            }
            1 => entry.seen.push(q.clone()),
            _ => entry
                .merged
                .push(prepared(&[("b", p.text())]).draft.body.sections.remove(0)),
        }
        let doc = super::PreparedDraft::structured(body, std::slice::from_ref(&p), true);
        let checked = super::screen_draft(doc.draft(), cx);
        let source = if kind == 2 {
            "并进来的那条"
        } else {
            "出处"
        };
        assert!(
            checked
                .blocks
                .iter()
                .any(|block| block.says.contains(source))
        );
        assert_ne!(
            id,
            super::spoiler_questions(doc.draft(), cx, &checked)[0].id
        );
        scenario(|w, b, d, t| {
            let key = order(w, d, t, "one", 0, "running")?;
            let first = begin(
                w,
                b,
                t,
                &key,
                d,
                Goal::New {
                    kind: DocumentKind::Press,
                    channel: Channel::External,
                    audience: None,
                },
                1,
            )?;
            let made = super::Made {
                manuscript: Some((ai7_protocol::ids::RoundId::random(), VersionId::random())),
                used: &MadeWith {
                    task: t,
                    skills: vec![],
                    model: "replay".into(),
                    method: None,
                },
            };
            assert!(matches!(
                super::publish(
                    w,
                    &first,
                    super::Delivery {
                        prepared: &doc,
                        context: cx,
                        spoiler_answers: &[],
                        rating: super::Rating::Keep,
                        made: &made
                    },
                    2
                )?,
                super::Published::Blocked(_)
            ));
            Ok(())
        })
    }
}

fn fourth_quote(text: &str, source: &str) -> super::PreparedDraft {
    super::prepare_draft(
        super::DraftReply {
            title: "引文核查".into(),
            comments: vec![],
            sections: vec![super::DraftSection {
                key: "a".into(),
                title: None,
                paragraphs: vec![text.into()],
                relies: None,
            }],
        },
        &[shown(source)],
        true,
    )
}

#[test]
fn fourth_quote_concepts_and_source_match() {
    for text in [
        "承认“动手”",
        "坦白“动手”",
        "回应“动手”",
        "骂“动手”",
        "吼“动手”",
        "叹“动手”",
        "心想“动手”",
        "写着“动手”",
        "说着“动手”",
        "原话是“动手”",
        "他说——“动手”",
        "“动手”——他回应。",
        "概念“归途”",
        "观念“归途”",
        "信念“归途”",
        "悬念“归途”",
        "据说“归途”",
        "提到“归途”",
        "写到“归途”",
        "不好说“归途”",
        "没有解答“归途”",
        "没话说“归途”",
        "他说“杀了他”",
        "“动手”，他说完就走了。",
        "“动手”他说。",
        "“动手”，他回应。",
        "人称“阿北”",
        "小说“归途”",
        "传说“归途”",
        "学说“归途”",
        "知道“归途”",
        "报道“归途”",
        "味道“归途”",
        "描写“归途”",
        "改写“归途”",
        "叫“阿北”",
        "表示“转折”",
        "“《归乡》”",
        "“1.0版”",
        "“100%”",
        "“阿·北”",
        "“甲、乙”",
        "“甲-乙”",
        "“归乡”这部小说。",
    ] {
        let doc = fourth_quote(text, "其他。");
        assert!(doc.retry_sections().is_empty(), "{text}");
        assert!(
            doc.notices().iter().any(|n| n.reason.contains("看一眼")),
            "{text}"
        );
    }
    assert!(
        fourth_quote("“这是原话。”", "这是原话。")
            .retry_sections()
            .is_empty()
    );
    for line in [
        "他说“我杀了他。”",
        "“我杀了他。”，他说。",
        "原话是“我杀了他。”",
    ] {
        let doc = fourth_quote(line, "我杀了他。");
        assert!(doc.retry_sections().is_empty() && doc.notices().is_empty());
    }
}

#[test]
fn fourth_speech_and_long_quote_reasons() {
    for text in [
        "“我杀了他”，他说。",
        "“动手”,阿北喊！",
        "他答：“动手”",
        "他道，“动手”",
        "他说“我亲手，”又说“杀了他”",
        "“动，手”",
        "“动；手”",
        "“动……手”",
        "“动？手”",
        "“动！手”",
        "“这句非常长的引文不存在”",
    ] {
        let doc = fourth_quote(text, "其他。");
        assert_eq!(doc.retry_sections(), ["a"], "{text}");
        assert!(
            doc.notices()
                .iter()
                .any(|n| n.reason.contains("稿件里找不到这句话")
                    && n.reason.contains("不是引原话就去掉引号")),
            "{text}"
        );
    }
    let doc = fourth_quote("“这句非常长的引文确实存在”", "这句非常长的引文确实存在");
    assert_eq!(doc.retry_sections(), ["a"]);
    assert!(
        doc.notices()
            .iter()
            .any(|n| n.reason.contains("请改用引文占位"))
    );
}

#[test]
fn fourth_repeated_finding_respects_editor_in_either_order() {
    let id = FindingId::random();
    let item = Block::Item {
        finding: id,
        text: "条目".into(),
        seen: None,
    };
    for (first, second, retry) in [
        (SetBy::Editor, SetBy::Ai7, vec!["b"]),
        (SetBy::Ai7, SetBy::Editor, vec!["a"]),
        (SetBy::Editor, SetBy::Editor, vec![]),
    ] {
        let mut draft = prepared(&[("a", "甲"), ("b", "乙")]).draft;
        for (s, by) in draft.body.sections.iter_mut().zip([first, second]) {
            s.set_by = by;
            s.blocks = vec![item.clone()];
        }
        let doc = super::PreparedDraft::structured(draft, &[], true);
        assert_eq!(doc.retry_sections(), retry);
        assert!(!doc.notices().is_empty());
    }
    let mut d = draft("条目");
    d.body.sections[0].set_by = SetBy::Editor;
    d.body.sections[0].blocks = vec![item.clone(), item];
    let doc = super::PreparedDraft::structured(d, &[], true);
    assert!(doc.retry_sections().is_empty() && !doc.notices().is_empty());
    assert_eq!(doc.draft().body.sections[0].blocks.len(), 2);
}

#[test]
fn fourth_editor_quotes_survive_storage_as_unverified() {
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let first = begin(
            w,
            b,
            t,
            &key,
            d,
            Goal::New {
                kind: DocumentKind::Press,
                channel: Channel::Internal,
                audience: None,
            },
            1,
        )?;
        let mut doc = draft("标题");
        let s = &mut doc.body.sections[0];
        s.set_by = SetBy::Editor;
        let p = shown("旧。");
        let q = |text: &str| ai7_protocol::work::standard::Quoted {
            at: p.place(ai7_text::TextRange::new(0, 1)).unwrap(),
            quote: text.into(),
        };
        s.blocks = vec![Block::Item {
            finding: FindingId::random(),
            seen: Some(q("原话甲")),
            text: "编辑的字".into(),
        }];
        s.entry.get_or_insert_default().seen = vec![q("原话乙")];
        let doc = super::PreparedDraft::structured(doc, &[], true);
        let made = super::Made {
            manuscript: None,
            used: &MadeWith {
                task: t,
                skills: vec![],
                model: "replay".into(),
                method: None,
            },
        };
        assert!(matches!(
            super::publish(
                w,
                &first,
                super::Delivery {
                    prepared: &doc,
                    context: context(),
                    spoiler_answers: &[],
                    made: &made,
                    rating: super::Rating::Keep
                },
                2
            )?,
            super::Published::Written { .. }
        ));
        let saved = latest(w, d)?.unwrap().1;
        let blocks = &saved.body.sections[0].blocks;
        assert!(matches!(&blocks[0],Block::Item{text,..} if text=="编辑的字"));
        for expected in ["原话甲", "原话乙"] {
            assert!(
                blocks.iter().any(
                    |b| matches!(b,Block::Quote{verified:false,at:None,text} if text==expected)
                )
            );
        }
        Ok(())
    })
}

#[test]
fn fourth_author_no_numeric_scores() {
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let first = begin(
            w,
            b,
            t,
            &key,
            d,
            Goal::New {
                kind: DocumentKind::AuthorReport,
                channel: Channel::Author,
                audience: None,
            },
            1,
        )?;
        let method = Method::builtin();
        let p = [shown("甲。")];
        let made = super::Made {
            manuscript: None,
            used: &MadeWith {
                task: t,
                skills: vec![],
                model: "replay".into(),
                method: None,
            },
        };
        let run = |w: &mut Write<'_>, doc: &super::PreparedDraft| {
            super::publish(
                w,
                &first,
                super::Delivery {
                    prepared: doc,
                    context: context(),
                    spoiler_answers: &[],
                    made: &made,
                    rating: super::Rating::Rate {
                        method: &method,
                        reply: grade(&method, &p[0], false),
                        paragraphs: &p,
                        stale: &Default::default(),
                    },
                },
                2,
            )
        };
        for line in [
            "写得十分生动。",
            "处理得十分好。",
            "把握得十分到位。",
            "显得十分单薄。",
            "给十分重要的提示。",
            "写得万分动人。",
        ] {
            let doc = prepared(&[("a", line)]);
            assert!(
                !super::publication::author_scores(&doc, &[], &mut vec![]),
                "{line}"
            );
        }
        let score = prepared(&[("a", "这一项得十分。")]);
        assert!(
            matches!(run(w,&score)?,super::Published::RewriteNeeded(n) if n.iter().any(|n|n.sentence=="这一项得十分。" && n.reason.contains("得十分")))
        );
        for line in [
            "总分：81。",
            "得分八十分。",
            "评分为 89.5。",
            "打分９０。",
            "85/100。",
            "文学品质85分。",
            "本书得了八十五分。",
            "分数为85。",
            "8.5/10。",
            "总分“85”。",
            "给八分。",
            "打了八十分。",
            "扣三分。",
            "中文语言与表达：18分。",
        ] {
            let doc = prepared(&[("a", &format!("前句。{line}"))]);
            assert!(
                matches!(run(w,&doc)?,super::Published::RewriteNeeded(n) if n.iter().any(|n|n.section=="a"&&n.sentence==line)),
                "{line}"
            );
        }
        let mut doc = prepared(&[
            (
                "a",
                "十分好，三十分钟，八点二十分。优秀。全书后三分之一节奏偏慢。删去百分之十的篇幅。三分之二的读者。评分一栏留空。总分两部分展开。打分两次。百分之八十。五分之四。满分一百分。",
            ),
            ("b", "总分八十。"),
        ]);
        doc.draft.body.sections[1].set_by = SetBy::Editor;
        doc.draft.title = "总分100分".into();
        assert!(
            matches!(run(w,&doc)?,super::Published::RewriteNeeded(n) if n.iter().any(|n|n.section=="标题"))
        );
        doc.draft.title = "意见".into();
        let source = shown("总分95。");
        let direct = super::prepare_draft(
            super::DraftReply {
                title: "意见".into(),
                comments: vec![],
                sections: vec![super::DraftSection {
                    key: "a".into(),
                    title: None,
                    paragraphs: vec!["原文里有“总分95。”这几个字。".into()],
                    relies: Some(Default::default()),
                }],
            },
            &[source],
            true,
        );
        // 这里不真正交稿，核实已比对的原话不触发分数提示。
        assert!(!super::publication::author_scores(
            &direct,
            &[],
            &mut vec![]
        ));
        let mut old = doc.draft.clone();
        old.title = "总分85".into();
        let mut doc = super::revise(&old, &[], &[], prepared(&[])).prepared;
        let q = shown("总分95。");
        let quoted = ai7_protocol::work::standard::Quoted {
            quote: q.text().into(),
            at: q.place(ai7_text::TextRange::new(0, 5)).unwrap(),
        };
        let section = &mut doc.draft.body.sections[0];
        section.blocks.push(Block::Quote {
            text: q.text().into(),
            at: Some(quoted.at),
            verified: true,
        });
        section.blocks.push(Block::Paragraph {
            text: format!("原文提及{}", q.text()),
        });
        section.entry.as_mut().unwrap().seen.push(quoted);
        assert!(doc.title_by == SetBy::Editor);
        let mut shadow = prepared(&[("a", "正文")]);
        let child = prepared(&[("c", "总分95。")]).draft.body.sections.remove(0);
        shadow.draft.body.sections[0]
            .entry
            .as_mut()
            .unwrap()
            .merged
            .push(child);
        assert!(super::publication::author_scores(&shadow, &[], &mut vec![]));
        assert!(
            matches!(run(w,&doc)?,super::Published::Written{notices,..} if notices.iter().any(|n|n.section=="b"&&n.reason.contains("分数")))
        );
        Ok(())
    })
}

#[test]
fn fourth_extracted_empty_people_are_not_missing() {
    use ai7_protocol::{ids::ChapterId, work::archive::Reveal};
    let chapter = ChapterId::random();
    let earlier = ChapterId::random();
    let reveal = Reveal {
        secret: "结局".into(),
        chapter,
        at: None,
    };
    let names = [check::Person { names: &["江舟"] }];
    let hidden = check::Secret {
        reveal: &reveal,
        who: &names,
        outcome: check::Outcome::Is,
        words: &["凶手"],
        told_in: &[],
    };
    let told = check::Secret {
        told_in: &[earlier],
        ..hidden
    };
    let missing = check::Secret {
        reveal: &Reveal {
            chapter: ChapterId::random(),
            ..reveal.clone()
        },
        ..hidden
    };
    let anonymous = check::Secret { who: &[], ..hidden };
    let people_twice = [names[0], names[0]];
    let chapters = [earlier, chapter];
    for (people, list, chapter_order, expected_questions, allowed_out) in [
        (None, vec![], &chapters[..], 0, false),
        (Some(&[][..]), vec![], &chapters[..], 0, true),
        (Some(&names[..]), vec![hidden], &chapters[..], 1, true),
        (Some(&names[..]), vec![hidden], &[][..], 1, true),
        (
            Some(&people_twice[..]),
            vec![told, hidden],
            &chapters[..],
            1,
            true,
        ),
        (None, vec![hidden], &chapters[..], 1, false),
        (Some(&[][..]), vec![anonymous], &chapters[..], 1, true),
        (Some(&names[..]), vec![], &chapters[..], 0, true),
        (
            Some(&names[..]),
            vec![told, missing],
            &chapters[..],
            1,
            true,
        ),
        (Some(&[][..]), vec![hidden], &chapters[..], 1, false),
    ] {
        scenario(|w, b, d, t| {
            let key = order(w, d, t, "one", 0, "running")?;
            let first = begin(
                w,
                b,
                t,
                &key,
                d,
                Goal::New {
                    kind: DocumentKind::Press,
                    channel: Channel::External,
                    audience: None,
                },
                1,
            )?;
            let doc = prepared(&[("a", "春天来了。")]);
            let made = super::Made {
                manuscript: Some((ai7_protocol::ids::RoundId::random(), VersionId::random())),
                used: &MadeWith {
                    task: t,
                    skills: vec![],
                    model: "replay".into(),
                    method: None,
                },
            };
            let cx = super::ReviewContext {
                channel: Channel::External,
                people,
                sources: Some(check::Sources {
                    grounds: &[],
                    claims: &[],
                    answers: Some(&[check::Answer {
                        at: check::SentenceAt {
                            passage: 1,
                            sentence: 0,
                        },
                        said: "支持",
                    }]),
                }),
                secrets: Some(check::Secrets {
                    list: &list,
                    chapters: chapter_order,
                }),
                ..context()
            };
            let report = super::screen_draft(doc.draft(), cx);
            let questions = super::spoiler_questions(doc.draft(), cx, &report);
            assert_eq!(questions.len(), expected_questions);
            if people.is_some_and(|p| p.is_empty()) && list.is_empty() {
                assert!(
                    matches!(report.items.get(&check::Check::Grounds),Some(check::State::Done(line)) if line.contains("已核对，稿件没有人物"))
                );
            }
            let answers: Vec<_> = questions.iter().map(|q| (q.id.clone(), false)).collect();
            assert!(matches!(
                super::publish(
                    w,
                    &first,
                    super::Delivery {
                        prepared: &doc,
                        context: cx,
                        spoiler_answers: &answers,
                        made: &made,
                        rating: super::Rating::Keep
                    },
                    2
                )?,
                super::Published::Written { .. }
            ));
            let id = versions(w, d)?[0].id;
            assert_eq!(allowed(w, id, Channel::External)?, allowed_out);
            if !allowed_out {
                let n:i64=w.query_row("SELECT count(*) FROM checks WHERE seal IN ('fact_scanned','spoiler_scanned')",[],|r|r.get(0)).unwrap();
                assert_eq!(n, 0);
            }
            Ok(())
        })
    }
}

#[test]
fn fourth_editor_title_quote_only_warns() {
    let title = "“稿件里根本不存在的长引文”";
    let doc = super::PreparedDraft::structured_with_title(draft(title), &[], true, SetBy::Editor);
    assert!(!doc.retry_title());
    assert!(doc.notices().iter().any(|n| n.section == "标题"));
    assert!(doc.draft().title == title);
    assert!(super::PreparedDraft::structured(draft(title), &[], true).retry_title());
}

#[test]
fn fourth_revise_does_not_return_editor_duplicates_to_the_model() {
    let id = FindingId::random();
    for ai in [false, true] {
        let mut old = prepared(&[("a", "甲"), ("b", "乙")]).draft;
        for section in &mut old.body.sections {
            section.set_by = SetBy::Editor;
            section.entry.as_mut().unwrap().findings.push(id);
        }
        if ai {
            old.body.sections[0].set_by = SetBy::Ai7;
        }
        let updated = super::revise(
            &old,
            &[],
            &[
                ("a".into(), calc::Update::Keep),
                ("b".into(), calc::Update::Keep),
            ],
            prepared(&[]),
        );
        if ai {
            assert_eq!(updated.prepared.retry_sections(), ["a"]);
        } else {
            assert!(updated.prepared.retry_sections().is_empty());
        }
        assert!(
            updated
                .prepared
                .notices()
                .iter()
                .any(|n| n.reason.contains("列了多次"))
        );
        assert!(updated.prepared.draft().body.sections == old.body.sections);
    }
}

#[test]
fn fifth_title_kept_in_both_revision_paths() {
    let title = "全书没有错字。";
    let old = draft(title);
    let scored = calc::score(&Method::builtin(), &Default::default(), None);
    let empty = || super::PreparedDraft::structured(draft(""), &[], false);
    let fresh = super::PreparedDraft::structured(old.clone(), &[], false);
    for doc in [
        fresh,
        empty(),
        super::prepare_draft(
            super::DraftReply {
                title: " ".into(),
                sections: vec![],
                comments: vec![],
            },
            &[],
            true,
        ),
    ] {
        assert!(doc.retry_title());
        assert!(
            doc.notices()
                .iter()
                .any(|n| n.section == "标题" && !n.reason.is_empty())
        );
    }
    for doc in [
        super::PreparedDraft::structured_with_title(old.clone(), &[], false, SetBy::Editor),
        super::revise(&old, &[], &[], empty()).prepared,
        super::rewrite_comments(&old, &Default::default(), &scored, &scored, empty()),
    ] {
        assert!(!doc.retry_title());
        assert!(doc.draft.title == title && doc.title_by == SetBy::Editor);
        assert!(
            doc.notices()
                .iter()
                .any(|n| n.section == "标题" && n.reason.contains("通读"))
        );
        assert!(
            !doc.notices()
                .iter()
                .any(|n| n.section == "标题" && n.sentence.trim().is_empty())
        );
    }
}

#[test]
fn fifth_changed_method_preserves_editor_and_rewrites_ai() {
    let method = Method::builtin();
    let score = calc::score(&method, &Default::default(), None);
    let mut before = score.clone();
    let mut removed = score.sheet.items[0].clone();
    removed.key = "已撤销".into();
    before.sheet.items.push(removed);
    let mut doc = prepared(&[("a", "手定"), ("b", "沿用")]);
    doc.draft.body.sections[0].set_by = SetBy::Editor;
    for on in doc.relies.values_mut() {
        on.items.insert("已撤销".into());
        on.items.insert(method.items[0].key.clone());
        on.risks.insert("旧风险".into());
    }
    assert_eq!(
        super::comment_sections(&doc.draft, &doc.relies, &Default::default(), &score),
        ["b".into()].into()
    );
    let next = super::rewrite_comments(
        &doc.draft,
        &doc.relies,
        &before,
        &score,
        prepared(&[("b", "改写")]),
    );
    assert!(next.retry_sections().is_empty());
    scenario(|w, b, d, t| {
        let key = order(w, d, t, "one", 0, "running")?;
        let first = begin(w, b, t, &key, d, new_goal(), 1)?;
        let samples = [shown("甲。")];
        let result = super::publish(
            w,
            &first,
            super::Delivery {
                prepared: &next,
                context: context(),
                spoiler_answers: &[],
                made: &super::Made {
                    manuscript: None,
                    used: &MadeWith {
                        task: t,
                        model: "replay".into(),
                        skills: vec![],
                        method: None,
                    },
                },
                rating: super::Rating::Rate {
                    method: &method,
                    reply: grade(&method, &samples[0], false),
                    paragraphs: &samples,
                    stale: &Default::default(),
                },
            },
            2,
        )?;
        assert!(
            matches!(result,super::Published::Written{notices,..} if notices.iter().any(|n|n.section=="a"&&n.reason.contains("对不上")))
        );
        let saved = super::read_score(w, versions(w, d)?[0].id)?.unwrap();
        assert_eq!(
            saved.relies["a"].items,
            [method.items[0].key.clone()].into()
        );
        assert!(saved.relies["a"].risks.is_empty());
        assert!(latest(w, d)?.unwrap().1.body.sections[0] == doc.draft.body.sections[0]);
        Ok(())
    })
}

#[test]
fn fifth_new_claim_moves_finding_from_other() {
    let ids = [FindingId::random(), FindingId::random()];
    for n in [1, 2] {
        let old = super::group_findings(prepared(&[("a", "甲")]), &ids, &[]).unwrap();
        let mut reply = prepared(&[("a", "乙")]);
        reply.draft.body.sections[0]
            .entry
            .as_mut()
            .unwrap()
            .findings = ids[..n].to_vec();
        let next = super::revise(
            &old.draft,
            &[],
            &[("a".into(), calc::Update::Revise)],
            reply,
        )
        .prepared;
        assert!(next.retry_sections().is_empty());
        let sections = &next.draft.body.sections;
        assert_eq!(sections.len(), 3 - n);
        assert_eq!(sections[0].entry.as_ref().unwrap().findings.len(), n);
        if n == 1 {
            assert_eq!(sections[1].entry.as_ref().unwrap().findings, [ids[1]]);
        }
    }
}

#[test]
fn fifth_merged_editor_quote_and_inline_original() {
    let p = shown("天亮了。");
    let q = ai7_protocol::work::standard::Quoted {
        quote: p.text().into(),
        at: p.place(ai7_text::TextRange::new(0, 4)).unwrap(),
    };
    let mut old = prepared(&[("a", "原文是天亮了。")]).draft;
    let s = &mut old.body.sections[0];
    s.set_by = SetBy::Editor;
    let mut child = prepared(&[("c", "并入")]).draft.body.sections.remove(0);
    child.entry.as_mut().unwrap().seen.push(q.clone());
    s.entry.as_mut().unwrap().merged.push(child);
    s.entry.as_mut().unwrap().seen.push(q);
    let doc = super::PreparedDraft::structured(old.clone(), &[], true);
    assert!(doc.retry_sections().is_empty());
    let merged = &doc.draft.body.sections[0].entry.as_ref().unwrap().merged[0];
    assert!(
        merged
            .blocks
            .iter()
            .any(|b| matches!(b,Block::Quote{text,verified:false,..} if text==p.text()))
    );
    let next = super::revise(
        &old,
        &[super::ChangedParagraph {
            old: Some(&p),
            new: None,
        }],
        &[],
        prepared(&[]),
    )
    .prepared;
    assert_eq!(next.draft.body.sections[0].blocks.len(), 1);
    assert!(
        next.notices()
            .iter()
            .any(|n| n.sentence == p.text() && n.reason.contains("核不上"))
    );
}
