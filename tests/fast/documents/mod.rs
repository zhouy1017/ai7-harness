//! 用实际备份、恢复和合并路径检查两台电脑各自保存的文档版本。
use crate::restore::{Machine, book};
use ai7_documents::core::{self, Draft, Goal};
use ai7_protocol::{
    ids::{DocumentId, TaskId, VersionId},
    ops::documents::{Block, DocumentAt, DocumentBody, Section},
    work::{order::OrderKey, standard::SetBy},
};
use ai7_store::backup::Scope;

fn seed(machine: &Machine) -> DocumentId {
    assert!(ai7_tests::task_id().is_some());
    let doc = DocumentId::random();
    let first = VersionId::random();
    machine.edit(0,&format!(r#"INSERT INTO documents(id,kind,channel,at) VALUES('{doc}','editorial_report','internal',1);
        INSERT INTO document_versions(id,document,made_by,title,digest,at,content)
        VALUES('{first}','{doc}','editor','初版',x'01',1,'{{"sections":[]}}');"#));
    doc
}

fn edit(machine: &Machine, doc: DocumentId, title: &str, text: &str) {
    let draft = Draft {
        title: title.into(),
        body: DocumentBody {
            sections: vec![Section {
                key: "a".into(),
                title: None,
                set_by: SetBy::Editor,
                blocks: vec![Block::Paragraph { text: text.into() }],
                entry: None,
            }],
        },
    };
    machine
        .shelf()
        .book(book(0))
        .run(move |w| {
            core::save_edit(
                w,
                book(0),
                doc,
                DocumentAt {
                    version: 1,
                    edits: 0,
                },
                &draft,
                2,
            )
        })
        .unwrap();
}

#[test]
fn review_different_drafts_frozen_by_one_order_survive_real_merge() {
    for (title, text) in [("乙", "正文"), ("甲", "改文")] {
        let mut here = Machine::with_two_books();
        let doc = seed(&here);
        let task = TaskId::random();
        let there = here.copy();
        edit(&here, doc, "甲", "正文");
        edit(&there, doc, title, text);
        for m in [&here, &there] {
            m.edit(0,&format!(r#"INSERT INTO tasks(id,kind,title,state,frozen) VALUES('{task}','document','写稿','running','{{}}');
            INSERT INTO work_orders(task,key,place,kind,target,state,body) VALUES('{task}','one',0,'report','{doc}','running','{{"target":{{"on":"document","document":"{doc}"}}}}');"#));
            m.shelf()
                .book(book(0))
                .run(move |w| {
                    core::begin(
                        w,
                        book(0),
                        task,
                        &OrderKey("one".into()),
                        doc,
                        Goal::Revise(DocumentAt {
                            version: 1,
                            edits: 1,
                        }),
                        3,
                    )?;
                    Ok(())
                })
                .unwrap();
        }
        here.merge(&there.backup(Scope::Library), None);
        let count=here.in_book(0,"SELECT CAST(count(DISTINCT title || content) AS TEXT) FROM document_versions WHERE from_version IS NOT NULL");
        assert_eq!(count, ["2"]);
    }
}

#[test]
fn review_detached_draft_kept_once_after_real_merge() {
    let mut here = Machine::with_two_books();
    let doc = seed(&here);
    let other = here.copy();
    edit(&here, doc, "标题", "正文");
    edit(&other, doc, "另一版", "另存");
    other
        .shelf()
        .book(book(0))
        .run(move |w| {
            core::save_version(
                w,
                book(0),
                doc,
                DocumentAt {
                    version: 1,
                    edits: 1,
                },
                None,
                3,
            )
        })
        .unwrap();
    here.merge(&other.backup(Scope::Library), None);
    let detached = here
        .shelf()
        .book(book(0))
        .run(move |w| Ok(core::latest(w, doc)?.unwrap().2.is_some()))
        .unwrap();
    assert!(detached);
    let there = here.copy();
    for m in [&here, &there] {
        m.shelf()
            .book(book(0))
            .run(move |w| {
                core::save_version(
                    w,
                    book(0),
                    doc,
                    DocumentAt {
                        version: 2,
                        edits: 0,
                    },
                    None,
                    4,
                )
            })
            .unwrap();
    }
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(
        here.in_book(
            0,
            "SELECT CAST(count(*) AS TEXT) FROM document_versions WHERE beside"
        ),
        ["1"]
    );
}

#[test]
fn review_structured_publication_keeps_internal_blocks_separate() {
    use ai7_documents::check;
    use ai7_protocol::{
        ids::RoundId,
        ops::documents::{EntryDetail, MadeWith},
        work::terms::{Channel, DocumentKind},
    };
    let machine = Machine::with_two_books();
    let doc = DocumentId::random();
    let task = TaskId::random();
    machine.edit(0,&format!(r#"INSERT INTO tasks(id,kind,title,state,frozen) VALUES('{task}','document','写稿','running','{{}}');
        INSERT INTO work_orders(task,key,place,kind,target,state,body) VALUES('{task}','one',0,'report','{doc}','running','{{"target":{{"on":"document","document":"{doc}"}}}}');"#));
    machine
        .shelf()
        .book(book(0))
        .run(move |w| {
            let started = core::begin(
                w,
                book(0),
                task,
                &OrderKey("one".into()),
                doc,
                Goal::New {
                    kind: DocumentKind::Press,
                    channel: Channel::External,
                    audience: None,
                },
                1,
            )?;
            let entry = EntryDetail {
                internal: vec![Block::Paragraph {
                    text: "内部意见".into(),
                }],
                ..Default::default()
            };
            let draft = Draft {
                title: "公开稿".into(),
                body: DocumentBody {
                    sections: vec![Section {
                        key: "a".into(),
                        title: None,
                        set_by: SetBy::Ai7,
                        blocks: vec![Block::Paragraph {
                            text: "公开文字".into(),
                        }],
                        entry: Some(entry),
                    }],
                },
            };
            let prepared = core::PreparedDraft::structured(draft, &[], true);
            let result = core::publish(
                w,
                &started,
                core::Delivery {
                    prepared: &prepared,
                    spoiler_answers: &[],
                    rating: core::Rating::Keep,
                    context: check::Article {
                        channel: Channel::External,
                        passages: &[],
                        people: &[],
                        titles: &[],
                        manuscript: Some(&[]),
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
                            list: &[],
                            chapters: &[],
                        }),
                        materials: Some(&[]),
                        examples: None,
                    },
                    made: &core::Made {
                        manuscript: Some((RoundId::random(), VersionId::random())),
                        used: &MadeWith {
                            task,
                            skills: vec![],
                            model: "replay".into(),
                            method: None,
                        },
                    },
                },
                2,
            )?;
            assert!(matches!(result, core::Published::Written { .. }));
            let saved = core::latest(w, doc)?.unwrap().1;
            assert!(saved.body == prepared.draft().body);
            let checks = core::read_checks(w, core::versions(w, doc)?[0].id)?.unwrap();
            assert!(checks.lines.iter().all(|s| !s.contains("内部意见")));
            assert!(checks.lines.iter().any(|s| s.contains("未查全")));
            Ok(())
        })
        .unwrap();
}

use ai7_documents::{calc, check};
use ai7_protocol::error::ServiceError;
use ai7_protocol::{
    ids::{ParagraphId, RoundId},
    ops::{
        documents::{Conclusion, Grade, MadeWith, RiskLevel},
        manuscript::Paragraph,
    },
};
use ai7_runtime::ops::shown::Shown;
use ai7_store::queue::Write;

fn start(machine: &Machine, doc: DocumentId, task: TaskId, key: &'static str) -> core::Started {
    machine.edit(0,&format!(r#"INSERT OR IGNORE INTO tasks(id,kind,title,state,frozen) VALUES('{task}','document','写稿','running','{{}}');
    INSERT INTO work_orders(task,key,place,kind,target,state,body) VALUES('{task}','{key}',0,'report','{doc}','running','{{"target":{{"on":"document","document":"{doc}"}}}}');"#));
    machine
        .shelf()
        .book(book(0))
        .run(move |w| {
            core::begin(
                w,
                book(0),
                task,
                &OrderKey(key.into()),
                doc,
                Goal::Revise(core::latest(w, doc)?.unwrap().0),
                3,
            )
        })
        .unwrap()
}

fn file(
    w: &mut Write<'_>,
    started: &core::Started,
    task: TaskId,
    version: VersionId,
    text: &str,
    time: i64,
) -> Result<core::Written, ServiceError> {
    let method = calc::Method::builtin();
    let p = Shown::of(&Paragraph {
        id: ParagraphId::random(),
        text: "样段。".into(),
        level: 0,
        chapter: None,
        anchors: vec![],
        cell: None,
    });
    let reply = core::ScoreReply {
        links: method
            .items
            .iter()
            .map(|i| core::EvidenceLink {
                item: i.key.clone(),
                number: 1,
                origin: core::Origin::New,
            })
            .collect(),
        items: method
            .items
            .iter()
            .map(|i| core::GradeReply {
                key: i.key.clone(),
                grade: Some(Grade::Good),
                fine: calc::Fine::Mid,
                comment: text.into(),
                evidence: vec![core::EvidenceReply {
                    number: 1,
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
            .map(|r| core::RiskReply {
                key: r.key.clone(),
                level: RiskLevel::Low,
                note: "说明".into(),
            })
            .collect(),
        conclusion: Some(Conclusion::Recommend),
    };
    let draft = core::prepare_draft(
        core::DraftReply {
            title: "合并报告".into(),
            comments: vec![],
            sections: vec![core::DraftSection {
                key: "a".into(),
                title: None,
                paragraphs: vec![text.into()],
                relies: Some(Default::default()),
            }],
        },
        &[],
        true,
    );
    let result = core::publish(
        w,
        started,
        core::Delivery {
            prepared: &draft,
            spoiler_answers: &[],
            rating: core::Rating::Rate {
                method: &method,
                reply,
                paragraphs: &[p],
                stale: &Default::default(),
            },
            context: check::Article {
                channel: ai7_protocol::work::terms::Channel::Internal,
                passages: &[],
                people: &[],
                titles: &[],
                manuscript: Some(&[]),
                sources: None,
                secrets: None,
                materials: None,
                examples: None,
            },
            made: &core::Made {
                manuscript: Some((RoundId::random(), version)),
                used: &MadeWith {
                    task,
                    skills: vec![],
                    model: "replay".into(),
                    method: None,
                },
            },
        },
        time,
    )?;
    let core::Published::Written { outcome, .. } = result else {
        panic!("没有交稿")
    };
    Ok(outcome)
}

#[test]
fn third_remote_first_order_cannot_swallow_second_order() {
    let mut here = Machine::with_two_books();
    let doc = seed(&here);
    let there = here.copy();
    let t = TaskId::random();
    let basis = VersionId::random();
    let mut starts = Vec::new();
    for (machine, at) in [(&here, 4), (&there, 6)] {
        let first = start(machine, doc, t, "one");
        starts.push(serde_json::to_string(&first).unwrap());
        machine
            .shelf()
            .book(book(0))
            .run(move |w| file(w, &first, t, basis, "同一篇", at))
            .unwrap();
        machine.edit(
            0,
            "UPDATE work_orders SET state='done',receipt='{}' WHERE key='one'",
        );
    }
    let second = start(&here, doc, t, "two");
    here.merge(&there.backup(Scope::Library), None);

    let expected = core::Written::Saved {
        version: 4,
        beside: true,
    };
    let (written, again, firsts, count, score, body, notes) = here
        .shelf()
        .book(book(0))
        .run(move |w| {
            let written = file(w, &second, t, basis, "第二单", 7)?;
            let list = core::versions(w, doc)?;
            let id = list.last().unwrap().id;
            let score =
                core::read_score(w, id)?.is_some_and(|s| s.sheet.items[0].comment == "第二单");
            let body: String = w
                .query_row(
                    "SELECT content FROM document_versions WHERE id=?1",
                    [id.to_string()],
                    |r| r.get(0),
                )
                .unwrap();
            let mut firsts = Vec::new();
            let mut notes = 0;
            for s in &starts {
                let first = serde_json::from_str(s).unwrap();
                firsts.push(file(w, &first, t, basis, "同一篇", 8)?);
                if let Some(v) = core::result_version(w, &first)?
                    && core::read_checks(w, v.id)?.is_some()
                {
                    notes += 1;
                }
            }
            let again = file(w, &second, t, basis, "第二单", 9)?;
            Ok((
                written,
                again,
                firsts,
                core::versions(w, doc)?.len(),
                score,
                body.contains("第二单"),
                notes,
            ))
        })
        .unwrap();
    assert_eq!(written, expected);
    assert_eq!(again, expected);
    assert_eq!(count, 4);
    assert!(score && body);
    assert_eq!(
        firsts,
        [
            core::Written::Saved {
                version: 2,
                beside: false
            },
            core::Written::Saved {
                version: 3,
                beside: false
            }
        ]
    );
    assert_eq!(notes, 2);
}

#[test]
fn third_two_machines_resume_same_checkpoint_and_keep_both_results() {
    let mut here = Machine::with_two_books();
    let doc = seed(&here);
    let t = TaskId::random();
    let basis = VersionId::random();
    let started = start(&here, doc, t, "one");
    let checkpoint = serde_json::to_string(&started).unwrap();
    here.edit(0,"UPDATE tasks SET state='interrupted',page='needs_editor' WHERE kind='document';UPDATE work_orders SET state='interrupted' WHERE key='one'");
    let there = here.copy();
    for (machine, text) in [(&here, "续写甲"), (&there, "续写乙")] {
        let old = serde_json::from_str(&checkpoint).unwrap();
        machine.shelf().book(book(0)).run(move|w|{
            w.execute_batch("UPDATE tasks SET state='running',page='running',grant_epoch=grant_epoch+1 WHERE kind='document';UPDATE work_orders SET state='running' WHERE key='one'").map_err(ai7_store::not_written)?;
            let core::Resumed::Continue(now)=core::resume(w,&old)? else{panic!()};
            file(w,&now,t,basis,text,6)
        }).unwrap();
    }
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(here.in_book(0,"SELECT CAST(count(DISTINCT content) AS TEXT) FROM document_versions WHERE task IS NOT NULL"),["2"]);
    assert_eq!(
        here.in_book(
            0,
            "SELECT CAST(count(*) AS TEXT) FROM checks WHERE seal LIKE 'note:%'"
        ),
        ["2"]
    );
}

#[test]
fn fourth_new_order_interrupted_then_merged_keeps_the_late_draft() {
    use ai7_protocol::work::terms::{Channel, DocumentKind};
    for editor_first in [false, true] {
        let mut here = Machine::with_two_books();
        let doc = DocumentId::random();
        let t = TaskId::random();
        let basis = VersionId::random();
        here.edit(0,&format!(r#"INSERT INTO tasks(id,kind,title,state,frozen) VALUES('{t}','document','写稿','running','{{}}');
            INSERT INTO work_orders(task,key,place,kind,target,state,body) VALUES('{t}','one',0,'report','{doc}','running','{{"target":{{"on":"document","document":"{doc}"}}}}');"#));
        let opened = here
            .shelf()
            .book(book(0))
            .run(move |w| {
                core::begin(
                    w,
                    book(0),
                    t,
                    &OrderKey("one".into()),
                    doc,
                    Goal::New {
                        kind: DocumentKind::EditorialReport,
                        channel: Channel::Internal,
                        audience: None,
                    },
                    1,
                )
            })
            .unwrap();
        let stop = "UPDATE tasks SET state='interrupted',page='needs_editor' WHERE kind='document';
            UPDATE work_orders SET state='interrupted' WHERE key='one'";
        here.edit(0, stop);
        let there = here.copy();
        let resume = |machine: &Machine, old: core::Started| {
            let epoch = old.grant_epoch();
            machine.shelf().book(book(0)).run(move|w|{
                w.execute("UPDATE tasks SET state='running',page='running',grant_epoch=max(grant_epoch,?1)+1 WHERE id=?2",
                    rusqlite::params![epoch,t.to_string()]).map_err(ai7_store::not_written)?;
                w.execute("UPDATE work_orders SET state='running' WHERE key='one' AND task=?1",[t.to_string()]).map_err(ai7_store::not_written)?;
                core::resume(w,&old)
            }).unwrap()
        };
        let checkpoint = serde_json::to_string(&opened).unwrap();
        let core::Resumed::Continue(local) = resume(&here, opened) else {
            panic!()
        };
        if editor_first {
            let first = VersionId::random();
            there.edit(0,&format!(r#"INSERT INTO documents(id,kind,channel,at) VALUES('{doc}','editorial_report','internal',2);
                INSERT INTO document_versions(id,document,made_by,title,digest,at,content)
                VALUES('{first}','{doc}','editor','编辑先建',x'01',2,'{{"sections":[]}}');"#));
        } else {
            let core::Resumed::Continue(remote) =
                resume(&there, serde_json::from_str(&checkpoint).unwrap())
            else {
                panic!()
            };
            let outcome = there
                .shelf()
                .book(book(0))
                .run(move |w| file(w, &remote, t, basis, "先到稿", 3))
                .unwrap();
            assert_eq!(
                outcome,
                core::Written::Saved {
                    version: 1,
                    beside: false
                }
            );
        }
        here.edit(0, stop);
        here.merge(&there.backup(Scope::Library), None);
        let old = serde_json::from_str(&serde_json::to_string(&local).unwrap()).unwrap();
        let core::Resumed::Continue(active) = resume(&here, local) else {
            panic!()
        };
        let (revoked, outcome, head, checks, scores) = here
            .shelf()
            .book(book(0))
            .run(move |w| {
                let revoked = file(w, &old, t, basis, "过期稿", 4)?;
                let outcome = file(w, &active, t, basis, "后到稿", 5)?;
                let head = core::latest(w, doc)?.unwrap().1;
                let mut checks = 0;
                let mut scores = Vec::new();
                for version in core::versions(w, doc)? {
                    checks += usize::from(core::read_checks(w, version.id)?.is_some());
                    if let Some(score) = core::read_score(w, version.id)? {
                        scores.push(score.sheet.items[0].comment.clone());
                    }
                }
                Ok((revoked, outcome, head, checks, scores))
            })
            .unwrap();
        assert_eq!(revoked, core::Written::Closed);
        assert_eq!(
            outcome,
            core::Written::Saved {
                version: 2,
                beside: true
            }
        );
        assert_eq!(
            here.in_book(
                0,
                "SELECT CAST(count(DISTINCT content) AS TEXT) FROM document_versions"
            ),
            ["2"]
        );
        assert_eq!(here.in_book(0,"SELECT CAST(count(*) AS TEXT) FROM document_versions WHERE beside AND content LIKE '%后到稿%'"),["1"]);
        if editor_first {
            assert!(head.title == "编辑先建" && scores == ["后到稿"]);
            assert_eq!(checks, 1);
        } else {
            assert!(
                matches!(&head.body.sections[0].blocks[0],Block::Paragraph{text} if text=="先到稿")
            );
            assert!(scores == ["先到稿", "后到稿"]);
            assert_eq!(checks, 2);
        }
    }
}
