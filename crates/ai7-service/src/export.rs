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
    export::{self, Built, Failed, LeftOut, Request, Which},
    import,
    model::PARSER,
};
use ai7_manuscript::{
    books,
    exports::{self, Subject},
    paragraphs::Paragraph,
    record::{corrupt, named},
    versions::rounds::Source,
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
        marks::{MarkFilter, MarkKind, MarkSource, MarkState},
    },
    page::{Cursor, Page},
};
use ai7_store::{digest::Hash, free_mb, queue::version};
use ai7_text::{Edit, QuoteMatch, TextRange, carry, diff, find_quote, pair, utf16_len};
use rusqlite::Connection;

use crate::{
    act::Job,
    books::{Books, Using},
    trial::Trial,
};

/// 带不出去的标记，原文给编辑看几个字。
const OPENING: usize = 40;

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
                quote: mark.quote.chars().take(OPENING).collect(),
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
            Some(text) => exports::record_current(write, &record, &rows, text)?,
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
    /// 导出的是现在的稿件：库里的那些段，记账时留成一版。
    current: Option<Vec<Paragraph>>,
    /// Unix 秒。
    at: i64,
}

impl Gathered {
    fn request(&self, options: ExportOptions, offset: i32) -> Request<'_> {
        Request {
            original: &self.original,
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
    /// 只有导出旧的一版时才有。
    since: Option<Since>,
    marks: Vec<(Mark, export::Mark, Vec<ReplyId>)>,
}

/// 导出旧的一版时，那一版以后的样子：标记和处置都是照现在的稿件记的，要对着它退回去。
struct Since {
    /// 那一版是什么时候存的，Unix 秒。
    saved_at: i64,
    /// 现在的稿件各段的字。
    now: HashMap<ParagraphId, String>,
    accepted: HashMap<MarkId, Accepted>,
}

/// 接受过的一条建议。
struct Accepted {
    /// 实际写进稿件的字，编辑可能改过再接受。
    words: String,
    /// 头一回和最后一回是什么时候接受的，Unix 秒。旧库带来的没有记。
    times: Option<(i64, i64)>,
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
    let read = loop {
        if stopped() {
            return Err(cancelled());
        }
        let before = areas(&reader)?;
        let read = read(&mut reader, manuscript, version, trial)?;
        if areas(&reader)? == before {
            break read;
        }
    };
    let at = SystemTime::now().duration_since(UNIX_EPOCH);
    let at = at.unwrap_or_default().as_secs() as i64;
    drop(reader);

    let Read {
        subject,
        since,
        marks,
    } = read;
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
    if let Some(since) = &since {
        let then = paragraphs.iter().map(|one| (one.id, &*one.text));
        settle(&kept, &mut sent, since, &then.collect(), stopped)?;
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
        current: version.is_none().then_some(subject.paragraphs),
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
    let marks = marks(connection, manuscript)?;
    let since = match subject.saved_at {
        Some(saved_at) => {
            let now = exports::subject(connection, manuscript, None)?.paragraphs;
            Some(Since {
                saved_at,
                now: now.into_iter().map(|one| (one.id, one.text)).collect(),
                accepted: accepted(connection, &marks)?,
            })
        }
        None => None,
    };
    Ok(Read {
        subject,
        since,
        marks,
    })
}

/// 接受过的建议，各写进去了什么、什么时候。撤销不删处置的记录，所以写进去的看最后一回。
fn accepted(
    connection: &Connection,
    marks: &[(Mark, export::Mark, Vec<ReplyId>)],
) -> Result<HashMap<MarkId, Accepted>, ServiceError> {
    let mut found = HashMap::new();
    for (mark, ..) in marks {
        let Some(words) = &mark.replacement else {
            continue;
        };
        if mark.state != MarkState::Accepted {
            continue;
        }
        let mut all = every(|after| ai7_marks::decisions(connection, mark.id, after))?;
        all.retain(|one| one.state == MarkState::Accepted);
        let times = all.iter().filter_map(|one| one.at);
        let times = times.clone().min().zip(times.max());
        let own = all.pop().and_then(|one| one.applied);
        let words = own.unwrap_or_else(|| words.clone());
        if words != mark.quote {
            found.insert(mark.id, Accepted { words, times });
        }
    }
    Ok(found)
}

/// 还在的标记全都要：处置过的、待重定位的也是。少交一条作者的批注，它就会被当成编辑删掉的。
/// 只有旧库带来的、没经过复审的检查结果不算，它们本来就不列给编辑看（FR-REV-035）。
fn marks(
    connection: &mut Connection,
    manuscript: ManuscriptId,
) -> Result<Vec<(Mark, export::Mark, Vec<ReplyId>)>, ServiceError> {
    let all = MarkFilter::default();
    let marks = every(|after| {
        ai7_marks::page(connection, manuscript, Filter::Matching(&all), after).map(|one| one.0)
    })?;
    let mut found = Vec::with_capacity(marks.len());
    for mark in marks {
        let replies = every(|after| ai7_marks::replies(connection, mark.id, after))?;
        let ids = replies.iter().map(|one| one.id.parse());
        let ids = ids.collect::<Result<_, _>>().map_err(|_| corrupt())?;
        let replies = replies.into_iter().map(|one| export::Reply {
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
            replacement: mark.replacement.clone(),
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

/// 导出旧的一版：标记照那一版的字重算。说不清在哪里的算没认准，列给编辑看，不硬挂。
///
/// 处置也照恢复旧版的规矩（FR-MS-071）：后来才接受、那一版里还是原来的字的，按还没处置带出去，不然作者
/// 自己的修订会不声不响地没了；拒绝过的仍是拒绝。反过来，还没处置、那一版里却已经照它改过了的（接受以后
/// 存的版，后来又恢复到以前），再写一遍字就重了，也算没认准。
fn settle(
    marks: &[Mark],
    sent: &mut [export::Mark],
    since: &Since,
    then: &HashMap<ParagraphId, &str>,
    stopped: &dyn Fn() -> bool,
) -> Result<(), ServiceError> {
    let mut groups: HashMap<ParagraphId, Vec<usize>> = HashMap::new();
    for (nth, mark) in marks.iter().enumerate() {
        let group = groups.entry(mark.position.paragraph).or_default();
        group.push(nth);
    }
    for (paragraph, group) in groups {
        let then = then.get(&paragraph).copied();
        let now = since.now.get(&paragraph);
        let mut back = now.zip(then).map(|(now, then)| Back::new(now, then));
        // 每条在退到一半的字里是哪一处：还没处置的是圈着的字，接受过的是改上去的字。
        let mut spots: Vec<Option<TextRange>> = Vec::with_capacity(group.len());
        for &nth in &group {
            let mark = &marks[nth];
            let (start, end) = (mark.position.start, mark.position.end);
            spots.push(match since.accepted.get(&mark.id) {
                Some(accepted) => now.and_then(|now| accepted.site(mark, now)),
                None => mark.placed.then(|| TextRange::new(start, end)),
            });
        }
        // 先把那一版以后接受的一条条退回去。挨在一起的几条都退了，剩下的才看得清。
        for (at, &nth) in group.iter().enumerate() {
            if stopped() {
                return Err(cancelled());
            }
            let mark = &marks[nth];
            let Some(accepted) = since.accepted.get(&mark.id) else {
                continue;
            };
            // 存版以前就接受了的，多半早就改过了；存版以后才头一回接受的，那时一定还没有改。
            let (first, last) = accepted.times.unwrap_or((i64::MIN, i64::MIN));
            let early = last < since.saved_at;
            let changed = |back: &Back<'_>| back.changed(mark, &accepted.words, spots[at]);
            let site = back
                .as_ref()
                .and_then(|back| back.applied(mark, &accepted.words, spots[at], early));
            if let (Some(back), Some(site)) = (&mut back, site) {
                let edit = back.undo(site, &mark.quote);
                for spot in &mut spots {
                    *spot = spot.and_then(|one| carry(&[edit], one));
                }
                spots[at] = Some(edit.new);
            } else if early || first <= since.saved_at && back.as_ref().is_some_and(changed) {
                continue;
            } else {
                spots[at] = None;
            }
            sent[nth].state = MarkState::Open;
        }
        for (&nth, spot) in group.iter().zip(spots) {
            if stopped() {
                return Err(cancelled());
            }
            let (mark, word) = (&marks[nth], &mut sent[nth]);
            let found = match (spot, &back) {
                (Some(spot), Some(back)) => back.locate(mark, spot),
                _ => then.and_then(|then| {
                    let accepted = since.accepted.get(&mark.id).map(|one| &one.words);
                    remembered(mark, accepted.or(mark.replacement.as_ref()), then)
                }),
            };
            word.placed = found.is_some();
            if let Some(found) = found {
                (word.start, word.end) = (found.start, found.end);
            }
        }
    }
    Ok(())
}

impl Accepted {
    /// 改上去的字还正好在接受的那一处的，是哪里。接受过的不跟着后来的改动走，所以多半不准；
    /// 只加字的跟着走，停在加上去的字后面。
    fn site(&self, mark: &Mark, now: &str) -> Option<TextRange> {
        let (at, length) = (mark.position.start, utf16_len(&self.words));
        let start = match mark.quote.is_empty() {
            true => at.checked_sub(length)?,
            false => at,
        };
        let site = TextRange::new(start, start + length);
        (site.slice(now) == Ok(&*self.words)).then_some(site)
    }
}

/// 一样的字有好几处，离记着的位置近的先试，最多试这么多处。
const TRIES: usize = 16;

/// 把现在的一段字往那一版的样子退。
struct Back<'a> {
    text: String,
    then: &'a str,
    /// 离那一版还差多少，见 [`apart`]。
    apart: u32,
}

impl<'a> Back<'a> {
    fn new(now: &str, then: &'a str) -> Self {
        Self {
            text: now.to_owned(),
            then,
            apart: apart(now, then),
        }
    }

    /// 接受时改上去的 `words` 现在在哪里，而那一版里还是原来的字：退回去，就离那一版近了整整一步，
    /// 不多也不少。`early` 的只看正好在原处的（撤销以后又重做的会这样）。
    fn applied(
        &self,
        mark: &Mark,
        words: &str,
        site: Option<TextRange>,
        early: bool,
    ) -> Option<TextRange> {
        let step = apart(&mark.quote, words);
        let closer = |site: &TextRange| {
            let undone = replaced(&self.text, *site, &mark.quote);
            undone.is_some_and(|undone| apart(&undone, self.then) + step == self.apart)
        };
        if self.apart < step {
            return None;
        }
        if let Some(site) = site.filter(closer) {
            return Some(site);
        }
        if early {
            return None;
        }
        let near = |text: &str, words: &str| {
            let mut all = match find_quote(text, words) {
                QuoteMatch::Missing => Vec::new(),
                QuoteMatch::Once(one) => vec![one],
                QuoteMatch::Many(all) => all,
            };
            all.sort_by_key(|one| one.start.abs_diff(mark.position.start));
            all.truncate(TRIES);
            all.into_iter()
        };
        if !words.is_empty() {
            return near(&self.text, words).find(closer);
        }
        // 删掉了几个字的，现在没有东西可找，从那一版里原来的字找过来。
        near(self.then, &mark.quote).find_map(|one| {
            let gone = replaced(self.then, one, "")?;
            let point = TextRange::new(one.start, one.start);
            place(&gone, &self.text, point).filter(closer)
        })
    }

    /// 那一版里也已经改过了：现在的这一处要是退回去，离那一版反而远了整整一步。
    fn changed(&self, mark: &Mark, words: &str, site: Option<TextRange>) -> bool {
        let undone = site.and_then(|site| replaced(&self.text, site, &mark.quote));
        undone.is_some_and(|undone| {
            apart(&undone, self.then) == self.apart + apart(&mark.quote, words)
        })
    }

    fn undo(&mut self, site: TextRange, quote: &str) -> Edit {
        self.text = replaced(&self.text, site, quote).expect("刚在这里找到的");
        self.apart = apart(&self.text, self.then);
        Edit::replace(site, quote)
    }

    /// 退回去以后还没处置的一处，在那一版里是哪里。
    fn locate(&self, mark: &Mark, range: TextRange) -> Option<TextRange> {
        if self.text == self.then {
            return Some(range);
        }
        // 照这条建议改一下，离那一版就该远整整一步。没有远那么多的，那一版里多半已经改过了。
        if let Some(words) = &mark.replacement {
            let changed = replaced(&self.text, range, words)?;
            if apart(&changed, self.then) != self.apart + apart(&mark.quote, words) {
                return None;
            }
        }
        place(&self.text, self.then, range)
    }
}

/// 两段字差多少：删掉的和加上的一共几个。
fn apart(one: &str, other: &str) -> u32 {
    let edits = diff(one, other);
    let sizes = edits.iter().flat_map(|edit| [edit.old, edit.new]);
    sizes.map(|one| one.end - one.start).sum()
}

/// 把 `range` 那一处换成 `words`。
fn replaced(text: &str, range: TextRange, words: &str) -> Option<String> {
    let before = TextRange::new(0, range.start).slice(text).ok()?;
    let gone = range.slice(text).ok()?;
    let after = &text[before.len() + gone.len()..];
    Some([before, words, after].concat())
}

/// `from` 里的一处，在 `to` 里是哪里。圈着的字没有变才算。
///
/// 要加字的地方没有圈着字，看它前后两个字：两个都还在的，要仍然挨着；中间多了字，说不清该加在哪一头。
fn place(from: &str, to: &str, range: TextRange) -> Option<TextRange> {
    let pairing = pair(&[from], &[to]);
    let find = |range: TextRange| {
        let found = pairing.locate(0, range).ok().flatten()?.1;
        (found.slice(to) == range.slice(from)).then_some(found)
    };
    if !range.is_empty() {
        return find(range);
    }
    let at = range.start;
    let front = TextRange::new(0, at).slice(from).ok()?;
    let width = |one: char| one.len_utf16() as u32;
    let before = match front.chars().next_back() {
        Some(one) => find(TextRange::new(at - width(one), at)).map(|one| one.end),
        None => Some(0),
    };
    let after = match from[front.len()..].chars().next() {
        Some(one) => find(TextRange::new(at, at + width(one))).map(|one| one.start),
        None => Some(utf16_len(to)),
    };
    let at = match (before, after) {
        (Some(before), Some(after)) => (before == after).then_some(before),
        (before, after) => before.or(after),
    }?;
    Some(TextRange::new(at, at))
}

/// 现在对不上了的，记着的是最后一次认得的位置：那一版里还是这几个字，又只有这一处，才算。
/// 改法里包含原文的，照它改过以后原文也还在，不能只看原文。
fn remembered(mark: &Mark, words: Option<&String>, then: &str) -> Option<TextRange> {
    let range = TextRange::new(mark.position.start, mark.position.end);
    let changed = |words: &String| words.contains(&*mark.quote) && then.contains(&**words);
    let once = find_quote(then, &mark.quote) == QuoteMatch::Once(range);
    (once && !words.is_some_and(changed)).then_some(range)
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
    use std::slice::from_ref;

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

    /// 光看字分不出那一版里改没改过的，看是什么时候接受的：存版以后才头一回接受的，那时一定还没有改，
    /// 要带出去或者列出来；存版以前就接受了的，早就改过了。
    #[test]
    fn when_it_was_accepted_settles_what_the_words_cannot() {
        let paragraph = ParagraphId::random();
        // 加上去的“了”还在，编辑删掉了另一个“了”：现在的字和那一版一模一样。
        let text = "来了。";
        let mark = Mark {
            id: MarkId::random(),
            kind: MarkKind::Suggestion,
            position: ai7_protocol::position::Position {
                paragraph,
                start: 2,
                end: 2,
            },
            placed: true,
            conflict: None,
            quote: String::new(),
            replacement: Some("了".to_owned()),
            body: None,
            state: MarkState::Accepted,
            finding: None,
            round: None,
            source: MarkSource::Editor,
            bundle: None,
            created_at: 0,
        };
        let settled = |accepted_at: i64| {
            let mut sent = [export::Mark {
                id: mark.id,
                kind: mark.kind,
                state: mark.state,
                paragraph,
                placed: mark.placed,
                start: 2,
                end: 2,
                replacement: mark.replacement.clone(),
                body: None,
                source: mark.source.clone(),
                imported: None,
                at: 0,
                group: None,
                replies: Vec::new(),
            }];
            let accepted = Accepted {
                words: "了".to_owned(),
                times: Some((accepted_at, accepted_at)),
            };
            let since = Since {
                saved_at: 10,
                now: HashMap::from([(paragraph, text.to_owned())]),
                accepted: HashMap::from([(mark.id, accepted)]),
            };
            let then = HashMap::from([(paragraph, text)]);
            settle(from_ref(&mark), &mut sent, &since, &then, &|| false).unwrap();
            (sent[0].state, sent[0].placed)
        };
        assert_eq!(settled(11), (MarkState::Open, false));
        assert_eq!(settled(9).0, MarkState::Accepted);
    }
}
