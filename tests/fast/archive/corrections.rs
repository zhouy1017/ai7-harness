//! 两台电脑从同一份书库各自撤销，合并后仍以原号为准。
use super::{Book, Draft, reading};
use ai7_archive::{chapter_request, correct, corrections, reconciliation_request, undo_correction};
use ai7_protocol::{
    ids::{CorrectionId, FindingId, ManuscriptId, MarkId},
    message::DataVersion,
    ops::review::{
        ArchiveDecision, CorrectArchive, CorrectionSource, ReadArchiveCorrections, UndoCorrection,
    },
    position::MentionKey,
    work::archive::Verdict,
};
use ai7_store::not_written;
use rusqlite::params;

fn setup() -> (Book, Draft, CorrectArchive) {
    let b = Book::new();
    let manuscript = ManuscriptId::random();
    let mark = MarkId::random();
    let finding = FindingId::random();
    let draft = Draft::new(&["自拟。"]);
    let p = draft.paragraphs[0].0;
    let c = draft.id;
    let task = b.task;
    b.run(format!(
        "INSERT INTO manuscripts(id,book) SELECT '{manuscript}',id FROM store_identity;
        INSERT INTO paragraphs(id,manuscript,place,text) VALUES ('{p}','{manuscript}',1,'自拟。');
        INSERT INTO chapters(id,manuscript,opens) VALUES ('{c}','{manuscript}','{p}');
        INSERT INTO findings(id,task,step,work,category,version,reason,sureness,low,mechanical)
            VALUES ('{finding}','{task}','s','reconcile','plot','v','自拟','certain',0,0);
        INSERT INTO marks(id,manuscript,kind,paragraph,range_start,range_end,quote,finding)
            VALUES ('{mark}','{manuscript}','comment','{p}',0,1,'自','{finding}');
        INSERT INTO conflicts(key,rule,sides) VALUES ('a','life','[]'),('b','life','[]');
        INSERT INTO conflict_verdicts(id,conflict,verdict,reason,finding,step,model)
            VALUES ('v','a','contradiction','','{finding}','s','m');"
    ));
    b.save(1, &[c], b.entry(c, &[&["林一"], &["阿青"], &["江三"]]));
    let req = CorrectArchive {
        manuscript,
        base: DataVersion(0),
        id: CorrectionId::random(),
        source: CorrectionSource {
            mark: Some(mark),
            finding: Some(finding),
            conflict: Some("a".into()),
        },
        reason: "自拟更正理由".into(),
        decision: ArchiveDecision::ReasonOnly {},
    };
    (b, draft, req)
}

fn history(b: &Book, r: &CorrectArchive) -> Vec<ai7_protocol::ops::review::ArchiveCorrection> {
    let request = ReadArchiveCorrections {
        manuscript: r.manuscript,
        after: None,
    };
    corrections(&b.store.read().unwrap(), &request)
        .unwrap()
        .items
}

#[test]
fn only_the_latest_active_editor_decision_for_the_pair_reaches_requests() {
    let (b, d, mut r) = setup();
    let first = MentionKey {
        chapter: d.id,
        number: 1,
    };
    let second = MentionKey {
        chapter: d.id,
        number: 2,
    };
    let apply = |req: CorrectArchive| b.store.run(move |w| correct(w, 10, &req)).unwrap();
    r.decision = ArchiveDecision::SamePerson { first, second };
    apply(r.clone());
    r.base = DataVersion(1);
    r.id = CorrectionId::random();
    r.decision = ArchiveDecision::DifferentPeople {
        first: second,
        second: first,
    };
    apply(r.clone());
    let check = |verdict: &str| {
        let db = b.store.read().unwrap();
        let q = chapter_request(&db, &reading(), &d.chapter()).unwrap();
        let other = reconciliation_request(&db, &reading(), ()).unwrap();
        for data in [
            serde_json::to_value(q.get()).unwrap(),
            serde_json::to_value(other.get()).unwrap(),
        ] {
            assert_eq!(data["corrections"].as_array().unwrap().len(), 1);
            assert_eq!(data["corrections"][0]["decision"], verdict);
        }
    };
    assert_eq!(history(&b, &r).len(), 2);
    check("不同人");
    let undo = UndoCorrection {
        manuscript: r.manuscript,
        base: DataVersion(2),
        id: r.id,
    };
    b.store.run(move |w| undo_correction(w, 20, &undo)).unwrap();
    check("同一个人");
}

#[test]
fn rejected_corrections_are_not_storage_failures() {
    use ai7_protocol::error::{
        EditInvalid, ErrorKind, NextStep, NotFound, UndoRefused, WriteIdReused,
    };
    let (b, _, r) = setup();
    let apply = |req: CorrectArchive| b.store.run(move |w| correct(w, 10, &req));
    let missing = UndoCorrection {
        manuscript: r.manuscript,
        base: r.base,
        id: r.id,
    };
    let err = b
        .store
        .run(move |w| undo_correction(w, 9, &missing))
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::UndoRefused(UndoRefused::NoSuchStep));
    let mut empty = r.clone();
    empty.reason = " ".into();
    let empty = apply(empty).unwrap_err();
    assert_eq!(empty.kind, ErrorKind::EditInvalid(EditInvalid::NoChanges));
    let mut wrong = r.clone();
    wrong.source.conflict = Some("b".into());
    let mismatch = apply(wrong).unwrap_err();
    let mut absent = r.clone();
    absent.source.mark = Some(MarkId::random());
    assert_eq!(
        apply(absent).unwrap_err().kind,
        ErrorKind::NotFound(NotFound::Mark)
    );
    apply(r.clone()).unwrap();
    let mut changed = r.clone();
    changed.reason.push('改');
    let clash = apply(changed).unwrap_err();
    assert_eq!(
        clash.kind,
        ErrorKind::WriteIdReused(WriteIdReused::DifferentParams)
    );
    assert_ne!(clash.kind, mismatch.kind);
    for e in [&clash, &mismatch] {
        assert!(!matches!(e.kind, ErrorKind::StorageFailed(_)));
        assert_eq!(e.next, NextStep::RefreshCompare);
        assert!(!format!("{e:?}").contains(&r.reason));
    }
    assert_ne!(clash, mismatch);
    b.done();
}

#[test]
fn verify_every_source_before_writing_and_deduplicate_before_rechecking() {
    let (b, d, r) = setup();
    let apply = |request: CorrectArchive| b.store.run(move |w| correct(w, 10, &request));
    let mut wrong = vec![r.clone(); 9];
    wrong[0].source.conflict = Some("b".into());
    wrong[1].source.mark = Some(MarkId::random());
    wrong[2].source.finding = Some(FindingId::random());
    wrong[3].manuscript = ManuscriptId::random();
    wrong[4].reason = "  ".into();
    wrong[5].base = DataVersion(1);
    wrong[6].source = CorrectionSource {
        mark: None,
        finding: None,
        conflict: None,
    };
    wrong[7].decision = ArchiveDecision::SamePerson {
        first: MentionKey {
            chapter: d.id,
            number: 1,
        },
        second: MentionKey {
            chapter: d.id,
            number: 9,
        },
    };
    wrong[8].source.finding = None;
    wrong[8].source.conflict = Some("b".into());
    for request in wrong {
        assert!(apply(request).is_err());
    }
    assert!(history(&b, &r).is_empty());
    let receipt = apply(r.clone()).unwrap();
    assert_eq!(b.one::<i64>("SELECT count(*) FROM person_links"), 0);
    b.run("DELETE FROM marks".into());
    assert_eq!(apply(r.clone()).unwrap(), receipt);
    let mut changed = r.clone();
    changed.reason.push('改');
    assert!(apply(changed).is_err());
    assert_eq!(history(&b, &r).len(), 1);
    let context = |active: bool| {
        let conn = b.store.read().unwrap();
        let q = chapter_request(&conn, &reading(), &d.chapter()).unwrap();
        let check = reconciliation_request(&conn, &reading(), &["自拟候选"]).unwrap();
        assert!(!format!("{q:?}{check:?}").contains(&r.reason));
        for text in [
            serde_json::to_string(q.get()).unwrap(),
            serde_json::to_string(check.get()).unwrap(),
        ] {
            assert_eq!(text.contains(&r.reason), active);
            assert!(text.contains("以编辑更正为准"));
        }
    };
    context(true);
    let undo = UndoCorrection {
        manuscript: r.manuscript,
        base: DataVersion(1),
        id: r.id,
    };
    b.store.run(move |w| undo_correction(w, 11, &undo)).unwrap();
    context(false);
    assert!(history(&b, &r)[0].undone);
    assert_eq!(b.one::<i64>("SELECT count(*) FROM person_links"), 0);
    b.done();
}

#[test]
fn two_offline_undos_of_same_person_revoke_only_the_original_link() {
    let (b, d, mut r) = setup();
    let key = |number| MentionKey {
        chapter: d.id,
        number,
    };
    r.decision = ArchiveDecision::SamePerson {
        first: key(1),
        second: key(2),
    };
    let req = r.clone();
    b.store.run(move |w| correct(w, 20, &req)).unwrap();
    let reader = b.store.read().unwrap();
    let request = chapter_request(&reader, &reading(), &d.chapter()).unwrap();
    let prompt = serde_json::to_value(request.get()).unwrap();
    assert_eq!(prompt["corrections"][0]["decision"], "同一个人");
    assert_eq!(prompt["corrections"][0]["first"][0], "林一");
    assert_eq!(prompt["corrections"][0]["second"][0], "阿青");
    drop(reader);
    let people = b.table(std::slice::from_ref(&d));
    assert_eq!(people.get().people.len(), 2);
    let id = |n| {
        b.one::<String>(&format!(
            "SELECT person FROM archive_people WHERE number={n}"
        ))
    };
    let other = b.link(21, &id(2), &id(3), Verdict::Different);
    let undo = UndoCorrection {
        manuscript: r.manuscript,
        base: DataVersion(1),
        id: r.id,
    };
    // 在同一个快照分叉。先取甲写的两条追加记录，再回到分叉点，由乙独立撤销。
    let original = r.id.to_string();
    let (a, link) = b
        .store
        .run(move |w| {
            w.execute_batch("SAVEPOINT fork").map_err(not_written)?;
            undo_correction(w, 22, &undo)?;
            let (a, link): (String, String) = w
                .query_row(
                    "SELECT id,person_link FROM archive_corrections WHERE revokes=?1",
                    [&original],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(not_written)?;
            w.execute_batch("ROLLBACK TO fork; RELEASE fork")
                .map_err(not_written)?;
            Ok((a, link))
        })
        .unwrap();
    let second = UndoCorrection {
        manuscript: r.manuscript,
        base: DataVersion(1),
        id: r.id,
    };
    b.store.run(move|w|{
        undo_correction(w,23,&second)?;
        // 两端追加行的内容相同，只有编号和时间不同。按合并次序先放归并行，再放更正行。
        w.execute(
            "INSERT INTO person_links(id,first,second,decided_by,basis,revokes,at)
             SELECT ?1,first,second,decided_by,basis,revokes,22 FROM person_links WHERE revokes IS NOT NULL",
            [&link],
        ).map_err(not_written)?;
        w.execute(
            "INSERT INTO archive_corrections(id,mark,finding,conflict,person_link,reason,revokes,at)
             SELECT ?1,mark,finding,conflict,?2,reason,revokes,22 FROM archive_corrections WHERE revokes IS NOT NULL",
            params![a,link],
        ).map_err(not_written)?;
        Ok(())
    }).unwrap();
    let again = UndoCorrection {
        manuscript: r.manuscript,
        base: DataVersion(1),
        id: r.id,
    };
    b.store
        .run(move |w| undo_correction(w, 24, &again))
        .unwrap();
    let list = history(&b, &r);
    assert_eq!(list.len(), 1);
    assert!(list[0].undone && !list[0].receipt.can_undo);
    assert_eq!(list[0].receipt.recorded, r.decision);
    let after = chapter_request(&b.store.read().unwrap(), &reading(), &d.chapter()).unwrap();
    assert!(
        serde_json::to_value(after.get()).unwrap()["corrections"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        b.one::<i64>("SELECT count(*) FROM archive_corrections WHERE revokes IS NOT NULL"),
        2
    );
    assert_eq!(
        b.one::<i64>(&format!(
            "SELECT count(*) FROM person_links WHERE revokes='{other}'"
        )),
        0
    );
    assert_eq!(b.table(&[d]).get().people.len(), 3);
    b.done();
}

#[test]
fn different_people_and_reason_commit_or_roll_back_together() {
    let (b, d, mut r) = setup();
    r.decision = ArchiveDecision::DifferentPeople {
        first: MentionKey {
            chapter: d.id,
            number: 1,
        },
        second: MentionKey {
            chapter: d.id,
            number: 2,
        },
    };
    b.run("CREATE TRIGGER stop_write BEFORE INSERT ON archive_corrections BEGIN SELECT RAISE(ABORT,'stop'); END;".into());
    let req = r.clone();
    assert!(b.store.run(move |w| correct(w, 10, &req)).is_err());
    assert_eq!(b.one::<i64>("SELECT count(*) FROM person_links"), 0);
    b.run("DROP TRIGGER stop_write".into());
    let req = r.clone();
    b.store.run(move |w| correct(w, 11, &req)).unwrap();
    assert_eq!(
        b.one::<String>("SELECT verdict FROM person_links"),
        "different"
    );
    assert_eq!(history(&b, &r)[0].receipt.recorded, r.decision);
    b.done();
}
