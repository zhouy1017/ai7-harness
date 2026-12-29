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
        let (at, active) = latest(write, document)?.unwrap();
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
