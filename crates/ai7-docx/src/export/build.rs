//! 从头到尾做一次导出：重读原件、排记号、改写部件、装包、自检。

use std::collections::{BTreeSet, HashMap, HashSet};

use super::{
    Built, ExportFailed, Failed, Lost, Request,
    check::{self, Join, Origins, Stream, Taken},
    circle,
    claim::claim,
    compose::{Book, Original, Place, Region, Renewed},
    copies::Copies,
    dress,
    flatten::{self, How},
    leaves::{Kind, Leaves, is_deletion, is_insertion},
    marks::{Marks, Pointed, unit_with},
    package::{self, Package, Rel},
    plan::{Ed, Item, What},
    said::{self, Remarks},
    seen::Seen,
    write::{Ids, Source, Writer},
    xml::{self, El, Patches},
};
use crate::{
    import::{self, Preview},
    model::{Document, PARSER, Part, RevisionKind, View},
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
    build_with(request, cancelled, |bytes| bytes)
}

/// `after`：文件装好以后、自检以前。测试在这里把它改坏，看自检拦不拦得住。
fn build_with(
    request: &Request<'_>,
    cancelled: &dyn Fn() -> bool,
    after: impl FnOnce(Vec<u8>) -> Vec<u8>,
) -> Result<Built, Failed> {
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
    let styles = texts.styles(&mut package, &rels)?;
    let seen = texts.seen(styles.as_ref());
    let read = |view: View, breaks: &dyn Fn(usize) -> bool, by_import: bool| {
        Stream::read(doc, &elements, view, breaks, (&seen, by_import))
    };
    let mut before = read(View::Original, &|_| false, true)?;
    go_on(cancelled)?;

    // 对起来，排好先后。
    let deleted: Vec<bool> = before.all.iter().map(|one| one.1).collect();
    let shapes = std::mem::take(&mut before.shapes);
    let looks = std::mem::take(&mut before.looks);
    let (boxed, torn) = before.odd(doc);
    let original = Original {
        doc,
        base: &base,
        said: preview.sight().said(),
        elements: &elements,
        deleted: &deleted,
        shapes: &shapes,
        looks: &looks,
        boxed: &boxed,
        torn: &torn,
        adjacent: &|one, two| adjacent(&located[one], &located[two]),
    };
    let mut book = Book::new(request, original)?;
    // 不带作者的修订：他新敲的回车，稿件里断开了的就是断开的。
    let before = match book.marked && book.strip.is_some() {
        true => read(View::Original, &|at| book.breaks(at), true)?,
        false => before,
    };
    // 作者的修订整个收拾掉的，写出去就没有他删掉的、新敲的段落标记和移走的字了。转成标记收的，移动的两头写出去是
    // 一删一插，各是各的。
    let marks = doc.paragraphs.iter().map(|one| one.mark);
    let mut torn = marks.map(|one| one.deleted.or(one.inserted));
    let mut moves = doc.revisions.iter().map(|one| one.kind);
    let moves = !book.marked && moves.any(|one| one == RevisionKind::Move);
    let torn = book.strip.is_none() && (moves || torn.any(|one| one.is_some()));
    let accepted = match torn || !book.marked {
        true => Some(read(View::Clean, &|_| false, false)?),
        false => None,
    };
    let loose = accepted.as_ref().filter(|_| torn);
    let loose = loose.map(|one| Loose::find(&book, one));
    let (mut settled, mut sent) = (HashSet::new(), BTreeSet::new());
    let (mut marks, mut leaves, mut regions) = arrange(&book, original, &settled)?;
    // 要写文件的，顺手把那几处补上；原样照抄的一个字节也不改，另外说一声。
    let untouched = regions.is_empty() && !marks.aside(&book);
    if let Some(loose) = loose.as_ref().filter(|_| !untouched) {
        (settled, sent) = loose.units(&book, &regions);
        if !settled.is_empty() {
            (marks, leaves, regions) = arrange(&book, original, &settled)?;
        }
    }
    let edits = match book.track {
        true => count_edits(&regions, &leaves),
        false => 0,
    };
    // 注号写了两遍的注另写一条，注文跟着要重排。编辑动的只是那一段，处数照前面数的。
    let renewed = renewed(&book, &regions, &leaves, &texts);
    if !renewed.is_empty() {
        book.renew(renewed);
        (marks, leaves, regions) = arrange(&book, original, &settled)?;
    }
    loop {
        if marks.strayed() {
            claimed(&book, &leaves, &marks, &mut regions);
            marks.trace(&book, &leaves, &regions);
            // 建议换上的字也来认以后，认准了的不改；那时才认出来的，说不上是搬来的。
            for item in regions.iter_mut().flat_map(|region| &mut region.items) {
                if matches!(item.what, What::New(_)) && (item.chance || item.from.is_none()) {
                    (item.from, item.look, item.chance) = (None, None, true);
                }
            }
        }
        if marks.ringed() {
            let mut all = regions.clone();
            claimed(&book, &leaves, &marks, &mut all);
            let known = |one: &Item| match one.chance && one.from.is_some() {
                true => Err(()),
                false => Ok(one.from),
            };
            let all = all.iter().map(|one| one.items.iter().map(known).collect());
            marks.claims = all.collect();
        }
        marks.write(&book, &leaves, &mut regions)?;
        // 跨着几段的一条批注要另圈，那几段都得重写；旁边又可能有要补上的。
        let count = settled.len();
        settled.extend(std::mem::take(&mut marks.wants));
        if settled.len() == count {
            break;
        }
        (marks, leaves, regions) = arrange(&book, original, &settled)?;
        if let Some(loose) = &loose {
            let (more, all) = loose.units(&book, &regions);
            sent = all;
            if !more.is_empty() {
                settled.extend(more);
                (marks, leaves, regions) = arrange(&book, original, &settled)?;
            }
        }
    }
    claimed(&book, &leaves, &marks, &mut regions);
    // 退回作者新敲的回车会露的：我们重写的几段都补上了；照抄的几段原件自己就这样，另外说一声。
    let mut touched: HashSet<usize> = HashSet::new();
    touched.extend(regions.iter().flat_map(|one| one.units.clone()));
    let joins = accepted.iter().filter(|_| torn).flat_map(|one| &one.joins);
    let joins = joins.filter(|one| !touched.contains(&unit_with(&book, one.paragraph)));
    let joins: Vec<&Join> = joins.collect();
    let origins = accepted.as_ref().filter(|_| !book.marked);
    let origins = origins_of(&book, origins.unwrap_or(&before), &regions, &leaves);
    go_on(cancelled)?;

    // 拼成段落。
    let away: HashSet<String> = marks
        .dropped
        .iter()
        .chain(&marks.moved_away)
        .map(|&at| doc.comments[at].id.clone())
        .collect();
    let id = |at: usize| doc.comments[at].id.clone();
    let replies = marks.replies.iter().map(|one| (*one.0 as usize, one.1));
    let replies: HashMap<String, Vec<u32>> = replies
        .filter(|one| boxed.contains(&one.0))
        .map(|(at, all)| (id(at), all.clone()))
        .collect();
    let how = How {
        revisions: book.strip,
        records: book.records,
        moves: !book.marked && book.track,
        deleted: None,
        dropped: &away,
        replies: &replies,
    };
    let sources: Vec<Option<Source<'_>>> = texts
        .parts
        .iter()
        .zip(&prefixes)
        .map(|(part, prefix)| part.as_ref().map(|part| Source { part, prefix }))
        .collect();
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
    let look = (&*elements, preview.sight());
    let ids = (Ids::after(texts.parts.iter().flatten()), copies);
    let mut writer = Writer::new(&book, &leaves, &marks, &sources, look, how, ids);
    writer.survey(&regions);
    writer.sent = sent;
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
    let doubts = std::mem::take(&mut writer.doubts).into_iter();
    let doubts: Vec<Lost> = doubts.map(|one| doubtful(&book, one)).collect();
    drop(leaves);
    keep_containers(&located, &sources, &mut rewritten);
    let mut owned: [HashSet<usize>; 3] = Default::default();
    for (at, xml) in rewritten {
        let place = &located[at];
        owned[place.part].insert(place.element.start);
        patches[place.part].push((place.element.range(), xml));
    }

    let options = request.options;
    // 没重写的地方：整行、节和表的记录、段落的格式记录、页眉页脚。
    let mut pointed = Pointed::default();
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
            if options.comments && !doc.comments.is_empty() {
                let part = xml::Part::parse(written.clone().into_bytes())?;
                pointed.learn(&part.root);
            }
            package.write(name, written)?;
        } else {
            pointed.learn(&part.root);
        }
    }
    if options.comments {
        let orphans = marks.orphaned(&book, &pointed);
        // 引用没了、起止还在别处的，剩下的也拿掉。
        if !orphans.is_disjoint(&pointed.any) {
            let rest = How {
                revisions: None,
                records: true,
                moves: true,
                deleted: None,
                dropped: &orphans,
                replies: &HashMap::new(),
            };
            for name in texts.names.iter().flatten() {
                clean(&mut package, name, rest)?;
            }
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
            clean(&mut package, &rel.target, aside)?;
        }
    }
    go_on(cancelled)?;

    // 什么也不带的净稿，不留批注的部件，也不写导出号。
    let bare = !options.show_edits && !options.suggestions && !options.comments && !options.notes;
    let shown = dress::shown(preview.sight());
    comments(&mut package, &main, doc, &marks, (shown, bare))?;
    package.number((!bare).then_some(&*marks.number))?;
    // 正文、脚注、尾注一个字节也没有动：只改了批注说的话的也是。
    let mut copied = true;
    for (source, name) in sources.iter().zip(&texts.names) {
        if let (Some(source), Some(name)) = (source, name) {
            let now = package.read(name)?;
            copied &= now.as_deref() == Some(source.part.source.as_bytes());
        }
    }
    let bytes = after(package.finish()?);
    go_on(cancelled)?;

    // 原件自己就写错了层的，照抄过去不算我们的。
    let nested = nested(&texts);
    let mut told = None;
    marks.lost.extend(doubts);
    if let Some(loose) = loose.filter(|_| untouched) {
        marks.lost.extend(loose.lost);
        told = accepted.as_ref();
    }
    let taken = accepted.as_ref().map(|one| taken(&book, one, &joins));
    marks.lost.extend(taken.into_iter().flatten());
    let (digests, faded) = verify(
        &bytes,
        &book,
        &marks,
        (&before, &origins),
        (nested, (told, &joins)),
    )?;
    // 照抄的一份，原件自己是什么样就是什么样。
    marks
        .lost
        .extend(fading(faded).filter(|_| !untouched && !copied));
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
    marks.lost.extend(book.lost_notes());
    let count = |count: usize| u32::try_from(count).unwrap_or(u32::MAX);
    Ok(Built {
        bytes,
        number: marks.number,
        suggestions: count(marks.suggested.len()),
        comments: count(marks.comments.len()),
        edits,
        unsaid: said::unsaid(&book, &marks.left_out),
        left_out: marks.left_out,
        lost: marks.lost,
        ledger,
    })
}

/// 对好的稿件排成要重写的各处。`settled` 是另外也要重写的单元。
fn arrange<'a, 'x>(
    book: &Book<'a>,
    original: Original<'x>,
    settled: &HashSet<usize>,
) -> Result<(Marks<'a>, Leaves<'x>, Vec<Region>), Failed> {
    let mut marks = Marks::new(book, original.elements);
    marks.touched.extend(settled);
    let mut leaves = Leaves::default();
    let regions = book.regions(
        original,
        &marks.needs,
        &marks.touched,
        &mut leaves,
        &marks.live,
    )?;
    Ok((marks, leaves, regions))
}

/// 新写的字是从哪里搬来的，认出来记上。
fn claimed(book: &Book<'_>, leaves: &Leaves<'_>, marks: &Marks<'_>, regions: &mut [Region]) {
    let live = |paragraph: usize, revision: usize| {
        let unit = unit_with(book, paragraph);
        marks.live.contains_key(&(unit, revision))
    };
    claim(book, leaves, &live, regions);
}

/// 现稿的每个字是原件的哪一个。`stream` 是原件照稿件的那种读法。
fn origins_of<'s>(
    book: &Book<'_>,
    stream: &'s Stream,
    regions: &[Region],
    leaves: &Leaves<'_>,
) -> Origins<'s> {
    let mut nth = vec![0; leaves.toks.len()];
    for (&paragraph, toks) in &leaves.paragraphs {
        let mut at = stream.begins[paragraph];
        for tok in toks.clone() {
            nth[tok as usize] = at;
            at += usize::from(matches!(leaves.toks[tok as usize].kind, Kind::Char(_)));
        }
    }
    let mut written = vec![false; book.units.len()];
    for region in regions {
        written[region.units.clone()].fill(true);
    }
    let paragraphs = book.request.paragraphs.iter().zip(&book.places);
    let mut origins = Origins {
        stream,
        letters: Vec::new(),
        stays: Vec::new(),
        chance: Vec::new(),
        typed: Vec::new(),
        added: HashMap::new(),
    };
    for (one, laid) in paragraphs {
        let count = one.text.chars().count();
        // 一个字没动的单元，照先后一个对一个。
        let laid = laid.filter(|&laid| !written[book.unit_of[laid]]);
        let from = laid.map(|laid| origins.home(book, laid));
        let letters = (0..count).map(|at| from.map(|from| from + at)).collect();
        origins.letters.push(letters);
        origins.stays.push(vec![laid.is_some(); count]);
        origins.chance.push(vec![false; count]);
        origins.typed.push(vec![false; count]);
    }
    for item in regions.iter().flat_map(|region| &region.items) {
        // 认出了是从哪里搬来的新字也算。
        let tok = match item.what {
            What::Orig(tok) | What::Copy(tok) => Some(tok),
            What::New(_) => item.from,
            _ => None,
        };
        if let (Some(tok), Some((current, at))) = (tok, item.at)
            && matches!(leaves.toks[tok as usize].kind, Kind::Char(_))
        {
            // 切成两段的中间那个软回车不在哪一段里。
            if let Some(one) = origins.letters[current].get_mut(at) {
                *one = Some(nth[tok as usize]);
                origins.chance[current][at] = item.chance;
                origins.typed[current][at] = matches!(item.what, What::New(_));
                origins.stays[current][at] =
                    matches!(item.what, What::Orig(_)) && item.ed == Ed::Kept && item.sg.is_none();
            }
        }
    }
    // 建议换上的字，照先后。
    for item in regions.iter().flat_map(|region| &region.items) {
        if let (What::New(_), Some(sg)) = (&item.what, item.sg.filter(|sg| sg.add)) {
            let from = item.from.map(|tok| nth[tok as usize]);
            let known = from.map(|from| (from, item.chance));
            origins.added.entry(sg.mark).or_default().push(known);
        }
    }
    origins
}

/// 原件的哪一段。脚注、尾注里的段落另外数，不说清楚会当成正文的。
pub(super) fn numbered(book: &Book<'_>, paragraph: usize) -> String {
    let one = &book.doc.paragraphs[paragraph];
    let part = match one.part {
        Part::Body => "",
        Part::Footnote => "脚注里",
        Part::Endnote => "尾注里",
    };
    format!("原件{part}第 {} 段", one.number + 1)
}

/// 在算不准的表格里动过、写成了藏着的字，说给编辑听。不摘那几个字。
fn doubtful(book: &Book<'_>, (paragraph, count): (usize, usize)) -> Lost {
    Lost {
        author: String::new(),
        body: format!(
            "{}在表格里，表格的样式只让其中几行、几列的字藏着：这里动过的 {count} 个字原来藏不藏\
             说不准，已经都写成藏着。交出去以前请对着原件看一眼。",
            numbered(book, paragraph)
        ),
    }
}

/// 作者自己删了段落标记、前后两段样式又不同：接受以后并到后面去，有的字就变了样子。他新敲的回车，退回以后也是。
struct Loose {
    /// 在原件的哪几段。
    paragraphs: Vec<usize>,
    /// 一处一处怎么说。不摘那几个字。
    lost: Vec<Lost>,
    /// 退回移动会露的字在原件的哪几段；藏着的字从哪一段移到哪一段，见 [`Stream::sent`]。
    back: HashSet<usize>,
    sent: Vec<(usize, usize)>,
    /// 段落标记也许会没有、又有藏着的字的几段。
    held: BTreeSet<usize>,
    /// 退回移动、再退回新敲的回车才露的字，两头各在哪一段：有一头重写了，另一头也要写明白。
    ties: BTreeSet<(usize, usize)>,
}

/// 几个藏着的字会露出来，几个说不定会。
fn shows(count: &[usize; 2]) -> String {
    let all = count.iter().zip(["就会露出来", "说不定会露出来"]);
    let all = all.filter(|one| *one.0 > 0);
    let all = all.map(|(count, how)| format!("原来藏着的 {count} 个字{how}"));
    all.collect::<Vec<_>>().join("，")
}

/// 说一处段落标记在哪里。`after` 是它后面看得见的头几个字。
fn place(book: &Book<'_>, paragraph: usize, after: &str) -> String {
    match after.is_empty() {
        true => format!("{}末尾", numbered(book, paragraph)),
        false => format!("“{after}”前面"),
    }
}

/// 退回新敲的回车以后，本来看得见的几个字会看不见：一处一处怎么说。段落写出去以后可能多了、少了，不说第几段。
fn fading(all: Vec<Taken>) -> impl Iterator<Item = Lost> {
    all.into_iter().map(|one| {
        let how = [
            "退回这个回车（全部拒绝也一样）以后",
            "连着前后别的段落标记一起处置（全部拒绝也一样）以后",
            "先退回前面另外删掉的字，再退回这个回车以后",
            "先退回前面移走的字，再退回这个回车以后",
        ];
        let said = how.iter().zip(&one.counts).filter(|one| one.1[0] > 0);
        let said = said.map(|(how, count)| {
            format!(
                "{how}，原来看得见的 {} 个字会和底色一样或者藏起来，看不见。",
                count[0]
            )
        });
        let said: String = said.collect();
        let place = match (&*one.after, &*one.before) {
            ("", "") => "没有字的一段末尾".to_string(),
            ("", before) => format!("“{before}”后面"),
            (after, _) => format!("“{after}”前面"),
        };
        Lost {
            author: String::new(),
            body: format!("{place}有一处记着修订的回车：{said}交出去以前请在 Word 里核对。"),
        }
    })
}

/// 作者新敲的回车退回以后会露的，一处一处怎么说。`joins` 是照抄的那几段里的。
fn taken(book: &Book<'_>, accepted: &Stream, joins: &[&Join]) -> Vec<Lost> {
    let all = accepted.taken(joins.iter().copied()).into_iter();
    let all = all.map(|one| {
        let how = [
            "退回这个回车以后，",
            "连着前后别的段落标记一起处置以后，",
            "前面还有另外删掉的字：先退回那处删除，再退回这个回车以后，",
            "前面还有移走的字：退回那处移动，再退回这个回车以后，",
        ];
        let said = how.iter().zip(&one.counts).map(|(how, count)| (how, shows(count)));
        let said = said.filter(|one| !one.1.is_empty());
        let said: String = said.map(|(how, count)| format!("{how}{count}。")).collect();
        let place = place(book, one.paragraph, &one.after);
        Lost {
            author: String::new(),
            body: format!(
                "{place}有一处作者新敲的回车：{said}这一处照原件没有改，交出去以前请在 Word 里核对。"
            ),
        }
    });
    all.collect()
}

impl Loose {
    /// `accepted`：原件全部接受以后。
    fn find(book: &Book<'_>, accepted: &Stream) -> Self {
        let turns = accepted.turns();
        let paragraphs = turns.iter().map(|one| one.paragraph).collect();
        let rest = "这一份照原件没有改，交出去以前请看一眼。";
        let lost = turns.into_iter().flat_map(|one| {
            let number = numbered(book, one.paragraph);
            // 不管段落标记，退回移动就露的。
            let back = shows(&one.back);
            let back = (!back.is_empty())
                .then(|| format!("{number}有一处移走的字：退回这处移动以后，{back}。{rest}"));
            let how = [
                ("原来藏着的", "会露出来"),
                ("原来看得见的", "会看不见"),
                ("原来藏着的", "会换一种样子藏着"),
                ("", "的粗体、斜体会变"),
                ("原来藏着的", "可能会露出来"),
            ];
            let turns = one.counts.iter().zip(how).filter(|one| *one.0 > 0);
            let turns: Vec<String> = turns
                .map(|(count, (which, how))| format!("{which} {count} 个字{how}"))
                .map(|one| one.trim_start().to_string())
                .collect();
            let place = place(book, one.paragraph, &one.after);
            let mut said = String::new();
            if !turns.is_empty() {
                said = format!("接受这处修订以后，{}。", turns.join("，"));
            }
            let loose = shows(&one.loose);
            if !loose.is_empty() {
                said +=
                    &format!("前面还有另外删掉的字：先退回那处删除，再接受这处修订以后，{loose}。");
            }
            let shift = shows(&one.shift);
            if !shift.is_empty() {
                said += &format!("前面还有移走的字：先退回那处移动，再接受这处修订以后，{shift}。");
            }
            let mark = (!said.is_empty())
                .then(|| format!("{place}有一处作者删掉的段落标记：{said}{rest}"));
            mark.into_iter().chain(back)
        });
        let lost = lost.map(|body| Lost {
            author: String::new(),
            body,
        });
        Self {
            paragraphs,
            lost: lost.collect(),
            back: accepted.shifts.iter().map(|one| one.paragraph).collect(),
            held: accepted.held.clone(),
            ties: accepted.ties.clone(),
            sent: match book.marked {
                true => Vec::new(),
                false => accepted.sent.iter().copied().collect(),
            },
        }
    }

    /// 另外要重写的单元：会变样子的那几段；和段落标记作者删掉了、要并过去的那一段又改过的，那一段换了
    /// 层级，前面的字并过去也会变样子。移走的字，原处会露的、原处要重写的，移到的那一段也要重写，把藏着的
    /// 写明白：退回来放的是那一份。后面给的是移到了哪几段。
    fn units(&self, book: &Book<'_>, regions: &[Region]) -> (HashSet<usize>, BTreeSet<usize>) {
        let all = self.paragraphs.iter();
        let mut out: HashSet<usize> = all.map(|&at| unit_with(book, at)).collect();
        let mut touched = vec![false; book.units.len()];
        for region in regions {
            touched[region.units.clone()].fill(true);
        }
        let paragraphs = &book.doc.paragraphs;
        for (at, unit) in book.units.iter().enumerate().rev().skip(1) {
            let last = &paragraphs[unit.paragraphs.end - 1];
            let next = &paragraphs[unit.paragraphs.end];
            let same = (last.part, &last.note, last.cell) == (next.part, &next.note, next.cell);
            if same && last.mark.deleted.is_some() && touched[at + 1] && !touched[at] {
                touched[at] = true;
                out.extend((!unit.laids.is_empty()).then_some(at));
            }
        }
        // 后面改过的那一段也许换了层级，也许中间多了一段：前面靠段落样式藏着的字，段落标记没了并过去就露。那几段
        // 也重写。
        let fresh = regions.iter().filter_map(|one| match one.place {
            Place::Before { paragraph, .. } => paragraph.checked_sub(1),
            Place::After { paragraph, .. } => Some(paragraph),
            _ => None,
        });
        let fresh: HashSet<usize> = fresh.collect();
        // 转成标记收的，写文件时移动整个写成一删一插，没有不动的那一头。
        let ties = self.ties.iter().filter(|_| book.marked);
        out.extend(
            ties.flat_map(|one| [one.0, one.1])
                .map(|at| unit_with(book, at)),
        );
        // 上面定了要补写的几段，写出去和原件不一样了，挨着它们的也照改过的算。
        out.iter().for_each(|&at| touched[at] = true);
        let mut near = vec![false; paragraphs.len() + 1];
        for (at, one) in paragraphs.iter().enumerate().rev() {
            let next = paragraphs.get(at + 1).filter(|next| {
                (one.part, &one.note, one.cell) == (next.part, &next.note, next.cell)
            });
            let changed = next.is_some() && (near[at + 1] || touched[unit_with(book, at + 1)]);
            let open = one.mark.deleted.is_some() || one.mark.inserted.is_some();
            near[at] = open && (changed || fresh.contains(&at));
        }
        // 中间几段也重写，新加的几段才和它们排在一处，看得见后面都是什么样子。
        let mut joins = false;
        for (at, near) in near.into_iter().enumerate() {
            joins = near && (joins || self.held.contains(&at));
            out.extend(joins.then(|| unit_with(book, at)));
        }
        out.iter().for_each(|&at| touched[at] = true);
        let mut sent = BTreeSet::new();
        // 移到的那一段也重写了，从那一段又移走的字跟着要看。
        loop {
            let count = (sent.len(), out.len());
            // 退回移动、再退回新敲的回车才露的，动了一头就两头都写明白。
            for &(from, to) in &self.ties {
                let both = [from, to].map(|one| unit_with(book, one));
                if both.iter().any(|&at| touched[at]) {
                    both.iter().for_each(|&at| touched[at] = true);
                    out.extend(both);
                }
            }
            for &(from, to) in &self.sent {
                let to_unit = unit_with(book, to);
                let mut rewritten = [unit_with(book, from), to_unit].into_iter();
                if self.back.contains(&from) || rewritten.any(|at| touched[at]) {
                    touched[to_unit] = true;
                    out.insert(to_unit);
                    sent.insert(to);
                }
            }
            if (sent.len(), out.len()) == count {
                return (out, sent);
            }
        }
    }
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

    /// 样式表。没有的没有。
    fn styles(&self, package: &mut Package<'_>, rels: &[Rel]) -> Result<Option<xml::Part>, Failed> {
        let found = rels
            .iter()
            .find(|one| one.kind == "styles" && !one.external);
        let Some(found) = found else {
            return Ok(None);
        };
        let bytes = package.read(&found.target)?;
        bytes.map(xml::Part::parse).transpose()
    }

    /// 自检的那一份算法。
    fn seen<'a>(&'a self, styles: Option<&'a xml::Part>) -> Seen<'a> {
        let parts = self.parts.iter().flatten().map(|part| &part.root);
        Seen::new(styles.map(|part| &part.root), parts)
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

/// 一个部件从头到尾收拾一遍。没有要改的不动。
fn clean(package: &mut Package<'_>, name: &str, how: How<'_>) -> Result<(), Failed> {
    let Some(bytes) = package.read(name)? else {
        return Ok(());
    };
    let part = xml::Part::parse(bytes)?;
    let mut patches = Patches::default();
    let none = HashSet::new();
    let removed = &mut Vec::new();
    flatten::flatten(&part, &part.root, how, &none, &mut patches, removed);
    if !patches.is_empty() {
        let written = patches.apply(&part.source, 0..part.source.len())?;
        package.write(name, written)?;
    }
    Ok(())
}

/// 批注部件：原有的删改、新的写进去。
fn comments(
    package: &mut Package<'_>,
    main: &str,
    doc: &Document,
    marks: &Marks<'_>,
    (shown, bare): (String, bool),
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
        shown,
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

const NESTED: &str = "写出来的 run 里又套着 run";

fn nested(texts: &Texts) -> bool {
    let mut parts = texts.parts.iter().flatten();
    parts.any(|part| check::nested(&part.root, false))
}

/// 批注部件，和它照着的样式表。
fn remarks(bytes: &[u8]) -> Result<Remarks, Failed> {
    let mut package = Package::open(bytes)?;
    let main = main_part(&mut package)?;
    let rels = package.rels(&main)?;
    let mut part = |kind: &str| {
        let found = rels.iter().find(|one| one.kind == kind && !one.external);
        let bytes = found.map(|one| package.read(&one.target)).transpose()?;
        bytes.flatten().map(xml::Part::parse).transpose()
    };
    Ok(Remarks {
        comments: part("comments")?,
        styles: part("styles")?,
    })
}

/// 每条批注的摘要，按它的号。
type Digests = HashMap<String, Vec<u8>>;

/// 自检。返回写出来的每条批注按导入读出来的摘要，和退回哪几个回车会有字看不见。
fn verify(
    bytes: &[u8],
    book: &Book<'_>,
    marks: &Marks<'_>,
    original: (&Stream, &Origins<'_>),
    (was_nested, told): (bool, (Option<&Stream>, &[&Join])),
) -> Result<(Digests, Vec<Taken>), Failed> {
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
    if !was_nested && nested(&texts) {
        return Err(Failed::broken(NESTED));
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
    let styles = texts.styles(&mut package, &rels)?;
    let seen = texts.seen(styles.as_ref());
    let faded = check::check(book, marks, original, (document, &seen), &elements, told)?;
    circle::check(book, (&marks.lost, &marks.ledger), original.0, document)?;
    // 批注里藏着的字，写出去、引出来都不能露；留着的一条不少，一个字不差。
    let (old, new) = (remarks(book.request.original)?, remarks(bytes)?);
    if old.comments.is_some() || new.comments.is_some() || !marks.comments.is_empty() {
        said::sound(marks, book, &old, &new)?;
    }
    let digests = document
        .comments
        .iter()
        .map(|one| (one.id.clone(), super::comment_digest(&one.text)));
    Ok((digests.collect(), faded))
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Read as _, Write as _};

    use ai7_protocol::{
        ids::{MarkId, ParagraphId, ReplyId, SourceId},
        ops::{
            import::RevisionChoice::{self, AsMarks, IntoText},
            marks::{MarkKind, MarkSource, MarkState},
        },
    };

    use super::{
        super::{
            Blocked, BlockedWhy, ExportOptions, Imported, Mark, Origin, Paragraph, Reply, Which,
        },
        *,
    };

    const W: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"";
    const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const PLAIN: ExportOptions = ExportOptions {
        show_edits: false,
        ..SHOWN
    };
    const SHOWN: ExportOptions = ExportOptions {
        suggestions: true,
        comments: true,
        notes: false,
        show_edits: true,
    };

    fn pack(files: &[(&str, String)]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn body_of(bytes: &[u8]) -> String {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut body = String::new();
        let mut file = zip.by_name("word/document.xml").unwrap();
        file.read_to_string(&mut body).unwrap();
        body
    }

    /// 正文里的一处换成别的，别的部件不动。
    fn tampered(bytes: &[u8], old: &str, new: &str) -> Vec<u8> {
        tampered_in(bytes, "word/document.xml", old, new)
    }

    fn tampered_in(bytes: &[u8], part: &str, old: &str, new: &str) -> Vec<u8> {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut files = Vec::new();
        for at in 0..zip.len() {
            let mut file = zip.by_index(at).unwrap();
            let name = file.name().unwrap().into_owned();
            let mut content = String::new();
            file.read_to_string(&mut content).unwrap();
            if name == part {
                assert_eq!(content.matches(old).count(), 1, "{old}：{content}");
                content = content.replace(old, new);
            }
            files.push((name, content));
        }
        let files: Vec<_> = files.iter().map(|one| (&*one.0, one.1.clone())).collect();
        pack(&files)
    }

    /// 三段：头一段圈着批注 0，第二段有个文本框、框里圈着批注 1，末段什么也没有。
    fn original() -> Vec<u8> {
        let run = |text: &str| format!("<w:r><w:t>{text}</w:t></w:r>");
        let noted = |id: u32, text: &str| {
            format!(
                "<w:commentRangeStart w:id=\"{id}\"/>{}<w:commentRangeEnd w:id=\"{id}\"/>\
                 <w:r><w:commentReference w:id=\"{id}\"/></w:r>",
                run(text)
            )
        };
        let framed = format!(
            "<w:r><w:pict><w:txbxContent><w:p>{}</w:p></w:txbxContent></w:pict></w:r>",
            noted(1, "框里")
        );
        let body = format!(
            "<w:p>{}{}</w:p><w:p>{}{framed}{}</w:p><w:p>{}</w:p>",
            noted(0, "潮水"),
            run("记得每一条船。"),
            run("灯塔"),
            run("建于光绪年间。"),
            run("雾散得很慢。")
        );
        let comment = |id: u32| {
            let text = run(&format!("第{id}条"));
            format!("<w:comment w:id=\"{id}\" w:author=\"甲\"><w:p>{text}</w:p></w:comment>")
        };
        let rels = |id: &str, kind: &str, to: &str| {
            format!(
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
                 <Relationship Id=\"{id}\" Type=\"{OFFICE}/{kind}\" Target=\"{to}\"/></Relationships>"
            )
        };
        let types =
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"/>";
        pack(&[
            ("[Content_Types].xml", types.to_string()),
            (
                "_rels/.rels",
                rels("r1", "officeDocument", "word/document.xml"),
            ),
            (
                "word/_rels/document.xml.rels",
                rels("r2", "comments", "comments.xml"),
            ),
            (
                "word/document.xml",
                format!("<w:document {W}><w:body>{body}</w:body></w:document>"),
            ),
            (
                "word/comments.xml",
                format!("<w:comments {W}>{}{}</w:comments>", comment(0), comment(1)),
            ),
        ])
    }

    struct Book {
        original: Vec<u8>,
        choice: RevisionChoice,
        paragraphs: Vec<Paragraph>,
        origins: Vec<Origin>,
        marks: Vec<Mark>,
    }

    fn open(choice: RevisionChoice) -> Book {
        open_with(original(), choice)
    }

    fn open_with(original: Vec<u8>, choice: RevisionChoice) -> Book {
        let preview = import::open("稿.docx", &original).unwrap();
        let manuscript = preview.manuscript(choice);
        let mut book = Book {
            original: original.clone(),
            choice,
            paragraphs: Vec::new(),
            origins: Vec::new(),
            marks: Vec::new(),
        };
        for one in &manuscript.paragraphs {
            let id = ParagraphId::random();
            let anchors = one.anchors.iter().filter_map(|(at, anchor)| match anchor {
                crate::model::Anchor::Other { source } => {
                    let what = ai7_protocol::ops::manuscript::Anchored::Other {
                        source: source.clone(),
                        nth: None,
                        original: None,
                    };
                    Some(ai7_protocol::ops::manuscript::Anchor { at: *at, what })
                }
                _ => None,
            });
            book.paragraphs.push(Paragraph {
                id,
                part: one.part,
                level: one.level,
                text: one.text.clone(),
                anchors: anchors.collect(),
                cell: one.cell,
            });
            book.origins.push(Origin {
                part: one.part,
                number: one.place.number,
                piece: one.place.piece,
                starts_at: one.place.starts_at,
                paragraph: id,
            });
        }
        for one in &manuscript.hidden {
            let (end, why) = (one.end, one.why);
            let what = ai7_protocol::ops::manuscript::Anchored::Hidden { end, why };
            let anchor = ai7_protocol::ops::manuscript::Anchor {
                at: one.start,
                what,
            };
            book.paragraphs[one.paragraph].anchors.push(anchor);
        }
        for (nth, one) in manuscript.comments.iter().enumerate() {
            let from = &book.origins[one.paragraph];
            let mut mark = comment(from.paragraph, one.start, one.end, &one.body);
            mark.source = MarkSource::Author {
                name: one.author.clone(),
            };
            mark.imported = Some(Imported::new(Which::Comment(nth as u32), &mark, from));
            book.marks.push(mark);
        }
        book
    }

    fn comment(paragraph: ParagraphId, start: u32, end: u32, body: &str) -> Mark {
        Mark {
            id: MarkId::random(),
            kind: MarkKind::Comment,
            state: MarkState::Open,
            paragraph,
            placed: true,
            start,
            end,
            replacement: None,
            body: Some(body.into()),
            source: MarkSource::Editor,
            imported: None,
            at: 1_798_156_800,
            group: None,
            replies: Vec::new(),
        }
    }

    impl Book {
        fn request(&self, options: ExportOptions) -> Request<'_> {
            Request {
                original: &self.original,
                source: SourceId::random(),
                parser: PARSER,
                choice: self.choice,
                paragraphs: &self.paragraphs,
                origins: &self.origins,
                marks: &self.marks,
                options,
                at: 1_798_156_800,
                offset: 28_800,
            }
        }

        /// 装好以后把正文改坏一处。
        fn broken(
            &self,
            options: ExportOptions,
            change: impl FnOnce(&Built) -> (String, String),
        ) -> Failed {
            let request = self.request(options);
            let built = build(&request, &|| false).unwrap();
            let (old, new) = change(&built);
            let result = build_with(&request, &|| false, |bytes| tampered(&bytes, &old, &new));
            result
                .map(|one| one.number)
                .expect_err("改坏了的文件交出去了")
        }
    }

    fn blocked(failed: Failed) -> Blocked {
        match failed {
            Failed::Blocked(one) => one,
            other => panic!("{other:?}"),
        }
    }

    /// 最后那道自检不能少：装好的文件里少一个字、多一处改动、批注挪了地方，都不交，说得出是哪一段。
    #[test]
    fn a_file_that_went_wrong_at_the_end_is_never_handed_over() {
        for choice in [AsMarks, IntoText] {
            let mut book = open(choice);
            let last = &mut book.paragraphs[2];
            (last.text, last.level) = ("雾散得很快。".into(), 0);
            let ids: Vec<ParagraphId> = book.paragraphs.iter().map(|one| one.id).collect();
            let change = |old: &str, new: &str| {
                let (old, new) = (old.to_string(), new.to_string());
                blocked(book.broken(SHOWN, |_| (old, new)))
            };
            let one = change("记得每一条船", "记得每条船");
            assert_eq!((one.why, one.paragraph), (BlockedWhy::Text, Some(ids[0])));
            // 接受以后是对的，拒绝以后回不到原稿。
            let one = change(">慢<", ">漫<");
            assert_eq!(
                (one.why, one.paragraph),
                (BlockedWhy::Original, Some(ids[2]))
            );
            // 文本框没有了。
            let one = change("<w:pict>", "<w:pict/><w:pict>");
            assert_eq!((one.why, one.paragraph), (BlockedWhy::Text, Some(ids[1])));
            // 净稿里冒出来的记号。
            let failed = book.broken(ExportOptions::CLEAN, |_| {
                let mark =
                    "<w:bookmarkStart w:id=\"9\" w:name=\"x\"/><w:commentRangeStart w:id=\"0\"/>";
                (
                    "<w:t>灯塔".into(),
                    format!("<w:t>灯塔</w:t></w:r>{mark}<w:r><w:t>"),
                )
            });
            assert_eq!(failed.why(), Some(ExportFailed::CheckFailed));
            // 字一个不错，run 里又套了 run：Word 不认。框里的段落本来就在 run 里，不算。
            for old in ["<w:t>灯塔</w:t>", "<w:t>框里</w:t>"] {
                let inner = format!("{old}<w:r><w:rPr/></w:r>");
                let failed = book.broken(SHOWN, |_| (old.into(), inner));
                assert!(
                    matches!(&failed, Failed::Refused { detail, .. } if detail == NESTED),
                    "{failed:?}"
                );
            }
        }
    }

    /// 藏着的字写成了看得见的、看得见的写成了藏着的、换了一种藏法，都不交。
    #[test]
    fn a_file_whose_hidden_words_show_is_never_handed_over() {
        const HIDE: &str = "<w:rPr><w:vanish/></w:rPr>";
        let run = |look: &str, text: &str| format!("<w:r>{look}<w:t>{text}</w:t></w:r>");
        let body = format!(
            "<w:p>{}{}</w:p><w:p>{}{}</w:p>",
            run(HIDE, "暗号"),
            run("", "明话。"),
            run("<w:rPr><w:b/><w:vanish/></w:rPr>", "底细"),
            run("", "末段。")
        );
        let types =
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"/>";
        let rels = format!(
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
             <Relationship Id=\"r1\" Type=\"{OFFICE}/officeDocument\" Target=\"word/document.xml\"/>\
             </Relationships>"
        );
        let original = pack(&[
            ("[Content_Types].xml", types.to_string()),
            ("_rels/.rels", rels),
            (
                "word/document.xml",
                format!("<w:document {W}><w:body>{body}</w:body></w:document>"),
            ),
        ]);
        let mut book = open_with(original, IntoText);
        // 第二段藏着的字删掉了：接受以后没有，拒绝以后还该藏着。
        let last = &mut book.paragraphs[1];
        (last.text, last.anchors) = ("末段。".into(), Vec::new());
        let ids: Vec<ParagraphId> = book.paragraphs.iter().map(|one| one.id).collect();
        let hidden = format!("<w:r>{HIDE}<w:t>暗号");
        let small = "<w:r><w:rPr><w:sz w:val=\"2\"/></w:rPr><w:t>暗号".to_string();
        let shown = |text: &str| format!("<w:r><w:t>{text}");
        let seen = shown("明话");
        let veiled = format!("<w:r>{HIDE}<w:t>明话");
        let all = [
            (hidden.clone(), shown("暗号")),
            (hidden, small),
            (seen, veiled),
        ];
        for (old, new) in all {
            for options in [ExportOptions::CLEAN, SHOWN] {
                let (old, new) = (old.clone(), new.clone());
                let one = blocked(book.broken(options, |_| (old, new)));
                assert_eq!((one.why, one.paragraph), (BlockedWhy::Text, Some(ids[0])));
            }
        }
        let old = "<w:b/><w:vanish/>";
        let one = blocked(book.broken(SHOWN, |_| (old.into(), "<w:b/>".into())));
        assert_eq!(
            (one.why, one.paragraph),
            (BlockedWhy::Original, Some(ids[1]))
        );
    }

    /// 只有正文和样式表的一份。
    fn styled(styles: &str, body: &str) -> Vec<u8> {
        let rel = |id: &str, kind: &str, to: &str| {
            format!(
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
                 <Relationship Id=\"{id}\" Type=\"{OFFICE}/{kind}\" Target=\"{to}\"/></Relationships>"
            )
        };
        let types =
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"/>";
        pack(&[
            ("[Content_Types].xml", types.to_string()),
            (
                "_rels/.rels",
                rel("r1", "officeDocument", "word/document.xml"),
            ),
            (
                "word/_rels/document.xml.rels",
                rel("r2", "styles", "styles.xml"),
            ),
            (
                "word/styles.xml",
                format!("<w:styles {W}>{styles}</w:styles>"),
            ),
            (
                "word/document.xml",
                format!("<w:document {W}><w:body>{body}</w:body></w:document>"),
            ),
        ])
    }

    /// 有一条七号批注的一份。
    fn remarked(body: &str) -> Vec<u8> {
        remarked_with(body, "", &word("", "对吗？"))
    }

    /// 带格式的一截字。
    fn word(look: &str, text: &str) -> String {
        format!("<w:r>{look}<w:t>{text}</w:t></w:r>")
    }

    fn remarked_with(body: &str, styles: &str, said: &str) -> Vec<u8> {
        let rels = |all: &[(&str, &str)]| {
            let all = all.iter().map(|(kind, to)| {
                format!("<Relationship Id=\"{kind}\" Type=\"{OFFICE}/{kind}\" Target=\"{to}\"/>")
            });
            format!(
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
                 {}</Relationships>",
                all.collect::<String>()
            )
        };
        let types =
            "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"/>";
        let said = format!("<w:comment w:id=\"7\" w:author=\"甲\"><w:p>{said}</w:p></w:comment>");
        pack(&[
            ("[Content_Types].xml", types.to_string()),
            (
                "_rels/.rels",
                rels(&[("officeDocument", "word/document.xml")]),
            ),
            (
                "word/_rels/document.xml.rels",
                rels(&[("comments", "comments.xml"), ("styles", "styles.xml")]),
            ),
            (
                "word/styles.xml",
                format!("<w:styles {W}>{styles}</w:styles>"),
            ),
            (
                "word/comments.xml",
                format!("<w:comments {W}>{said}</w:comments>"),
            ),
            (
                "word/document.xml",
                format!("<w:document {W}><w:body>{body}</w:body></w:document>"),
            ),
        ])
    }

    /// 一段：段落样式、段落标记上的修订、字的格式、字。
    fn line(id: &str, mark: &str, look: &str, text: &str) -> String {
        format!(
            "<w:p><w:pPr><w:pStyle w:val=\"{id}\"/>{mark}</w:pPr>\
             <w:r><w:rPr>{look}</w:rPr><w:t>{text}</w:t></w:r></w:p>"
        )
    }

    /// 原样照抄的一份，作者删掉的段落标记让几个字接受以后变了样：只放过那几个字，也只放过说过的那个样子。
    #[test]
    fn only_the_words_already_told_of_are_spared() {
        let style = |id: &str, look: &str| {
            format!(
                "<w:style w:type=\"paragraph\" w:styleId=\"{id}\"><w:rPr>{look}</w:rPr></w:style>"
            )
        };
        let gone = "<w:rPr><w:del w:id=\"1\" w:author=\"甲\"/></w:rPr>";
        let styles = [
            style("Dark", "<w:vanish/>"),
            style("Dim", "<w:vanish/>"),
            style("Tiny", "<w:sz w:val=\"2\"/>"),
        ]
        .concat();
        let told = [
            line("Dark", gone, "", "暗号"),
            line("Open", "", "", "明话。"),
            line("Dark", &gone.replace("\"1\"", "\"2\""), "", "底细"),
            line("Dim", "", "<w:vanish/>", "也藏着"),
        ];
        // 并过去还是看不见的，换成看得见的也不行。
        let tiny = [
            line("Dark", gone, "", "甲"),
            line("Tiny", "", "<w:sz w:val=\"21\"/>", "乙"),
        ];
        for (body, bad, at) in [(told.concat(), "Dim", 1), (tiny.concat(), "Tiny", 0)] {
            let book = open_with(styled(&styles, &body), IntoText);
            let one = blocked(book.broken(SHOWN, |built| {
                assert_eq!(built.lost.len(), 1);
                (format!("w:val=\"{bad}\""), "w:val=\"Open\"".into())
            }));
            assert_eq!(
                (one.why, one.paragraph),
                (BlockedWhy::Text, Some(book.paragraphs[at].id))
            );
        }
    }

    /// 字上带的粗体、斜体丢了、多了，都不交。
    #[test]
    fn a_file_whose_bold_went_wrong_is_never_handed_over() {
        let styles = "<w:style w:type=\"character\" w:styleId=\"Strong\"><w:rPr><w:b/></w:rPr></w:style>\
             <w:style w:type=\"paragraph\" w:styleId=\"Bold\"><w:rPr><w:b/></w:rPr></w:style>";
        let body = line("Open", "", "<w:rStyle w:val=\"Strong\"/>", "甲甲")
            + &line("Open", "", "<w:i/>", "乙乙")
            + &line("Bold", "", "<w:u w:val=\"single\"/>", "丙丙");
        let mut book = open_with(styled(styles, &body), IntoText);
        // 每一段都改过，都重写。
        for one in &mut book.paragraphs {
            one.text.push('添');
        }
        for (at, old, new) in [
            (
                0,
                "<w:rStyle w:val=\"Strong\"/></w:rPr><w:t>甲甲",
                "</w:rPr><w:t>甲甲",
            ),
            (1, "<w:i/></w:rPr><w:t>乙乙", "</w:rPr><w:t>乙乙"),
            (
                2,
                "<w:u w:val=\"single\"/></w:rPr><w:t>丙丙",
                "<w:b w:val=\"0\"/></w:rPr><w:t>丙丙",
            ),
        ] {
            for options in [ExportOptions::CLEAN, SHOWN] {
                let one = blocked(book.broken(options, |_| (old.into(), new.into())));
                assert_eq!(
                    (one.why, one.paragraph),
                    (BlockedWhy::Text, Some(book.paragraphs[at].id)),
                    "{old}"
                );
            }
        }
    }

    /// 剪了又贴、认得出是从哪里搬来的字，粗体丢了也不交：编辑贴的，和建议换上的。
    #[test]
    fn a_moved_word_that_lost_its_bold_is_never_handed_over() {
        let styles =
            "<w:style w:type=\"character\" w:styleId=\"Strong\"><w:rPr><w:b/></w:rPr></w:style>";
        let strong = "<w:rStyle w:val=\"Strong\"/>";
        let body = line("Open", "", strong, "潮水涨了") + &line("Open", "", "", "灯塔还亮着。");
        for suggested in [false, true] {
            let mut book = open_with(styled(styles, &body), IntoText);
            book.paragraphs[0].text = "船。".into();
            match suggested {
                false => book.paragraphs[1].text = "灯塔潮水涨了还亮着。".into(),
                true => {
                    let mut one = comment(book.paragraphs[1].id, 0, 2, "");
                    one.kind = MarkKind::Suggestion;
                    (one.body, one.replacement) = (None, Some("潮水涨了".into()));
                    book.marks.push(one);
                }
            }
            let one = blocked(book.broken(SHOWN, |built| {
                let body = body_of(&built.bytes);
                let at = body.rfind("潮水涨了").unwrap();
                let run = body[..at].rfind("<w:rPr>").unwrap();
                let old = body[run..at].to_string() + "潮水涨了";
                assert!(old.contains(strong), "{old}");
                (old.clone(), old.replace(strong, ""))
            }));
            assert_eq!(
                (one.why, one.paragraph),
                (BlockedWhy::Text, Some(book.paragraphs[1].id))
            );
        }
    }

    /// 作者的批注圈着几个字，只有一个的藏法变了（删掉又打了一个一样的）：别的几个还是原来的，照样得
    /// 圈着，也不许多圈。
    #[test]
    fn a_comment_still_holds_the_words_that_did_not_change() {
        let hide = "<w:rPr><w:vanish/></w:rPr>";
        let run = |look: &str, text: &str| format!("<w:r>{look}<w:t>{text}</w:t></w:r>");
        let (start, end) = (
            "<w:commentRangeStart w:id=\"7\"/>",
            "<w:commentRangeEnd w:id=\"7\"/>",
        );
        let reference = "<w:r><w:commentReference w:id=\"7\"/></w:r>";
        // 藏着的在后、在前、在中间；圈着的字。
        let all = [
            (run("", "甲") + &run(hide, "乙"), 1),
            (run(hide, "乙") + &run("", "甲"), 0),
            (run("", "甲") + &run(hide, "乙") + &run("", "丁"), 1),
        ];
        for (circled, veiled) in all {
            let body = format!(
                "<w:p>{}{start}{circled}{end}{reference}{}</w:p>",
                run("", "前面"),
                run("", "后面。")
            );
            let mut book = open_with(remarked(&body), IntoText);
            let one = &mut book.paragraphs[0];
            assert_eq!(one.anchors.len(), 1);
            assert_eq!(one.anchors[0].at, 2 + veiled);
            one.anchors.clear();
            let id = one.id;
            // 不动它的能交，圈着的还是那几个字。
            let request = book.request(SHOWN);
            let built = build(&request, &|| false).unwrap();
            let body = body_of(&built.bytes);
            let at = |tag: &str| body.find(tag).unwrap();
            let (from, to) = (at(start), at(end));
            let held = body[from + start.len()..to].to_string();
            assert!(held.contains("甲"), "{held}");
            // 起点挪到终点、终点挪到起点、起点往前多圈两个字、终点往后多圈三个字。
            let whole = body[from..to + end.len()].to_string();
            let (before, after) = (run("", "前面"), run("", "后面。"));
            let head = body[body.find(&before).unwrap()..from + start.len()].to_string();
            let tail = body[to..body.find(&after).unwrap() + after.len()].to_string();
            let moved = [
                (whole.clone(), format!("{held}{start}{end}")),
                (whole, format!("{start}{end}{held}")),
                (head.clone(), format!("{start}{}", head.replace(start, ""))),
                (tail.clone(), format!("{}{end}", tail.replace(end, ""))),
            ];
            for (nth, (old, new)) in moved.into_iter().enumerate() {
                let one = blocked(book.broken(SHOWN, |_| (old, new)));
                assert_eq!(
                    (one.why, one.paragraph),
                    (BlockedWhy::Comments, Some(id)),
                    "{veiled} {nth}"
                );
            }
        }
    }

    const START: &str = "<w:commentRangeStart w:id=\"7\"/>";
    const END: &str = "<w:commentRangeEnd w:id=\"7\"/>";
    const POINT: &str = "<w:r><w:commentReference w:id=\"7\"/></w:r>";

    /// 并入正文的稿子，原件里成套的批注，写出去的少了起点、少了终点、三样全没了，都不交；圈着的字换掉中间一个，
    /// 两头的还在，范围缩成一个点、少圈一头，也不交；没有圈着的字圈进来，也不交。
    #[test]
    fn an_old_comment_never_loses_its_marks() {
        let body = format!(
            "<w:p>{}{START}{}{END}{POINT}{}</w:p>",
            word("", "前面"),
            word("", "甲乙丙丁"),
            word("", "后面。")
        );
        let mut book = open_with(remarked(&body), IntoText);
        let id = book.paragraphs[0].id;
        for text in [
            "前面甲乙丙丁后面。",
            "前面甲新丙丁后面。",
            "新前面甲丁后面。",
        ] {
            book.paragraphs[0].text = text.into();
            let built = build(&book.request(SHOWN), &|| false).unwrap();
            let body = body_of(&built.bytes);
            let at = |tag: &str| body.find(tag).unwrap();
            let (from, to) = (at(START), at(END));
            let whole = &body[from..to + END.len() + POINT.len()];
            let held = &body[from + START.len()..to];
            let edited = held.matches("<w:ins ").count() + held.matches("<w:del ").count();
            assert_eq!(edited > 0, text != "前面甲乙丙丁后面。", "{held}");
            let mut wrong = vec![
                format!("{held}{END}{POINT}"),
                format!("{START}{held}{POINT}"),
                format!("{START}{held}{END}"),
                held.to_string(),
                format!("{START}{END}{POINT}{held}"),
                format!("{held}{START}{END}{POINT}"),
            ];
            if edited > 0 {
                // 只圈着头一截、只圈着末一截。
                let first = held.find("</w:r>").unwrap() + "</w:r>".len();
                let last = held.rfind("<w:r>").unwrap();
                wrong.push(format!(
                    "{START}{}{END}{POINT}{}",
                    &held[..first],
                    &held[first..]
                ));
                wrong.push(format!(
                    "{}{START}{}{END}{POINT}",
                    &held[..last],
                    &held[last..]
                ));
            }
            for (nth, new) in wrong.into_iter().enumerate() {
                let one = blocked(book.broken(SHOWN, |_| (whole.to_string(), new)));
                assert_eq!(
                    (one.why, one.paragraph),
                    (BlockedWhy::Comments, Some(id)),
                    "{text} {nth}"
                );
            }
            // 前面、后面没有圈着的字，圈进来了。
            let open = body[..from].rfind("<w:p>").unwrap() + "<w:p>".len();
            let close = from + body[from..].find("</w:p>").unwrap();
            let (before, after) = (&body[open..from], &body[from + whole.len()..close]);
            for new in [
                format!("{START}{before}{held}{END}{POINT}{after}"),
                format!("{before}{START}{held}{after}{END}{POINT}"),
            ] {
                let line = body[open..close].to_string();
                let one = blocked(book.broken(SHOWN, |_| (line, new)));
                assert_eq!(one.why, BlockedWhy::Comments, "{text}");
            }
        }
    }

    /// 原件自己就缺一头的、起止写在段落之间的，照旧导得出；圈着的字删光了，批注跟着没了，也导得出、说一声。
    #[test]
    fn a_comment_that_was_never_whole_does_not_stop_the_book() {
        let (before, held, after) = (word("", "前面"), word("", "甲乙"), word("", "后面。"));
        let whole = format!("<w:p>{before}{START}{held}{END}{POINT}{after}</w:p>");
        let bodies = [
            whole.replace(START, ""),
            whole.replace(END, ""),
            whole.replace(START, "").replace(END, ""),
            whole.replace(POINT, ""),
            format!("{START}<w:p>{before}{held}</w:p>{END}<w:p>{POINT}{after}</w:p>"),
        ];
        for body in bodies {
            for text in ["前面甲乙", "前面甲新乙", "前面"] {
                let mut book = open_with(remarked(&body), IntoText);
                let one = &mut book.paragraphs[0];
                one.text = one.text.replace("前面甲乙", text);
                let built = build(&book.request(SHOWN), &|| false).map(|one| one.number);
                assert!(built.is_ok(), "{built:?} {text} {body}");
            }
        }
        let mut book = open_with(remarked(&whole), IntoText);
        book.paragraphs[0].text = "前面后面。".into();
        let built = build(&book.request(PLAIN), &|| false).unwrap();
        assert!(!body_of(&built.bytes).contains("w:comment"));
        assert_eq!(built.lost.len(), 1);
    }

    /// 样式默认就藏字的稿子：看得见的字没有写明“不隐藏”，不管原件的批注里有没有藏着的字，都不交。
    #[test]
    fn a_new_comment_nobody_could_see_is_never_handed_over() {
        let style = "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"a\"><w:rPr><w:vanish/>\
                     </w:rPr></w:style>";
        let clear = "<w:rPr><w:vanish w:val=\"0\"/></w:rPr>";
        let body = format!(
            "<w:p>{START}{}{END}{POINT}{}</w:p>",
            word(clear, "前面"),
            word(clear, "后面。")
        );
        for old in [false, true] {
            // 原件的批注里有没有藏着的字。
            let said = word(if old { "" } else { clear }, "对吗？");
            let mut book = open_with(remarked_with(&body, style, &said), AsMarks);
            let at = book.paragraphs[0].id;
            let mut mark = comment(at, 2, 4, "新写的");
            mark.replies.push(Reply {
                id: ReplyId::random(),
                author: "编辑".into(),
                body: "新回的".into(),
                at: 1_798_156_800,
            });
            book.marks.push(mark);
            let request = book.request(SHOWN);
            assert!(build(&request, &|| false).is_ok());
            // 正文、回复、短号，哪一个看不见都不行。
            for text in ["新写的〔1〕", "新回的〔2〕"] {
                let shown = format!("<w:r>{clear}<w:t xml:space=\"preserve\">{text}");
                let hidden = shown.replace(clear, "");
                let broken =
                    |bytes: Vec<u8>| tampered_in(&bytes, "word/comments.xml", &shown, &hidden);
                let failed = build_with(&request, &|| false, broken).map(|one| one.number);
                assert!(matches!(failed, Err(Failed::Refused { .. })), "{failed:?}");
            }
        }
    }

    /// 圈着哪几个字，说得准的都要核：起止写在段落之间的、跨段的、从本段开头圈起的，少圈一截、多圈一截、丢了一
    /// 头都不交；只有一个引用点的，挪到别的字旁边也不交。稿子一字没动、改过字、并过段的都一样。
    #[test]
    fn a_circle_that_slid_off_its_words_is_never_handed_over() {
        let p = |inner: &str| format!("<w:p>{inner}</w:p>");
        let (front, back) = (word("", "前面"), word("", "后面。"));
        let two = |one: &str, two: &str| (word("", one), word("", two));
        let ((a, b), (c, d)) = (two("甲", "乙"), two("丙", "丁"));
        // 原件的几段；改坏时换掉的一截、换成什么。
        let cases = [
            // 段落之间：少了终点、终点提前一段、起点提前一段、起点推后一段。
            (
                format!(
                    "{}{START}{}{}{END}{}",
                    p(&front),
                    p(&(a.clone() + &b)),
                    p(&(c.clone() + &d)),
                    p(&format!("{POINT}{back}"))
                ),
                vec![
                    (END.to_string(), String::new()),
                    (
                        format!("{}{END}", p(&(c.clone() + &d))),
                        format!("{END}{}", p(&(c.clone() + &d))),
                    ),
                    (
                        format!("{}{START}", p(&front)),
                        format!("{START}{}", p(&front)),
                    ),
                    (
                        format!("{START}{}", p(&(a.clone() + &b))),
                        format!("{}{START}", p(&(a.clone() + &b))),
                    ),
                ],
            ),
            // 跨两段：起点移过头一段末尾的两个字，终点移到后一段的开头。
            (
                p(&format!("{front}{START}{a}{b}")) + &p(&format!("{c}{d}{END}{POINT}{back}")),
                vec![
                    (format!("{START}{a}{b}"), format!("{a}{b}{START}")),
                    (format!("{c}{d}{END}"), format!("{END}{c}{d}")),
                    (format!("{front}{START}"), format!("{START}{front}")),
                ],
            ),
            // 从本段开头圈起：末一个字挤出去了，后面的圈进来了。
            (
                p(&format!("{START}{a}{b}{c}{d}{END}{POINT}{back}")),
                vec![
                    (format!("{d}{END}"), format!("{END}{d}")),
                    (format!("{END}{POINT}{back}"), format!("{back}{END}{POINT}")),
                ],
            ),
            // 只有一个引用点：挪到了别的字旁边。
            (
                p(&format!("{front}{a}{POINT}{b}{c}{d}")),
                vec![
                    (format!("{POINT}{b}"), format!("{b}{POINT}")),
                    (format!("{a}{POINT}"), format!("{POINT}{a}")),
                ],
            ),
        ];
        for (body, wrong) in cases {
            let body = body + &p(&word("", "末段。"));
            // 一字没动；改了末段，别的照抄。
            for edited in [false, true] {
                let mut book = open_with(remarked(&body), IntoText);
                if edited {
                    let last = book.paragraphs.last_mut().unwrap();
                    last.text = "末段改过。".into();
                }
                let request = book.request(SHOWN);
                let fine = build(&request, &|| false).map(|one| one.number);
                assert!(fine.is_ok(), "{fine:?} {body}");
                for (old, new) in &wrong {
                    let one = blocked(book.broken(SHOWN, |_| (old.clone(), new.clone())));
                    assert_eq!(one.why, BlockedWhy::Comments, "{edited} {old} {new}");
                }
            }
        }
        // 圈着的字没有动，前面紧挨着新添了一段：新添的字也不能圈进来。
        let body = p(&format!("{START}{a}{b}{END}{POINT}{back}"));
        let mut book = open_with(remarked(&body), IntoText);
        let new = Paragraph {
            id: ParagraphId::random(),
            text: "新段。".into(),
            ..book.paragraphs[0].clone()
        };
        book.paragraphs.insert(0, new);
        let clean = build(&book.request(PLAIN), &|| false).unwrap();
        let body = body_of(&clean.bytes);
        let (from, to) = (body.find("<w:r>").unwrap(), body.find(START).unwrap());
        let ahead = body[from..to].to_string();
        assert!(ahead.contains("新段。"), "{ahead}");
        let failed = book.broken(PLAIN, |_| {
            (format!("{ahead}{START}"), format!("{START}{ahead}"))
        });
        assert_eq!(blocked(failed).why, BlockedWhy::Comments);
        // 圈着的两段并成一段，起止跟着字写进段里：少圈一个字、多圈一截都不交。
        let body = format!(
            "{}{START}{}{}{END}{}",
            p(&front),
            p(&(a.clone() + &b)),
            p(&(c + &d)),
            p(&format!("{POINT}{back}"))
        );
        let mut book = open_with(remarked(&body), IntoText);
        let rear = book.paragraphs.remove(2);
        book.paragraphs[1].text += &rear.text;
        let clean = build(&book.request(PLAIN), &|| false).unwrap();
        let body = body_of(&clean.bytes);
        let (from, to) = (body.find(START).unwrap(), body.find(END).unwrap());
        let held = &body[from + START.len()..to];
        assert!(held.contains(&a) && held.contains(&d), "{held}");
        for (old, new) in [
            (format!("{START}{held}{END}"), format!("{START}{END}{held}")),
            (format!("{START}{held}{END}"), format!("{held}{START}{END}")),
        ] {
            let failed = book.broken(PLAIN, |_| (old, new));
            assert_eq!(blocked(failed).why, BlockedWhy::Comments);
        }
    }

    /// 批注里有兼容写法的：交出去的那一份少了字、藏着的字露出来，都不交。取的是前面那一份，后面的替补怎样不管。
    #[test]
    fn a_comment_written_two_ways_is_still_checked() {
        let hide = "<w:rPr><w:vanish/></w:rPr>";
        let body = format!(
            "<w:p>{START}{}{END}{POINT}{}</w:p>",
            word("", "前面"),
            word("", "后面。")
        );
        let either = |one: &str, two: &str| {
            format!(
                "<mc:AlternateContent xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\">\
                 <mc:Choice Requires=\"w14\">{one}</mc:Choice>{two}</mc:AlternateContent>"
            )
        };
        let first = word("", "甲") + &word(hide, "乙");
        let choice = format!("<mc:Choice Requires=\"w14\">{}</mc:Choice>", word("", "丙"));
        let fallback = |inner: &str| format!("<mc:Fallback>{inner}</mc:Fallback>");
        let all = [
            either(&first, &choice),
            either(&first, &fallback(&word("", "丙"))),
            // 前面那一份没有字，取的是替补。
            either("<w:r><w:rPr/></w:r>", &fallback(&first)),
        ];
        for said in all {
            let mut book = open_with(remarked_with(&body, "", &said), AsMarks);
            assert_eq!(book.marks[0].body.as_deref(), Some("甲乙"), "{said}");
            book.marks[0].replies.push(Reply {
                id: ReplyId::random(),
                author: "编辑".into(),
                body: "新回的".into(),
                at: 1_798_156_800,
            });
            let request = book.request(SHOWN);
            assert!(build(&request, &|| false).is_ok(), "{said}");
            for (old, new) in [
                ("<w:t>甲</w:t>", "<w:t></w:t>"),
                ("<w:t>乙</w:t>", "<w:t></w:t>"),
                ("<w:rPr><w:vanish/></w:rPr><w:t>乙", "<w:t>乙"),
            ] {
                let broken = |bytes: Vec<u8>| tampered_in(&bytes, "word/comments.xml", old, new);
                let failed = build_with(&request, &|| false, broken).map(|one| one.number);
                assert!(failed.is_err(), "{old} {said}");
            }
        }
    }

    /// 没有新写的批注、也没有引话的，留下来的作者批注照样一条条核：少一个字、藏着的露出来、整条没了，都不交。
    #[test]
    fn a_comment_left_alone_is_still_checked() {
        let hide = "<w:rPr><w:vanish/></w:rPr>";
        let body = format!(
            "<w:p>{START}{}{END}{POINT}{}</w:p><w:p>{}</w:p>",
            word("", "前面"),
            word("", "后面。"),
            word("", "末段。")
        );
        let said = word("", "甲") + &word(hide, "乙");
        // 什么也不改、只改正文、只改“已解决”。
        for (choice, way) in [
            (AsMarks, 0),
            (AsMarks, 1),
            (AsMarks, 2),
            (IntoText, 0),
            (IntoText, 1),
        ] {
            let name = format!("{choice:?} {way}");
            let mut book = open_with(remarked_with(&body, "", &said), choice);
            match way {
                1 => book.paragraphs[1].text = "末段改。".into(),
                2 => book.marks[0].state = MarkState::Resolved,
                _ => {}
            }
            let request = book.request(SHOWN);
            let built = build(&request, &|| false).unwrap_or_else(|why| panic!("{name}：{why:?}"));
            assert_eq!(built.comments, 0, "{name}");
            assert!(built.lost.is_empty(), "{name}");
            let mut parts = zip::ZipArchive::new(Cursor::new(&built.bytes[..])).unwrap();
            let mut xml = String::new();
            let mut part = parts.by_name("word/comments.xml").unwrap();
            part.read_to_string(&mut xml).unwrap();
            let from = xml.find("<w:comment ").unwrap();
            let to = xml.find("</w:comment>").unwrap() + "</w:comment>".len();
            for (old, new) in [
                ("<w:t>甲</w:t>", "<w:t></w:t>"),
                ("<w:t>乙</w:t>", "<w:t></w:t>"),
                ("<w:rPr><w:vanish/></w:rPr><w:t>乙", "<w:t>乙"),
                (&xml[from..to], ""),
            ] {
                let broken = |bytes: Vec<u8>| tampered_in(&bytes, "word/comments.xml", old, new);
                let failed = build_with(&request, &|| false, broken).map(|one| one.number);
                assert!(failed.is_err(), "{name} {old}");
            }
        }
        // 说了不带批注的，去掉是有意的。
        let book = open_with(remarked_with(&body, "", &said), AsMarks);
        let without = ExportOptions {
            comments: false,
            ..SHOWN
        };
        assert!(build(&book.request(without), &|| false).is_ok());
    }

    /// 批注的记号少了一半：说清是哪一条标记、在哪一段，不只说一句“不成一套”。
    #[test]
    fn a_torn_comment_says_which_mark_it_is() {
        let mut book = open(AsMarks);
        let last = book.paragraphs[2].id;
        book.marks.push(comment(last, 0, 2, "怎么散的？"));
        for mark in &mut book.marks[..2] {
            mark.replies.push(Reply {
                id: ReplyId::random(),
                author: "编辑".into(),
                body: "照原稿。".into(),
                at: 1_798_156_800,
            });
        }
        // 这条标记这次写出去的头一条批注是几号。
        let number = |built: &Built, mark: MarkId| {
            let mut rows = built.ledger.iter().filter(|one| one.mark == mark);
            rows.next().unwrap().comment.as_ref().unwrap().number
        };
        let marks: Vec<(MarkId, ParagraphId)> = book
            .marks
            .iter()
            .map(|one| (one.id, one.paragraph))
            .collect();
        for (nth, &(mark, paragraph)) in marks.iter().enumerate() {
            for tag in ["commentRangeStart", "commentRangeEnd", "commentReference"] {
                let failed = book.broken(SHOWN, |built| {
                    let id = number(built, mark);
                    (format!("<w:{tag} w:id=\"{id}\"/>"), String::new())
                });
                let one = blocked(failed);
                assert_eq!(one.why, BlockedWhy::Comments);
                assert_eq!(
                    (one.mark, one.paragraph),
                    (Some(mark), Some(paragraph)),
                    "{nth} {tag}"
                );
                assert_eq!(one.detail, "批注的起止和引用不成一套");
            }
        }
        // 框里原有的那一条，自己的记号少了也一样。
        let old = "<w:commentReference w:id=\"1\"/>";
        let one = blocked(book.broken(SHOWN, |_| (old.into(), String::new())));
        assert_eq!(
            (one.mark, one.paragraph),
            (Some(marks[1].0), Some(marks[1].1))
        );
        // 并入正文的没有标记，说得出是哪一段。
        let book = open(IntoText);
        let one = blocked(book.broken(SHOWN, |_| (old.into(), String::new())));
        assert_eq!(
            (one.mark, one.paragraph),
            (None, Some(book.paragraphs[1].id))
        );
    }
}
