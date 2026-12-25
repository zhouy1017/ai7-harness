//! 从头到尾做一次导出：重读原件、排记号、改写部件、装包、自检。

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ops::Range,
};

use ai7_protocol::ops::import::RevisionChoice;

use super::{
    Built, Failed, Request, check,
    compose::{self, Composed},
    flatten::{self, How},
    package::{self, Package, Rel},
    units::{self, Reading, Tok, Unit},
    write::{self, Cursor, Like, Original, Rendered, Shared, Source},
    xml::{self, El, Patches},
};
use crate::{
    import::{self, Preview},
    model::{self, Document, PARSER, View},
};

/// 一个原件段落在部件的树里哪儿。
#[derive(Clone, Copy)]
struct Place<'a> {
    part: usize,
    element: &'a El,
    parent: &'a El,
    nth: usize,
    /// 最外层的那张表。
    table: Option<&'a El>,
}

fn places<'a>(
    element: &'a El,
    part: usize,
    table: Option<&'a El>,
    out: &mut HashMap<(usize, usize), Place<'a>>,
) {
    for (nth, one) in element.kids.iter().enumerate() {
        if one.name == "w:p" {
            let place = Place {
                part,
                element: one,
                parent: element,
                nth,
                table,
            };
            out.insert((part, one.start), place);
        }
        let outer = table.or((one.name == "w:tbl").then_some(one));
        places(one, part, outer, out);
    }
}

/// 紧挨着的两段：同一个父元素，中间只有范围记号。
fn adjacent(one: &Place<'_>, two: &Place<'_>) -> bool {
    one.part == two.part
        && std::ptr::eq(one.parent, two.parent)
        && one.nth < two.nth
        && one.parent.kids[one.nth + 1..two.nth].iter().all(|between| {
            matches!(
                between.name.as_str(),
                "w:bookmarkStart"
                    | "w:bookmarkEnd"
                    | "w:commentRangeStart"
                    | "w:commentRangeEnd"
                    | "w:proofErr"
                    | "w:permStart"
                    | "w:permEnd"
            )
        })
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
        return Err(Failed::original(format!(
            "这一稿是第 {} 版读法读的，现在是第 {PARSER} 版",
            request.parser
        )));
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
    let main = package
        .rels("")?
        .into_iter()
        .find(|one| one.kind == "officeDocument" && !one.external)
        .map_or_else(|| "word/document.xml".to_string(), |one| one.target);
    let rels = package.rels(&main)?;
    let related =
        |kind: &str| -> Option<&Rel> { rels.iter().find(|one| one.kind == kind && !one.external) };
    let names = [
        Some(main.clone()),
        related("footnotes").map(|one| one.target.clone()),
        related("endnotes").map(|one| one.target.clone()),
    ];
    let mut parts = Vec::new();
    let mut prefixes = Vec::new();
    for name in &names {
        let part = match name {
            Some(name) => package.read(name)?.map(xml::Part::parse).transpose()?,
            None => None,
        };
        let prefix = match &part {
            Some(part) => part
                .prefix(xml::W)
                .filter(|one| one.len() > 1)
                .ok_or_else(|| Failed::broken("原件的写法不常见，写不回去"))?,
            None => String::new(),
        };
        parts.push(part);
        prefixes.push(prefix);
    }
    let mut found = HashMap::new();
    for (number, part) in parts.iter().enumerate() {
        if let Some(part) = part {
            places(&part.root, number, None, &mut found);
        }
    }
    let number_of = |part: model::Part| match part {
        model::Part::Body => 0,
        model::Part::Footnote => 1,
        model::Part::Endnote => 2,
    };
    let located: Vec<Place<'_>> = doc
        .paragraphs
        .iter()
        .map(|one| {
            found
                .get(&(number_of(one.part), one.bytes.start))
                .copied()
                .ok_or_else(|| Failed::broken("原件里的段落找不到了"))
        })
        .collect::<Result<_, _>>()?;
    go_on(cancelled)?;

    // 原件拆成记号。
    let view = match request.choice {
        RevisionChoice::IntoText => View::Clean,
        RevisionChoice::AsMarks => View::Original,
    };
    let last: HashSet<usize> = compose::units_of(&base.paragraphs)
        .iter()
        .filter_map(|(paragraphs, _)| paragraphs.last().copied())
        .collect();
    let mut toks: Vec<Tok> = Vec::new();
    let mut tokens: Vec<Range<usize>> = Vec::with_capacity(doc.paragraphs.len());
    let mut units: HashMap<(usize, usize), Vec<Unit>> = HashMap::new();
    let mut field_ends = HashMap::new();
    for (at, paragraph) in doc.paragraphs.iter().enumerate() {
        let start = toks.len();
        let place = &located[at];
        let mut own = HashMap::new();
        let mut reading = Reading {
            view,
            toks: &mut toks,
            units: &mut own,
            field_ends: &mut field_ends,
        };
        units::read(&mut reading, place.element, paragraph)?;
        units.extend(own.into_iter().map(|(at, one)| ((place.part, at), one)));
        if last.contains(&at) {
            toks.push(Tok::Break);
        }
        tokens.push(start..toks.len());
    }

    let original = compose::Original {
        doc,
        base: &base,
        toks: &toks,
        tokens: &tokens,
        adjacent: &|one, two| adjacent(&located[one], &located[two]),
    };
    let composed = compose::compose(request, &original)?;
    go_on(cancelled)?;

    let options = request.options;
    let strip_all =
        !options.show_edits || request.choice == RevisionChoice::AsMarks && !options.suggestions;
    let how = How {
        revisions: strip_all.then_some(view == View::Clean),
        dropped: &composed.dropped,
    };
    let mut cleaned = HashMap::new();
    if strip_all {
        for (number, part) in parts.iter().enumerate() {
            if let Some(part) = part {
                flatten::boxes(part, number, &part.root, how, &mut cleaned)?;
            }
        }
    }

    let mut shared = Shared {
        toks: &toks,
        units: &units,
        field_ends: &field_ends,
        styles: &doc.styles,
        signers: &composed.signers,
        editor: 0,
        track: options.show_edits,
        view,
        dropped: &composed.dropped,
        cleaned: &cleaned,
        replies: &composed.replies,
        next_id: highest_id(&parts) + 1,
    };
    let sources: Vec<Option<Source<'_>>> = parts
        .iter()
        .zip(&prefixes)
        .enumerate()
        .map(|(number, (part, prefix))| {
            part.as_ref().map(|part| Source {
                part,
                number,
                prefix,
            })
        })
        .collect();
    let patches = rewrite(
        &mut shared,
        &composed,
        doc,
        &located,
        &sources,
        &tokens,
        cancelled,
    )?;

    // 段落以外的：整行、节和表的记录、页眉页脚。
    let owned: Vec<HashSet<usize>> = (0..3)
        .map(|number| {
            let mine = located.iter().filter(|one| one.part == number);
            mine.map(|one| one.element.start).collect()
        })
        .collect();
    for (number, (source, mut patches)) in sources.iter().zip(patches).enumerate() {
        let (Some(source), Some(name)) = (source, &names[number]) else {
            continue;
        };
        let part = source.part;
        let mut removed = Vec::new();
        let mut outer = Patches::default();
        if how.revisions.is_some() || !how.dropped.is_empty() {
            flatten::flatten(
                part,
                &part.root,
                how,
                &owned[number],
                &mut outer,
                &mut removed,
            );
        }
        patches.retain(|(range, _)| {
            !removed
                .iter()
                .any(|gone| gone.start <= range.start && range.end <= gone.end)
        });
        for (range, with) in patches {
            outer.replace(range, with);
        }
        if outer.is_empty() {
            continue;
        }
        let written = outer.apply(&part.source, 0..part.source.len())?;
        package.write(name, written)?;
    }
    if strip_all || !composed.dropped.is_empty() {
        for rel in &rels {
            if rel.external || !matches!(rel.kind.as_str(), "header" | "footer") {
                continue;
            }
            let Some(bytes) = package.read(&rel.target)? else {
                continue;
            };
            let part = xml::Part::parse(bytes)?;
            let mut patches = Patches::default();
            let how = How {
                revisions: strip_all.then_some(true),
                ..how
            };
            flatten::flatten(
                &part,
                &part.root,
                how,
                &HashSet::new(),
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

    comments(&mut package, &main, &rels, doc, &composed, request)?;
    package.number(&composed.number)?;
    let bytes = package.finish()?;
    go_on(cancelled)?;

    let digests = verify(&bytes, doc, &parts, &composed, request)?;
    go_on(cancelled)?;

    let mut ledger = composed.ledger;
    for entry in &mut ledger {
        if let Some(written) = &mut entry.comment {
            written.digest = digests
                .get(&written.number.to_string())
                .cloned()
                .ok_or_else(|| Failed::broken("有一条批注没有写进去"))?;
        }
    }
    Ok(Built {
        bytes,
        number: composed.number,
        suggestions: composed.suggestions,
        comments: u32::try_from(composed.comments.len()).unwrap_or(u32::MAX),
        edits: if options.show_edits {
            composed.edits
        } else {
            0
        },
        left_out: composed.left_out,
        ledger,
    })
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

type Edits = Vec<(Range<usize>, String)>;

/// 一段一段改写，拼回部件里。返回每个部件要换掉的几截。
fn rewrite<'a>(
    shared: &mut Shared<'_>,
    composed: &Composed,
    doc: &'a Document,
    located: &'a [Place<'a>],
    sources: &'a [Option<Source<'a>>],
    tokens: &'a [Range<usize>],
    cancelled: &dyn Fn() -> bool,
) -> Result<[Edits; 3], Failed> {
    let source_of = |at: usize| sources[located[at].part].expect("段落所在的部件读过了");
    let originals = move |at: usize| Original {
        source: source_of(at),
        element: located[at].element,
        tokens: tokens[at].clone(),
        level: doc.paragraphs[at].level,
    };
    let mut cursor = Cursor::new(&composed.items);
    let mut out: [Edits; 3] = Default::default();
    // 并到下一段去的内容。
    let mut carried: Option<(usize, Rendered)> = None;
    for at in 0..located.len() {
        if at % 1000 == 0 {
            go_on(cancelled)?;
        }
        let original = originals(at);
        let strip = composed.strip[at];
        let mut rendered = write::render(shared, &mut cursor, &original, &originals, strip, false)?;
        let place = &located[at];
        // 要收拾修订时，标记不在稿件里的那种（并段的删除、拆段的插入）要真的并起来。
        let paragraph = &doc.paragraphs[at];
        let gone_mark = match shared.view {
            View::Clean => paragraph.mark.deleted.is_some(),
            View::Original => paragraph.mark.inserted.is_some(),
        };
        if strip && gone_mark && tokens[at].end > 0 {
            let real = !tokens[at].is_empty() && shared.toks[tokens[at].end - 1] == Tok::Break;
            rendered.join_next |= !real;
            rendered.changed |= !real;
        }
        if let Some((from, mut before)) = carried.take() {
            rendered.before = before.before + &before.after + &rendered.before;
            let (_, tail) = before.pieces.pop().unwrap_or_default();
            rendered.pieces[0].1.insert_str(0, &tail);
            rendered.pieces.splice(0..0, before.pieces);
            rendered.changed = true;
            out[located[from].part].push((located[from].element.range(), String::new()));
        }
        if rendered.join_next {
            let next = located.get(at + 1);
            if next.is_some_and(|next| adjacent(place, next))
                && place
                    .element
                    .child("w:pPr")
                    .is_none_or(|one| one.child("w:sectPr").is_none())
            {
                carried = Some((at, rendered));
                continue;
            }
            // 没有下一段可并：空了的整段拿掉，格子和注文里唯一的一段留着。
            let only = place
                .parent
                .kids
                .iter()
                .filter(|one| one.name == "w:p")
                .count()
                == 1
                && place.parent.name != "w:body";
            let section = place
                .element
                .child("w:pPr")
                .is_some_and(|one| one.child("w:sectPr").is_some());
            let visible = rendered
                .pieces
                .iter()
                .any(|one| one.1.contains(":r>") || one.1.contains(":r "));
            let empty = rendered.emptied && rendered.pieces.len() == 1 && !visible;
            if empty && !only && !section {
                let whole = rendered.before + &rendered.after;
                out[place.part].push((place.element.range(), whole));
                continue;
            }
        }
        if rendered.changed {
            let source = source_of(at);
            out[place.part].push((
                place.element.range(),
                assemble(source, place.element, rendered),
            ));
        }
    }
    if cursor.at != composed.items.len() || carried.is_some() {
        return Err(Failed::broken("稿件没有写全"));
    }

    // 不挨着改动段落的新段落。
    for one in &composed.insertions {
        let place = &located[one.paragraph];
        let element = match place.table.filter(|_| one.outside_table) {
            Some(table) => table,
            None => place.element,
        };
        let like = Like {
            source: source_of(one.paragraph),
            element: place.element,
            level: doc.paragraphs[one.paragraph].level,
            originals: &originals,
        };
        let written = write::insertion(shared, &one.items, like)?;
        let at = if one.after {
            element.end
        } else {
            element.start
        };
        out[place.part].push((at..at, written));
    }
    Ok(out)
}

fn assemble(source: Source<'_>, element: &El, rendered: Rendered) -> String {
    let part = source.part;
    let name = part.raw_name(element);
    let open = part.open_tag(element);
    let open = format!("{}>", open.trim_end_matches('>').trim_end_matches('/'));
    let mut out = rendered.before;
    let count = rendered.pieces.len();
    for (nth, (properties, body)) in rendered.pieces.into_iter().enumerate() {
        if properties == write::WHOLE {
            out.push_str(&body);
            continue;
        }
        // 段落编号只给带着原来段落标记的最后一截。
        match nth + 1 == count {
            true => out.push_str(&open),
            false => {
                out.push('<');
                out.push_str(name);
                out.push('>');
            }
        }
        out.push_str(&properties);
        out.push_str(&body);
        out.push_str("</");
        out.push_str(name);
        out.push('>');
    }
    out + &rendered.after
}

/// 批注部件：原有的删改、新的写进去。
fn comments(
    package: &mut Package<'_>,
    main: &str,
    rels: &[Rel],
    doc: &Document,
    composed: &Composed,
    request: &Request<'_>,
) -> Result<(), Failed> {
    let options = request.options;
    let strip_all = !options.show_edits && !options.suggestions;
    let bare = strip_all && !options.comments && !options.notes;
    let has = rels.iter().any(|one| one.kind == "comments");
    if composed.comments.is_empty()
        && composed.dropped.is_empty()
        && composed.done.is_empty()
        && !(bare && (has || rels.iter().any(|one| one.kind == "people")))
    {
        return Ok(());
    }
    let mut paragraphs: HashMap<String, String> = doc
        .comments
        .iter()
        .filter_map(|one| Some((one.id.clone(), one.para_id.clone()?)))
        .collect();
    let mut unnamed = HashMap::new();
    let replied = composed.replies.keys().cloned();
    let marked = composed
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
    let what = package::Comments {
        new: &composed.comments,
        dropped: &composed.dropped,
        done: composed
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
    original: &Document,
    parts: &[Option<xml::Part>],
    composed: &Composed,
    request: &Request<'_>,
) -> Result<HashMap<String, Vec<u8>>, Failed> {
    let written =
        import::open("导出.docx", bytes).map_err(|_| Failed::broken("写出来的文件读不回来"))?;
    let document = written.document();
    let options = request.options;
    check::text(document, original, composed, options.show_edits)?;

    let mut package = Package::open(bytes)?;
    let main = package
        .rels("")?
        .into_iter()
        .find(|one| one.kind == "officeDocument" && !one.external)
        .map_or_else(|| "word/document.xml".to_string(), |one| one.target);
    let rels = package.rels(&main)?;
    let mut found: [BTreeMap<String, usize>; 2] = Default::default();
    let mut names = vec![(main.clone(), true)];
    for rel in rels.iter().filter(|one| !one.external) {
        match rel.kind.as_str() {
            "footnotes" | "endnotes" => names.push((rel.target.clone(), true)),
            "header" | "footer" => names.push((rel.target.clone(), false)),
            _ => {}
        }
    }
    // 不带修订的净稿：原有的和编辑的修订都不该在；只去掉原有的那种情况另有建议。
    let revisions = options.show_edits || options.suggestions;
    let comments = options.comments || options.notes;
    for (name, manuscript) in names {
        let Some(bytes) = package.read(&name)? else {
            continue;
        };
        let part = xml::Part::parse(bytes)?;
        if manuscript {
            check::anchors(&part.root, false, &mut found);
        }
        check::traces(&part.root, revisions, comments)?;
    }
    let mut before: [BTreeMap<String, usize>; 2] = Default::default();
    for part in parts.iter().flatten() {
        check::anchors(&part.root, false, &mut before);
    }
    check::kept(&found[0], &composed.anchors, &before[1])?;

    Ok(document
        .comments
        .iter()
        .map(|one| (one.id.clone(), super::comment_digest(&one.text)))
        .collect())
}
