//! docx 读成中间结构 [`Document`]。
//!
//! 认不出的元素一律往里走，里面的字照样读出来。不进稿件的只有下面写明的几样，
//! 每一样都记一条“会变样或者进不来”。

use std::collections::{HashMap, HashSet};

use super::{
    ImportRefused, combine, fields,
    numbering::Numbering,
    package::{Package, Rel},
    sight::{PAPER, Sight, Spot, TINY},
    styles::{Look, Props, Resolved, Shade, Styles},
    xml::{Element, switched},
};
use crate::model::{
    Anchor, Comment, Document, Finding, HiddenWhy, ImportHow as How, ImportWhat as What, Inline,
    Paragraph, Part, Revised, Revision, RevisionKind, Run, TableCell, UnknownPart,
};

const MAX_PARAGRAPHS: usize = 500_000;
/// 下面几样是照原件一比一读进来、却会成倍写出去的，各有上限。超了整份不导，不截字。
const MAX_NUMBERING: usize = 16 << 20;
/// 署名、编号、样式名这些最长多少个字。
pub(super) const MAX_NAME: usize = 255;
/// 批注跨几段就要挂几条，每条抄一遍内容。铺开以后最多占这么多内存；每条另算本身的开销。
/// 两万段的书，十条从头盖到尾的批注约占一百兆。
const MAX_NOTE_BYTES: usize = 256 << 20;
const NOTE_ENTRY: usize = 256;

/// 批注铺开以后的大小。文件里带来的单个值在 `xml` 里限过长度。
fn within_limits(document: &Document) -> Result<(), ImportRefused> {
    // 累计到每一段为止：要挂几段（长段会再切开）、一共多少字节。
    let mut parts = vec![0];
    let mut bytes = vec![0];
    let count = document.comments.len();
    let (mut starts, mut ends) = (vec![None; count], vec![None; count]);
    for (at, paragraph) in document.paragraphs.iter().enumerate() {
        let mut length = 0;
        for inline in &paragraph.content {
            match inline {
                Inline::Text(run) => length += run.text.len(),
                Inline::Anchor(Anchor::CommentStart(one)) => {
                    starts[*one].get_or_insert(at);
                }
                Inline::Anchor(Anchor::CommentEnd(one)) => ends[*one] = Some(at),
                Inline::Anchor(_) => {}
            }
        }
        parts.push(parts[at] + 1 + length / 8000);
        bytes.push(bytes[at] + length);
    }
    let mut all = 0_usize;
    for (comment, (start, end)) in document.comments.iter().zip(starts.into_iter().zip(ends)) {
        let (spread, quoted) = match (start, end) {
            (Some(start), Some(end)) if start <= end => {
                (parts[end + 1] - parts[start], bytes[end + 1] - bytes[start])
            }
            _ => (1, 0),
        };
        let each = NOTE_ENTRY + comment.text.len();
        all = all
            .saturating_add(each.saturating_mul(spread))
            .saturating_add(quoted);
        if all > MAX_NOTE_BYTES {
            return Err(ImportRefused::TooMuch);
        }
    }
    Ok(())
}

/// 排章节要用、中间结构里不记的样子。和 [`Document::paragraphs`] 一一对应。
#[derive(Debug, Clone, Default)]
pub(super) struct Hint {
    /// 目录里的一行。
    pub toc: bool,
    /// 书名样式。
    pub title: bool,
    /// 有几处自动的序号，文件里没有存那几个字。
    pub numbers_lost: u32,
}

pub(super) struct Loaded {
    pub document: Document,
    pub hints: Vec<Hint>,
    pub sight: Sight,
}

/// 正在读的域。
struct Field {
    /// 还在指令那一段里，显示的字没开始。
    instruction: bool,
    text: String,
    /// 有分隔有收尾。缺一样的不藏任何字。
    whole: bool,
    /// 是目录域。指令读完时认一次。
    toc: bool,
}

/// 读一个部件时手里拿着的。
#[derive(Default)]
struct Walk {
    part: Part,
    note: Option<String>,
    number: u32,
    tables: u32,
    cell: Option<TableCell>,
    cell_fill: Option<String>,
    /// 所在的表格带来的隐藏。
    shade: Shade,
    /// 在第几个格子里，套在里面的表也一格格数。
    place: u32,
    fields: Vec<Field>,
    whole_fields: HashSet<usize>,
    /// 落在段落之间的范围起点，挂到下一段开头。
    pending: Vec<Anchor>,
    move_from: Option<String>,
    move_to: Option<String>,
    /// 这一部分的第一段。
    first: usize,
}

/// 一段正在攒的内容。
#[derive(Default)]
struct Line {
    content: Vec<Inline>,
    hint: Hint,
    formatted: bool,
}

struct Reader {
    styles: Styles,
    numbering: Numbering,
    document: Document,
    hints: Vec<Hint>,
    spots: Vec<Spot>,
    /// 读到第几个格子了。
    places: u32,
    /// 批注的 `w:id` 是第几条。
    comments: HashMap<String, usize>,
    ranged: HashSet<usize>,
    /// 已经记过一个位置的，不再记第二个。
    pointed: HashSet<usize>,
    moves: HashMap<String, usize>,
    /// 自动编号一共写出来多少字节。
    numbered: usize,
}

/// 兼容写法里挑一个分支：通常取第一个 `Choice`；只有 `Fallback` 里有字的，取 `Fallback`。
fn branch(alternate: &Element) -> Option<&Element> {
    let choice = alternate.child("mc:Choice");
    let fallback = alternate.child("mc:Fallback");
    let worded = |one: Option<&Element>| {
        one.is_some_and(|one| one.find("w:t").is_some() || one.find("w:txbxContent").is_some())
    };
    match worded(fallback) && !worded(choice) {
        true => fallback,
        false => choice.or(fallback),
    }
}

fn whole_fields(root: &Element) -> HashSet<usize> {
    fn walk(element: &Element, open: &mut Vec<(usize, bool)>, whole: &mut HashSet<usize>) {
        match element.name.as_str() {
            "w:txbxContent" => return,
            "mc:AlternateContent" => {
                if let Some(one) = branch(element) {
                    walk(one, open, whole);
                }
                return;
            }
            "w:fldChar" => match element.attr("w:fldCharType") {
                Some("begin") => open.push((element.bytes.start, false)),
                Some("separate") => {
                    if let Some(field) = open.last_mut() {
                        field.1 = true;
                    }
                }
                Some("end") => {
                    if let Some((at, true)) = open.pop() {
                        whole.insert(at);
                    }
                }
                _ => {}
            },
            _ => {}
        }
        for one in element.elements() {
            walk(one, open, whole);
        }
    }
    let mut whole = HashSet::new();
    walk(root, &mut Vec::new(), &mut whole);
    whole
}

/// 页眉页脚里的字，几段用换行连着。
fn words(element: &Element, out: &mut String) {
    for one in element.elements() {
        match one.name.as_str() {
            "w:t" | "w:delText" | "m:t" => out.push_str(&one.text()),
            "w:tab" => out.push(' '),
            "w:br" | "w:cr" => out.push('\n'),
            "w:p" => {
                if !out.is_empty() {
                    out.push('\n');
                }
                words(one, out);
            }
            "w:pPr" | "w:rPr" => {}
            "mc:AlternateContent" => {
                if let Some(one) = branch(one) {
                    words(one, out);
                }
            }
            _ => words(one, out),
        }
    }
}

/// 一条批注里的字，各怎么藏着。看得见的没有。
type Veiled = Vec<Option<HiddenWhy>>;

/// 一条批注里的字，和 [`words`] 数的一样，另记着每个字藏不藏。
struct Said<'s> {
    styles: &'s Styles,
    text: String,
    veils: Veiled,
}

/// 批注里的字在哪样的段、哪样的表格里。
#[derive(Clone, Default)]
struct Among {
    paragraph: Resolved,
    around: Option<String>,
    shade: Shade,
}

impl Said<'_> {
    fn push(&mut self, letter: char, veil: Option<HiddenWhy>) {
        // 拆开写的字母合成一个。字母看得见、声调藏着的（反过来也是）不合，不然藏着的就跟着看得见了。
        let last = self.text.chars().next_back();
        let last = last.filter(|_| self.veils.last() == Some(&veil));
        if let Some(both) = last.and_then(|last| combine::composed(last, letter)) {
            self.text.pop();
            self.text.push(both);
            return;
        }
        self.text.push(letter);
        // 空白和底色一样不一样都看不出来。
        let blank = letter.is_whitespace() && veil == Some(HiddenWhy::SameColour);
        self.veils.push(veil.filter(|_| !blank));
    }

    fn read(&mut self, element: &Element, among: &Among, veil: Option<HiddenWhy>) {
        for one in element.elements() {
            match one.name.as_str() {
                "w:t" | "w:delText" | "m:t" => {
                    for letter in one.text().chars() {
                        self.push(letter, veil);
                    }
                }
                "w:tab" => self.push(' ', veil),
                "w:br" | "w:cr" => self.push('\n', None),
                "w:p" => {
                    if !self.text.is_empty() {
                        self.push('\n', None);
                    }
                    let properties = one.child("w:pPr");
                    let style = properties.and_then(|one| one.child("w:pStyle"));
                    let paragraph = self.styles.paragraph(style.and_then(Element::val));
                    let fill = Props::read(properties).fill;
                    let fill = fill.or_else(|| paragraph.props.fill.clone());
                    let among = Among {
                        around: fill.or_else(|| among.around.clone()),
                        paragraph,
                        shade: among.shade,
                    };
                    self.read(one, &among, veil);
                }
                "w:tbl" => {
                    let style = one.child("w:tblPr");
                    let style = style.and_then(|one| one.child("w:tblStyle"));
                    let shade = self.styles.shade(style.and_then(Element::val));
                    let among = Among {
                        shade,
                        ..among.clone()
                    };
                    self.read(one, &among, veil);
                }
                "w:tc" => {
                    let fill = one.child("w:tcPr").and_then(|one| one.child("w:shd"));
                    let fill = fill.and_then(|one| one.attr("w:fill"));
                    let fill = fill.filter(|one| *one != "auto");
                    let among = Among {
                        around: fill.map(str::to_ascii_uppercase),
                        ..among.clone()
                    };
                    self.read(one, &among, veil);
                }
                "w:r" => {
                    let rpr = one.child("w:rPr");
                    let style = rpr.and_then(|one| one.child("w:rStyle"));
                    let ground = &among.paragraph;
                    let look = self.styles.word(
                        &ground.look,
                        (ground.veiled, among.shade),
                        style.and_then(Element::val),
                        &Look::read(rpr),
                    );
                    let veil = hidden(&look, among.around.as_deref(), "字");
                    self.read(one, among, veil);
                }
                "w:pPr" | "w:rPr" => {}
                "mc:AlternateContent" => {
                    if let Some(one) = branch(one) {
                        self.read(one, among, veil);
                    }
                }
                _ => self.read(one, among, veil),
            }
        }
    }
}

/// 有没有看得见的格式。
fn formatted(run_properties: &Element) -> bool {
    run_properties.elements().any(|one| {
        matches!(
            one.name.as_str(),
            "w:b"
                | "w:i"
                | "w:u"
                | "w:strike"
                | "w:dstrike"
                | "w:color"
                | "w:em"
                | "w:highlight"
                | "w:shd"
                | "w:vertAlign"
                | "w:rStyle"
                | "w:sz"
                | "w:caps"
                | "w:smallCaps"
                | "w:outline"
                | "w:shadow"
                | "w:position"
                | "w:spacing"
        )
    })
}

/// 夹着看不见的字符。表情和复杂文字里连字用的零宽字符不算。
/// `before`、`after` 是这一截前后紧挨着的字：同一个表情常被拆在几截里。
pub(super) fn zero_width(text: &str, mut before: Option<char>, after: Option<char>) -> bool {
    let joins = |one: Option<char>| {
        one.is_some_and(
            |one| matches!(u32::from(one), 0x0600..=0x0DFF | 0x2600..=0x27BF | 0xFE0F | 0x1F000..),
        )
    };
    let mut chars = text.chars().peekable();
    while let Some(one) = chars.next() {
        match one {
            '\u{200b}' | '\u{2060}' | '\u{feff}' => return true,
            '\u{200c}' | '\u{200d}'
                if !joins(before) && !joins(chars.peek().copied().or(after)) =>
            {
                return true;
            }
            _ => before = Some(one),
        }
    }
    false
}

/// 一段读完，查各截里的零宽字符。
fn mark_zero_width(content: &mut [Inline]) {
    // 每一处后面第一个字。
    let mut after = vec![None; content.len()];
    let mut next = None;
    for (at, one) in content.iter().enumerate().rev() {
        after[at] = next;
        if let Inline::Text(run) = one {
            next = run.text.chars().next().or(next);
        }
    }
    let mut before = None;
    for (one, after) in content.iter_mut().zip(after) {
        let Inline::Text(run) = one else { continue };
        if run.hidden.is_none() && zero_width(&run.text, before, after) {
            run.hidden = Some(HiddenWhy::ZeroWidth);
        }
        before = run.text.chars().next_back().or(before);
    }
}

pub(super) fn hidden(look: &Look, around: Option<&str>, text: &str) -> Option<HiddenWhy> {
    let background = look.fill.as_deref().or(around).unwrap_or(PAPER);
    if look.vanish == Some(true) {
        Some(HiddenWhy::Hidden)
    } else if look.size.is_some_and(|size| size < TINY) {
        Some(HiddenWhy::TooSmall)
    } else {
        let same = look.color.as_deref() == Some(background) || look.blotted();
        let same = same && !text.trim().is_empty();
        same.then_some(HiddenWhy::SameColour)
    }
}

/// 一个 `w:r` 里正在攒的字。
struct Piece<'a> {
    element: &'a Element,
    style: Option<String>,
    look: Look,
    revised: Revised,
    text: String,
    converted: bool,
    /// 这里面有目录域显示的字。
    toc: bool,
    /// 在注音这类外壳里面的 run 里。
    inner: bool,
}

impl Reader {
    fn find(&mut self, what: What, how: How) {
        self.document.findings.push(Finding {
            what,
            how,
            paragraph: Some(self.document.paragraphs.len()),
        });
    }

    fn revision(&mut self, element: &Element, kind: RevisionKind) -> usize {
        self.document.revisions.push(Revision {
            ids: element
                .attr("w:id")
                .map(str::to_string)
                .into_iter()
                .collect(),
            kind,
            author: element.attr("w:author").map(str::to_string),
            at: element.attr("w:date").map(str::to_string),
        });
        self.document.revisions.len() - 1
    }

    /// 移动的两头按范围名算作同一处修订。
    fn moved(&mut self, element: &Element, name: Option<&str>) -> usize {
        match name.and_then(|name| self.moves.get(name)).copied() {
            Some(known) => {
                let ids = element.attr("w:id").map(str::to_string);
                self.document.revisions[known].ids.extend(ids);
                known
            }
            None => {
                let new = self.revision(element, RevisionKind::Move);
                if let Some(name) = name {
                    self.moves.insert(name.to_string(), new);
                }
                new
            }
        }
    }

    /// 这个元素是修订的话，里面的内容记到哪一处上。
    fn under(&mut self, walk: &Walk, element: &Element, mut revised: Revised) -> Option<Revised> {
        match element.name.as_str() {
            "w:ins" => revised.inserted = Some(self.revision(element, RevisionKind::Insert)),
            "w:del" => revised.deleted = Some(self.revision(element, RevisionKind::Delete)),
            "w:moveFrom" => {
                revised.deleted = Some(self.moved(element, walk.move_from.as_deref()));
            }
            "w:moveTo" => revised.inserted = Some(self.moved(element, walk.move_to.as_deref())),
            _ => return None,
        }
        Some(revised)
    }

    /// 范围起止：批注、书签和移动。返回要记的锚点和它是不是起点。
    fn marker(&mut self, walk: &mut Walk, element: &Element) -> Option<(Anchor, bool)> {
        let source = || element.attr("w:id").unwrap_or_default().to_string();
        let name = || element.attr("w:name").map(str::to_string);
        Some(match element.name.as_str() {
            "w:moveFromRangeStart" => {
                walk.move_from = name();
                return None;
            }
            "w:moveToRangeStart" => {
                walk.move_to = name();
                return None;
            }
            "w:moveFromRangeEnd" => {
                walk.move_from = None;
                return None;
            }
            "w:moveToRangeEnd" => {
                walk.move_to = None;
                return None;
            }
            "w:bookmarkStart" => {
                self.find(What::Bookmarks, How::Kept);
                (Anchor::BookmarkStart { source: source() }, true)
            }
            "w:bookmarkEnd" => (Anchor::BookmarkEnd { source: source() }, false),
            "w:commentRangeStart" => {
                let comment = *self.comments.get(&source())?;
                self.ranged.insert(comment);
                (Anchor::CommentStart(comment), true)
            }
            "w:commentRangeEnd" => {
                let comment = *self.comments.get(&source())?;
                (Anchor::CommentEnd(comment), false)
            }
            _ => return None,
        })
    }

    fn block(
        &mut self,
        walk: &mut Walk,
        element: &Element,
        revised: Revised,
    ) -> Result<(), ImportRefused> {
        for one in element.elements() {
            match one.name.as_str() {
                "w:p" => self.paragraph(walk, one, revised)?,
                "w:tbl" => self.table(walk, one, revised)?,
                "w:tc" => self.cell(walk, one, revised)?,
                "w:sectPr" | "w:pPr" | "w:tblPr" | "w:trPr" | "w:tcPr" | "w:sdtPr"
                | "w:sdtEndPr" => {}
                "w:altChunk" => self.find(What::ForeignParts, How::LeftOut),
                "w:subDoc" => return Err(ImportRefused::OutsideContent),
                "w:sdt" => {
                    self.content_control(one);
                    self.block(walk, one, revised)?;
                }
                "mc:AlternateContent" => {
                    if let Some(one) = branch(one) {
                        self.block(walk, one, revised)?;
                    }
                }
                _ => {
                    if self.loose(walk, one) {
                        continue;
                    }
                    let revised = self.under(walk, one, revised).unwrap_or(revised);
                    self.block(walk, one, revised)?;
                }
            }
        }
        Ok(())
    }

    fn cell(
        &mut self,
        walk: &mut Walk,
        cell: &Element,
        revised: Revised,
    ) -> Result<(), ImportRefused> {
        self.places += 1;
        let around = std::mem::replace(&mut walk.place, self.places);
        self.block(walk, cell, revised)?;
        walk.place = around;
        Ok(())
    }

    /// 落在段落之间的范围记号：收尾的挂到上一段末尾，开头的等下一段。不是记号的返回 false。
    fn loose(&mut self, walk: &mut Walk, element: &Element) -> bool {
        if !is_marker(&element.name) {
            return false;
        }
        if let Some((anchor, opens)) = self.marker(walk, element) {
            match self.document.paragraphs[walk.first..].last_mut() {
                Some(last) if !opens => last.content.push(Inline::Anchor(anchor)),
                _ => walk.pending.push(anchor),
            }
        }
        true
    }

    fn content_control(&mut self, element: &Element) {
        let toc = element
            .child("w:sdtPr")
            .and_then(|properties| properties.find("w:docPartGallery"))
            .and_then(Element::val)
            .is_some_and(|gallery| gallery.contains("Contents"));
        if !toc {
            self.find(What::ContentControls, How::Kept);
        }
    }

    fn paragraph(
        &mut self,
        walk: &mut Walk,
        element: &Element,
        outer: Revised,
    ) -> Result<(), ImportRefused> {
        if self.document.paragraphs.len() >= MAX_PARAGRAPHS {
            return Err(ImportRefused::TooMuch);
        }
        let ppr = element.child("w:pPr");
        let style = ppr
            .and_then(|ppr| ppr.child("w:pStyle"))
            .and_then(Element::val)
            .map(str::to_string);
        let resolved = self.styles.paragraph(style.as_deref());
        let direct = Props::read(ppr);
        let level = match direct.outline {
            Some(outline) if outline < 9 => outline + 1,
            Some(_) => 0,
            None => resolved.level,
        };

        let mut mark = outer;
        if let Some(ppr) = ppr {
            if let Some(rpr) = ppr.child("w:rPr") {
                for one in rpr.elements() {
                    if let Some(under) = self.under(walk, one, mark) {
                        mark = under;
                    }
                }
            }
            if ppr.child("w:sectPr").is_some() {
                self.find(What::Sections, How::Kept);
            }
        }

        let mut line = Line {
            content: walk.pending.drain(..).map(Inline::Anchor).collect(),
            hint: Hint {
                toc: resolved.toc,
                title: resolved.title,
                ..Default::default()
            },
            ..Default::default()
        };
        let around = direct
            .fill
            .clone()
            .or(resolved.props.fill.clone())
            .or(walk.cell_fill.clone());
        let spot = Spot {
            style: style.clone(),
            fill: direct.fill.clone(),
            cell: walk.cell_fill.clone(),
            shade: walk.shade,
            place: walk.place,
        };
        let mut context = Context {
            paragraph: resolved,
            around,
        };
        self.inline(walk, &mut line, &mut context, element, outer);
        mark_zero_width(&mut line.content);
        // 放在字后面记，和字上的格式修订按原件里的先后排。
        if let Some(change) = ppr.and_then(|ppr| ppr.child("w:pPrChange")) {
            self.revision(change, RevisionKind::ParagraphFormat);
            self.find(What::FormatRevisions, How::Changed);
        }
        if line.formatted {
            self.find(What::InlineFormat, How::Kept);
        }

        let numbering = direct
            .num
            .clone()
            .or(context.paragraph.props.num.clone())
            .filter(|number| number != "0")
            .and_then(|number| {
                let at = direct.level.or(context.paragraph.props.level);
                let at = at.unwrap_or(0);
                // 段落标记删掉的，采纳以后并到后一段里，不占一个号。只有编号的，删掉以前
                // 显示的那个号记下来，不然删了什么看不出来。
                if mark.deleted.is_some() {
                    let typed = line.content.iter();
                    let empty = !typed.into_iter().any(|one| matches!(one, Inline::Text(_)));
                    return empty.then(|| self.numbering.peek(&number, at)).flatten();
                }
                self.numbering.next(&number, at)
            });
        if let Some(label) = &numbering {
            self.find(What::Numbering, How::Kept);
            self.numbered += label.len();
            if self.numbered > MAX_NUMBERING {
                return Err(ImportRefused::TooMuch);
            }
        }

        self.document.paragraphs.push(Paragraph {
            part: walk.part,
            number: walk.number,
            bytes: element.bytes.clone(),
            para_id: element.attr("w14:paraId").map(str::to_string),
            note: walk.note.clone(),
            cell: walk.cell,
            style,
            level,
            numbering,
            content: line.content,
            mark,
        });
        self.hints.push(line.hint);
        self.spots.push(spot);
        walk.number += 1;
        Ok(())
    }

    fn inline(
        &mut self,
        walk: &mut Walk,
        line: &mut Line,
        context: &mut Context,
        element: &Element,
        revised: Revised,
    ) {
        for one in element.elements() {
            match one.name.as_str() {
                "w:r" => self.run(walk, line, context, one, revised),
                "w:pPr" | "w:rPr" | "w:sdtPr" | "w:sdtEndPr" | "w:rubyPr" => {}
                "w:hyperlink" => {
                    self.find(What::Links, How::Changed);
                    self.inline(walk, line, context, one, revised);
                }
                "w:fldSimple" => {
                    let instruction = one.attr("w:instr").unwrap_or_default();
                    self.find_field(instruction);
                    line.content.push(Inline::Anchor(Anchor::FieldStart));
                    line.hint.toc |= is(instruction, "TOC");
                    let before = line.content.len();
                    self.inline(walk, line, context, one, revised);
                    // 没有存下显示结果的，从指令里取。
                    if line.content.len() == before && fields::counts(instruction) {
                        self.find(What::Fields, How::LeftOut);
                        line.hint.numbers_lost += 1;
                    } else if line.content.len() == before
                        && let Some((words, _)) = fields::drawn(instruction)
                    {
                        line.content.push(Inline::Text(Run {
                            text: words,
                            bytes: one.bytes.clone(),
                            converted: true,
                            revised,
                            ..Default::default()
                        }));
                    }
                    line.content.push(Inline::Anchor(Anchor::FieldEnd));
                }
                "w:sdt" => {
                    self.content_control(one);
                    self.inline(walk, line, context, one, revised);
                }
                "m:oMath" | "m:oMathPara" => {
                    self.find(What::Formulas, How::LeftOut);
                    line.content.push(other("math"));
                    line.content.extend(self.boxed(one));
                }
                "w:txbxContent" => {
                    self.find(What::TextBoxes, How::LeftOut);
                    line.content.push(other("textbox"));
                    line.content.extend(self.boxed(one));
                }
                "mc:AlternateContent" => {
                    if let Some(one) = branch(one) {
                        self.inline(walk, line, context, one, revised);
                    }
                    line.content.extend(self.boxed(one));
                }
                _ => {
                    if let Some((anchor, _)) = self.marker(walk, one) {
                        line.content.push(Inline::Anchor(anchor));
                        continue;
                    }
                    let revised = self.under(walk, one, revised).unwrap_or(revised);
                    self.inline(walk, line, context, one, revised);
                }
            }
        }
    }

    fn find_field(&mut self, instruction: &str) {
        match is(instruction, "HYPERLINK") {
            true => self.find(What::Links, How::Changed),
            false => self.find(What::Fields, How::Changed),
        }
    }

    fn run(
        &mut self,
        walk: &mut Walk,
        line: &mut Line,
        context: &mut Context,
        element: &Element,
        revised: Revised,
    ) {
        let (style, look) = self.dress(walk, context, element);
        if let Some(rpr) = element.child("w:rPr") {
            line.formatted |= formatted(rpr);
            if let Some(change) = rpr.child("w:rPrChange") {
                self.revision(change, RevisionKind::RunFormat);
                self.find(What::FormatRevisions, How::Changed);
            }
        }
        let mut piece = Piece {
            element,
            style,
            look,
            revised,
            text: String::new(),
            converted: false,
            toc: false,
            inner: false,
        };
        self.run_content(walk, line, context, &mut piece, element);
        flush(line, context, &mut piece);
    }

    /// 这个 run 用的文字样式，和它的字最后是什么样子。
    fn dress(&self, walk: &Walk, context: &Context, run: &Element) -> (Option<String>, Look) {
        let rpr = run.child("w:rPr");
        let style = rpr
            .and_then(|rpr| rpr.child("w:rStyle"))
            .and_then(Element::val);
        let ground = &context.paragraph;
        let look = Look::read(rpr);
        let table = (ground.veiled, walk.shade);
        let look = self.styles.word(&ground.look, table, style, &look);
        (style.map(str::to_string), look)
    }

    fn run_content(
        &mut self,
        walk: &mut Walk,
        line: &mut Line,
        context: &mut Context,
        piece: &mut Piece<'_>,
        element: &Element,
    ) {
        // 域的指令部分里套着的域，它的结果属于指令，Word 里看不见。
        let unseen = |walk: &Walk| walk.fields.iter().any(|one| one.instruction && one.whole);
        let anchor = |line: &mut Line, context: &mut Context, piece: &mut Piece<'_>, one| {
            flush(line, context, piece);
            line.content.push(Inline::Anchor(one));
        };
        for one in element.elements() {
            let say = |piece: &mut Piece<'_>, words: &str, converted: bool| {
                if !unseen(walk) {
                    // 按显示出来的字算：目录域在标题那一段开头收尾的，标题不算目录。
                    piece.toc |= walk.fields.iter().any(|one| one.toc);
                    piece.text.push_str(words);
                    piece.converted |= converted;
                }
            };
            match one.name.as_str() {
                "w:rPr" => {}
                "w:t" | "w:delText" => {
                    let raw = one.text();
                    let spaced = raw.replace(['\t', '\r', '\n'], " ");
                    let (combined, joined) = combine::compose(&spaced);
                    if joined {
                        self.find(What::CombinedCharacters, How::Changed);
                    }
                    say(piece, &combined, joined || spaced != raw);
                }
                "w:tab" | "w:ptab" => {
                    self.find(What::Tabs, How::Changed);
                    say(piece, " ", true);
                }
                "w:br" => match one.attr("w:type") {
                    // 分页、分栏是版式，不进文字。
                    Some("page" | "column") => {}
                    _ => say(piece, "\n", true),
                },
                "w:cr" => say(piece, "\n", true),
                "w:noBreakHyphen" => say(piece, "\u{2011}", true),
                "w:softHyphen" => say(piece, "\u{ad}", true),
                "w:sym" => {
                    let symbol = one
                        .attr("w:char")
                        .and_then(|code| u32::from_str_radix(code, 16).ok())
                        .and_then(char::from_u32)
                        .unwrap_or('\u{fffd}');
                    say(piece, symbol.encode_utf8(&mut [0; 4]), true);
                }
                "w:fldChar" => match one.attr("w:fldCharType") {
                    // 套得离谱的域不再记，免得越读越慢。
                    Some("begin") if walk.fields.len() < 64 => walk.fields.push(Field {
                        instruction: true,
                        text: String::new(),
                        whole: walk.whole_fields.contains(&one.bytes.start),
                        toc: false,
                    }),
                    Some("separate") => {
                        // 一个域只认头一个分隔。
                        if let Some(field) = walk.fields.last_mut()
                            && field.instruction
                        {
                            field.instruction = false;
                            field.toc = is(&field.text, "TOC");
                            self.find_field(&field.text);
                            if !unseen(walk) {
                                anchor(line, context, piece, Anchor::FieldStart);
                            }
                        }
                    }
                    Some("end") => {
                        if let Some(field) = walk.fields.pop()
                            && !unseen(walk)
                        {
                            // 有没有存下显示的字。跨了段的不算没存。
                            let empty = field.instruction
                                || piece.text.is_empty()
                                    && matches!(
                                        line.content.last(),
                                        Some(Inline::Anchor(Anchor::FieldStart))
                                    );
                            if empty && let Some((words, what)) = fields::drawn(&field.text) {
                                self.find(what, How::Changed);
                                piece.text.push_str(&words);
                                piece.converted = true;
                            } else if empty && fields::counts(&field.text) {
                                self.find(What::Fields, How::LeftOut);
                                line.hint.numbers_lost += 1;
                            }
                            if !field.instruction {
                                anchor(line, context, piece, Anchor::FieldEnd);
                            }
                        }
                    }
                    _ => {}
                },
                "w:instrText" | "w:delInstrText" => {
                    if let Some(field) = walk.fields.last_mut() {
                        field.text.push_str(&one.text());
                    }
                }
                "w:footnoteReference" | "w:endnoteReference" => {
                    let part = match one.name.as_str() {
                        "w:footnoteReference" => Part::Footnote,
                        _ => Part::Endnote,
                    };
                    let id = one.attr("w:id").unwrap_or_default().to_string();
                    self.find(What::Footnotes, How::Kept);
                    anchor(line, context, piece, Anchor::Note { part, id });
                }
                "w:commentReference" => {
                    let id = one.attr("w:id").unwrap_or_default();
                    if let Some(&comment) = self.comments.get(id)
                        && !self.ranged.contains(&comment)
                    {
                        self.pointed.insert(comment);
                        anchor(line, context, piece, Anchor::CommentPoint(comment));
                    }
                }
                "w:ruby" => {
                    self.find(What::Ruby, How::Changed);
                    piece.converted = true;
                    if let Some(base) = one.child("w:rubyBase") {
                        self.run_content(walk, line, context, piece, base);
                    }
                }
                // 外壳里面另有 run 的（注音的底字），字是什么样子照最里面的那个，外面的格式管不到。
                "w:r" => {
                    flush(line, context, piece);
                    let (style, look) = self.dress(walk, context, one);
                    let outer = (
                        std::mem::replace(&mut piece.style, style),
                        std::mem::replace(&mut piece.look, look),
                        std::mem::replace(&mut piece.inner, true),
                    );
                    self.run_content(walk, line, context, piece, one);
                    flush(line, context, piece);
                    (piece.style, piece.look, piece.inner) = outer;
                }
                "w:drawing" | "w:pict" => {
                    flush(line, context, piece);
                    self.drawing(line, one);
                }
                "w:object" => {
                    flush(line, context, piece);
                    self.find(What::EmbeddedFiles, How::LeftOut);
                    let source = one
                        .find("o:OLEObject")
                        .and_then(|object| object.attr("r:id"))
                        .unwrap_or("object");
                    line.content.push(other(source));
                    line.content.extend(self.boxed(one));
                }
                "mc:AlternateContent" => {
                    if let Some(one) = branch(one) {
                        self.run_content(walk, line, context, piece, one);
                    }
                    let boxed = self.boxed(one);
                    if !boxed.is_empty() {
                        flush(line, context, piece);
                        line.content.extend(boxed);
                    }
                }
                _ => self.run_content(walk, line, context, piece, one),
            }
        }
    }

    /// 批在文本框这类里面的：里面的字不进稿件，批注挂在它所在的地方。
    fn boxed(&mut self, element: &Element) -> Vec<Inline> {
        fn marked<'a>(element: &'a Element, ids: &mut Vec<&'a str>) {
            for one in element.elements() {
                match one.name.as_str() {
                    "w:commentRangeStart" | "w:commentRangeEnd" | "w:commentReference" => {
                        ids.extend(one.attr("w:id"));
                    }
                    _ => marked(one, ids),
                }
            }
        }
        if self.comments.is_empty() {
            return Vec::new();
        }
        let mut ids = Vec::new();
        marked(element, &mut ids);
        let known = ids.into_iter().filter_map(|id| self.comments.get(id));
        let mut all = Vec::new();
        for &comment in known {
            // 兼容写法的两份里是同一条，只记一处。
            if !self.ranged.contains(&comment) && self.pointed.insert(comment) {
                all.push(Inline::Anchor(Anchor::CommentPoint(comment)));
            }
        }
        all
    }

    /// 图形：文本框里的字不进稿件；图片记下它的编号。
    fn drawing(&mut self, line: &mut Line, element: &Element) {
        fn chosen<'a>(element: &'a Element, boxes: &mut usize, pictures: &mut Vec<&'a Element>) {
            for one in element.elements() {
                match one.name.as_str() {
                    "w:txbxContent" => *boxes += 1,
                    "a:blip" | "v:imagedata" => pictures.push(one),
                    "mc:AlternateContent" => {
                        if let Some(one) = branch(one) {
                            chosen(one, boxes, pictures);
                        }
                    }
                    _ => chosen(one, boxes, pictures),
                }
            }
        }
        let (mut boxes, mut pictures) = (0, Vec::new());
        chosen(element, &mut boxes, &mut pictures);
        for _ in 0..boxes {
            self.find(What::TextBoxes, How::LeftOut);
            line.content.push(other("textbox"));
        }
        for picture in &pictures {
            let embedded = picture.attr("r:embed").or_else(|| picture.attr("r:id"));
            let Some(source) = embedded.or_else(|| picture.attr("r:link")) else {
                continue;
            };
            let how = match embedded {
                Some(_) => How::Changed,
                None => How::LeftOut,
            };
            self.find(What::Images, how);
            line.content.push(Inline::Anchor(Anchor::Image {
                source: source.to_string(),
            }));
        }
        // 图表、组织结构图这些没有图片本身。
        if boxes == 0 && pictures.is_empty() {
            self.find(What::Images, How::LeftOut);
            line.content.push(other("drawing"));
        }
        let boxed = self.boxed(element);
        line.content.extend(boxed);
    }

    fn table(
        &mut self,
        walk: &mut Walk,
        element: &Element,
        revised: Revised,
    ) -> Result<(), ImportRefused> {
        let outer = walk.cell;
        let mut rows = Vec::new();
        gather(element, "w:tr", &mut rows);
        let style = element.child("w:tblPr");
        let style = style.and_then(|one| one.child("w:tblStyle"));
        let shade = self.styles.shade(style.and_then(Element::val));
        let around = std::mem::replace(&mut walk.shade, shade);
        // 表里套的表，字算在外层那一格。
        if outer.is_some() {
            for row in rows {
                if !self.loose(walk, row) {
                    self.block(walk, row, revised)?;
                }
            }
            walk.shade = around;
            return Ok(());
        }
        self.find(What::Tables, How::Changed);
        if element.find("w:tblPrChange").is_some() || element.find("w:tcPrChange").is_some() {
            self.find(What::FormatRevisions, How::Changed);
        }

        let number = |element: Option<&Element>| -> u32 {
            let value = element.and_then(Element::val);
            value.and_then(|one| one.parse().ok()).unwrap_or(0)
        };
        // 每一行的格子：第几列起、占几列、是不是接着上面那一格。
        let mut grid: Vec<Vec<(u32, u32, bool, &Element)>> = Vec::new();
        let mut columns = element.child("w:tblGrid").map_or(0, |grid| {
            grid.elements()
                .filter(|one| one.name == "w:gridCol")
                .count() as u32
        });
        // 夹在行和格子之间的范围记号，照原来的先后记：在第几个格子以前。
        let mut between = Vec::new();
        let mut before = 0;
        for row in &rows {
            if row.name != "w:tr" {
                between.push((before, *row));
                continue;
            }
            let properties = row.child("w:trPr");
            if properties.is_some_and(|one| one.child("w:ins").or(one.child("w:del")).is_some()) {
                self.find(What::StructureRevisions, How::Changed);
            }
            let mut column = number(properties.and_then(|one| one.child("w:gridBefore"))).min(1000);
            let mut cells = Vec::new();
            let mut found = Vec::new();
            gather(row, "w:tc", &mut found);
            for cell in found {
                if cell.name != "w:tc" {
                    between.push((before, cell));
                    continue;
                }
                before += 1;
                let properties = cell.child("w:tcPr");
                let span =
                    number(properties.and_then(|one| one.child("w:gridSpan"))).clamp(1, 1000);
                let below = properties
                    .and_then(|one| one.child("w:vMerge"))
                    .is_some_and(|merge| merge.val() != Some("restart"));
                cells.push((column, span, below, cell));
                column = column.saturating_add(span);
            }
            columns = columns.max(column);
            grid.push(cells);
        }

        let table = walk.tables;
        walk.tables += 1;
        // 竖着合并的：每一格从哪一行开始。上一行同一列的接着往下。
        let mut open: HashMap<u32, usize> = HashMap::new();
        let mut firsts = Vec::new();
        let mut tall: HashMap<(u32, usize), u32> = HashMap::new();
        for (row, cells) in grid.iter().enumerate() {
            let mut here = HashMap::new();
            for &(column, _, below, _) in cells {
                let first = open.get(&column).copied().filter(|_| below).unwrap_or(row);
                here.insert(column, first);
                *tall.entry((column, first)).or_insert(0) += 1;
                firsts.push(first);
            }
            open = here;
        }
        let mut firsts = firsts.into_iter();
        let rows = grid.len() as u32;
        let mut between = between.into_iter().peekable();
        let mut done = 0;
        for cells in &grid {
            for &(column, span, _, cell) in cells {
                let first = firsts.next().unwrap_or_default();
                walk.cell = Some(TableCell {
                    table,
                    rows,
                    columns,
                    row: first as u32,
                    column,
                    row_span: tall[&(column, first)],
                    column_span: span,
                });
                walk.cell_fill = cell
                    .child("w:tcPr")
                    .and_then(|properties| properties.child("w:shd"))
                    .and_then(|shade| shade.attr("w:fill"))
                    .filter(|fill| *fill != "auto")
                    .map(str::to_ascii_uppercase);
                while let Some((_, marker)) = between.next_if(|one| one.0 <= done) {
                    self.loose(walk, marker);
                }
                done += 1;
                self.cell(walk, cell, revised)?;
            }
        }
        for (_, marker) in between {
            self.loose(walk, marker);
        }
        walk.cell = None;
        walk.cell_fill = None;
        walk.shade = around;
        Ok(())
    }

    /// 读完一个部件：没地方挂的锚点挂到最后一段。
    fn finish(&mut self, walk: &mut Walk) {
        let pending = std::mem::take(&mut walk.pending);
        if let Some(last) = self.document.paragraphs[walk.first..].last_mut() {
            last.content.extend(pending.into_iter().map(Inline::Anchor));
        }
    }
}

/// 一段里大家共用的。
struct Context {
    paragraph: Resolved,
    /// 段落或者格子的底色。
    around: Option<String>,
}

fn other(source: &str) -> Inline {
    Inline::Anchor(Anchor::Other {
        source: source.to_string(),
    })
}

/// 域指令是不是这一种。
fn is(instruction: &str, kind: &str) -> bool {
    let first = instruction.split_whitespace().next();
    first.is_some_and(|first| first.eq_ignore_ascii_case(kind))
}

fn flush(line: &mut Line, context: &mut Context, piece: &mut Piece<'_>) {
    if piece.text.is_empty() {
        return;
    }
    let text = std::mem::take(&mut piece.text);
    line.hint.toc |= std::mem::take(&mut piece.toc);
    line.content.push(Inline::Text(Run {
        hidden: hidden(&piece.look, context.around.as_deref(), &text),
        text,
        bytes: piece.element.bytes.clone(),
        converted: std::mem::take(&mut piece.converted) || piece.inner,
        style: piece.style.clone(),
        revised: piece.revised,
    }));
}

fn is_marker(name: &str) -> bool {
    matches!(
        name,
        "w:commentRangeStart"
            | "w:commentRangeEnd"
            | "w:bookmarkStart"
            | "w:bookmarkEnd"
            | "w:moveFromRangeStart"
            | "w:moveFromRangeEnd"
            | "w:moveToRangeStart"
            | "w:moveToRangeEnd"
    )
}

/// 找下面叫这个名字的，连同夹在中间的范围记号；穿过内容控件之类的外壳，不进嵌套的表格。
fn gather<'a>(element: &'a Element, name: &str, found: &mut Vec<&'a Element>) {
    for one in element.elements() {
        if one.name == name || is_marker(&one.name) {
            found.push(one);
        } else if !matches!(one.name.as_str(), "w:tbl" | "w:tblPr" | "w:trPr" | "w:tcPr") {
            gather(one, name, found);
        }
    }
}

fn comments(
    package: &mut Package<'_>,
    rels: &[Rel],
    read: &mut HashSet<String>,
    styles: &Styles,
) -> Result<(Vec<Comment>, Vec<Veiled>), ImportRefused> {
    let mut part = |package: &mut Package<'_>, kind: &str| {
        let Some(rel) = rels.iter().find(|one| one.kind == kind && !one.external) else {
            return Ok(None);
        };
        read.insert(rel.target.clone());
        package.xml(&rel.target)
    };
    let Some(root) = part(package, "comments")? else {
        return Ok(Default::default());
    };
    let extended = part(package, "commentsExtended")?;
    let ids = part(package, "commentsIds")?;

    // 段号对上父段号和“已解决”。
    let mut threads = HashMap::new();
    for one in extended.iter().flat_map(Element::elements) {
        if let Some(id) = one.attr("w15:paraId") {
            let done = switched(one.attr("w15:done"));
            threads.insert(id, (one.attr("w15:paraIdParent"), done));
        }
    }
    let durable: HashMap<_, _> = ids
        .iter()
        .flat_map(Element::elements)
        .filter_map(|one| Some((one.attr("w16cid:paraId")?, one.attr("w16cid:durableId")?)))
        .collect();

    let mut all = Vec::new();
    let mut veils = Vec::new();
    let mut by_paragraph = HashMap::new();
    let mut parents = Vec::new();
    for one in root.elements().filter(|one| one.name == "w:comment") {
        let mut paragraphs = Vec::new();
        one.all("w:p", &mut paragraphs);
        let para_id = paragraphs
            .last()
            .and_then(|last| last.attr("w14:paraId"))
            .map(str::to_string);
        let mut said = Said {
            styles,
            text: String::new(),
            veils: Vec::new(),
        };
        said.read(one, &Among::default(), None);
        veils.push(said.veils);
        let thread = para_id.as_deref().and_then(|id| threads.get(id));
        parents.push(thread.and_then(|thread| thread.0));
        for paragraph in &paragraphs {
            if let Some(id) = paragraph.attr("w14:paraId") {
                by_paragraph.insert(id.to_string(), all.len());
            }
        }
        all.push(Comment {
            id: one.attr("w:id").unwrap_or_default().to_string(),
            durable_id: para_id
                .as_deref()
                .and_then(|id| durable.get(id))
                .map(|id| id.to_string()),
            para_id,
            parent: None,
            author: one.attr("w:author").map(str::to_string),
            at: one.attr("w:date").map(str::to_string),
            text: said.text,
            resolved: thread.is_some_and(|thread| thread.1),
        });
    }
    for (at, parent) in parents.into_iter().enumerate() {
        all[at].parent = parent
            .and_then(|id| by_paragraph.get(id))
            .copied()
            .filter(|&parent| parent != at);
    }
    Ok((all, veils))
}

/// 同一个人紧挨着的几个修订标记算一处：一删一插是一处替换，连同段落标记的算整段。
fn group(document: &mut Document) {
    let count = document.revisions.len();
    let mut leader: Vec<usize> = (0..count).collect();
    fn root(leader: &mut [usize], mut at: usize) -> usize {
        while leader[at] != at {
            leader[at] = leader[leader[at]];
            at = leader[at];
        }
        at
    }
    let revisions = &document.revisions;
    let plain = |at: usize| revisions[at].kind != RevisionKind::Move;
    let mine = |revised: Revised| {
        let one = revised.deleted.or(revised.inserted);
        // 一个人插入、另一个人又删掉的，各算各的。
        let both = revised.deleted.is_some() && revised.inserted.is_some();
        one.filter(|&at| !both && plain(at))
    };
    let join = |leader: &mut Vec<usize>, one: usize, two: usize| {
        if revisions[one].author == revisions[two].author {
            let (one, two) = (root(leader, one), root(leader, two));
            leader[one.max(two)] = one.min(two);
            return true;
        }
        false
    };
    for paragraph in &document.paragraphs {
        let mut last = None;
        for inline in &paragraph.content {
            let Inline::Text(run) = inline else {
                continue;
            };
            let this = mine(run.revised);
            if let (Some(before), Some(this)) = (last, this) {
                join(&mut leader, before, this);
            }
            last = this;
        }
        if let (Some(before), Some(mark)) = (last, mine(paragraph.mark)) {
            // 段落标记只和同一个方向的字合成一处。
            let same = paragraph.content.iter().rev().find_map(|one| match one {
                Inline::Text(run) => Some(
                    run.revised.deleted.is_some() == paragraph.mark.deleted.is_some()
                        && run.revised.inserted.is_some() == paragraph.mark.inserted.is_some(),
                ),
                Inline::Anchor(_) => None,
            });
            if same == Some(true) {
                join(&mut leader, before, mark);
            }
        }
    }

    let mut place = vec![usize::MAX; count];
    let mut merged: Vec<Revision> = Vec::new();
    let old = std::mem::take(&mut document.revisions);
    for (at, one) in old.into_iter().enumerate() {
        let first = root(&mut leader, at);
        if first == at {
            place[at] = merged.len();
            merged.push(one);
            continue;
        }
        place[at] = place[first];
        let into = &mut merged[place[first]];
        into.ids.extend(one.ids);
        if into.kind != one.kind {
            into.kind = RevisionKind::Replace;
        }
    }
    for one in &mut merged {
        one.ids
            .sort_by_key(|id| (id.parse::<u64>().unwrap_or(u64::MAX), id.clone()));
    }
    document.revisions = merged;
    let renumber = |revised: &mut Revised| {
        revised.inserted = revised.inserted.map(|at| place[at]);
        revised.deleted = revised.deleted.map(|at| place[at]);
    };
    for paragraph in &mut document.paragraphs {
        renumber(&mut paragraph.mark);
        for inline in &mut paragraph.content {
            if let Inline::Text(run) = inline {
                renumber(&mut run.revised);
            }
        }
    }
}

pub(super) fn read(bytes: &[u8]) -> Result<Loaded, ImportRefused> {
    let mut package = Package::open(bytes)?;
    let names = package.names();
    let types = package.xml("[Content_Types].xml")?;
    let declared: HashMap<&str, &str> = types
        .iter()
        .flat_map(Element::elements)
        .filter_map(|one| {
            let what = one.attr("PartName").or_else(|| one.attr("Extension"))?;
            Some((what.trim_start_matches('/'), one.attr("ContentType")?))
        })
        .collect();
    let macros = |kind: &str| kind.contains("macroEnabled") || kind.contains("vbaProject");

    let main = package
        .rels("")?
        .into_iter()
        .find(|one| one.kind == "officeDocument" && !one.external)
        .map_or_else(|| "word/document.xml".to_string(), |one| one.target);
    let rels = package.rels(&main)?;
    if declared.values().any(|kind| macros(kind)) || rels.iter().any(|one| one.kind == "vbaProject")
    {
        return Err(ImportRefused::HasMacros);
    }
    // 正文的一部分放在文件外面。没有去读。
    if rels
        .iter()
        .any(|one| one.external && matches!(one.kind.as_str(), "aFChunk" | "subDocument"))
    {
        return Err(ImportRefused::OutsideContent);
    }
    let Some(body) = package.xml(&main)? else {
        return Err(ImportRefused::NotWord);
    };
    if body.name != "w:document" {
        return Err(ImportRefused::NotWord);
    }

    let mut used = HashSet::from([main.clone(), "[Content_Types].xml".to_string()]);
    let mut related = |package: &mut Package<'_>, kind: &str| {
        let Some(rel) = rels.iter().find(|one| one.kind == kind && !one.external) else {
            return Ok(None);
        };
        used.insert(rel.target.clone());
        package.xml(&rel.target)
    };
    let styles = Styles::read(related(&mut package, "styles")?.as_ref());
    let numbering = Numbering::read(related(&mut package, "numbering")?.as_ref())?;
    let footnotes = related(&mut package, "footnotes")?;
    let endnotes = related(&mut package, "endnotes")?;
    let (comments, said) = comments(&mut package, &rels, &mut used, &styles)?;

    let mut reader = Reader {
        document: Document {
            styles: styles.list.clone(),
            comments,
            ..Default::default()
        },
        styles,
        numbering,
        hints: Vec::new(),
        spots: Vec::new(),
        places: 0,
        comments: HashMap::new(),
        ranged: HashSet::new(),
        pointed: HashSet::new(),
        moves: HashMap::new(),
        numbered: 0,
    };
    reader.comments = reader
        .document
        .comments
        .iter()
        .enumerate()
        .map(|(at, one)| (one.id.clone(), at))
        .collect();

    let mut walk = Walk {
        whole_fields: whole_fields(&body),
        ..Default::default()
    };
    if let Some(inner) = body.child("w:body") {
        reader.block(&mut walk, inner, Revised::default())?;
    }
    reader.finish(&mut walk);

    for (part, root, name) in [
        (Part::Footnote, &footnotes, "w:footnote"),
        (Part::Endnote, &endnotes, "w:endnote"),
    ] {
        let Some(root) = root else { continue };
        let mut walk = Walk {
            part,
            whole_fields: whole_fields(root),
            first: reader.document.paragraphs.len(),
            ..Default::default()
        };
        for note in root.elements().filter(|one| one.name == name) {
            let separator = note.attr("w:type").is_some_and(|kind| kind != "normal");
            if separator {
                continue;
            }
            walk.note = note.attr("w:id").map(str::to_string);
            walk.fields.clear();
            reader.block(&mut walk, note, Revised::default())?;
        }
        reader.finish(&mut walk);
    }

    // 页眉页脚不进稿件，原样留在原件里；里面有字的数出来。
    for rel in &rels {
        if rel.external || !matches!(rel.kind.as_str(), "header" | "footer") {
            continue;
        }
        used.insert(rel.target.clone());
        let Some(root) = package.xml(&rel.target)? else {
            continue;
        };
        let mut text = String::new();
        words(&root, &mut text);
        if !text.trim().is_empty() {
            reader.document.findings.push(Finding {
                what: What::HeadersAndFooters,
                how: How::Kept,
                paragraph: None,
            });
        }
    }

    reader.document.unknown_parts = names
        .into_iter()
        .filter(|name| {
            !used.contains(name) && !name.ends_with(".rels") && !name.starts_with("word/media/")
        })
        .map(|name| {
            let extension = name.rsplit('.').next().unwrap_or_default();
            let kind = declared.get(&*name).or_else(|| declared.get(extension));
            UnknownPart {
                media_type: kind.map_or_else(String::new, |kind| kind.to_string()),
                name,
            }
        })
        .collect();

    let mut document = reader.document;
    group(&mut document);
    for one in &document.revisions {
        if one.kind == RevisionKind::Move {
            document.findings.push(Finding {
                what: What::StructureRevisions,
                how: How::Changed,
                paragraph: None,
            });
        }
    }
    structure_revisions(&mut document);
    within_limits(&document)?;
    Ok(Loaded {
        document,
        hints: reader.hints,
        sight: Sight {
            styles: reader.styles,
            spots: reader.spots,
            said,
        },
    })
}

/// 合并段落、整段删除、拆出一段：这几种成不了修改建议，导入时说明。
fn structure_revisions(document: &mut Document) {
    let mut seen = HashSet::new();
    for (at, paragraph) in document.paragraphs.iter().enumerate() {
        let kept = |deleted: bool| {
            paragraph.content.iter().any(|one| match one {
                Inline::Text(run) => match deleted {
                    true => run.revised.deleted.is_none(),
                    false => run.revised.inserted.is_none(),
                },
                Inline::Anchor(_) => false,
            })
        };
        let structural = match paragraph.mark {
            Revised {
                deleted: Some(one), ..
            } => Some(one),
            // 整段新插入的能做成修改建议。
            Revised {
                inserted: Some(one),
                ..
            } if kept(false) => Some(one),
            _ => None,
        };
        if let Some(one) = structural
            && document.revisions[one].kind != RevisionKind::Move
            && seen.insert(one)
        {
            document.findings.push(Finding {
                what: What::StructureRevisions,
                how: How::Changed,
                paragraph: Some(at),
            });
        }
    }
}
