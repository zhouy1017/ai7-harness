//! 从头到尾做一次导出：重读原件、排记号、改写部件、装包、自检。

use std::collections::{HashMap, HashSet};

use super::{
    Built, ExportFailed, Failed, Request,
    check::{self, Stream},
    compose::{Book, Original, Place, Region, Renewed},
    copies::Copies,
    flatten::{self, How},
    leaves::{Kind, Leaves, is_deletion, is_insertion},
    marks::Marks,
    package::{self, Package, Rel},
    plan::{Ed, What},
    write::{Source, Writer},
    xml::{self, El, Patches},
};
use crate::{
    import::{self, Preview},
    model::{Document, PARSER, View},
};

/// 一个原件段落在部件的树里哪儿。
#[derive(Clone, Copy)]
struct Located<'a> {
    part: usize,
    element: &'a El,
    parent: &'a El,
    nth: usize,
    /// 最外层的那张表。
    table: Option<&'a El>,
    /// 段落外面套着插入、删除的修订。
    outer: (bool, bool),
}

fn locate<'a>(
    element: &'a El,
    part: usize,
    table: Option<&'a El>,
    outer: (bool, bool),
    out: &mut HashMap<(usize, usize), Located<'a>>,
) {
    for (nth, one) in element.kids.iter().enumerate() {
        if one.name == "w:p" {
            let place = Located {
                part,
                element: one,
                parent: element,
                nth,
                table,
                outer,
            };
            out.insert((part, one.start), place);
        }
        let table = table.or((one.name == "w:tbl").then_some(one));
        let outer = (
            outer.0 || is_insertion(&one.name),
            outer.1 || is_deletion(&one.name),
        );
        locate(one, part, table, outer, out);
    }
}

/// 紧挨着的两段：同一个父元素，中间只有范围记号。
fn adjacent(one: &Located<'_>, two: &Located<'_>) -> bool {
    one.part == two.part
        && std::ptr::eq(one.parent, two.parent)
        && one.nth < two.nth
        && one.parent.kids[one.nth + 1..two.nth].iter().all(marker)
}

/// 段落之间可以有的范围记号。
fn marker(element: &El) -> bool {
    matches!(
        element.name.as_str(),
        "w:bookmarkStart"
            | "w:bookmarkEnd"
            | "w:commentRangeStart"
            | "w:commentRangeEnd"
            | "w:proofErr"
            | "w:permStart"
            | "w:permEnd"
    )
}

fn go_on(cancelled: &dyn Fn() -> bool) -> Result<(), Failed> {
    match cancelled() {
        true => Err(Failed::Cancelled),
        false => Ok(()),
    }
}

/// 做出要交的文件。自检不过就没有文件。
///
/// 什么也不写盘；写盘用 [`save`](super::save)。`cancelled` 在几个阶段之间问一次。
pub fn build(request: &Request<'_>, cancelled: &dyn Fn() -> bool) -> Result<Built, Failed> {
    go_on(cancelled)?;
    if request.parser != PARSER {
        let detail = format!(
            "这一稿是第 {} 版读法读的，现在是第 {PARSER} 版",
            request.parser
        );
        return Err(Failed::refused(ExportFailed::OldReading, detail));
    }
    let preview: Preview = import::open("原件.docx", request.original)
        .map_err(|_| Failed::original("原件读不出来"))?;
    if preview.converted().is_some() {
        return Err(Failed::original("旧版 .doc 要交转换出来的那一份"));
    }
    let base = preview.manuscript(request.choice);
    let doc = preview.document();
    go_on(cancelled)?;

    // 读出正文和注文这几个部件。
    let mut package = Package::open(request.original)?;
    let main = main_part(&mut package)?;
    let rels = package.rels(&main)?;
    let texts = Texts::read(&mut package, &main, &rels)?;
    let mut prefixes = Vec::new();
    for part in &texts.parts {
        prefixes.push(match part {
            Some(part) => part
                .prefix(xml::W)
                .filter(|one| one.len() > 1)
                .ok_or_else(|| Failed::broken("原件的写法不常见，写不回去"))?,
            None => String::new(),
        });
    }
    let located = texts.located(doc)?;
    let elements: Vec<_> = located.iter().map(|one| (one.element, one.outer)).collect();
    let before = Stream::read(doc, &elements, View::Original, &|_| false)?;
    go_on(cancelled)?;

    // 对起来，排好先后。
    let deleted: Vec<bool> = before.all.iter().map(|one| one.1).collect();
    let original = Original {
        doc,
        base: &base,
        elements: &elements,
        deleted: &deleted,
        adjacent: &|one, two| adjacent(&located[one], &located[two]),
    };
    let mut book = Book::new(request, original)?;
    // 不带作者的修订：他新敲的回车，稿件里断开了的就是断开的。
    let before = match book.marked && book.strip.is_some() {
        true => Stream::read(doc, &elements, View::Original, &|at| book.breaks(at))?,
        false => before,
    };
    let mut marks = Marks::new(&book, &elements);
    let mut leaves = Leaves::default();
    let mut regions = book.regions(
        original,
        &marks.needs,
        &marks.touched,
        &mut leaves,
        &marks.live,
    )?;
    let edits = match book.track {
        true => count_edits(&regions, &leaves),
        false => 0,
    };
    // 注号写了两遍的注另写一条，注文跟着要重排。编辑动的只是那一段，处数照前面数的。
    let renewed = renewed(&book, &regions, &leaves, &texts);
    if !renewed.is_empty() {
        book.renew(renewed);
        marks = Marks::new(&book, &elements);
        leaves = Leaves::default();
        regions = book.regions(
            original,
            &marks.needs,
            &marks.touched,
            &mut leaves,
            &marks.live,
        )?;
    }
    marks.write(&book, &leaves, &mut regions)?;
    go_on(cancelled)?;

    // 拼成段落。
    let away: HashSet<String> = marks
        .dropped
        .iter()
        .chain(&marks.moved_away)
        .map(|&at| doc.comments[at].id.clone())
        .collect();
    let how = How {
        revisions: book.strip,
        records: book.records,
        moves: !book.marked && book.track,
        deleted: None,
        dropped: &away,
    };
    let sources: Vec<Option<Source<'_>>> = texts
        .parts
        .iter()
        .zip(&prefixes)
        .map(|(part, prefix)| part.as_ref().map(|part| Source { part, prefix }))
        .collect();
    let next_id = highest_id(&texts.parts) + 1;
    let mut copies = Copies::new(&book, &leaves, &regions);
    if !copies.idle() {
        texts
            .parts
            .iter()
            .flatten()
            .for_each(|part| copies.learn(&part.root));
        for rel in rels.iter().filter(|one| !one.external) {
            if matches!(rel.kind.as_str(), "header" | "footer" | "comments")
                && let Some(bytes) = package.read(&rel.target)?
            {
                copies.learn(&xml::Part::parse(bytes)?.root);
            }
        }
    }
    let ids = (next_id, copies);
    let mut writer = Writer::new(&book, &leaves, &marks, &sources, &elements, how, ids);
    let mut notes = vec![String::new(); book.renewed.len()];
    let mut rewritten: HashMap<usize, String> = HashMap::new();
    let mut patches: [Vec<_>; 3] = Default::default();
    for (nth, region) in regions.iter().enumerate() {
        if nth % 1000 == 0 {
            go_on(cancelled)?;
        }
        let written = writer.region(region)?;
        rewritten.extend(written.paragraphs);
        if !written.fresh.is_empty() {
            let (paragraph, outside, after) = match region.place {
                Place::Before { paragraph, table } => (paragraph, table, false),
                Place::After { paragraph, table } => (paragraph, table, true),
                Place::Note(nth) => {
                    notes[nth] = written.fresh;
                    continue;
                }
                Place::There => return Err(Failed::broken("新段落没有地方放")),
            };
            let place = &located[paragraph];
            let element = place.table.filter(|_| outside).unwrap_or(place.element);
            let at = if after { element.end } else { element.start };
            patches[place.part].push((at..at, written.fresh));
        }
    }
    for (nth, fresh) in notes.iter().enumerate() {
        let part = located[book.renewed[nth].like].part;
        let old = texts.note(part, &book.renewed[nth].key);
        let old = old.ok_or_else(|| Failed::broken("原来的那条注找不到了"))?;
        patches[part].push((old.end..old.end, writer.note(nth, old, fresh)?));
    }
    drop(leaves);
    keep_containers(&located, &sources, &mut rewritten);
    let mut owned: [HashSet<usize>; 3] = Default::default();
    for (at, xml) in rewritten {
        let place = &located[at];
        owned[place.part].insert(place.element.start);
        patches[place.part].push((place.element.range(), xml));
    }

    // 没重写的地方：整行、节和表的记录、段落的格式记录、页眉页脚。
    for (number, mut inner) in patches.into_iter().enumerate() {
        let (Some(source), Some(name)) = (sources[number], &texts.names[number]) else {
            continue;
        };
        let part = source.part;
        let mut removed = Vec::new();
        let mut outer = Patches::default();
        if !how.idle() {
            let owned = &owned[number];
            flatten::flatten(part, &part.root, how, owned, &mut outer, &mut removed);
        }
        inner.retain(|(range, _)| {
            let gone = |gone: &std::ops::Range<usize>| {
                gone.start <= range.start && range.end <= gone.end && *gone != *range
            };
            !removed.iter().any(gone)
        });
        // 同一个地方的几处新段落照先后；新段落排在从这里起的替换前面。
        for (range, with) in inner {
            outer.replace(range, with);
        }
        if !outer.is_empty() {
            let written = outer.apply(&part.source, 0..part.source.len())?;
            package.write(name, written)?;
        }
    }
    let aside = How {
        revisions: how.revisions.map(|_| true),
        ..how
    };
    if !aside.idle() {
        for rel in &rels {
            if rel.external || !matches!(rel.kind.as_str(), "header" | "footer") {
                continue;
            }
            let Some(bytes) = package.read(&rel.target)? else {
                continue;
            };
            let part = xml::Part::parse(bytes)?;
            let mut patches = Patches::default();
            let none = HashSet::new();
            flatten::flatten(
                &part,
                &part.root,
                aside,
                &none,
                &mut patches,
                &mut Vec::new(),
            );
            if !patches.is_empty() {
                let written = patches.apply(&part.source, 0..part.source.len())?;
                package.write(&rel.target, written)?;
            }
        }
    }
    go_on(cancelled)?;

    // 什么也不带的净稿，不留批注的部件，也不写导出号。
    let options = request.options;
    let bare = !options.show_edits && !options.suggestions && !options.comments && !options.notes;
    comments(&mut package, &main, doc, &marks, bare)?;
    package.number((!bare).then_some(&*marks.number))?;
    let bytes = package.finish()?;
    go_on(cancelled)?;

    let digests = verify(&bytes, &book, &marks, &before)?;
    go_on(cancelled)?;

    let mut ledger = std::mem::take(&mut marks.ledger);
    for entry in &mut ledger {
        if let Some(written) = &mut entry.comment {
            written.digest = digests
                .get(&written.number.to_string())
                .cloned()
                .ok_or_else(|| Failed::broken("有一条批注没有写进去"))?;
        }
    }
    let count = |count: usize| u32::try_from(count).unwrap_or(u32::MAX);
    Ok(Built {
        bytes,
        number: marks.number,
        suggestions: count(marks.suggested.len()),
        comments: count(marks.comments.len()),
        edits,
        left_out: marks.left_out,
        lost: marks.lost,
        ledger,
    })
}

pub(super) fn main_part(package: &mut Package<'_>) -> Result<String, Failed> {
    let found = package
        .rels("")?
        .into_iter()
        .find(|one| one.kind == "officeDocument" && !one.external);
    Ok(found.map_or_else(|| "word/document.xml".to_string(), |one| one.target))
}

/// 正文、脚注、尾注三个部件。
pub(super) struct Texts {
    names: [Option<String>; 3],
    pub parts: Vec<Option<xml::Part>>,
}

impl Texts {
    pub(super) fn read(
        package: &mut Package<'_>,
        main: &str,
        rels: &[Rel],
    ) -> Result<Self, Failed> {
        let related = |kind: &str| {
            let found = rels.iter().find(|one| one.kind == kind && !one.external);
            found.map(|one| one.target.clone())
        };
        let names = [
            Some(main.to_string()),
            related("footnotes"),
            related("endnotes"),
        ];
        let mut parts = Vec::new();
        for name in &names {
            parts.push(match name {
                Some(name) => package.read(name)?.map(xml::Part::parse).transpose()?,
                None => None,
            });
        }
        Ok(Self { names, parts })
    }

    /// 一条注。`key` 是它的叫法，见 [`model_key`](super::leaves::model_key)。
    fn note(&self, part: usize, key: &str) -> Option<&El> {
        let id = key.rsplit(':').next();
        let mut all = self.parts[part].as_ref()?.root.kids.iter();
        all.find(|one| one.attr("w:id") == id)
    }

    /// 导入读出来的每一段在树里哪儿。
    fn located(&self, doc: &Document) -> Result<Vec<Located<'_>>, Failed> {
        let mut found = HashMap::new();
        for (number, part) in self.parts.iter().enumerate() {
            if let Some(part) = part {
                locate(&part.root, number, None, (false, false), &mut found);
            }
        }
        doc.paragraphs
            .iter()
            .map(|one| {
                let number = usize::from(super::compose::rank(one.part));
                found
                    .get(&(number, one.bytes.start))
                    .copied()
                    .ok_or_else(|| Failed::broken("原件里的段落找不到了"))
            })
            .collect()
    }
}

/// 注号抄到了新处、旧处又还留着的注。全书里别处还有没挪的注号指着它的，照旧共用。
fn renewed(
    book: &Book<'_>,
    regions: &[Region],
    leaves: &Leaves<'_>,
    texts: &Texts,
) -> Vec<Renewed> {
    if !book.track {
        return Vec::new();
    }
    let mut copied = HashSet::new();
    for item in regions.iter().flat_map(|region| &region.items) {
        let What::Copy(tok) = item.what else { continue };
        let tok = leaves.toks[tok as usize];
        if let Kind::Anchor(id) = tok.kind {
            // 作者删掉的，抄的时候不要。
            if book.marked || !leaves.leaves[tok.leaf as usize].deleted {
                copied.insert(id);
            }
        }
    }
    let mut keys: Vec<&str> = Vec::new();
    for (id, key) in (0..).zip(&book.known.keys) {
        let mut same = (0..).zip(&book.known.keys).filter(|one| one.1 == key);
        if key.starts_with("n:")
            && copied.contains(&id)
            && !keys.contains(&&**key)
            && same.all(|one| copied.contains(&one.0))
        {
            keys.push(key);
        }
    }
    // 号从部件里最大的往上排，正文里指着的空号也避开。
    let mut used: HashSet<String> = book.known.keys.iter().cloned().collect();
    let mut out = Vec::new();
    for key in keys {
        let paragraphs = 0..book.doc.paragraphs.len();
        let like = { paragraphs }.find(|&at| book.note_of(at).as_deref() == Some(key));
        let part = 1 + usize::from(key.starts_with("n:e"));
        let (Some(like), Some(_)) = (like, texts.note(part, key)) else {
            continue;
        };
        let notes = texts.parts[part].iter().flat_map(|part| &part.root.kids);
        used.extend(notes.filter_map(|one| Some(format!("{}{}", &key[..4], one.attr("w:id")?))));
        let mine = used.iter().filter_map(|one| one.strip_prefix(&key[..4]));
        let highest = mine.filter_map(|one| one.parse::<i32>().ok()).max();
        let above = highest.unwrap_or(0).max(0).saturating_add(1);
        let mut free = (above..i32::MAX).chain(1..above);
        let id = free.find(|id| !used.contains(&format!("{}{id}", &key[..4])));
        let Some(id) = id else { continue };
        let new = Renewed {
            key: key.to_string(),
            id: id.to_string(),
            like,
        };
        used.insert(new.name());
        out.push(new);
    }
    out
}

/// 编辑改过几处：连在一起的算一处。
fn count_edits(regions: &[Region], leaves: &Leaves<'_>) -> u32 {
    let mut count = 0;
    for region in regions {
        let mut editing = false;
        for item in &region.items {
            let quiet = match item.what {
                What::Orig(tok) => {
                    matches!(leaves.toks[tok as usize].kind, Kind::Hidden | Kind::Unread)
                }
                What::Seam => true,
                _ => false,
            };
            if quiet {
                continue;
            }
            let changed = item.ed != Ed::Kept;
            count += u32::from(changed && !editing);
            editing = changed;
        }
    }
    count
}

/// 格子、注文这些地方至少要有一段，两张表中间、表格后面也要有：全删光了的，留一个空段。
fn keep_containers(
    located: &[Located<'_>],
    sources: &[Option<Source<'_>>],
    rewritten: &mut HashMap<usize, String>,
) {
    let mut removed: HashMap<(usize, usize), usize> = HashMap::new();
    let mut parents: HashMap<(usize, usize), &El> = HashMap::new();
    for (&at, xml) in rewritten.iter() {
        if xml.is_empty() {
            let place = &located[at];
            removed.insert((place.part, place.element.start), at);
            parents.insert((place.part, place.parent.start), place.parent);
        }
    }
    for ((part, _), parent) in parents {
        // 前面留下的是不是一段：开头和表格后面都不是。
        let mut settled = false;
        let mut spare = None;
        let mut revive = Vec::new();
        for one in &parent.kids {
            if let Some(&at) = removed.get(&(part, one.start)) {
                spare = Some(at);
            } else if one.name == "w:tbl" {
                if !settled {
                    // 一开头就是表格的，不用留。
                    revive.extend(spare.take().filter(|_| settled_before(parent, one)));
                }
                (settled, spare) = (false, None);
            } else if one.name == "w:p" {
                (settled, spare) = (true, None);
            }
        }
        if !settled {
            revive.extend(spare);
        }
        for at in revive {
            let prefix = sources[part].map_or("w:", |one| one.prefix);
            rewritten.insert(at, format!("<{prefix}p/>"));
        }
    }
}

/// 这张表前面还有一张表。
fn settled_before(parent: &El, table: &El) -> bool {
    let before = parent.kids.iter().take_while(|one| one.start < table.start);
    before.filter(|one| one.name == "w:tbl").count() > 0
}

/// 修订号从原件里最大的往上排。批注的大号不算。
fn highest_id(parts: &[Option<xml::Part>]) -> u64 {
    let mut highest = 0;
    for part in parts.iter().flatten() {
        part.root.walk(&mut |one| {
            if !one.name.starts_with("w:comment")
                && let Some(id) = one.attr("w:id").and_then(|id| id.parse::<u64>().ok())
                && id < 0x1000_0000
            {
                highest = highest.max(id);
            }
        });
    }
    highest
}

/// 批注部件：原有的删改、新的写进去。
fn comments(
    package: &mut Package<'_>,
    main: &str,
    doc: &Document,
    marks: &Marks<'_>,
    bare: bool,
) -> Result<(), Failed> {
    let idle = marks.comments.is_empty() && marks.dropped.is_empty() && marks.done.is_empty();
    if idle && !bare {
        return Ok(());
    }
    let mut paragraphs: HashMap<String, String> = doc
        .comments
        .iter()
        .filter_map(|one| Some((one.id.clone(), one.para_id.clone()?)))
        .collect();
    let mut unnamed = HashMap::new();
    let replied = marks.comments.iter().filter_map(|one| one.parent.clone());
    let own: HashSet<String> = marks
        .comments
        .iter()
        .map(|one| one.number.to_string())
        .collect();
    let replied = replied.filter(|id| !own.contains(id));
    let marked = marks
        .done
        .iter()
        .map(|&(at, _)| doc.comments[at].id.clone());
    for id in replied.chain(marked) {
        if !paragraphs.contains_key(&id) {
            // 给它起一个段号：批注号的后面三十一位，和别的都不撞的概率足够。
            let name = format!(
                "{:08X}",
                0x0800_0000 + (ai7_text::fingerprint(&id) % 0x0700_0000) as u32
            );
            paragraphs.insert(id.clone(), name.clone());
            unnamed.insert(id, name);
        }
    }
    let dropped = marks.dropped.iter();
    let what = package::Comments {
        new: &marks.comments,
        dropped: dropped.map(|&at| doc.comments[at].id.clone()).collect(),
        done: marks
            .done
            .iter()
            .map(|&(at, done)| (doc.comments[at].id.clone(), done))
            .collect(),
        unnamed,
        paragraphs,
        bare,
    };
    package::comments(package, main, &what)
}

/// 自检。返回写出来的每条批注按导入读出来的摘要。
fn verify(
    bytes: &[u8],
    book: &Book<'_>,
    marks: &Marks<'_>,
    original: &Stream,
) -> Result<HashMap<String, Vec<u8>>, Failed> {
    let written =
        import::open("导出.docx", bytes).map_err(|_| Failed::broken("写出来的文件读不回来"))?;
    let document = written.document();
    let mut package = Package::open(bytes)?;
    let main = main_part(&mut package)?;
    let rels = package.rels(&main)?;
    let texts = Texts::read(&mut package, &main, &rels)?;
    let options = book.request.options;
    // 不带修订的净稿：原有的和编辑的修订都不该在；只去掉原有的那种情况另有建议。
    let revisions = options.show_edits || options.suggestions;
    let comments = options.comments || options.notes;
    for part in texts.parts.iter().flatten() {
        check::traces(&part.root, revisions, comments)?;
    }
    for rel in rels.iter().filter(|one| !one.external) {
        if matches!(rel.kind.as_str(), "header" | "footer")
            && let Some(bytes) = package.read(&rel.target)?
        {
            check::traces(&xml::Part::parse(bytes)?.root, revisions, comments)?;
        }
    }
    let located = texts.located(document)?;
    let elements: Vec<_> = located.iter().map(|one| (one.element, one.outer)).collect();
    check::check(book, marks, original, document, &elements)?;
    Ok(document
        .comments
        .iter()
        .map(|one| (one.id.clone(), super::comment_digest(&one.text)))
        .collect())
}
