//! 稿次与版本：存版、比较、恢复、返回、删稿次。

use ai7_manuscript::{
    edit,
    paragraphs::{self, ChangeParagraphs, Paragraph, ParagraphChange},
    versions::{
        self, Content,
        rounds::{self, NewRound, RoundInfo},
    },
};
use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::*,
    message::{Area, DataVersion, WriteReceipt},
    ops::{ReadData, ReadOp, WriteOp, manuscript::*, versions::*},
    page::Page,
};
use ai7_store::{
    not_written,
    queue::{Write, version},
};
use serde_json::Map;

use super::{
    editing::{Seeded, areas, comment, told},
    support::Client,
};

#[tokio::test]
async fn a_missing_manuscript_is_said_so() {
    let manuscript = ManuscriptId::random();
    let (round, version, restore) = (RoundId::random(), VersionId::random(), RestoreId::random());
    let (old, new) = (VersionSide::Version { version }, VersionSide::Now);
    let basis = RestoreBasis {
        round: None,
        text: DataVersion(1),
        marks: DataVersion(0),
        versions: DataVersion(0),
        last_decision: 0,
    };
    let reads = vec![
        ReadOp::Versions(ReadVersions {
            manuscript,
            round: None,
            after: None,
        }),
        ReadOp::Rounds(ReadRounds {
            manuscript,
            after: None,
        }),
        ReadOp::VersionText(ReadVersionText {
            manuscript,
            version,
            after: None,
        }),
        ReadOp::CompareVersions(CompareVersions {
            manuscript,
            old,
            new,
            after: None,
        }),
        ReadOp::CompareChapter(CompareChapter {
            manuscript,
            old,
            new,
            chapter: None,
            after: None,
        }),
        ReadOp::Restores(ReadRestores { manuscript }),
        ReadOp::RestorePreview(ReadRestorePreview {
            manuscript,
            version,
        }),
        ReadOp::ReturnPreview(ReadReturnPreview {
            manuscript,
            restore,
        }),
        ReadOp::RoundRemoval(ReadRoundRemoval { manuscript, round }),
    ];
    let writes = vec![
        WriteOp::SaveVersion(SaveVersion {
            manuscript,
            base: DataVersion(0),
            text: DataVersion(1),
            version,
            name: "送审前".into(),
            note: None,
        }),
        WriteOp::RestoreVersion(RestoreVersion {
            manuscript,
            restore,
            version,
            basis: basis.clone(),
        }),
        WriteOp::ReturnFromRestore(ReturnFromRestore {
            manuscript,
            restore: RestoreId::random(),
            returns: restore,
            basis: basis.clone(),
        }),
        WriteOp::RemoveRound(RemoveRound {
            manuscript,
            round,
            basis,
        }),
    ];
    super::support::no_such_manuscript(reads, writes).await;
}

/// 稿面上先是 `old`，存成“送审前”；再改成 `new`，框住改上去的两个字加一条批注。
struct Changed {
    seeded: Seeded,
    all: Vec<Paragraph>,
    saved: VersionId,
}

impl Changed {
    fn new() -> Self {
        let all: Vec<_> = ["第一章", "他在秋夜里走着。", "她没有回头。"]
            .into_iter()
            .map(Paragraph::body)
            .collect();
        let saved = VersionId::random();
        let seeded = Seeded::new(&all, |write, manuscript| {
            let save = SaveVersion {
                manuscript,
                base: version(write, None, Area::Versions)?,
                text: version(write, None, Area::Text)?,
                version: saved,
                name: "送审前".into(),
                note: None,
            };
            versions::save_named(write, &save)?;
            let change = CommitEdit {
                manuscript,
                base: version(write, None, Area::Text)?,
                intent: IntentId::random(),
                changes: vec![EditChange::Text(TextChange {
                    paragraph: all[1].id,
                    start: 2,
                    end: 4,
                    text: "冬天".into(),
                    before_anchors: false,
                })],
            };
            let edited = edit::commit_edit(write, &change)?;
            edit::log(write, &edited, &[])?;
            let now = paragraphs::get(write, all[1].id)?;
            comment(write, manuscript, &now, "冬天")?;
            comment(write, manuscript, &all[2], "回头").map(drop)
        });
        Self { seeded, all, saved }
    }
}

macro_rules! read {
    ($client:expr, $op:ident($asked:expr)) => {
        match $client.read_at(ReadOp::$op($asked)).await.unwrap() {
            (ReadData::$op(found), version) => (found, version),
            other => panic!("{other:?}"),
        }
    };
}

async fn write(client: &mut Client, op: WriteOp) -> WriteReceipt {
    client.write(WriteId::random(), op).await.unwrap()
}

fn sorted(mut areas: Vec<Area>) -> Vec<Area> {
    areas.sort_by_key(|area| format!("{area:?}"));
    areas
}

const ALL: [Area; 3] = [Area::Marks, Area::Text, Area::Versions];

/// 起名存一版，列得出来，读得回来，和现在比得出改了哪几个字；稿件再改，比较就过期，存下的不变。
#[tokio::test]
async fn a_saved_version_is_listed_read_and_compared() {
    let changed = Changed::new();
    let (manuscript, all) = (changed.seeded.manuscript, &changed.all);
    let mut client = changed.seeded.open().await;
    let list = ReadVersions {
        manuscript,
        round: None,
        after: None,
    };
    let (_, base) = read!(client, Versions(list.clone()));
    let (_, _, text) = client.open_book("自拟").await;
    let new = VersionId::random();
    let save = WriteOp::SaveVersion(SaveVersion {
        manuscript,
        base,
        text,
        version: new,
        name: "二审后".into(),
        note: Some("自拟的说明".into()),
    });
    assert_eq!(areas(&write(&mut client, save).await), [Area::Versions]);
    let (found, now) = read!(client, Versions(list));
    let names: Vec<_> = found.items.iter().map(|one| one.name.as_str()).collect();
    assert_eq!((names, now.0), (vec!["二审后", "送审前"], base.0 + 1));

    let content = |version| ReadVersionText {
        manuscript,
        version,
        after: None,
    };
    let (old, at) = read!(client, VersionText(content(changed.saved)));
    assert_eq!(old.items[1].text, all[1].text);
    assert_eq!(at, DataVersion(0));

    let sides = |new| CompareVersions {
        manuscript,
        old: VersionSide::Version {
            version: changed.saved,
        },
        new,
        after: None,
    };
    let (chapters, at) = read!(client, CompareVersions(sides(VersionSide::Now)));
    assert_eq!(at, text);
    let counts: Vec<_> = chapters.items.iter().map(|one| one.changed).collect();
    assert_eq!(counts, [1]);
    let both = sides(VersionSide::Version { version: new });
    let (same, at) = read!(client, CompareVersions(both));
    assert_eq!((same, at), (chapters.clone(), DataVersion(0)));
    let chapter = CompareChapter {
        manuscript,
        old: sides(VersionSide::Now).old,
        new: VersionSide::Now,
        chapter: chapters.items[0].chapter,
        after: None,
    };
    let (found, _) = read!(client, CompareChapter(chapter));
    let one = found.items.iter().find(|one| one.paragraph == all[1].id);
    assert_eq!(
        one.unwrap().pieces,
        [
            TextPiece::Same("他在".into()),
            TextPiece::Removed("秋夜".into()),
            TextPiece::Added("冬天".into()),
            TextPiece::Same("里走着。".into()),
        ]
    );
    client.edit("自拟", "改").await;
    let (_, at) = read!(client, CompareVersions(sides(VersionSide::Now)));
    assert!(at > text);
    assert_eq!(told(&client.close().await), [Area::Versions, Area::Text]);
}

/// 恢复换回旧的正文，找不到原文的标成位置待确认；返回以后和恢复以前一处不差。三个分区都通知到，
/// 关掉再开也还能返回。
#[tokio::test]
async fn a_restore_and_the_return_from_it() {
    let changed = Changed::new();
    let seeded = &changed.seeded;
    let manuscript = seeded.manuscript;
    let before = seeded.page();
    assert_eq!(before.0[1], "他在冬天里走着。");
    let mut client = seeded.open().await;
    let ask = ReadRestorePreview {
        manuscript,
        version: changed.saved,
    };
    let (preview, at) = read!(client, RestorePreview(ask.clone()));
    assert_eq!((preview.paragraphs, preview.unplaced), (1, 1));
    // 看过以后又有人改了：预览的版本号跟着变，照旧的预览来恢复不收。
    client.edit("自拟", "改").await;
    let (fresh, now) = read!(client, RestorePreview(ask));
    assert!(now > at);
    let restore = RestoreId::random();
    let asked = |basis| {
        WriteOp::RestoreVersion(RestoreVersion {
            manuscript,
            restore,
            version: changed.saved,
            basis,
        })
    };
    let stale = client.write(WriteId::random(), asked(preview.basis)).await;
    let stale = stale.unwrap_err().kind;
    assert!(matches!(stale, ErrorKind::EditStale(_)), "{stale:?}");
    let before = {
        let mut before = before;
        before.0[0].insert(0, '改');
        assert_eq!(seeded.page(), before);
        before
    };

    let receipt = write(&mut client, asked(fresh.basis)).await;
    assert_eq!(sorted(areas(&receipt)), ALL);
    let (texts, marks) = seeded.page();
    let old: Vec<_> = changed.all.iter().map(|one| one.text.clone()).collect();
    assert_eq!(texts, old);
    let lost = marks.iter().find(|one| one.starts_with("冬天"));
    assert_eq!(lost.unwrap(), "冬天 2-4 0 open");
    // 恢复以前的步骤动的已经不是这份稿子，不能再撤。
    let (history, _) = read!(client, EditHistory(ReadEditHistory { manuscript }));
    assert_eq!((history.undo, history.redo), (None, None));
    let told = told(&client.close().await);
    assert_eq!(told[0], Area::Text);
    assert_eq!(sorted(told[1..].to_vec()), ALL);

    let mut client = seeded.open().await;
    let (open, _) = read!(client, Restores(ReadRestores { manuscript }));
    let open: Vec<_> = open.iter().map(|one| one.restore).collect();
    assert_eq!(open, [restore]);
    let (preview, _) = read!(
        client,
        ReturnPreview(ReadReturnPreview {
            manuscript,
            restore
        })
    );
    assert_eq!((preview.paragraphs, preview.conflicts), (2, vec![]));
    let back = WriteOp::ReturnFromRestore(ReturnFromRestore {
        manuscript,
        restore: RestoreId::random(),
        returns: restore,
        basis: preview.basis,
    });
    let receipt = write(&mut client, back).await;
    assert_eq!(sorted(areas(&receipt)), ALL);
    assert_eq!(seeded.page(), before);
    let (open, _) = read!(client, Restores(ReadRestores { manuscript }));
    assert_eq!(open, []);
    client.close().await;
    assert_eq!(seeded.page(), before);
}

/// 收下第一稿和导错的第二稿。第二稿换掉了正文。
fn two_rounds() -> (Seeded, [RoundId; 2]) {
    let rounds = [RoundId::random(), RoundId::random()];
    let texts = |texts: [&str; 2]| texts.map(Paragraph::body);
    let (first, second) = (texts(["第一章", "秋夜。"]), texts(["别的书", "春风。"]));
    let seeded = Seeded::new(&first, |write, manuscript| {
        receive(write, manuscript, rounds[0])?;
        comment(write, manuscript, &first[1], "秋夜")?;
        let mut changes: Vec<_> = first
            .iter()
            .map(|one| ParagraphChange::Remove(one.id))
            .collect();
        changes.push(ParagraphChange::Insert {
            after: None,
            paragraphs: second.to_vec(),
        });
        let change = ChangeParagraphs {
            manuscript,
            base: version(write, None, Area::Text)?,
            changes,
        };
        paragraphs::change(write, &change)?;
        ai7_marks::recheck(write, manuscript, &[first[1].id])?;
        write
            .execute("UPDATE rounds SET received_at = received_at - 60", [])
            .and_then(|_| write.execute("UPDATE versions SET created_at = created_at - 60", []))
            .map_err(not_written)?;
        receive(write, manuscript, rounds[1])
    });
    (seeded, rounds)
}

/// 照现在的正文收下一稿。
fn receive(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    id: RoundId,
) -> Result<(), ServiceError> {
    let round = NewRound {
        manuscript,
        base: version(write, None, Area::Versions)?,
        info: RoundInfo {
            id,
            name: None,
            source: None,
            version: VersionId::random(),
            report: Map::new(),
        },
        number: None,
        content: Content::Current {
            text: version(write, None, Area::Text)?,
        },
        received_at: None,
        origins: vec![],
    };
    rounds::add(write, &round)
}

/// 删掉导错的一稿：正文回到上一稿，上一稿的标记也认得回来，稿次只剩一个。
#[tokio::test]
async fn a_wrong_round_is_removed() {
    let (seeded, [first, wrong]) = two_rounds();
    let manuscript = seeded.manuscript;
    let mut client = seeded.open().await;
    let list = ReadRounds {
        manuscript,
        after: None,
    };
    let ids = |found: Page<Round>| found.items.iter().map(|one| one.id).collect::<Vec<_>>();
    let (rounds, _) = read!(client, Rounds(list.clone()));
    assert_eq!(ids(rounds), [first, wrong]);
    let ask = ReadRoundRemoval {
        manuscript,
        round: wrong,
    };
    let (removal, _) = read!(client, RoundRemoval(ask.clone()));
    let op = WriteOp::RemoveRound(RemoveRound {
        manuscript,
        round: wrong,
        basis: removal.basis,
    });
    assert_eq!(sorted(areas(&write(&mut client, op).await)), ALL);
    let (rounds, _) = read!(client, Rounds(list));
    assert_eq!(ids(rounds), [first]);
    let (texts, marks) = seeded.page();
    assert_eq!(texts, ["第一章", "秋夜。"]);
    assert_eq!(marks, ["秋夜 0-2 1 open"]);
    let gone = client.read(ReadOp::RoundRemoval(ask)).await.unwrap_err();
    assert_eq!(gone.kind, ErrorKind::NotFound(NotFound::Round));
    client.close().await;
}

/// 恢复、返回、删稿次，做到一半写不下去：正文、标记、版本和各本账都没有变，每个断点都是。
#[tokio::test]
async fn a_restore_broken_halfway_leaves_nothing_behind() {
    // 先后是：留一版、换正文、放标记、记账，最后是账里动过标记的那几行。
    const POINTS: [&str; 4] = [
        "BEFORE UPDATE ON paragraphs",
        "BEFORE UPDATE ON marks",
        "BEFORE INSERT ON restores",
        "BEFORE INSERT ON restore_marks",
    ];
    let changed = Changed::new();
    let seeded = &changed.seeded;
    let manuscript = seeded.manuscript;
    let mut client = seeded.open().await;
    let ask = ReadRestorePreview {
        manuscript,
        version: changed.saved,
    };
    let (preview, _) = read!(client, RestorePreview(ask));
    client.close().await;
    let restore = RestoreId::random();
    let op = WriteOp::RestoreVersion(RestoreVersion {
        manuscript,
        restore,
        version: changed.saved,
        basis: preview.basis,
    });
    seeded.broken_at(&POINTS, op).await;

    let mut client = seeded.open().await;
    let ask = ReadReturnPreview {
        manuscript,
        restore,
    };
    let (preview, _) = read!(client, ReturnPreview(ask));
    client.close().await;
    let op = WriteOp::ReturnFromRestore(ReturnFromRestore {
        manuscript,
        restore: RestoreId::random(),
        returns: restore,
        basis: preview.basis,
    });
    seeded.broken_at(&POINTS, op).await;

    let (seeded, [_, wrong]) = two_rounds();
    let manuscript = seeded.manuscript;
    let mut client = seeded.open().await;
    let ask = ReadRoundRemoval {
        manuscript,
        round: wrong,
    };
    let (removal, _) = read!(client, RoundRemoval(ask));
    client.close().await;
    let op = WriteOp::RemoveRound(RemoveRound {
        manuscript,
        round: wrong,
        basis: removal.basis,
    });
    let points = [
        "BEFORE DELETE ON paragraphs",
        "BEFORE UPDATE ON marks",
        "BEFORE DELETE ON rounds",
    ];
    seeded.broken_at(&points, op).await;
}
