//! 导出 Word：先看会带什么、哪些带不出去，再写文件、记账。
//!
//! 预览和导出各从头做一遍，靠导出号认出这期间改没改过。文件写成了才记账；写成了、账没记上的，
//! 编辑重选同一个地方、沿用原来的导出标识再来，就只补账。

use std::{
    cell::RefCell,
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    path::Path,
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};

use ai7_docx::{
    export::{self, Built, Failed, LeftOut, OPENING, Request, Which},
    import,
    model::PARSER,
};
use ai7_manuscript::{
    books,
    exports::{self, Subject},
    paragraphs::Paragraph,
    record::{corrupt, named},
    versions::{self, MarkThen, rounds::Source},
};
use ai7_marks::{Filter, Mark};
use ai7_protocol::{
    error::{Cancelled, ErrorKind, ExportFailed, ServiceError, WriteIdReused},
    ids::{
        BookId, BundleId, FileToken, ManuscriptId, MarkId, ParagraphId, ReplyId, RoundId, VersionId,
    },
    message::{Area, DataVersion, PartitionVersion},
    ops::{
        export::{
            ExportOptions, ExportPreview, ExportWord, ExportedWord, LeftOutMark, LeftOutWhy,
            LostComment, PreviewExport,
        },
        import::{ImportItem, RevisionChoice},
        marks::{MarkFilter, MarkKind, MarkSource},
    },
    page::{Cursor, Page},
};
use ai7_store::{digest::Hash, free_mb, queue::version, unreadable};
use rusqlite::Connection;

use crate::{
    act::Job,
    books::{Books, Using},
    trial::Trial,
};

/// 跟着没有了的批注，一次预览里一共说这么多字：一次应答要装进一条 8 MB 的消息。平时远远用不完，
/// 条数实在多，才每条只给开头。
const LOST: usize = 500_000;

/// 整本照样做一遍，只看不写。
pub(crate) fn preview(job: &mut Job, asked: &PreviewExport) -> Result<ExportPreview, ServiceError> {
    let (books, trial) = (job.books.clone(), job.trial.clone());
    let job = RefCell::new(job);
    let cancelled = || !job.borrow_mut().alive();
    let gathered = gather(&books, asked.manuscript, asked.version, &trial, &cancelled)?;
    let items = lost_in_conversion(&books, &gathered)?;
    // 时间不算进导出号，预览里也不显示，给世界时就行。
    let built = export::build(&gathered.request(asked.options, 0), &cancelled).map_err(failed)?;

    let kinds: HashMap<MarkId, &Mark> = gathered.marks.iter().map(|one| (one.id, one)).collect();
    let left_out: Vec<_> = built
        .left_out
        .iter()
        .filter_map(|(mark, why)| {
            let mark = kinds.get(mark)?;
            Some(LeftOutMark {
                mark: mark.id,
                paragraph: mark.position.paragraph,
                kind: mark.kind,
                quote: match built.unsaid.get(&mark.id) {
                    Some(said) => said.clone(),
                    None => mark.quote.chars().take(OPENING).collect(),
                },
                why: match why {
                    LeftOut::AsComment => LeftOutWhy::AsComment,
                    LeftOut::Overlapping => LeftOutWhy::Overlapping,
                    LeftOut::NoParagraph => LeftOutWhy::NoPlace,
                },
            })
        })
        .collect();
    let notes: HashSet<MarkId> = built
        .ledger
        .iter()
        .map(|row| row.mark)
        .filter(|mark| {
            kinds
                .get(mark)
                .is_some_and(|one| one.kind == MarkKind::Note)
        })
        .collect();
    let each = (LOST / built.lost.len().max(1)).max(OPENING);
    let lost = built.lost.iter().map(|one| LostComment {
        author: one.author.chars().take(OPENING).collect(),
        body: match one.body.char_indices().nth(each) {
            Some((end, _)) => format!("{}……", &one.body[..end]),
            None => one.body.clone(),
        },
    });
    let lost = lost.collect();
    let unplaced = left_out.iter().filter(|one| one.why == LeftOutWhy::NoPlace);
    Ok(ExportPreview {
        unplaced: unplaced.count() as u32,
        number: built.number,
        suggestions: built.suggestions,
        // 备注在文件里也是批注，分开数。
        comments: built.comments - notes.len() as u32,
        notes: notes.len() as u32,
        edits: built.edits,
        items,
        left_out,
        lost,
    })
}

/// 编辑没有答应过盖掉那里的文件的令牌。
///
/// 保存对话框里答应的，只是选的那一刻就在那里的那一个文件：那时还没有、后来才冒出来的，没有问过；
/// 盖掉它以后账没有记上的，那里换成了我们写的这一份，编辑可能又打开改过，也没有问过。没办成的令牌留着
/// 还能再用，所以记在这里，不能每次来都看那里有没有文件。令牌只在这个进程里有效，记的也一样。
static UNASKED: Mutex<BTreeSet<FileToken>> = Mutex::new(BTreeSet::new());

fn unasked() -> MutexGuard<'static, BTreeSet<FileToken>> {
    UNASKED.lock().unwrap()
}

/// 用这个令牌，能不能盖掉现在 `to` 那里的文件。
fn may_replace(token: FileToken, to: &Path) -> bool {
    let mut unasked = unasked();
    if to.symlink_metadata().is_err() {
        unasked.insert(token);
    }
    !unasked.contains(&token)
}

/// `to` 是编辑在保存对话框里选好的地方，那时就有同名的已经答应过覆盖。
pub(crate) fn word(
    job: &mut Job,
    asked: &ExportWord,
    to: &Path,
) -> Result<ExportedWord, ServiceError> {
    let agreed = may_replace(asked.to, to);
    let (books, events) = (job.books.clone(), job.events.clone());
    let trial = job.trial.clone();
    let job = RefCell::new(job);
    let cancelled = || !job.borrow_mut().alive();
    let gathered = gather(&books, asked.manuscript, asked.version, &trial, &cancelled)?;
    let store = gathered.using.store();
    let kept = exports::get(&*store.read()?, asked.export)?;
    if kept.is_some_and(|kept| kept.number != asked.seen) {
        return Err(ErrorKind::WriteIdReused(WriteIdReused::DifferentParams).into());
    }
    let request = gathered.request(asked.options, asked.utc_offset);
    let built = export::build(&request, &cancelled).map_err(failed)?;
    if built.number != asked.seen {
        return Err(ErrorKind::ExportFailed(ExportFailed::Changed).into());
    }
    // 账要在写文件以前排好：排不出来的，不能留下一份没有账的文件。
    let rows = rows(&built, &gathered)?;

    let there = written_before(to, &built, &request, &cancelled).map_err(failed)?;
    let at = match there {
        Some(at) => at,
        None => {
            let saved = export::save(&built.bytes, to, asked.export, agreed, &cancelled);
            saved.map_err(|error| measured(error, to))?;
            unasked().insert(asked.to);
            request.at
        }
    };

    // 文件已经在那里了，从这里起不再听叫停，磁盘快满了也要把账记上。
    let record = exports::Export {
        id: asked.export,
        manuscript: asked.manuscript,
        round: Some(gathered.round),
        version: asked.version,
        options: asked.options,
        number: built.number.clone(),
        at: Some(at),
    };
    let text = gathered.current;
    let changed = store.finish(move |write| {
        let before = version(write, None, Area::Versions)?;
        match &text {
            Some((text, seen)) => exports::record_current(write, &record, &rows, text, *seen)?,
            None => exports::record(write, &record, &rows)?,
        };
        let after = version(write, None, Area::Versions)?;
        Ok((after != before).then_some(after))
    })?;
    // 办成了，令牌跟着作废。
    unasked().remove(&asked.to);
    if let Some(version) = changed {
        events.data_changed(PartitionVersion {
            book: Some(gathered.book),
            area: Area::Versions,
            version,
        });
    }
    Ok(ExportedWord {
        export: asked.export,
        number: built.number,
        suggestions: built.suggestions,
        comments: built.comments,
        edits: built.edits,
    })
}

/// 没有交出文件的原因，只有种类、段落号和标记号。`detail` 是程序自己的话，不带稿件的字。
fn failed(error: Failed) -> ServiceError {
    let Some(why) = error.why() else {
        return cancelled();
    };
    let detail = match error {
        Failed::Refused { detail, .. } => detail,
        Failed::Blocked(blocked) => blocked.detail.to_owned(),
        Failed::Cancelled => String::new(),
    };
    ServiceError {
        detail: Some(detail).filter(|detail| !detail.is_empty()),
        ..ErrorKind::ExportFailed(why).into()
    }
}

fn refused(why: ExportFailed) -> ServiceError {
    ErrorKind::ExportFailed(why).into()
}

fn cancelled() -> ServiceError {
    ErrorKind::Cancelled(Cancelled::NothingWritten).into()
}

/// 空间不够的，量一下要存的那个盘还剩多少。
fn measured(error: Failed, to: &Path) -> ServiceError {
    let mut error = failed(error);
    if let ErrorKind::ExportFailed(ExportFailed::DiskFull { free_mb: free, .. }) = &mut error.kind {
        *free = to.parent().and_then(free_mb);
    }
    error
}

/// 那里现成的文件就是这次要交的这一份：上回写好了，账没有记上，或者答复没有送到。给出它是什么时候导出的。
fn written_before(
    to: &Path,
    built: &Built,
    request: &Request<'_>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Option<i64>, Failed> {
    // 要覆盖的可以是任何文件，大得离谱的不会是同一份，不去读。
    let limit = 2 * built.bytes.len() as u64;
    let alike = |file: fs::Metadata| file.is_file() && file.len() <= limit;
    if !to.metadata().is_ok_and(alike) {
        return Ok(None);
    }
    match fs::read(to) {
        Ok(found) => export::same(&found, built, request, cancelled),
        Err(_) => Ok(None),
    }
}

/// 导出一次要的全部东西，取自同一时刻。
struct Gathered {
    book: BookId,
    /// 做完以前，这本书的库不能因为久不用被关掉。
    using: Using,
    round: RoundId,
    source: Source,
    original: Vec<u8>,
    choice: RevisionChoice,
    paragraphs: Vec<export::Paragraph>,
    origins: Vec<export::Origin>,
    marks: Vec<Mark>,
    /// 同一条标记写进 Word 的样子，先后和 `marks` 一样。
    sent: Vec<export::Mark>,
    /// 每条标记下面的回复，先后和 `sent` 里的一样。
    replies: HashMap<MarkId, Vec<ReplyId>>,
    /// 导出的是现在的稿件：库里的那些段，和读的时候正文是第几版。记账时留成一版。
    current: Option<(Vec<Paragraph>, DataVersion)>,
    /// Unix 秒。
    at: i64,
}

impl Gathered {
    fn request(&self, options: ExportOptions, offset: i32) -> Request<'_> {
        Request {
            original: &self.original,
            source: self.source.id,
            parser: PARSER,
            choice: self.choice,
            paragraphs: &self.paragraphs,
            origins: &self.origins,
            marks: &self.sent,
            options,
            at: self.at,
            offset,
        }
    }
}

/// 从库里读出来的，还没有认过原件。
struct Read {
    subject: Subject,
    marks: Vec<(Mark, export::Mark, Vec<ReplyId>)>,
}

fn gather(
    books: &std::sync::Arc<Books>,
    manuscript: ManuscriptId,
    version: Option<VersionId>,
    trial: &Trial,
    stopped: &dyn Fn() -> bool,
) -> Result<Gathered, ServiceError> {
    let book = books::find(&*books.shelf.library().read()?, manuscript)?;
    let using = books.wait(book)?;
    let store = using.store();
    let mut reader = store.read()?;
    // 段落、稿次、标记分几次读，中间编辑可能又改了一笔：前后不是同一版就重读，不拼着用。
    let (read, [text, ..]) = loop {
        if stopped() {
            return Err(cancelled());
        }
        let before = areas(&reader)?;
        let read = read(&mut reader, manuscript, version, trial)?;
        if areas(&reader)? == before {
            break (read, before);
        }
    };
    let at = SystemTime::now().duration_since(UNIX_EPOCH);
    let at = at.unwrap_or_default().as_secs() as i64;
    drop(reader);

    let Read { subject, marks } = read;
    let source = subject
        .round
        .and_then(|round| Some((round.info.id, round.info.source?)));
    let (round, source) = source.ok_or_else(|| refused(ExportFailed::NoOriginal))?;
    // 旧版带来的稿子没有记过修订是怎么读的。猜错了，作者的批注会被当成编辑删掉的，所以不猜。
    let choice = source
        .revisions()?
        .filter(|_| source.parser == Some(PARSER));
    let choice = choice.ok_or_else(|| refused(ExportFailed::OldReading))?;
    let origins = subject.origins.iter().map(|one| {
        // 旧版把文本框也当成稿件里的段，现在的读法里没有这一块。
        if one.part.starts_with("textbox:") {
            return Err(refused(ExportFailed::OldReading));
        }
        Ok(export::Origin {
            part: named(&one.part)?,
            number: one.number,
            piece: one.piece,
            starts_at: one.starts_at,
            paragraph: one.paragraph,
        })
    });
    let origins = origins.collect::<Result<_, ServiceError>>()?;
    let paragraphs = subject.paragraphs.iter().map(|one| {
        Ok(export::Paragraph {
            id: one.id,
            part: one.part,
            level: one.level,
            text: one.text.clone(),
            anchors: one.anchors()?,
            cell: one.cell()?,
        })
    });
    let paragraphs: Vec<export::Paragraph> = paragraphs.collect::<Result<_, ServiceError>>()?;

    let mut replies = HashMap::new();
    let (mut kept, mut sent) = (Vec::new(), Vec::new());
    for (mark, word, ids) in marks {
        replies.insert(mark.id, ids);
        kept.push(mark);
        sent.push(word);
    }
    Ok(Gathered {
        book,
        using,
        round,
        original: original(books, source.converted.unwrap_or(source.original))?,
        source,
        choice,
        paragraphs,
        origins,
        marks: kept,
        sent,
        replies,
        current: version.is_none().then_some((subject.paragraphs, text)),
        at,
    })
}

/// 导入时收着的 Word 原件，或者转换出来的那一份。
fn original(books: &Books, hash: Hash) -> Result<Vec<u8>, ServiceError> {
    fs::read(books.shelf.dir().original(&hash)).map_err(|_| refused(ExportFailed::OriginalMissing))
}

fn areas(connection: &Connection) -> Result<[DataVersion; 3], ServiceError> {
    Ok([
        version(connection, None, Area::Text)?,
        version(connection, None, Area::Marks)?,
        version(connection, None, Area::Versions)?,
    ])
}

fn read(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    version: Option<VersionId>,
    trial: &Trial,
) -> Result<Read, ServiceError> {
    let subject = exports::subject(connection, manuscript, version)?;
    trial.step();
    let mut then = HashMap::new();
    if let Some(version) = version {
        let now = connection.transaction().map_err(unreadable)?;
        let marks = versions::marks_once_restored(&now, manuscript, version)?;
        then.extend(marks.into_iter().map(|one| (one.mark, one)));
    }
    let mut marks = marks(connection, manuscript, version.is_some().then_some(then))?;
    // 先后照要导的这份稿子排，已经不在里面的段上的排在最后。导旧的一版和恢复过去再导，排出来才一样。
    let places = subject.paragraphs.iter().enumerate();
    let places: HashMap<ParagraphId, usize> = places.map(|(at, one)| (one.id, at)).collect();
    marks.sort_by_key(|(mark, ..)| {
        let at = mark.position;
        let place = places.get(&at.paragraph).copied();
        (place.unwrap_or(usize::MAX), at.paragraph, at.start, mark.id)
    });
    Ok(Read { subject, marks })
}

/// 还在的标记全都要：处置过的、待重定位的也是。少交一条作者的批注，它就会被当成编辑删掉的。
/// 只有旧库带来的、没经过复审的检查结果不算，它们本来就不列给编辑看（FR-REV-035）。
///
/// 导出旧的一版，等于先恢复到那一版再导（FR-MS-071）：`then` 是恢复的那份计划说的，每条到时候是什么样子。
/// 在哪里、认没认得位置、处置到哪一步都照它，这里不猜；它说位置待确认的，列给编辑看。
fn marks(
    connection: &mut Connection,
    manuscript: ManuscriptId,
    mut then: Option<HashMap<MarkId, MarkThen>>,
) -> Result<Vec<(Mark, export::Mark, Vec<ReplyId>)>, ServiceError> {
    let all = MarkFilter::default();
    let marks = every(|after| {
        ai7_marks::page(connection, manuscript, Filter::Matching(&all), after).map(|one| one.0)
    })?;
    let mut found = Vec::with_capacity(marks.len());
    for mut mark in marks {
        // 接受着的，写进稿件的是哪几个字。建议的改法后来可能又改写过。
        let mut applied = None;
        if let Some(then) = &mut then {
            match then.remove(&mark.id) {
                Some(then) => {
                    (mark.position, mark.placed) = (then.position, then.placed);
                    (mark.state, mark.quote) = (then.state, then.quote);
                    mark.conflict = then.conflict;
                    applied = then.applied;
                }
                // 计划里没有的，是分两次读的中间才加上的，外面会重读。
                None => mark.placed = false,
            }
        }
        let replies = every(|after| ai7_marks::replies(connection, mark.id, after))?;
        let ids = replies.iter().map(|one| one.id.parse());
        let ids: Vec<ReplyId> = ids.collect::<Result<_, _>>().map_err(|_| corrupt())?;
        let replies = replies
            .into_iter()
            .zip(&ids)
            .map(|(one, &id)| export::Reply {
                id,
                author: one.author,
                body: one.body,
                at: one.at.unwrap_or(mark.created_at),
            });
        // 只有作者的标记在原件里有对应的一条；编辑和模型的填了号，整份都导不出去。
        let imported = match &mark.source {
            MarkSource::Author { .. } => ai7_marks::from_word(connection, mark.id)?.imported,
            _ => None,
        };
        let word = export::Mark {
            id: mark.id,
            kind: mark.kind,
            state: mark.state,
            paragraph: mark.position.paragraph,
            placed: mark.placed,
            start: mark.position.start,
            end: mark.position.end,
            replacement: applied.or_else(|| mark.replacement.clone()),
            body: mark.body.clone(),
            source: mark.source.clone(),
            imported: imported.map(|one| export::Imported {
                which: match one.kind {
                    ai7_marks::ImportedKind::Suggestion => Which::Suggestion(one.number),
                    ai7_marks::ImportedKind::Comment => Which::Comment(one.number),
                },
                digest: one.digest.0,
            }),
            at: mark.created_at,
            // 有先后的才是跨段的一条批注。几处要一起改的建议各是各的，不能并成一条。
            group: spanning(&mark),
            replies: replies.collect(),
        };
        found.push((mark, word, ids));
    }
    share_replies(&mut found);
    Ok(found)
}

fn spanning(mark: &Mark) -> Option<BundleId> {
    let bundle = mark.bundle.filter(|bundle| bundle.place.is_some())?;
    Some(bundle.id)
}

/// 跨段的一条批注，回复都记在头一部分下面。写进 Word 时用的是排在最前面、还有地方挂的那一部分，
/// 不一定是它，所以每一部分都给上。
fn share_replies(all: &mut [(Mark, export::Mark, Vec<ReplyId>)]) {
    let mut heads = HashMap::new();
    for (at, (mark, ..)) in all.iter().enumerate() {
        if let (Some(group), Some(bundle)) = (spanning(mark), mark.bundle) {
            let head = heads.entry(group).or_insert((bundle.place, at));
            *head = (*head).min((bundle.place, at));
        }
    }
    for at in 0..all.len() {
        let head = spanning(&all[at].0).and_then(|group| heads.get(&group));
        if let Some(&(_, head)) = head.filter(|head| head.1 != at) {
            let (replies, ids) = (all[head].1.replies.clone(), all[head].2.clone());
            (all[at].1.replies, all[at].2) = (replies, ids);
        }
    }
}

/// 一页一页取完。有一条读不出来就不导，免得交出去的稿子悄悄少一条。
fn every<T>(
    mut page: impl FnMut(Option<&Cursor>) -> Result<Page<T>, ServiceError>,
) -> Result<Vec<T>, ServiceError> {
    let (mut all, mut after) = (Vec::new(), None);
    loop {
        let page = page(after.as_ref())?;
        if !page.unreadable.is_empty() {
            return Err(corrupt());
        }
        all.extend(page.items);
        after = page.next;
        if after.is_none() {
            return Ok(all);
        }
    }
}

/// 旧版 .doc 先转成了 .docx，导出照转换出来的那一份写：转换时丢下的，导出的文件里也没有，要列给编辑看。
/// 本来就是 .docx 的，我们不动的东西都原样还在，没有要列的。
fn lost_in_conversion(books: &Books, gathered: &Gathered) -> Result<Vec<ImportItem>, ServiceError> {
    if gathered.source.converted.is_none() {
        return Ok(Vec::new());
    }
    let items = |bytes: &[u8]| match import::open(&gathered.source.name, bytes) {
        Ok(preview) => Ok(preview.items()),
        Err(_) => Err(refused(ExportFailed::OriginalMissing)),
    };
    let mut all = items(&original(books, gathered.source.original)?)?;
    for here in items(&gathered.original)? {
        let same = |one: &&mut ImportItem| (one.what, one.how) == (here.what, here.how);
        if let Some(one) = all.iter_mut().find(same) {
            one.count = one.count.saturating_sub(here.count);
        }
    }
    all.retain(|one| one.count > 0);
    Ok(all)
}

/// 导出账的每一行，回复认回是哪一条。
fn rows(built: &Built, gathered: &Gathered) -> Result<Vec<exports::Entry>, ServiceError> {
    let mut written: HashMap<MarkId, Vec<usize>> = HashMap::new();
    for (at, row) in built.ledger.iter().enumerate() {
        if row.comment.is_some() {
            written.entry(row.mark).or_default().push(at);
        }
    }
    let mut replies: HashMap<usize, ReplyId> = HashMap::new();
    for mark in &gathered.sent {
        let Some(rows) = written.get(&mark.id) else {
            continue;
        };
        // 新写的一条批注，头一行是它自己，后面依次是全部的回复。原件自带的只有新加的回复，没有它自己。
        let whole = rows.len() == mark.replies.len() + 1;
        let rows = if whole { &rows[1..] } else { &rows[..] };
        let ids = &gathered.replies[&mark.id];
        // 原来就有的回复写过了，没有再写，它们排在前面，所以从后往前对。
        let mut left = mark.replies.iter().zip(ids).rev();
        for &at in rows.iter().rev() {
            let row = built.ledger[at].comment.as_ref().ok_or_else(corrupt)?;
            let found = left.find(|(reply, _)| answers(row, reply));
            let (_, id) = found.ok_or_else(|| refused(ExportFailed::CheckFailed))?;
            replies.insert(at, *id);
        }
    }
    let entries = built.ledger.iter().enumerate().map(|(at, row)| {
        let comment = row.comment.as_ref().map(|one| exports::Comment {
            number: one.number,
            para_id: one.hex(),
            durable_id: one.hex(),
            code: one.code.clone(),
            signed_by: one.signed_by.clone(),
            signed_at: one.signed_at,
            digest: one.digest.clone(),
        });
        exports::Entry {
            mark: Some(row.mark),
            reply: replies.get(&at).copied(),
            paragraph: row.paragraph,
            comment,
            quote: row.quote.clone(),
            before: row.before.clone(),
            after: row.after.clone(),
            removed: row.removed.clone(),
            inserted: row.inserted.clone(),
        }
    });
    Ok(entries.collect())
}

/// 文件里的这一条批注是不是这一句回复：署名、时间和全文的摘要都要对上。
fn answers(row: &export::Written, reply: &export::Reply) -> bool {
    // 拆开写的字母（e 加声调符号）读回来合成一个字，摘要对不上，这样的只看署名和时间。
    let apart = reply
        .body
        .chars()
        .any(|one| ('\u{300}'..='\u{36f}').contains(&one));
    let text = format!("{}〔{}〕", reply.body, row.code);
    (&row.signed_by, row.signed_at) == (&reply.author, reply.at)
        && (apart || row.digest == export::comment_digest(&text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_disk_says_how_much_is_left_or_nothing_at_all() {
        let left = |to: &Path| {
            let full = Failed::Refused {
                why: ExportFailed::DiskFull {
                    free_mb: None,
                    needed_mb: 3,
                },
                detail: String::new(),
            };
            match measured(full, to).kind {
                ErrorKind::ExportFailed(ExportFailed::DiskFull { free_mb, needed_mb }) => {
                    assert_eq!(needed_mb, 3);
                    free_mb
                }
                other => panic!("{other:?}"),
            }
        };
        let folder = std::env::temp_dir();
        assert!(left(&folder.join("稿.docx")).is_some());
        // 量不出来的留空，不说成还剩 0。
        assert_eq!(left(&folder.join("没有这个文件夹").join("稿.docx")), None);
    }
}
