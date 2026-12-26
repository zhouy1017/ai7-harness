//! 照确认导入的做法，把一部稿件连同原件、稿次和标记放进一个书库，服务开起来就能导出。

use std::{
    collections::HashMap,
    fs,
    ops::Range,
    path::{Path, PathBuf},
    sync::Arc,
};

use ai7_docx::{export::Which, model::PARSER};
use ai7_manuscript::{
    books::{self, BookInfo, NewBook},
    edit, exports,
    paragraphs::{Chapter, Paragraph},
    versions::{
        self, Content, VersionInfo, VersionKind,
        rounds::{self, NewRound, RoundInfo, Source},
    },
};
use ai7_marks::{
    AddMarks, Anchor, ChangeMarks, Decision, Digest, FromWord, Imported, ImportedKind, MarkChange,
    NewMark, Reply,
};
use ai7_protocol::{
    ids::*,
    message::{Area, DataVersion},
    ops::{
        manuscript::{CommitEdit, EditChange, Part, TextChange},
        marks::{self as wire, MarkKind, MarkSource, MarkState},
        versions::{ReadRestorePreview, RestoreVersion},
    },
    position::Position,
};
use ai7_store::{
    queue::{DataDir, Store, version},
    shelf::Shelf,
};
use sha2::{Digest as _, Sha256};

use super::{AT, Book};

/// 没有认准位置的标记记着的原文，比预览里给的开头长。
const GONE: &str = "早先的字，后来整句改写过了，稿件里已经找不到这几个字，也说不清它们原来在哪一句的前面还是后面。";

/// 收稿的时间，比导出早得多。
const RECEIVED: i64 = AT - 1000;

pub struct Library {
    pub dir: PathBuf,
    /// 编辑存文件的地方，和数据目录分开。
    pub out: PathBuf,
    pub manuscript: ManuscriptId,
    pub book: BookId,
    pub round: RoundId,
    /// 收稿时存下的那一版。
    pub received: VersionId,
    /// 书名，改稿时用它找书。
    pub title: &'static str,
}

/// 和导入时一样放好。
pub fn stock(book: &Book) -> Library {
    stock_with(book, None, |_| {})
}

/// `doc` 是转换以前的旧版原件。`change` 在收稿以前改几样，装作是别的来历。
pub fn stock_with(book: &Book, doc: Option<&[u8]>, change: impl FnOnce(&mut NewRound)) -> Library {
    let library = Library {
        dir: ai7_tests::new_data_dir(),
        out: ai7_tests::new_data_dir(),
        manuscript: ManuscriptId::random(),
        book: BookId::random(),
        round: RoundId::random(),
        received: VersionId::random(),
        title: "潮水",
    };
    let hash = |bytes: &[u8]| -> [u8; 32] { Sha256::digest(bytes).into() };
    let mut source = Source {
        id: SourceId::random(),
        original: hash(doc.unwrap_or(&book.original)),
        converted: doc.map(|_| hash(&book.original)),
        name: if doc.is_some() { "稿.doc" } else { "稿.docx" }.into(),
        detail: Default::default(),
        parser: Some(PARSER),
    };
    source.set_revisions(book.choice);
    let paragraphs = paragraphs(book);
    let mut round = NewRound {
        manuscript: library.manuscript,
        base: DataVersion(0),
        info: RoundInfo {
            id: library.round,
            name: None,
            source: Some(source),
            version: library.received,
            report: Default::default(),
        },
        number: None,
        content: Content::Given(paragraphs.clone()),
        received_at: Some(RECEIVED),
        origins: book
            .origins
            .iter()
            .map(|one| rounds::Origin {
                part: ai7_manuscript::record::name(&one.part),
                number: one.number,
                piece: one.piece,
                starts_at: one.starts_at,
                paragraph: one.paragraph,
            })
            .collect(),
    };
    change(&mut round);

    let file = library.out.join("原件");
    fs::write(&file, doc.unwrap_or(&book.original)).unwrap();
    let shelf = library.shelf();
    let new = NewBook {
        info: BookInfo {
            id: library.book,
            title: library.title.into(),
            number: None,
            series: None,
            volume: None,
            stage: None,
        },
        manuscript: library.manuscript,
        paragraphs: &paragraphs,
        original: Some(&file),
    };
    let marks = marks(book, library.round);
    books::create_with(&shelf, &new, |write| {
        round.base = version(write, None, Area::Versions)?;
        rounds::add(write, &round)?;
        marks.add(write, library.manuscript)
    })
    .unwrap();
    if doc.is_some() {
        fs::write(&file, &book.original).unwrap();
        books::keep_original(&shelf, library.book, &file, &hash(&book.original)).unwrap();
    }
    fs::remove_file(file).unwrap();
    shelf.close(|_| Ok(())).unwrap();
    library
}

fn paragraphs(book: &Book) -> Vec<Paragraph> {
    let mut all = Vec::with_capacity(book.paragraphs.len());
    for (nth, one) in book.paragraphs.iter().enumerate() {
        let mut paragraph = Paragraph {
            id: one.id,
            part: one.part,
            level: one.level,
            text: one.text.clone(),
            attrs: "{}".into(),
            chapter: (nth == 0 && one.part == Part::Body).then(|| Chapter {
                id: ChapterId::random(),
                title: Some("第一章".into()),
            }),
        };
        paragraph.set_anchors(&one.anchors).unwrap();
        paragraph.set_cell(one.cell.as_ref()).unwrap();
        all.push(paragraph);
    }
    all
}

/// 要放进库里的标记，和它们的来历、分组、处置、回复。
struct Marks {
    new: Vec<NewMark>,
    from: Vec<(MarkId, FromWord)>,
    groups: HashMap<BundleId, Vec<(MarkId, Option<u32>)>>,
    changes: Vec<MarkChange>,
}

fn marks(book: &Book, round: RoundId) -> Marks {
    let mut out = Marks {
        new: Vec::new(),
        from: Vec::new(),
        groups: HashMap::new(),
        changes: Vec::new(),
    };
    for one in &book.marks {
        let position = Position {
            paragraph: one.paragraph,
            start: one.start,
            end: one.end,
        };
        out.new.push(NewMark {
            id: one.id,
            kind: one.kind,
            anchor: match one.placed {
                true => Anchor::At(position),
                false => Anchor::Remembered {
                    position,
                    quote: GONE.into(),
                },
            },
            replacement: one.replacement.clone(),
            body: one.body.clone(),
            finding: None,
            round: one.imported.map(|_| round),
            source: one.source.clone(),
            created_at: Some(one.at),
        });
        if let Some(imported) = one.imported {
            let (kind, number) = match imported.which {
                Which::Suggestion(number) => (ImportedKind::Suggestion, number),
                Which::Comment(number) => (ImportedKind::Comment, number),
            };
            let imported = Imported {
                kind,
                number,
                digest: Digest(imported.digest),
            };
            let from = FromWord {
                imported: Some(imported),
                hidden: Vec::new(),
            };
            out.from.push((one.id, from));
        }
        if let Some(group) = one.group {
            let all = out.groups.entry(group).or_default();
            all.push((one.id, Some(all.len() as u32 + 1)));
        }
        if one.state != MarkState::Open {
            out.changes.push(MarkChange::Decide(Decision {
                id: DecisionId::random(),
                mark: one.id,
                state: one.state,
                reason: None,
                applied: None,
                at: Some(one.at),
            }));
        }
        for reply in &one.replies {
            out.changes.push(MarkChange::Reply(Reply {
                id: ReplyId::random().to_string(),
                mark: one.id,
                author: reply.author.clone(),
                body: reply.body.clone(),
                at: Some(reply.at),
            }));
        }
    }
    out
}

impl Marks {
    fn add(
        &self,
        write: &mut ai7_store::queue::Write<'_>,
        manuscript: ManuscriptId,
    ) -> Result<(), ai7_protocol::error::ServiceError> {
        if self.new.is_empty() {
            return Ok(());
        }
        let new = AddMarks {
            manuscript,
            text: version(write, None, Area::Text)?,
            marks: self.new.clone(),
        };
        ai7_marks::add(write, &new)?;
        ai7_marks::set_from_word(write, manuscript, &self.from)?;
        for (group, marks) in &self.groups {
            ai7_marks::bundle(write, manuscript, *group, marks)?;
        }
        if self.changes.is_empty() {
            return Ok(());
        }
        let changes = ChangeMarks {
            manuscript,
            base: version(write, None, Area::Marks)?,
            changes: self.changes.clone(),
        };
        ai7_marks::change(write, &changes)
    }
}

impl Library {
    fn shelf(&self) -> Shelf {
        let held = DataDir::lock(&self.dir).expect("服务要先关掉");
        let shelf = Shelf::open(Arc::new(held), |_| Ok(()));
        shelf.library().opened().unwrap();
        shelf
    }

    /// 服务关着的时候，直接看一眼或者动一下这本书的库。
    pub fn within<T>(&self, work: impl FnOnce(&Store) -> T) -> T {
        let shelf = self.shelf();
        let store = shelf.book(self.book);
        let done = work(&store);
        drop(store);
        shelf.close(|_| Ok(())).unwrap();
        done
    }

    /// 照现在的样子抄一份，像导到一半断电以前的书库。
    pub fn copy(&self) -> Self {
        let dir = ai7_tests::new_data_dir();
        copy(&self.dir, &dir);
        Self {
            dir,
            out: self.out.clone(),
            ..*self
        }
    }

    /// 把现在的稿件存成一版。
    pub fn save_version(&self, name: &str) -> VersionId {
        let id = VersionId::random();
        let info = VersionInfo {
            id,
            kind: VersionKind::Milestone,
            name: name.into(),
            note: None,
            previous: None,
            round: Some(self.round),
            detail: Default::default(),
        };
        let manuscript = self.manuscript;
        self.within(|store| {
            let save = store.run(move |write| {
                let new = versions::NewVersion {
                    manuscript,
                    base: version(write, None, Area::Versions)?,
                    info: info.clone(),
                    content: Content::Current {
                        text: version(write, None, Area::Text)?,
                    },
                    created_at: None,
                };
                versions::save(write, &new)
            });
            save.unwrap();
        });
        id
    }

    /// 服务关着的时候，在现在的稿件上批一条。
    pub fn comment(&self, paragraph: ParagraphId, at: Range<u32>, body: &str) -> MarkId {
        let id = MarkId::random();
        let new = NewMark {
            id,
            kind: MarkKind::Comment,
            anchor: Anchor::At(Position {
                paragraph,
                start: at.start,
                end: at.end,
            }),
            replacement: None,
            body: Some(body.into()),
            finding: None,
            round: None,
            source: MarkSource::Editor,
            created_at: Some(AT),
        };
        let manuscript = self.manuscript;
        self.within(|store| {
            let add = store.run(move |write| {
                let new = AddMarks {
                    manuscript,
                    text: version(write, None, Area::Text)?,
                    marks: vec![new.clone()],
                };
                ai7_marks::add(write, &new)
            });
            add.unwrap();
        });
        id
    }

    /// 服务关着的时候，编辑处置一条标记。接受的，稿件一起改好。
    pub fn decide(&self, mark: MarkId, state: MarkState) {
        let manuscript = self.manuscript;
        self.within(|store| {
            let decide = store.run(move |write| {
                let asked = wire::ChangeMarks {
                    manuscript,
                    base: version(write, None, Area::Marks)?,
                    text: version(write, None, Area::Text)?,
                    intent: IntentId::random(),
                    changes: vec![wire::MarkChange::Decide {
                        decision: DecisionId::random(),
                        mark,
                        state,
                        reason: None,
                        applied: None,
                    }],
                };
                ai7_marks::editor::change(write, &asked)
            });
            decide.unwrap();
        });
    }

    /// 服务关着的时候，编辑把一段里头一处 `old` 改成 `new`，标记跟着走。
    pub fn retype(&self, paragraph: ParagraphId, old: &str, new: &str) {
        let (manuscript, new) = (self.manuscript, new.to_owned());
        self.within(|store| {
            let mut reader = store.read().unwrap();
            let now = exports::subject(&mut reader, manuscript, None).unwrap();
            drop(reader);
            let mut all = now.paragraphs.iter();
            let text = &all.find(|one| one.id == paragraph).unwrap().text;
            let start = Book::units(&text[..text.find(old).unwrap()]);
            let end = start + Book::units(old);
            let edit = store.run(move |write| {
                let asked = CommitEdit {
                    manuscript,
                    base: version(write, None, Area::Text)?,
                    intent: IntentId::random(),
                    changes: vec![EditChange::Text(TextChange {
                        paragraph,
                        start,
                        end,
                        text: new.clone(),
                        before_anchors: false,
                    })],
                };
                let edited = edit::commit_edit(write, &asked)?;
                let moved = ai7_marks::follow(write, &edited)?;
                edit::log(write, &edited, &moved)
            });
            edit.unwrap();
        });
    }

    /// 服务关着的时候，把稿件恢复到一版，标记照恢复的规矩处理。
    pub fn restore(&self, target: VersionId) {
        let manuscript = self.manuscript;
        self.within(|store| {
            let asked = ReadRestorePreview {
                manuscript,
                version: target,
            };
            let preview = versions::restore_preview(&mut store.read().unwrap(), &asked).unwrap();
            let asked = RestoreVersion {
                manuscript,
                restore: RestoreId::random(),
                version: target,
                basis: preview.basis,
            };
            let restore = store.run(move |write| {
                let change = versions::restore(write, &asked)?;
                let marks = ai7_marks::put_back(write, manuscript, change.marks())?;
                ai7_marks::recheck(write, manuscript, change.paragraphs())?;
                versions::finish(write, change, &marks, ai7_marks::snapshot)
            });
            restore.unwrap();
        });
    }

    /// 这本书的库在哪里。
    pub fn database(&self) -> PathBuf {
        let name = format!("{}.sqlite", self.book);
        self.dir.join("books").join(name)
    }

    /// 导出账上的这一笔和它的每一行。
    pub fn record(&self, export: ExportId) -> Option<(exports::Export, Vec<exports::Entry>)> {
        self.within(|store| {
            let reader = store.read().unwrap();
            let kept = exports::get(&reader, export).unwrap()?;
            Some((kept, exports::entries(&reader, export).unwrap()))
        })
    }

    /// 一共记了几笔账，留了几版。
    pub fn counts(&self) -> (i64, i64) {
        self.within(|store| {
            let reader = store.read().unwrap();
            let count = |table: &str| {
                let sql = format!("SELECT count(*) FROM {table}");
                reader.query_row(&sql, [], |row| row.get(0)).unwrap()
            };
            (count("exports"), count("versions"))
        })
    }
}

fn copy(from: &Path, to: &Path) {
    for entry in fs::read_dir(from).unwrap() {
        let from = entry.unwrap().path();
        let to = to.join(from.file_name().unwrap());
        if from.is_dir() {
            fs::create_dir_all(&to).unwrap();
            copy(&from, &to);
        } else {
            fs::copy(&from, &to).unwrap();
        }
    }
}
