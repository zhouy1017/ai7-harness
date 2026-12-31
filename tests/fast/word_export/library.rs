//! 照确认导入的做法，把一部稿件连同原件、稿次和标记放进一个书库，服务开起来就能导出。

use std::{
    collections::HashMap,
    fs,
    ops::{ControlFlow, Range},
    path::{Path, PathBuf},
    sync::Arc,
};

use ai7_docx::{export::Which, model::PARSER};
use ai7_manuscript::{
    books::{self, BookInfo, NewBook},
    edit::{self, Edited, MarkStep},
    exports,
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
    error::{ErrorKind, ServiceError},
    ids::*,
    message::{Area, DataVersion},
    ops::{
        backup::BackupScope,
        manuscript::{
            CommitEdit, EditChange, EditHistory, EditKind, EditStep, FindText, Part,
            ReadEditHistory, ReplaceAll, TextChange, UndoEdit,
        },
        marks::{self as wire, MarkKind, MarkSource, MarkState},
        restore::MergeSide,
        versions::{
            ReadRestorePreview, ReadRestores, ReadReturnPreview, RestoreVersion, ReturnFromRestore,
        },
    },
    position::Position,
};
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    not_written,
    queue::{DataDir, Store, Write, version},
    restore::Package,
    shelf::Shelf,
};
use sha2::{Digest as _, Sha256};

use super::{AT, Book};
use crate::restore::{WORK, go};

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
        id: book.source,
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
        marks.add(write, library.manuscript)?;
        versions::record_marks(write, library.manuscript, library.received)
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
            let hidden = book.veiled.get(&one.id).into_iter().flatten();
            let hidden = hidden.map(|&(start, end, why)| ai7_marks::Hidden { start, end, why });
            let from = FromWord {
                imported: Some(imported),
                hidden: hidden.collect(),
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
                id: reply.id.to_string(),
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

    /// 服务关着的时候，坐到这本书跟前。
    pub fn desk(&self) -> Desk {
        let shelf = self.shelf();
        Desk {
            store: shelf.book(self.book),
            shelf,
            manuscript: self.manuscript,
            round: self.round,
        }
    }

    /// 服务关着的时候，直接看一眼或者动一下这本书的库。
    pub fn within<T>(&self, work: impl FnOnce(&Desk) -> T) -> T {
        let desk = self.desk();
        let done = work(&desk);
        desk.close();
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
        self.within(|desk| desk.save(name))
    }

    /// 服务关着的时候，在现在的稿件上批一条。
    pub fn comment(&self, paragraph: ParagraphId, at: Range<u32>, body: &str) -> MarkId {
        let id = MarkId::random();
        let mark = wire::NewMark {
            id,
            kind: MarkKind::Comment,
            position: Position {
                paragraph,
                start: at.start,
                end: at.end,
            },
            replacement: None,
            body: Some(body.into()),
        };
        self.within(|desk| desk.add(vec![mark], None));
        id
    }

    /// 服务关着的时候，编辑处置一条标记。接受的，稿件一起改好。
    pub fn decide(&self, mark: MarkId, state: MarkState) {
        self.within(|desk| desk.decide(mark, state, None).unwrap());
    }

    /// 服务关着的时候，编辑把一段里头一处 `old` 改成 `new`，标记跟着走。
    pub fn retype(&self, paragraph: ParagraphId, old: &str, new: &str) {
        self.within(|desk| desk.retype(paragraph, old, new));
    }

    /// 服务关着的时候，把稿件恢复到一版，标记照恢复的规矩处理。
    pub fn restore(&self, target: VersionId) {
        self.within(|desk| desk.restore(target).unwrap());
    }

    /// 这本书的库在哪里。
    pub fn database(&self) -> PathBuf {
        let name = format!("{}.sqlite", self.book);
        self.dir.join("books").join(name)
    }

    /// 导出账上的这一笔和它的每一行。
    pub fn record(&self, export: ExportId) -> Option<(exports::Export, Vec<exports::Entry>)> {
        self.within(|desk| {
            let reader = desk.store.read().unwrap();
            let kept = exports::get(&reader, export).unwrap()?;
            Some((kept, exports::entries(&reader, export).unwrap()))
        })
    }

    /// 一共记了几笔账，留了几版。
    pub fn counts(&self) -> (i64, i64) {
        self.within(|desk| {
            let reader = desk.store.read().unwrap();
            let count = |table: &str| {
                let sql = format!("SELECT count(*) FROM {table}");
                reader.query_row(&sql, [], |row| row.get(0)).unwrap()
            };
            (count("exports"), count("versions"))
        })
    }
}

/// 坐在一本书跟前：照服务的做法一步步改，做完要 [`Desk::close`]。
pub struct Desk {
    pub store: Arc<Store>,
    shelf: Shelf,
    manuscript: ManuscriptId,
    round: RoundId,
}

type Done<T> = Result<T, ErrorKind>;

impl Desk {
    pub fn close(self) {
        drop(self.store);
        self.shelf.close(|_| Ok(())).unwrap();
    }

    fn write<T: Send + 'static>(
        &self,
        change: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> Done<T> {
        self.store.run(change).map_err(|error| error.kind)
    }

    /// 现在的稿件。
    pub fn paragraphs(&self) -> Vec<Paragraph> {
        let mut reader = self.store.read().unwrap();
        let now = exports::subject(&mut reader, self.manuscript, None);
        now.unwrap().paragraphs
    }

    pub fn marks(&self) -> Vec<ai7_marks::Mark> {
        let mut reader = self.store.read().unwrap();
        let all = wire::MarkFilter::default();
        let (mut marks, mut after) = (Vec::new(), None);
        loop {
            let wanted = ai7_marks::Filter::Matching(&all);
            let page = ai7_marks::page(&mut reader, self.manuscript, wanted, after.as_ref());
            let page = page.unwrap().0;
            marks.extend(page.items);
            after = page.next;
            if after.is_none() {
                return marks;
            }
        }
    }

    /// 把现在的稿件存成一版。
    pub fn save(&self, name: &str) -> VersionId {
        let (id, manuscript) = (VersionId::random(), self.manuscript);
        let info = VersionInfo {
            id,
            kind: VersionKind::Milestone,
            name: name.into(),
            note: None,
            previous: None,
            round: Some(self.round),
            detail: Default::default(),
        };
        let save = self.write(move |write| {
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
        id
    }

    /// 导出现在的稿件，只记账，不写文件。
    pub fn note_export(&self) {
        let text = self.paragraphs();
        let export = exports::Export {
            id: ExportId::random(),
            manuscript: self.manuscript,
            round: Some(self.round),
            version: None,
            options: Default::default(),
            number: String::new(),
            at: None,
        };
        let note = self.write(move |write| {
            let seen = version(write, None, Area::Text)?;
            exports::record_current(write, &export, &[], &text, seen)
        });
        note.unwrap();
    }

    /// 编辑加几条标记。给了 `bundle` 的是跨段的一条批注。
    pub fn add(&self, marks: Vec<wire::NewMark>, bundle: Option<BundleId>) {
        self.try_add(marks, bundle).unwrap();
    }

    pub fn try_add(&self, marks: Vec<wire::NewMark>, bundle: Option<BundleId>) -> Done<()> {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let asked = wire::AddMarks {
                manuscript,
                text: version(write, None, Area::Text)?,
                intent: IntentId::random(),
                bundle,
                marks: marks.clone(),
            };
            ai7_marks::editor::add(write, &asked)
        })
    }

    /// 模型审出的几处要一起改的建议，编成一组。
    pub fn suggest_together(&self, group: BundleId, suggestions: &[(MarkId, Position, String)]) {
        let (manuscript, suggestions) = (self.manuscript, suggestions.to_vec());
        let marks = suggestions.iter().map(|(id, position, words)| NewMark {
            id: *id,
            kind: MarkKind::Suggestion,
            anchor: Anchor::At(*position),
            replacement: Some(words.clone()),
            body: Some("前后统一。".into()),
            finding: None,
            round: None,
            source: MarkSource::Model {
                name: "m".into(),
                tier: None,
            },
            created_at: None,
        });
        let marks: Vec<_> = marks.collect();
        let add = self.write(move |write| {
            let new = AddMarks {
                manuscript,
                text: version(write, None, Area::Text)?,
                marks: marks.clone(),
            };
            ai7_marks::add(write, &new)?;
            let ids: Vec<_> = suggestions.iter().map(|one| (one.0, None)).collect();
            ai7_marks::bundle(write, manuscript, group, &ids)?;
            let edited = Edited::marks_only(write, manuscript, IntentId::random(), EditKind::Mark)?;
            let steps = suggestions.iter().map(|(mark, at, _)| {
                Ok(MarkStep {
                    mark: *mark,
                    paragraph: at.paragraph,
                    before: None,
                    after: ai7_marks::snapshot(write, *mark)?,
                })
            });
            let steps = steps.collect::<Result<Vec<_>, ServiceError>>()?;
            edit::log(write, &edited, &steps)
        });
        add.unwrap();
    }

    /// 编辑在标记栏上做一件事，可以一次处置几条。
    pub fn change(&self, changes: Vec<wire::MarkChange>) -> Done<()> {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let asked = wire::ChangeMarks {
                manuscript,
                base: version(write, None, Area::Marks)?,
                text: version(write, None, Area::Text)?,
                intent: IntentId::random(),
                changes: changes.clone(),
            };
            ai7_marks::editor::change(write, &asked)
        })
    }

    /// `applied` 是编辑改过再接受的字。
    pub fn decide(&self, mark: MarkId, state: MarkState, applied: Option<&str>) -> Done<()> {
        self.change(vec![wire::MarkChange::Decide {
            decision: DecisionId::random(),
            mark,
            state,
            reason: None,
            applied: applied.map(str::to_owned),
        }])
    }

    /// 改稿，标记跟着走。
    pub fn edit(&self, changes: Vec<EditChange>) -> Done<()> {
        let manuscript = self.manuscript;
        self.write(move |write| {
            let asked = CommitEdit {
                manuscript,
                base: version(write, None, Area::Text)?,
                intent: IntentId::random(),
                changes: changes.clone(),
            };
            let edited = edit::commit_edit(write, &asked)?;
            let moved = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &moved)
        })
    }

    /// 全书替换。一处也没有可换的，什么也不做。
    pub fn replace_all(&self, old: &str, new: &str) {
        let (manuscript, old, new) = (self.manuscript, old.to_owned(), new.to_owned());
        let replace = self.write(move |write| {
            let asked = ReplaceAll {
                manuscript,
                base: version(write, None, Area::Text)?,
                intent: IntentId::random(),
                find: FindText {
                    text: old.clone(),
                    match_case: true,
                },
                with: new.clone(),
            };
            let edited = edit::replace_all(write, &asked)?;
            let moved = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &moved)
        });
        assert!(matches!(replace, Ok(()) | Err(ErrorKind::EditInvalid(_))));
    }

    /// 照服务的做法，把现在的稿件或者存下的一版取出来，好拿去导。`like` 是当初收进来的那一份。
    pub fn book(&self, like: &Book, version: Option<VersionId>) -> Book {
        let mut reader = self.store.read().unwrap();
        let subject = exports::subject(&mut reader, self.manuscript, version).unwrap();
        let mut then: Option<HashMap<_, _>> = version.map(|version| {
            let now = reader.transaction().unwrap();
            let marks = versions::marks_once_restored(&now, self.manuscript, version).unwrap();
            marks.into_iter().map(|one| (one.mark, one)).collect()
        });
        drop(reader);
        let mut marks = Vec::new();
        // 跨段的一条，回复记在头一部分下面；和服务一样，每一部分都给上。
        let mut heads: HashMap<BundleId, (_, Vec<ai7_docx::export::Reply>)> = HashMap::new();
        for mut mark in self.marks() {
            let mut applied = None;
            if let Some(then) = &mut then {
                match then.remove(&mark.id) {
                    Some(then) => {
                        (mark.position, mark.placed) = (then.position, then.placed);
                        mark.state = then.state;
                        applied = then.applied;
                    }
                    None => mark.placed = false,
                }
            }
            let reader = self.store.read().unwrap();
            let replies = ai7_marks::replies(&reader, mark.id, None).unwrap();
            assert!(replies.next.is_none());
            let imported = match &mark.source {
                MarkSource::Author { .. } => {
                    ai7_marks::from_word(&reader, mark.id).unwrap().imported
                }
                _ => None,
            };
            let imported = imported.map(|one| ai7_docx::export::Imported {
                which: match one.kind {
                    ImportedKind::Suggestion => Which::Suggestion(one.number),
                    ImportedKind::Comment => Which::Comment(one.number),
                },
                digest: one.digest.0,
            });
            let replies = replies
                .items
                .into_iter()
                .map(|one| ai7_docx::export::Reply {
                    id: one.id.parse().unwrap(),
                    author: one.author,
                    body: one.body,
                    at: one.at.unwrap_or(mark.created_at),
                });
            let replies: Vec<_> = replies.collect();
            if let Some(one) = mark.bundle.filter(|one| one.place.is_some())
                && heads.get(&one.id).is_none_or(|head| one.place < head.0)
            {
                heads.insert(one.id, (one.place, replies.clone()));
            }
            marks.push(ai7_docx::export::Mark {
                id: mark.id,
                kind: mark.kind,
                state: mark.state,
                paragraph: mark.position.paragraph,
                placed: mark.placed,
                start: mark.position.start,
                end: mark.position.end,
                replacement: applied.or(mark.replacement),
                body: mark.body,
                source: mark.source,
                imported,
                at: mark.created_at,
                group: mark
                    .bundle
                    .filter(|one| one.place.is_some())
                    .map(|one| one.id),
                replies,
            });
        }
        for one in &mut marks {
            if let Some((_, replies)) = one.group.and_then(|group| heads.get(&group)) {
                one.replies = replies.clone();
            }
        }
        let places: HashMap<_, _> = subject
            .paragraphs
            .iter()
            .map(|one| one.id)
            .zip(0..)
            .collect();
        marks.sort_by_key(|one| {
            let place = places.get(&one.paragraph).copied().unwrap_or(usize::MAX);
            (place, one.paragraph, one.start, one.id)
        });
        let paragraphs = subject
            .paragraphs
            .iter()
            .map(|one| ai7_docx::export::Paragraph {
                id: one.id,
                part: one.part,
                level: one.level,
                text: one.text.clone(),
                anchors: one.anchors().unwrap(),
                cell: one.cell().unwrap(),
            });
        Book {
            original: like.original.clone(),
            source: like.source,
            choice: like.choice,
            paragraphs: paragraphs.collect(),
            origins: like.origins.clone(),
            marks,
            veiled: like.veiled.clone(),
        }
    }

    /// 把一段里头一处 `old` 改成 `new`。
    pub fn retype(&self, paragraph: ParagraphId, old: &str, new: &str) {
        let now = self.paragraphs();
        let text = &now.iter().find(|one| one.id == paragraph).unwrap().text;
        let start = Book::units(&text[..text.find(old).expect(old)]);
        let change = EditChange::Text(TextChange {
            paragraph,
            start,
            end: start + Book::units(old),
            text: new.into(),
            before_anchors: false,
        });
        self.edit(vec![change]).unwrap();
    }

    fn history(&self) -> EditHistory {
        let asked = ReadEditHistory {
            manuscript: self.manuscript,
        };
        let mut reader = self.store.read().unwrap();
        edit::history(&mut reader, &asked).unwrap().0
    }

    /// 撤销最后一步。没有可撤的、后来又改过撤不了的，什么也不做。
    pub fn undo(&self) -> bool {
        self.step_back(self.history().undo)
    }

    /// 重做刚撤销的一步。
    pub fn redo(&self) -> bool {
        self.step_back(self.history().redo)
    }

    fn step_back(&self, step: Option<EditStep>) -> bool {
        let Some(step) = step else { return false };
        let manuscript = self.manuscript;
        let undo = self.write(move |write| {
            let asked = UndoEdit {
                manuscript,
                base: edit::history_version(write)?,
                intent: IntentId::random(),
                undoes: step.intent,
            };
            let (edited, back) = edit::undo(write, &asked, ai7_marks::snapshot)?;
            let mut moved = ai7_marks::follow(write, &edited)?;
            moved.extend(ai7_marks::put_back(write, manuscript, &back)?);
            edit::log(write, &edited, &moved)
        });
        undo.is_ok()
    }

    /// 恢复到一版。已经一样的恢复不了。
    pub fn restore(&self, target: VersionId) -> Done<()> {
        let manuscript = self.manuscript;
        let asked = ReadRestorePreview {
            manuscript,
            version: target,
        };
        let preview = versions::restore_preview(&mut self.store.read().unwrap(), &asked);
        let asked = RestoreVersion {
            manuscript,
            restore: RestoreId::random(),
            version: target,
            basis: preview.unwrap().basis,
        };
        self.write(move |write| {
            let change = versions::restore(write, &asked)?;
            finish(write, change)
        })
    }

    /// 从最后一次恢复返回。没有可返回的什么也不做。
    pub fn go_back(&self) -> bool {
        let manuscript = self.manuscript;
        let mut reader = self.store.read().unwrap();
        let open = versions::restores(&mut reader, &ReadRestores { manuscript });
        let Some(last) = open.unwrap().0.into_iter().next() else {
            return false;
        };
        let asked = ReadReturnPreview {
            manuscript,
            restore: last.restore,
        };
        let preview = versions::return_preview(&mut reader, &asked).unwrap();
        drop(reader);
        let asked = ReturnFromRestore {
            manuscript,
            restore: RestoreId::random(),
            returns: last.restore,
            basis: preview.basis,
        };
        let back = self.write(move |write| {
            let change = versions::return_back(write, &asked)?;
            finish(write, change)
        });
        back.unwrap();
        true
    }

    /// 存着的各版，先存的在前。
    pub fn versions(&self) -> Vec<VersionId> {
        let reader = self.store.read().unwrap();
        let mut query = reader
            .prepare("SELECT id FROM versions ORDER BY seq")
            .unwrap();
        let all = query.query_map([], |row| row.get::<_, String>(0)).unwrap();
        all.map(|id| id.unwrap().parse().unwrap()).collect()
    }

    /// 装作这一版是早先的程序存的：没有记过标记。
    pub fn forget(&self, version: VersionId) {
        let sql = format!("UPDATE version_chapters SET marks = NULL WHERE version = '{version}'");
        let forget = self.write(move |write| write.execute_batch(&sql).map_err(not_written));
        forget.unwrap();
    }

    /// 过了 `seconds` 秒：前面做的都往前挪。账平时改不了，先拿开拦着的，改完放回去。
    pub fn wait(&self, seconds: i64) {
        if seconds == 0 {
            return;
        }
        let past = self.write(move |write| {
            for (table, column) in [
                ("marks", "created_at"),
                ("mark_decisions", "at"),
                ("mark_replies", "at"),
                ("restores", "at"),
                ("versions", "created_at"),
                ("rounds", "received_at"),
            ] {
                let guards: Vec<(String, String)> = write
                    .prepare(
                        "SELECT name, sql FROM sqlite_master
                         WHERE type = 'trigger' AND tbl_name = ?1 AND sql LIKE '%BEFORE UPDATE%'",
                    )
                    .and_then(|mut query| {
                        let all = query.query_map([table], |row| Ok((row.get(0)?, row.get(1)?)))?;
                        all.collect()
                    })
                    .map_err(not_written)?;
                let mut steps: Vec<String> = guards
                    .iter()
                    .map(|one| format!("DROP TRIGGER {}", one.0))
                    .collect();
                steps.push(format!(
                    "UPDATE {table} SET {column} = {column} - {seconds}"
                ));
                steps.extend(guards.into_iter().map(|one| one.1));
                write
                    .execute_batch(&steps.join(";\n"))
                    .map_err(not_written)?;
            }
            Ok(())
        });
        past.unwrap();
    }

    /// 这台现在的整个库，打成一个包。
    fn package(&self) -> PathBuf {
        let to = ai7_tests::new_data_dir().join("包.zip");
        let mut on = |_| ControlFlow::Continue(());
        backup::write(&self.shelf, Scope::Library, &to, IfDamaged::Stop, &mut on).unwrap();
        to
    }

    /// 合并另一台电脑的库，两边都改过的照 `side` 选。换过整套以后要重新打开。
    pub fn merge(self, there: &Self, side: MergeSide) {
        let package = there.package();
        let opened = Package::open(&self.shelf, &package, PackageId::random(), &mut go).unwrap();
        let seen = opened.preview_merge(&self.shelf, &mut go).unwrap();
        let merge = opened.apply_merge(&self.shelf, &seen, &[], Some(side), WORK, &mut go);
        merge.unwrap();
        // 整套换过了，和服务一样丢开，不走平常的关库。
        drop((opened, self));
        remove(&package);
    }

    /// 把这台的整个库搬到另一台电脑上，放在 `dir`。
    pub fn hand_over(&self, dir: &Path) {
        let shelf = Shelf::open(Arc::new(DataDir::lock(dir).unwrap()), |_| Ok(()));
        let package = self.package();
        let opened = Package::open(&shelf, &package, PackageId::random(), &mut go).unwrap();
        let restore = opened.restore(&shelf, BackupScope::Library, &mut go);
        restore.unwrap();
        drop((opened, shelf));
        remove(&package);
    }
}

/// 正文已经换好，接着放标记、核对、记账，次序和服务的一样。
fn finish(write: &mut Write<'_>, change: versions::Change) -> Result<(), ServiceError> {
    let marks = ai7_marks::put_back(write, change.manuscript(), change.marks())?;
    ai7_marks::recheck(write, change.manuscript(), change.paragraphs())?;
    versions::finish(write, change, &marks, ai7_marks::snapshot)
}

/// 打好的包用过就删，一轮随机走法要打好几个。
fn remove(package: &Path) {
    fs::remove_dir_all(package.parent().unwrap()).unwrap();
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
