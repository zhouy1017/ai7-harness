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
    edit(&here, doc, "标题", "正文");
    let second = VersionId::random();
    here.edit(0,&format!("INSERT INTO document_versions(id,document,made_by,title,digest,at,content)
        SELECT '{second}',document,'editor','另存',digest,3,content FROM document_versions WHERE document='{doc}'"));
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
                            answers: Some(&[]),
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
