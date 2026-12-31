//! 导入 Word：打开、预览、调整章节、确认。确认以前不写库。
//!
//! 预览、稿件和它们里头的东西都带着书稿文字：不打印，不进日志，出错信息里也没有。

use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::Read,
    path::Path,
    sync::{Arc, Mutex, RwLock, mpsc},
    thread,
    time::Duration,
};

use ai7_docx::{
    export::{self, Which, comment_digest},
    import::{
        Annotation, Concealed, Exported, MAX_FILE_MB, Manuscript, NoSuchParagraph, Preview,
        Suggestion, old_reply, own_mark, own_reply, without_code,
    },
    model::{self, Document, Laid, PARSER},
};
use ai7_manuscript::{
    books::{self, BookInfo, NewBook},
    exports,
    paragraphs::{self, ChangeParagraphs, Paragraph, ParagraphChange},
    record, tally,
    versions::{
        self, Content,
        rounds::{self, NewRound, Origin, RoundInfo, Source},
    },
};
use ai7_marks::{
    AddMarks, ChangeMarks, Decision, Digest, FromWord, Hidden, ImportedKind, MarkChange, NewMark,
};
use ai7_protocol::{
    error::{
        Cancelled, EditInvalid, ErrorKind, ImportRefused, NotFound, PositionInvalid, ServiceError,
        StorageFailed, TimedOut,
    },
    ids::{
        BookId, BundleId, ChapterId, DecisionId, ImportId, ManuscriptId, MarkId, ParagraphId,
        RoundId, SourceId, VersionId,
    },
    message::{Area, PartitionVersion},
    ops::{
        import::{
            AdjustImport, CloseImport, ConfirmImport, ImportChapter, ImportInto, ImportIssue,
            ImportPreview, ImportReceipt, ImportText, OpenImport, ReadImport, ReadImportReceipt,
            ReadImportText, RevisionChoice, UNREAD_SOURCES_SHOWN, UnreadSource, UnreadSourceWhy,
            UnreadSources,
        },
        library::{BookShelf, ReadBooks},
        manuscript::{Anchor, Anchored, Chapter, Part},
        marks::{MarkKind, MarkSource, MarkState},
    },
    page::{Cursor, Page},
    position::Position,
};
use ai7_store::{
    digest::Hash,
    queue::{Write, version},
    shelf::Shelf,
};
use ai7_text::{TextRange, clusters, utf16_len};
use rusqlite::Connection;
use serde_json::{Map, Value};

use crate::{
    act::Job,
    books::Books,
    counts,
    log::{self, Entry},
    reads::{Found, InBook},
};

/// 打开了还没有确认的导入，只留最后打开的那一份：换一份文件，前一份就没有了。
/// 读的和办事的看的是同一份，服务一停就没有了。
#[derive(Default)]
pub(crate) struct Imports(Mutex<Table>);

#[derive(Default)]
struct Table {
    held: Option<Held>,
    /// 刚放弃、手里却没有的那一次：放弃可能比开始读先轮到，轮到读的时候就不读了。
    given_up: Option<ImportId>,
}

struct Held {
    id: ImportId,
    /// 空的是还在读。
    file: Option<Arc<RwLock<OpenFile>>>,
}

/// 读进来的一份文件。
pub(crate) struct OpenFile {
    preview: Preview,
    /// 存原件用预览时读到的这一份：选好以后别处又改了那个文件，存下的也还是编辑看过的。
    original: Vec<u8>,
    /// 第几次调整。页面靠它认出要重新取。
    adjusted: u64,
}

impl Imports {
    /// 开始读一份。先前打开的那一份不要了。已经放弃了的不读。
    fn begin(&self, id: ImportId) -> Result<(), ServiceError> {
        let mut table = self.0.lock().unwrap();
        if table.given_up.take_if(|gone| *gone == id).is_some() {
            return Err(cancelled());
        }
        table.held = Some(Held { id, file: None });
        Ok(())
    }

    /// 读好了留下。这期间放弃了或者又换了一份的，不留。
    fn keep(&self, id: ImportId, file: OpenFile) -> bool {
        let mut table = self.0.lock().unwrap();
        let mine = table.held.as_mut().filter(|held| held.id == id);
        let kept = mine.is_some();
        if let Some(held) = mine {
            held.file = Some(Arc::new(RwLock::new(file)));
        }
        kept
    }

    fn get(&self, id: ImportId) -> Result<Arc<RwLock<OpenFile>>, ServiceError> {
        let table = self.0.lock().unwrap();
        let mine = table.held.as_ref().filter(|held| held.id == id);
        mine.and_then(|held| held.file.clone())
            .ok_or(ErrorKind::NotFound(NotFound::Import).into())
    }

    /// 手里有这一份就丢掉，说有没有。
    fn forget(&self, id: ImportId) -> bool {
        let mut table = self.0.lock().unwrap();
        table.held.take_if(|held| held.id == id).is_some()
    }

    fn give_up(&self, id: ImportId) {
        if !self.forget(id) {
            self.0.lock().unwrap().given_up = Some(id);
        }
    }

    fn read<T>(
        &self,
        id: ImportId,
        read: impl FnOnce(&Preview) -> Result<T, ServiceError>,
    ) -> Found<T> {
        let file = self.get(id)?;
        let file = file.read().unwrap();
        Ok((
            read(&file.preview)?,
            ai7_protocol::message::DataVersion(file.adjusted),
        ))
    }
}

impl OpenFile {
    /// 读一个文件。原来的文件不动。
    pub(crate) fn read(path: &Path) -> Result<Self, ServiceError> {
        // 多读一个字节就知道超了，后面的不用读进来。
        let limit = (u64::from(MAX_FILE_MB) << 20) + 1;
        let mut original = Vec::new();
        File::open(path)
            .and_then(|file| file.take(limit).read_to_end(&mut original))
            .map_err(|error| ServiceError {
                detail: error.raw_os_error().map(|code| format!("os {code}")),
                ..ErrorKind::NotFound(NotFound::File).into()
            })?;
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let preview = ai7_docx::import::open(&name, &original).map_err(ErrorKind::ImportRefused)?;
        Ok(Self {
            preview,
            original,
            adjusted: 0,
        })
    }
}

fn cancelled() -> ServiceError {
    ErrorKind::Cancelled(Cancelled::NothingWritten).into()
}

fn not_empty() -> ServiceError {
    ErrorKind::ImportRefused(ImportRefused::BookNotEmpty).into()
}

/// 读编辑选好的文件。在办事的线程里，可以慢慢读；途中叫停的，读完就丢。
pub(crate) fn open(
    job: &mut Job,
    imports: &Imports,
    asked: &OpenImport,
    file: &Path,
) -> Result<ImportPreview, ServiceError> {
    imports.begin(asked.import)?;
    let opened = read_beating(job, file).and_then(|mut opened| {
        mark_own(job, &mut opened.preview)?;
        if job.stopped() {
            return Err(cancelled());
        }
        Ok(opened)
    });
    let opened = opened.inspect_err(|_| {
        imports.forget(asked.import);
    })?;
    let summary = opened.preview.summary(asked.import);
    if !imports.keep(asked.import, opened) {
        return Err(cancelled());
    }
    Ok(summary)
}

/// 另开一条线程读，这边让进度动着：几百兆的稿子要读好几秒。
///
/// 这条线程不起名字：读坏文件出了错，只回“文件损坏”，有名字的线程出错会带走整个服务（main.rs 的 `failed`）。
fn read_beating(job: &mut Job, file: &Path) -> Result<OpenFile, ServiceError> {
    thread::scope(|scope| {
        let (tell, told) = mpsc::channel();
        scope.spawn(move || {
            let _ = tell.send(OpenFile::read(file));
        });
        loop {
            match told.recv_timeout(Duration::from_millis(250)) {
                Ok(read) => return read,
                Err(mpsc::RecvTimeoutError::Timeout) => job.beat(),
                Err(error) => panic!("读文件的线程出了未处理的错误：{error}"),
            }
        }
    })
}

/// 书库正忙时，读的那一边最多等这么久（`ai7_store` 里只读连接的上限）。
const LOOK_WAIT_MS: u32 = 5000;

/// 是存的东西坏了，再试也读不出来；不是库忙、读写出错这种过一会儿就好的。没有数据库错误码的，是读到了，
/// 可是这一行的内容不对。
fn broken(error: &ServiceError) -> bool {
    let unreadable = error.kind == ErrorKind::StorageFailed(StorageFailed::Unreadable);
    unreadable
        && error.detail.as_ref().is_none_or(|detail| {
            let code = detail
                .strip_prefix("sqlite ")
                .and_then(|code| code.parse::<i32>().ok());
            // 表不见了（通用的那个码本身，带细分的是别的事，有的再试就好）、文件坏了、不是数据库。
            code.is_some_and(|code| code == 1 || [11, 26].contains(&(code & 0xff)))
        })
}

/// 过一会儿就好的：库正忙、锁着、这一次读写出了错，或者等过了时限。
fn passing(error: &ServiceError) -> bool {
    const BUSY: [i32; 3] = [5, 6, 10];
    let code = (error.detail.as_deref())
        .and_then(|detail| detail.strip_prefix("sqlite "))
        .and_then(|code| code.parse::<i32>().ok());
    matches!(error.kind, ErrorKind::TimedOut(_))
        || matches!(error.kind, ErrorKind::StorageFailed(_))
            && code.is_some_and(|code| BUSY.contains(&(code & 0xff)))
}

/// 认出从这里导出去的批注。不知道是哪一本书导出去的，所以每本书的账都要看，都对上了就停。
fn mark_own(job: &mut Job, preview: &mut Preview) -> Result<(), ServiceError> {
    mark_own_with(job, preview, &|reader, mark| ai7_marks::get(reader, mark))
}

/// 一条账记着的标记去库里查出来。平时就是 [`ai7_marks::get`]；模块里的用例换成半路出错的，核开好的库读到一半
/// 出错时怎么收场。
type Look<'a> = dyn Fn(&Connection, MarkId) -> Result<ai7_marks::Mark, ServiceError> + 'a;

fn mark_own_with(
    job: &mut Job,
    preview: &mut Preview,
    look: &Look<'_>,
) -> Result<(), ServiceError> {
    // 从这里导出去的，末尾都有短号。没有短号的稿子占大多数，不用一本本打开书去查。
    let coded = preview.document().comments.iter();
    let mut left: Vec<_> = coded
        .filter(|one| without_code(&one.text).is_some())
        .map(|one| (one, comment_digest(&one.text)))
        .collect();
    let digests: HashSet<_> = left.iter().map(|(_, digest)| digest.clone()).collect();
    if left.is_empty() {
        return Ok(());
    }
    let (mut ledger, mut typed) = (Vec::new(), Vec::new());
    let mut failed = None;
    // 读不出来的导出记录：哪本书、哪一次导出、第几条、是账坏还是标记坏。同一行只算一次。
    let mut unread: Vec<UnreadSource> = Vec::new();
    let books = job.books.clone();
    'books: for shelf in [BookShelf::InUse, BookShelf::Removed] {
        let mut asked = ReadBooks {
            shelf,
            ..ReadBooks::default()
        };
        loop {
            let (page, _) = books::page(&mut *books.shelf.library().read()?, &asked)?;
            for one in page.items {
                if left.is_empty() {
                    break 'books;
                }
                if !job.alive() {
                    return Err(cancelled());
                }
                // 有一本书打不开，不耽误读这一份：只在那本书里记着的，认不出是从这里导出去的，照作者的原话收，
                // 末尾的短号也留着。一直打不开的书，不能让带短号的稿子从此都收不进来。正忙、一时读写不成的不一样：
                // 过一会儿就好，和读账读到一半出错一样记下，别处查不全就请编辑再试。
                let using = match books.wait(one.id) {
                    Ok(using) => using,
                    Err(error) => {
                        if passing(&error) {
                            failed.get_or_insert((one.id, error));
                        }
                        continue;
                    }
                };
                // 每一行：账、是不是编辑这边写的、标记读不读得懂。
                let found = (using.store().read()).and_then(|reader| {
                    rows_of(
                        &reader,
                        (one.id, &one.info.title, one.manuscript),
                        &digests,
                        look,
                    )
                });
                // 一时读不成的，不当成没有来源；别的书里都查得到的，用不着它。整本坏了、再试也读不出来的，和打不开一样。
                // 读到一半出错的，前面读出来的那几行也不算数：半截结果不当成查过了。
                let (found, bad) = found.unwrap_or_else(|error: ServiceError| {
                    if !broken(&error) {
                        failed.get_or_insert((one.id, error));
                    }
                    (Vec::new(), Vec::new())
                });
                for one in bad {
                    if !unread.contains(&one) {
                        unread.push(one);
                    }
                }
                for (row, by_editor, clear) in found {
                    let row = Exported {
                        number: Some(row.number),
                        para_id: Some(row.para_id),
                        durable_id: Some(row.durable_id),
                        signed_by: Some(row.signed_by),
                        digest: row.digest,
                    };
                    // 别的书里也可能有同样的一句话，编号也对上了才算找到。标记坏了的，别的书里也许还查得清。
                    left.retain(|(one, digest)| {
                        !clear || *digest != row.digest || !row.same_id(one)
                    });
                    ledger.push(row);
                    typed.push(by_editor);
                }
            }
            asked.after = page.next;
            if asked.after.is_none() {
                break;
            }
        }
    }
    if let Some((book, error)) = failed.filter(|_| !left.is_empty()) {
        // 再试一次就好的事，不能引着编辑去恢复备份。是哪本书只有号能写：技术细节里不写书名，也不写批注。
        let why = error.detail.unwrap_or_else(|| format!("{:?}", error.kind));
        // 真等过了时限的才说等得太久；读写出错的说这一次没读成。
        let kind = match error.kind {
            ErrorKind::TimedOut(_) => ErrorKind::TimedOut(TimedOut::NothingWritten {
                limit_ms: LOOK_WAIT_MS,
            }),
            _ => ErrorKind::StorageFailed(StorageFailed::ReadInterrupted),
        };
        return Err(ServiceError {
            detail: Some(format!("book {book}: {why}")),
            ..kind.into()
        });
    }
    preview.mark_own(&ledger, |row| typed[row], comment_digest);
    // 读不出来的记录跟着这一份预览说给编辑，不写进库，也不进回执。
    let total = u32::try_from(unread.len()).unwrap_or(u32::MAX);
    unread.truncate(UNREAD_SOURCES_SHOWN);
    preview.note_unread((total > 0).then_some(UnreadSources {
        total,
        first: unread,
    }));
    Ok(())
}

/// 账上对得上的一行：带出去的那条批注、是不是编辑这边写的、它的标记读不读得懂。
type OwnRow = (exports::Comment, bool, bool);

/// 一本书的账里，和这份稿子的批注对得上的各行，和读不懂的各行（哪一次导出的第几条、是账坏还是标记坏）。
/// 读到一半一时读不成的，整本算没读成：前面读出来的那几行不交出去，半截结果不当成查过了。
fn rows_of(
    reader: &Connection,
    (book, title, manuscript): (BookId, &str, ManuscriptId),
    digests: &HashSet<Vec<u8>>,
    look: &Look<'_>,
) -> Result<(Vec<OwnRow>, Vec<UnreadSource>), ServiceError> {
    let gone = ErrorKind::NotFound(NotFound::Mark);
    let (mut all, mut bad) = (Vec::new(), Vec::new());
    for row in exports::comments(reader, manuscript)? {
        let lost = |why: UnreadSourceWhy| UnreadSource {
            book,
            title: title.to_owned(),
            exported_at: row.at,
            number: row.number.clone(),
            entry: row.place.map(|place| place + 1),
            why,
        };
        let entry = match &row.entry {
            Ok(entry) => entry,
            // 这一行账读不懂：认不出它记的是哪条批注，告诉编辑，别的行照样认。
            Err(error) if broken(error) => {
                bad.push(lost(UnreadSourceWhy::Entry));
                continue;
            }
            Err(error) => return Err(error.clone()),
        };
        let Some(written) = (entry.comment.clone()).filter(|one| digests.contains(&one.digest))
        else {
            continue;
        };
        // 回复都不是说明。标记已经删掉了的，说不清是谁写的，当作不知道。
        let (typed, clear) = match entry.mark.filter(|_| entry.reply.is_none()) {
            None => (entry.reply.is_some(), true),
            Some(mark) => match look(reader, mark) {
                Ok(mark) => (!matches!(mark.source, MarkSource::Author { .. }), true),
                Err(error) if error.kind == gone => (false, true),
                // 标记坏了，只有这一条说不清是谁写的，同一本书里别的照样认。
                Err(error) if broken(&error) => {
                    bad.push(lost(UnreadSourceWhy::Mark));
                    (false, false)
                }
                Err(error) => return Err(error),
            },
        };
        all.push((written, typed, clear));
    }
    Ok((all, bad))
}

/// 全部里头的一页。游标是从第几个接着取。
fn page<T>(all: Vec<T>, after: Option<&Cursor>) -> Result<Page<T>, ServiceError> {
    let from: usize = record::from(after, 0)?;
    let next = from.saturating_add(record::PAGE);
    let more = next < all.len();
    Ok(Page {
        items: all.into_iter().skip(from).take(record::PAGE).collect(),
        unreadable: Vec::new(),
        next: more.then(|| Cursor(next.to_string())),
    })
}

pub(crate) fn chapters(imports: &Imports, asked: &ReadImport) -> Found<Page<ImportChapter>> {
    imports.read(asked.import, |preview| {
        page(preview.chapters(), asked.after.as_ref())
    })
}

pub(crate) fn issues(imports: &Imports, asked: &ReadImport) -> Found<Page<ImportIssue>> {
    imports.read(asked.import, |preview| {
        page(preview.issues(), asked.after.as_ref())
    })
}

pub(crate) fn text(imports: &Imports, asked: &ReadImportText) -> Found<ImportText> {
    imports.read(asked.import, |preview| Ok(preview.text(asked.skip)))
}

pub(crate) fn adjust(
    imports: &Imports,
    asked: &AdjustImport,
) -> Result<ImportPreview, ServiceError> {
    let file = imports.get(asked.import)?;
    let mut file = file.write().unwrap();
    file.preview
        .adjust(&asked.changes)
        .map_err(|NoSuchParagraph| ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph))?;
    file.adjusted += 1;
    Ok(file.preview.summary(asked.import))
}

pub(crate) fn close(imports: &Imports, asked: &CloseImport) -> Result<(), ServiceError> {
    imports.give_up(asked.import);
    Ok(())
}

/// 确认导入。连点两下、没等到回话再来一次，都是同一本书、同一份回执。
pub(crate) fn confirm(
    job: &mut Job,
    imports: &Imports,
    asked: &ConfirmImport,
) -> Result<ImportReceipt, ServiceError> {
    let books = job.books.clone();
    // 后来的等先来的办完，看到的就是它办成的。
    let _one = books.creating.lock().unwrap();
    let going = Going {
        books: &books,
        imports,
        asked,
        // 稿次的号就用导入的号，预览没有了、服务重启过，也认得出这一份导过了。
        round: asked
            .import
            .to_string()
            .parse()
            .expect("两种号是同一种写法"),
    };
    let receipt = match &asked.into {
        ImportInto::NewBook {
            book,
            manuscript,
            title,
        } => going.new_book(job, *book, *manuscript, title)?,
        ImportInto::EmptyBook { manuscript } => going.empty_book(job, *manuscript)?,
    };
    imports.forget(asked.import);
    Ok(receipt)
}

/// 走一步：报进度，看有没有叫停。一共要走 `steps` 步。
fn stepping(job: &mut Job, steps: u32) -> impl FnMut() -> Result<(), ServiceError> {
    let mut done = 0;
    move || {
        done += 1;
        job.progress(done, Some(steps));
        match job.stopped() {
            true => Err(cancelled()),
            false => Ok(()),
        }
    }
}

/// 正在办的一次确认。
struct Going<'a> {
    books: &'a Arc<Books>,
    imports: &'a Imports,
    asked: &'a ConfirmImport,
    round: RoundId,
}

impl Going<'_> {
    fn new_book(
        &self,
        job: &mut Job,
        book: BookId,
        manuscript: ManuscriptId,
        title: &str,
    ) -> Result<ImportReceipt, ServiceError> {
        let library = self.books.shelf.library();
        match books::get(&*library.read()?, book) {
            Ok(there) if there.summary.manuscript == manuscript => {
                return self
                    .done_before(book, manuscript)?
                    .ok_or_else(|| record::refused("这个书号已经用过"));
            }
            Ok(_) => return Err(record::refused("这个书号已经用过")),
            Err(error) if error.kind == ErrorKind::NotFound(NotFound::Book) => {}
            Err(error) => return Err(error),
        }
        let file = self.imports.get(self.asked.import)?;
        let file = file.read().unwrap();
        let new = New {
            book,
            manuscript,
            round: self.round,
            revisions: self.asked.revisions,
        };
        let receipt = create(
            &self.books.shelf,
            &file,
            &new,
            title,
            stepping(job, CREATE_STEPS),
        )?;
        self.settle(book)?;
        Ok(receipt)
    }

    fn empty_book(
        &self,
        job: &mut Job,
        manuscript: ManuscriptId,
    ) -> Result<ImportReceipt, ServiceError> {
        let shelf = &self.books.shelf;
        let book = books::find(&*shelf.library().read()?, manuscript)?;
        if let Some(receipt) = self.done_before(book, manuscript)? {
            return Ok(receipt);
        }
        let file = self.imports.get(self.asked.import)?;
        let file = file.read().unwrap();
        let using = self.books.wait(book)?;
        let store = using.store();
        if !books::is_empty(&*store.read()?, manuscript)? {
            return Err(not_empty());
        }

        let mut step = stepping(job, 3);
        step()?;
        let new = New {
            book,
            manuscript,
            round: self.round,
            revisions: self.asked.revisions,
        };
        let draft = Draft::new(&*store.read()?, &file, &new)?;
        step()?;
        // 先放原件再写稿件：断在中间只会多一份没人用的原件，不会缺。
        let kept = Originals::keep(shelf, book, &file)?;
        step()?;
        let receipt = draft.receipt.clone();
        store.run(move |write| {
            // 放原件的时候编辑可能已经在这本书里写了字。
            if !books::is_empty(write, manuscript)? {
                return Err(not_empty());
            }
            if !draft.paragraphs.is_empty() {
                let change = ChangeParagraphs {
                    manuscript,
                    base: version(write, None, Area::Text)?,
                    changes: vec![ParagraphChange::Insert {
                        after: None,
                        paragraphs: draft.paragraphs.clone(),
                    }],
                };
                paragraphs::change(write, &change)?;
            }
            draft.write(write, &kept)
        })?;
        drop(step);

        let now = store.read()?;
        for area in [Area::Text, Area::Versions, Area::Marks] {
            let version = version(&now, None, area)?;
            job.events.data_changed(PartitionVersion {
                book: Some(book),
                area,
                version,
            });
        }
        drop(now);
        self.settle(book)?;
        Ok(receipt)
    }

    /// 这一份导入已经导进这本书了，就是当时的回执。
    fn done_before(
        &self,
        book: BookId,
        manuscript: ManuscriptId,
    ) -> Result<Option<ImportReceipt>, ServiceError> {
        let using = self.books.wait(book)?;
        let store = using.store();
        Ok(find(&mut *store.read()?, manuscript, self.round)?.0)
    }

    /// 书名旁马上就有字数和第几稿。书已经存好了，数不成只记一笔，以后会再数。
    fn settle(&self, book: BookId) -> Result<(), ServiceError> {
        let counted = self
            .books
            .wait(book)
            .and_then(|using| counts::settle(self.books.shelf.library(), &using.store(), book));
        if let Err(error) = counted {
            log::write(&Entry::NotCounted(Some(book), &error));
        }
        self.books.catalog_changed()
    }
}

/// 导入过的一稿的回执，在那本书的库里。
pub(crate) fn receipt(book: &InBook, asked: &ReadImportReceipt) -> Found<ImportReceipt> {
    book.read(|book| {
        let (found, version) = find(book, asked.manuscript, asked.round)?;
        // 旧版带来的稿次没有回执，也这样说。
        let receipt = found.ok_or(ErrorKind::NotFound(NotFound::Round))?;
        Ok((receipt, version))
    })
}

fn find(
    book: &mut Connection,
    manuscript: ManuscriptId,
    round: RoundId,
) -> Found<Option<ImportReceipt>> {
    let mut after = None;
    loop {
        let (page, version) = rounds::page(book, manuscript, after.as_ref())?;
        if let Some(found) = page.items.into_iter().find(|one| one.info.id == round) {
            let report = Value::Object(found.info.report);
            return Ok((serde_json::from_value(report).ok(), version));
        }
        after = page.next;
        if after.is_none() {
            return Ok((None, version));
        }
    }
}

/// 要导成哪一本书的哪一稿。
pub(crate) struct New {
    pub book: BookId,
    pub manuscript: ManuscriptId,
    pub round: RoundId,
    pub revisions: RevisionChoice,
}

/// 建一本新书问几次 `step`：动手、放原件、写稿次和标记、写稳，每一样以前一次。
const CREATE_STEPS: u32 = 4;

/// 用读好的文件建一本新书，稿次、标记和原件一起。每一步以前问一声 `step`，它报错就当没有建过。
pub(crate) fn create(
    shelf: &Shelf,
    file: &OpenFile,
    new: &New,
    title: &str,
    mut step: impl FnMut() -> Result<(), ServiceError>,
) -> Result<ImportReceipt, ServiceError> {
    let title = title.trim();
    if title.is_empty() {
        return Err(record::refused("书名不能空"));
    }
    step()?;
    let draft = Draft::new(&*shelf.library().read()?, file, new)?;
    let book = NewBook {
        info: BookInfo {
            id: new.book,
            title: title.to_owned(),
            number: None,
            series: None,
            volume: None,
            stage: None,
        },
        manuscript: new.manuscript,
        paragraphs: &draft.paragraphs,
        original: None,
    };
    books::create_with(shelf, &book, |write| {
        step()?;
        let kept = Originals::keep(shelf, new.book, file)?;
        step()?;
        draft.write(write, &kept)?;
        // 和稿件一起写稳：还没送到书目就断了，下次开机会补送。
        tally::post(write, new.book, new.manuscript)?;
        step()
    })?;
    Ok(draft.receipt)
}

/// 存好的原件。
struct Originals {
    original: Hash,
    converted: Option<Hash>,
}

impl Originals {
    /// 先登记、再放文件。作者交来的和转换出来的都留。
    fn keep(shelf: &Shelf, book: BookId, file: &OpenFile) -> Result<Self, ServiceError> {
        let keep = |bytes: &[u8]| books::keep_bytes(shelf, book, bytes);
        Ok(Self {
            original: keep(&file.original)?,
            converted: file.preview.converted().map(keep).transpose()?,
        })
    }
}

/// 一组里的各条和它们的先后，照 `ai7_marks::bundle` 要的样子。
type Parts = Vec<(MarkId, Option<u32>)>;

/// 要写进书库的一稿，写以前就都排好。
struct Draft {
    source: Source,
    paragraphs: Vec<Paragraph>,
    origins: Vec<Origin>,
    marks: Vec<NewMark>,
    /// 各条标记是原件里的哪一条，和建议里看不见的字。
    from_word: Vec<(MarkId, FromWord)>,
    /// 跨段的批注。
    bundles: Vec<(BundleId, Parts)>,
    /// 回复，和在 Word 里已经标成处理过的。
    changes: Vec<MarkChange>,
    receipt: ImportReceipt,
}

impl Draft {
    /// `clock` 是随便哪个库，只用来换算时间。
    fn new(clock: &Connection, file: &OpenFile, new: &New) -> Result<Self, ServiceError> {
        let preview = &file.preview;
        let (summary, document) = (preview.summary(ImportId::random()), preview.document());
        let stored = preview.manuscript(new.revisions);
        let mut source = Source {
            id: SourceId::random(),
            original: Hash::default(),
            converted: None,
            name: summary.file_name,
            detail: Map::new(),
            parser: Some(PARSER),
        };
        let format = if summary.converted { "doc" } else { "docx" };
        source.detail.insert("format".into(), format.into());
        source.set_revisions(new.revisions);

        let paragraphs = laid_out(document, &stored.paragraphs, &stored.hidden, source.id)?;
        let mut draft = Self {
            source,
            origins: Vec::with_capacity(paragraphs.len()),
            paragraphs,
            marks: Vec::new(),
            from_word: Vec::new(),
            bundles: Vec::new(),
            changes: Vec::new(),
            receipt: ImportReceipt {
                book: new.book,
                manuscript: new.manuscript,
                round: new.round,
                chapters: stored.chapters.len() as u32,
                paragraphs: 0,
                characters: 0,
                suggestions: 0,
                comments: 0,
                items: summary.items,
            },
        };
        for (paragraph, laid) in draft.paragraphs.iter().zip(&stored.paragraphs) {
            draft.origins.push(Origin {
                part: record::name(&laid.part),
                number: laid.place.number,
                piece: laid.place.piece,
                starts_at: laid.place.starts_at,
                paragraph: paragraph.id,
            });
            if laid.part == Part::Body {
                draft.receipt.paragraphs += 1;
                // 和预览里一样，空白不算字。
                let seen = laid.text.chars().filter(|one| !one.is_whitespace());
                draft.receipt.characters += seen.count() as u32;
            }
        }
        draft.suggest(clock, &stored)?;
        for opening in stored.chapters {
            draft.paragraphs[opening.paragraph].chapter = Some(Chapter {
                id: ChapterId::random(),
                title: opening.title,
            });
        }
        for (nth, one) in stored.comments.into_iter().enumerate() {
            draft.comment(clock, nth as u32, one, &stored.paragraphs);
        }
        Ok(draft)
    }

    /// 书库里的标记只圈整个的字，作者的修订却可以只动一个字里的一截：看不见的连接符、声调、
    /// 组合表情里的一个人。圈进来又没动的几截补进替换文字，采纳以后才和原件里采纳了一样。
    /// 同一个人在同一个字里动了几处的合成一条：分开的话，采纳了一处，别处就对不上了。
    fn suggest(&mut self, clock: &Connection, stored: &Manuscript) -> Result<(), ServiceError> {
        let mut rest = stored.suggestions.iter().enumerate().peekable();
        while let Some((nth, first)) = rest.next() {
            let laid = &stored.paragraphs[first.paragraph];
            let mut whole = whole_letters(&laid.text, first);
            let mut parts = vec![first];
            while let Some((_, next)) = rest.next_if(|(_, next)| {
                let from = parts[parts.len() - 1].end;
                (next.paragraph, &next.author) == (first.paragraph, &first.author)
                    && (from..whole.end).contains(&next.start)
            }) {
                whole.end = whole_letters(&laid.text, next).end;
                parts.push(next);
            }
            let mark = export::Mark {
                replacement: Some(first.replacement.clone()),
                source: MarkSource::Author {
                    name: first.author.clone(),
                },
                ..self.bare(
                    MarkKind::Suggestion,
                    first.paragraph,
                    (first.start, first.end),
                )
            };
            // 照原件里的那一处算，不照补过的算。
            let imported = imported(Which::Suggestion(nth as u32), &mark, laid);
            let (replacement, hidden) = rewritten(stored, whole, &parts)?;
            let mark = export::Mark {
                start: whole.start,
                end: whole.end,
                replacement: Some(replacement),
                ..mark
            };
            self.receipt.suggestions += 1;
            let at = seconds(clock, first.at.as_deref());
            self.add(mark, Some(imported), hidden, at);
        }
        Ok(())
    }

    fn comment(&mut self, clock: &Connection, nth: u32, one: Annotation, laid: &[Laid]) {
        let at = seconds(clock, one.at.as_deref());
        let author = MarkSource::Author {
            name: one.author.clone(),
        };
        let mut mark = export::Mark {
            body: Some(one.body.clone()),
            source: author,
            replies: one
                .replies
                .iter()
                .map(|reply| export::Reply {
                    id: match reply.own {
                        true => own_reply(self.source.id, reply.comment),
                        false => old_reply(self.source.id, reply.comment),
                    },
                    at: seconds(clock, reply.at.as_deref()).unwrap_or_default(),
                    author: reply.author.clone(),
                    body: reply.body.clone(),
                })
                .collect(),
            ..self.bare(MarkKind::Comment, one.paragraph, (one.start, one.end))
        };
        // 早先导入时加的说明，说的是作者改了什么，还是说明：短号去掉了再记编号，导出时才认得出是说明，
        // 不是作者自己写了一样的话。编辑写了一样的话的，是编辑的批注，不是说明。
        let told = one.told().filter(|_| one.own && !one.typed);
        if let Some(said) = told {
            mark.body = Some(said.to_owned());
        }
        // 照原件里的那一条算，不照下面改过的算。
        let mut from = Some(imported(Which::Comment(nth), &mark, &laid[one.paragraph]));
        // 从这里导出去的，末尾的短号是写文件时加的，不是批注里的话：再写一遍会有新的，留在原件里不重写的，
        // 导出时不看短号也认得出。除了说明，别的不是作者的话，算编辑自己的。
        if one.own && told.is_none() {
            mark.body = Some(without_code(&one.body).unwrap_or(&one.body).to_owned());
            mark.source = MarkSource::Editor;
            from = None;
            // 没有导入编号，编辑改写过，导出时就靠这个号认它是原件里的哪一条。
            mark.id = own_mark(self.source.id, nth as usize);
        }
        for (reply, read) in mark.replies.iter_mut().zip(&one.replies) {
            if let Some(body) = without_code(&read.body).filter(|_| read.own) {
                reply.body = body.to_owned();
            }
        }
        let id = mark.id;
        // 预览里回复也算一条，这里跟着算：导进来的不会比看到的少。
        self.receipt.comments += mark.replies.len() as u32;
        for reply in &mark.replies {
            self.changes.push(MarkChange::Reply(ai7_marks::Reply {
                id: reply.id.to_string(),
                mark: id,
                author: reply.author.clone(),
                body: reply.body.clone(),
                at: (reply.at != 0).then_some(reply.at),
            }));
        }
        if one.resolved {
            self.changes.push(MarkChange::Decide(Decision {
                id: DecisionId::random(),
                mark: id,
                state: MarkState::Resolved,
                reason: None,
                applied: None,
                at,
            }));
        }
        self.add(mark, from, Vec::new(), at);
        match one.part_of {
            Some((1, _)) => {
                self.receipt.comments += 1;
                self.bundles.push((BundleId::random(), vec![(id, Some(1))]));
            }
            Some((part, _)) => {
                let bundle = self.bundles.last_mut().expect("各部分挨着，第一部分在前");
                bundle.1.push((id, Some(part)));
            }
            None => self.receipt.comments += 1,
        }
    }

    /// 一条刚导入、编辑还没有动过的标记。
    fn bare(&self, kind: MarkKind, paragraph: usize, (start, end): (u32, u32)) -> export::Mark {
        export::Mark {
            id: MarkId::random(),
            kind,
            state: MarkState::Open,
            paragraph: self.paragraphs[paragraph].id,
            placed: true,
            start,
            end,
            replacement: None,
            body: None,
            source: MarkSource::Editor,
            imported: None,
            at: 0,
            group: None,
            replies: Vec::new(),
        }
    }

    /// 收下一条。`imported` 只有作者的才有。
    fn add(
        &mut self,
        mark: export::Mark,
        imported: Option<ai7_marks::Imported>,
        hidden: Vec<Hidden>,
        at: Option<i64>,
    ) {
        if imported.is_some() || !hidden.is_empty() {
            self.from_word
                .push((mark.id, FromWord { imported, hidden }));
        }
        self.marks.push(NewMark {
            id: mark.id,
            kind: mark.kind,
            anchor: ai7_marks::Anchor::At(Position {
                paragraph: mark.paragraph,
                start: mark.start,
                end: mark.end,
            }),
            replacement: mark.replacement,
            body: mark.body,
            finding: None,
            round: Some(self.receipt.round),
            source: mark.source,
            created_at: at,
        });
    }

    /// 段落已经写好了，在同一次写入里写稿次、来处和标记。
    fn write(&self, write: &mut Write<'_>, kept: &Originals) -> Result<(), ServiceError> {
        let manuscript = self.receipt.manuscript;
        let text = version(write, None, Area::Text)?;
        let report = serde_json::to_value(&self.receipt).expect("回执都能写成 JSON");
        let Value::Object(report) = report else {
            unreachable!("回执是一个对象");
        };
        let received = VersionId::random();
        let round = NewRound {
            manuscript,
            base: version(write, None, Area::Versions)?,
            info: RoundInfo {
                id: self.receipt.round,
                name: None,
                source: Some(Source {
                    original: kept.original,
                    converted: kept.converted,
                    ..self.source.clone()
                }),
                version: received,
                report,
            },
            number: None,
            content: Content::Current { text },
            received_at: None,
            origins: self.origins.clone(),
        };
        rounds::add(write, &round)?;
        if self.marks.is_empty() {
            return Ok(());
        }
        let marks = AddMarks {
            manuscript,
            text,
            marks: self.marks.clone(),
        };
        ai7_marks::add(write, &marks)?;
        ai7_marks::set_from_word(write, manuscript, &self.from_word)?;
        for (bundle, parts) in &self.bundles {
            ai7_marks::bundle(write, manuscript, *bundle, parts)?;
        }
        if !self.changes.is_empty() {
            let change = ChangeMarks {
                manuscript,
                base: version(write, None, Area::Marks)?,
                changes: self.changes.clone(),
            };
            ai7_marks::change(write, &change)?;
        }
        // 收稿那一版先存，标记要指着它的稿次，只能后写。写齐了再补记进去。
        versions::record_marks(write, manuscript, received)
    }
}

/// 原件里的哪一条：导出时靠编号和摘要认回去。`mark` 是原件里的样子。
fn imported(which: Which, mark: &export::Mark, laid: &Laid) -> ai7_marks::Imported {
    let from = export::Origin {
        part: laid.part,
        number: laid.place.number,
        piece: laid.place.piece,
        starts_at: laid.place.starts_at,
        paragraph: mark.paragraph,
    };
    let digest = export::Imported::new(which, mark, &from).digest;
    let (kind, number) = match which {
        Which::Suggestion(number) => (ImportedKind::Suggestion, number),
        Which::Comment(number) => (ImportedKind::Comment, number),
    };
    ai7_marks::Imported {
        kind,
        number,
        digest: Digest(digest),
    }
}

/// 这一处动到的整个的字。加在两个字中间的不圈字，加在一个字里面的圈这一个字。
fn whole_letters(text: &str, one: &Suggestion) -> TextRange {
    let mut whole = TextRange::new(one.start, one.end);
    for letter in clusters(text) {
        let inside = |at: u32| letter.start < at && at < letter.end;
        if inside(one.start) {
            whole.start = letter.start;
        }
        if inside(one.end) {
            whole.end = letter.end;
        }
    }
    whole
}

/// `whole` 里的字采纳了 `parts` 几处以后的样子，和其中看不见的几处。
fn rewritten(
    stored: &Manuscript,
    whole: TextRange,
    parts: &[&Suggestion],
) -> Result<(String, Vec<Hidden>), ServiceError> {
    let paragraph = parts[0].paragraph;
    let text = &stored.paragraphs[paragraph].text;
    let first = stored
        .hidden
        .partition_point(|one| one.paragraph < paragraph);
    let unseen = stored.hidden[first..].iter();
    let unseen = unseen.take_while(|one| one.paragraph == paragraph);
    let mut pieces = Vec::new();
    let mut from = whole.start;
    let parts = parts.iter().map(|part| (part.start, Some(*part)));
    for (to, part) in parts.chain([(whole.end, None)]) {
        let kept = TextRange::new(from, to).slice(text).map_err(|error| {
            let problem = record::position_problem(error);
            ErrorKind::PositionInvalid(PositionInvalid::BadRange { problem })
        })?;
        let there = unseen.clone().filter_map(|one| {
            let (start, end) = (one.start.max(from), one.end.min(to));
            (start < end).then(|| (start - from, end - from, one.why))
        });
        pieces.push((kept, there.collect::<Vec<_>>()));
        if let Some(part) = part {
            pieces.push((part.replacement.as_str(), part.hidden.clone()));
            from = part.end;
        }
    }
    let (mut words, mut hidden, mut length) = (String::new(), Vec::new(), 0);
    for (text, places) in pieces {
        hidden.extend(places.into_iter().map(|(start, end, why)| Hidden {
            start: length + start,
            end: length + end,
            why,
        }));
        words += text;
        length += utf16_len(text);
    }
    Ok((words, hidden))
}

/// 中间结构的各段换成稿件的段：层级、表格位置、脚注、图片、域、书签和看不见的字都带上。
fn laid_out(
    document: &Document,
    laid: &[Laid],
    hidden: &[Concealed],
    source: SourceId,
) -> Result<Vec<Paragraph>, ServiceError> {
    let ids: Vec<ParagraphId> = laid.iter().map(|_| ParagraphId::random()).collect();
    // 一条注有几段的，注号指着头一段。
    let mut notes = HashMap::new();
    for (one, id) in laid.iter().zip(&ids) {
        if let Some(note) = &document.paragraphs[one.from[0]].note {
            notes.entry((record::name(&one.part), note)).or_insert(*id);
        }
    }
    let note = |part: Part, id: &String| notes.get(&(record::name(&part), id)).copied();
    let mut unseen = hidden.iter().peekable();
    let mut paragraphs = Vec::with_capacity(laid.len());
    for (nth, one) in laid.iter().enumerate() {
        let mut anchors = anchors(document, one, source, &note);
        while let Some(hidden) = unseen.next_if(|hidden| hidden.paragraph == nth) {
            anchors.push(Anchor {
                at: hidden.start,
                what: Anchored::Hidden {
                    end: hidden.end,
                    why: hidden.why,
                },
            });
        }
        // 同一个位置上的，先后不动。
        anchors.sort_by_key(|anchor| anchor.at);
        let mut paragraph = Paragraph {
            id: ids[nth],
            part: one.part,
            level: one.level,
            ..Paragraph::body(&one.text)
        };
        paragraph.set_anchors(&anchors)?;
        paragraph.set_cell(one.cell.as_ref())?;
        paragraphs.push(paragraph);
    }
    Ok(paragraphs)
}

fn anchors(
    document: &Document,
    laid: &Laid,
    original: SourceId,
    note: &impl Fn(Part, &String) -> Option<ParagraphId>,
) -> Vec<Anchor> {
    let length = utf16_len(&laid.text);
    let comment = |at: usize| document.comments[at].id.clone();
    let mut found: Vec<Anchor> = Vec::new();
    // 开了头还没有结尾的域，是 `found` 里的第几个。
    let mut fields = Vec::new();
    for (at, anchor) in &laid.anchors {
        let mut add = |at, what| found.push(Anchor { at, what });
        match anchor {
            model::Anchor::Note { part, id } => {
                // 没有注文的注号没有地方可指。
                if let Some(note) = note(*part, id) {
                    add(*at, Anchored::Note { note });
                }
            }
            model::Anchor::Image { source } => {
                let source = source.clone();
                add(
                    *at,
                    Anchored::Image {
                        source,
                        original,
                        nth: None,
                    },
                );
            }
            // 域可以跨段：在这一段没有结尾的到段末，没有开头的从段首起。
            model::Anchor::FieldStart => {
                add(*at, Anchored::Field { end: length });
                fields.push(found.len() - 1);
            }
            model::Anchor::FieldEnd => match fields.pop() {
                Some(start) => found[start].what = Anchored::Field { end: *at },
                None => add(0, Anchored::Field { end: *at }),
            },
            model::Anchor::BookmarkStart { source } => {
                let source = source.clone();
                add(*at, Anchored::BookmarkStart { source });
            }
            model::Anchor::BookmarkEnd { source } => {
                let source = source.clone();
                add(*at, Anchored::BookmarkEnd { source });
            }
            model::Anchor::CommentStart(one) => {
                add(
                    *at,
                    Anchored::CommentStart {
                        source: comment(*one),
                    },
                );
            }
            model::Anchor::CommentEnd(one) => {
                add(
                    *at,
                    Anchored::CommentEnd {
                        source: comment(*one),
                    },
                );
            }
            // 只有一个引用点的，头尾在同一处。
            model::Anchor::CommentPoint(one) => {
                add(
                    *at,
                    Anchored::CommentStart {
                        source: comment(*one),
                    },
                );
                add(
                    *at,
                    Anchored::CommentEnd {
                        source: comment(*one),
                    },
                );
            }
            model::Anchor::Other { source } => {
                let source = source.clone();
                add(
                    *at,
                    Anchored::Other {
                        source,
                        original: None,
                        nth: None,
                    },
                );
            }
        }
    }
    found
}

/// 原件里写的时间换成 Unix 秒。Word 把当地时间写成带 `Z` 的，所以按当地时间算，写明了差几小时的除外。
/// 没有写、读不懂的是空的。
fn seconds(clock: &Connection, at: Option<&str>) -> Option<i64> {
    const LOCAL: &str = "SELECT CASE WHEN ?1 GLOB '*[+-][0-9][0-9]:[0-9][0-9]' THEN unixepoch(?1)
             ELSE unixepoch(substr(?1, 1, 19), 'utc') END";
    let read = clock.query_row(LOCAL, [at?], |row| row.get::<_, Option<i64>>(0));
    read.ok().flatten()
}

#[cfg(test)]
mod tests {
    use std::{cell::Cell, collections::HashSet, sync::Arc};

    use ai7_manuscript::{books, exports};
    use ai7_protocol::{
        error::ServiceError,
        ids::{ExportId, MarkId},
        ops::import::UnreadSourceWhy,
    };
    use ai7_store::{queue::DataDir, shelf::Shelf};
    use rusqlite::{Connection, Error, ffi, types::Type};

    use super::{Look, broken, passing, rows_of};

    /// 开好的库读到一半出错：前一行读出来了，下一行的标记这一次没读成。整本算没读成，前面那一行也不交出去，是
    /// “再试一次”那一类；好了以后三行都认得回来。标记是坏了、再读也读不懂的，只有那一行单说，别的两行照样认。
    /// 从头到尾只读，什么也没写。
    #[test]
    fn a_ledger_read_cut_off_half_way_is_not_half_a_result() {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let manuscript = books::create(&shelf, "自拟", &["秋夜。".into()]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        let store = shelf.book(book);
        let paragraph: String = (store.read().unwrap())
            .query_row("SELECT id FROM paragraphs", [], |row| row.get(0))
            .unwrap();
        let entries: Vec<_> = (1..=3_u8)
            .map(|nth| exports::Entry {
                mark: Some(MarkId::random()),
                reply: None,
                paragraph: paragraph.parse().unwrap(),
                comment: Some(exports::Comment {
                    number: nth.into(),
                    para_id: format!("{nth:08X}"),
                    durable_id: format!("{nth:08X}"),
                    code: String::new(),
                    signed_by: "编辑".into(),
                    signed_at: 0,
                    digest: vec![nth],
                }),
                quote: String::new(),
                before: String::new(),
                after: String::new(),
                removed: None,
                inserted: None,
            })
            .collect();
        let export = exports::Export {
            id: ExportId::random(),
            manuscript,
            round: None,
            version: None,
            options: Default::default(),
            number: "一".into(),
            at: None,
        };
        store
            .run(move |write| exports::record(write, &export, &entries))
            .unwrap();
        let digests: HashSet<Vec<u8>> = (1..=3_u8).map(|nth| vec![nth]).collect();
        let reader = store.read().unwrap();
        let count = |table: &str| -> i64 {
            let ask = format!("SELECT count(*) FROM {table}");
            reader.query_row(&ask, [], |row| row.get(0)).unwrap()
        };
        let before = (count("export_entries"), count("marks"));
        let ask = |look: &Look<'_>| rows_of(&reader, (book, "自拟", manuscript), &digests, look);
        // 第二行的标记照 `second` 说的出错，别的照常去库里查（库里没有这几条标记，当作删掉了的）。
        let cut = |second: fn() -> ServiceError| {
            let calls = Cell::new(0);
            move |reader: &Connection, mark: MarkId| {
                calls.set(calls.get() + 1);
                match calls.get() {
                    2 => Err(second()),
                    _ => ai7_marks::get(reader, mark),
                }
            }
        };
        let (all, bad) = ask(&|reader, mark| ai7_marks::get(reader, mark)).unwrap();
        assert_eq!((all.len(), bad.len()), (3, 0));
        // 一时读不成：整本算没读成。
        let busy = || {
            let code = ffi::Error::new(ffi::SQLITE_IOERR_READ);
            ai7_store::unreadable(Error::SqliteFailure(code, None))
        };
        let error = ask(&cut(busy)).unwrap_err();
        assert!(!broken(&error) && passing(&error), "{error:?}");
        // 好了以后都认得回来。
        let (all, bad) = ask(&|reader, mark| ai7_marks::get(reader, mark)).unwrap();
        assert_eq!((all.len(), bad.len()), (3, 0));
        // 标记坏了的：只有那一行说不清，告诉编辑是第 2 条、标记坏。
        let (all, bad) = ask(&cut(ai7_manuscript::record::corrupt)).unwrap();
        let clear: Vec<bool> = all.iter().map(|one| one.2).collect();
        assert_eq!(clear, [true, false, true]);
        let told: Vec<_> = bad
            .iter()
            .map(|one| (one.book, one.entry, one.why))
            .collect();
        assert_eq!(told, [(book, Some(2), UnreadSourceWhy::Mark)]);
        assert_eq!((count("export_entries"), count("marks")), before);
    }

    /// 坏了的不拦着收稿，过一会儿就好的要请编辑再试：分错了，不是稿子从此收不进来，就是把自己的批注当成作者的。
    #[test]
    fn what_is_broken_is_told_from_what_can_be_tried_again() {
        let failed =
            |code| ai7_store::unreadable(Error::SqliteFailure(ffi::Error::new(code), None));
        for code in [
            ffi::SQLITE_CORRUPT,
            ffi::SQLITE_CORRUPT_INDEX,
            ffi::SQLITE_NOTADB,
        ] {
            assert!(broken(&failed(code)), "{code}");
        }
        for code in [
            ffi::SQLITE_BUSY,
            ffi::SQLITE_BUSY_RECOVERY,
            ffi::SQLITE_LOCKED,
            ffi::SQLITE_IOERR_READ,
            ffi::SQLITE_CANTOPEN,
            ffi::SQLITE_PROTOCOL,
        ] {
            assert!(!broken(&failed(code)), "{code}");
        }
        let wrong = Error::InvalidColumnType(0, "x".into(), Type::Null);
        assert!(broken(&ai7_store::unreadable(wrong)));
        assert!(broken(&ai7_manuscript::record::corrupt()));
        // 通用的那个码本身是表不见了；带细分的是别的事，里头有再试就好的，不能一起当成坏了。
        assert!(broken(&failed(ffi::SQLITE_ERROR)));
        for code in [
            ffi::SQLITE_ERROR_RETRY,
            ffi::SQLITE_ERROR_MISSING_COLLSEQ,
            ffi::SQLITE_ERROR_SNAPSHOT,
        ] {
            assert!(!broken(&failed(code)), "{code}");
        }
    }

    /// 书库打不开时，只有过一会儿就好的才请编辑再试；别的打不开（文件没了、版本不对）照旧跳过这本书，
    /// 不然带短号的稿子从此收不进来。
    #[test]
    fn only_what_passes_asks_the_editor_to_try_again() {
        let failed =
            |code| ai7_store::unreadable(Error::SqliteFailure(ffi::Error::new(code), None));
        for code in [
            ffi::SQLITE_BUSY,
            ffi::SQLITE_BUSY_RECOVERY,
            ffi::SQLITE_LOCKED,
            ffi::SQLITE_IOERR_READ,
        ] {
            assert!(passing(&failed(code)) && !broken(&failed(code)), "{code}");
        }
        for code in [
            ffi::SQLITE_CANTOPEN,
            ffi::SQLITE_NOTADB,
            ffi::SQLITE_CORRUPT,
            ffi::SQLITE_ERROR,
        ] {
            assert!(!passing(&failed(code)), "{code}");
        }
        assert!(!passing(&ai7_manuscript::record::corrupt()));
    }
}
