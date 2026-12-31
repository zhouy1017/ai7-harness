//! 读进来、还没写库的一份稿件：预览、改章节，最后排成要存的样子。

use std::collections::{BTreeMap, HashMap, HashSet};

use ai7_protocol::{
    ids::ImportId,
    ops::import::{
        HiddenWhy, ImportChange, ImportChapter, ImportHow, ImportIssue, ImportIssueKind,
        ImportItem, ImportParagraph, ImportPreview, ImportText, ImportWhat, UnreadSources,
    },
};
use ai7_text::utf16_len;

use super::{
    ImportRefused, chapters, marks,
    own::Own,
    read::{Loaded, zero_width},
    sight::Sight,
    split::{slice, split},
};
use crate::model::{Anchor, Document, Inline, Laid, Part, View};

/// 正文文字一页多少段。
const PAGE: usize = 200;
const EXCERPT: usize = 20;

#[derive(Debug, Clone)]
struct Opener {
    styled: bool,
    title: Option<String>,
}

/// 一份还没确认的导入。丢掉它就是取消，库里什么都没有写过。
pub struct Preview {
    file_name: String,
    converted: Option<Vec<u8>>,
    document: Document,
    loaded_hints: Vec<super::read::Hint>,
    /// 旧版 .doc 转换时丢下的。
    lost: Vec<ImportItem>,
    /// 修订全部采纳的正文段落，预览里说的“第几段”就是这里的。
    body: Vec<Laid>,
    levels: Vec<u32>,
    openers: BTreeMap<usize, Opener>,
    pub(super) own: Vec<Own>,
    /// 查批注是不是从本机导出去的时候，读不出来的导出记录。跟着这一份预览，不写进库。
    unread: Option<UnreadSources>,
    sight: Sight,
}

/// 指到了没有的段，或者给不开章的段改章名。一处不对，整批不做。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NoSuchParagraph;

fn excerpt(text: &str) -> String {
    let flat = text.trim().replace('\n', " ");
    flat.chars().take(EXCERPT).collect()
}

fn characters(text: &str) -> u32 {
    text.chars().filter(|one| !one.is_whitespace()).count() as u32
}

/// 稿件里的一段在章节表里叫什么：带上自动编号。
pub(super) fn title_of(document: &Document, laid: &Laid) -> String {
    let text = laid.text.replace('\n', " ");
    let numbering = laid
        .from
        .last()
        .filter(|_| laid.place.piece == 1)
        .and_then(|&at| document.paragraphs[at].numbering.as_deref());
    match numbering {
        Some(number) if text.is_empty() => number.to_string(),
        Some(number) => format!("{number} {}", text.trim()),
        None => text.trim().to_string(),
    }
}

/// 像乱码的一处。
fn garbled(text: &str) -> Option<usize> {
    let odd = |one: char| {
        one == '\u{fffd}'
            || ('\u{e000}'..='\u{f8ff}').contains(&one)
            || (one.is_control() && one != '\n')
    };
    let known = ["锟斤拷", "烫烫烫", "屯屯屯", "Ã©", "â€", "ï¼", "ã€"];
    text.find(odd)
        .or_else(|| known.iter().find_map(|one| text.find(one)))
}

impl Preview {
    pub(super) fn new(
        file_name: &str,
        loaded: Loaded,
        converted: Option<Vec<u8>>,
        lost: Vec<ImportItem>,
    ) -> Result<Self, ImportRefused> {
        let Loaded {
            document,
            hints,
            sight,
        } = loaded;
        let body: Vec<Laid> = document
            .lay_out(View::Clean)
            .into_iter()
            .filter(|laid| laid.part == Part::Body)
            .flat_map(|laid| split(laid, &[]))
            .collect();
        let mut preview = Self {
            file_name: file_name.to_string(),
            converted,
            own: vec![Own::default(); document.comments.len()],
            unread: None,
            levels: body.iter().map(|laid| laid.level).collect(),
            document,
            loaded_hints: hints,
            sight,
            lost,
            body,
            openers: BTreeMap::new(),
        };
        preview.detect();
        Ok(preview)
    }

    fn rows(&self) -> Vec<chapters::Row> {
        let rows = self.body.iter().zip(&self.levels).map(|(laid, &level)| {
            let toc = laid.from.iter().any(|&at| self.loaded_hints[at].toc);
            let title = laid.from.iter().any(|&at| self.loaded_hints[at].title);
            chapters::Row {
                text: title_of(&self.document, laid),
                level,
                toc,
                title,
                anchored: !laid.anchors.is_empty() || laid.cell.is_some(),
            }
        });
        rows.collect()
    }

    fn detect(&mut self) {
        let rows = self.rows();
        self.openers = chapters::detect(&rows)
            .into_iter()
            .map(|(at, styled)| {
                let title = None;
                (at, Opener { styled, title })
            })
            .collect();
        if rows.is_empty() {
            return;
        }
        let named = |title: &str| Opener {
            styled: false,
            title: Some(title.to_string()),
        };
        match self.openers.keys().next().copied() {
            None => {
                self.openers.insert(0, named("全书"));
            }
            // 第一章前面只有书名一类的一行，不另算一章。
            Some(first) => {
                let before: Vec<_> = rows[..first]
                    .iter()
                    .filter(|row| !row.title && (!row.text.is_empty() || row.anchored))
                    .collect();
                let long = before.iter().any(|row| row.text.chars().count() > 35);
                if before.len() > 1 || long {
                    self.openers.insert(0, named("开头部分"));
                }
            }
        }
    }

    pub fn document(&self) -> &Document {
        &self.document
    }

    /// 字放在哪一段里看不看得见，导出搬动字的时候要问。
    pub(crate) fn sight(&self) -> &Sight {
        &self.sight
    }

    /// 旧版 .doc 转换出来、实际读的那一份。图片和导出都认它。
    pub fn converted(&self) -> Option<&[u8]> {
        self.converted.as_deref()
    }

    /// 建议的书名：书名样式的那一段，没有就用文件名。
    fn title(&self) -> String {
        let styled = self
            .body
            .iter()
            .find(|laid| laid.from.iter().any(|&at| self.loaded_hints[at].title))
            .map(|laid| laid.text.trim().replace('\n', " "))
            .filter(|title| !title.is_empty() && title.chars().count() <= 60);
        styled.unwrap_or_else(|| {
            let stem = self.file_name.rsplit_once('.');
            stem.map_or(&*self.file_name, |(stem, _)| stem).to_string()
        })
    }

    pub fn items(&self) -> Vec<ImportItem> {
        let mut items = self.lost.clone();
        let mut add = |what: ImportWhat, how: ImportHow, count: u32| {
            if count == 0 {
                return;
            }
            match items
                .iter_mut()
                .find(|one| one.what == what && one.how == how)
            {
                Some(one) => one.count += count,
                None => items.push(ImportItem { what, how, count }),
            }
        };
        for finding in &self.document.findings {
            add(finding.what, finding.how, 1);
        }
        let hidden = self
            .issues()
            .iter()
            .filter(|one| matches!(one.kind, ImportIssueKind::HiddenText { .. }))
            .count();
        add(ImportWhat::HiddenText, ImportHow::Changed, hidden as u32);
        let long = self
            .body
            .iter()
            .filter(|laid| laid.place.piece == 2)
            .count();
        add(ImportWhat::LongParagraphs, ImportHow::Changed, long as u32);
        items.sort_by_key(|one| (one.what, one.how as u8));
        items
    }

    pub fn summary(&self, import: ImportId) -> ImportPreview {
        ImportPreview {
            import,
            file_name: self.file_name.clone(),
            title: self.title(),
            converted: self.converted.is_some(),
            chapters: self.openers.len() as u32,
            paragraphs: self.body.len() as u32,
            characters: self.body.iter().map(|laid| characters(&laid.text)).sum(),
            revisions: self.document.revisions.len() as u32,
            comments: self.document.comments.len() as u32,
            own_comments: self.own.iter().filter(|own| own.ours).count() as u32,
            issues: self.issues().len() as u32,
            items: self.items(),
            unread_sources: self.unread.clone(),
        }
    }

    /// 记下读不出来的导出记录：以后每次给预览都带着，调了章节重算也在。都读得出的给空。
    pub fn note_unread(&mut self, unread: Option<UnreadSources>) {
        self.unread = unread;
    }

    fn chapter_title(&self, at: usize, opener: &Opener) -> String {
        let title = opener.title.clone();
        title.unwrap_or_else(|| title_of(&self.document, &self.body[at]))
    }

    /// 全部章节，按先后。分页由调用方做。
    pub fn chapters(&self) -> Vec<ImportChapter> {
        let ends = self
            .openers
            .keys()
            .copied()
            .skip(1)
            .chain([self.body.len()]);
        let chapters = self.openers.iter().zip(ends).map(|((&at, opener), end)| {
            let within = &self.body[at..end];
            ImportChapter {
                paragraph: at as u32,
                title: self.chapter_title(at, opener),
                paragraphs: within.len() as u32,
                characters: within.iter().map(|laid| characters(&laid.text)).sum(),
                styled: opener.styled,
            }
        });
        chapters.collect()
    }

    /// 全部要编辑看一眼的地方，按先后。分页由调用方做。
    pub fn issues(&self) -> Vec<ImportIssue> {
        let openers: Vec<_> = self
            .openers
            .iter()
            .map(|(&at, opener)| (at, self.chapter_title(at, opener)))
            .collect();
        let mut found: Vec<ImportIssue> = chapters::problems(&self.rows(), &openers)
            .into_iter()
            .map(|(at, kind)| {
                let title = openers.binary_search_by_key(&at, |one| one.0);
                let title = title.ok().map(|nth| &openers[nth]);
                ImportIssue {
                    paragraph: at as u32,
                    kind,
                    excerpt: title.map_or_else(String::new, |one| excerpt(&one.1)),
                }
            })
            .collect();

        let mut notes: BTreeMap<(u8, &str), Vec<usize>> = BTreeMap::new();
        for (at, paragraph) in self.document.paragraphs.iter().enumerate() {
            if let Some(id) = &paragraph.note {
                let key = (paragraph.part as u8, &**id);
                notes.entry(key).or_default().push(at);
            }
        }
        let mut remarks = self.hidden_in_comments();
        // 一条注引了多少次都只看一次，挂在头一处。
        let mut seen = HashSet::new();
        for (at, laid) in self.body.iter().enumerate() {
            // 这一段和它引着的注。
            let mut texts = vec![laid.text.clone()];
            let mut hidden = self.hidden_in(laid);
            for (_, anchor) in &laid.anchors {
                let Anchor::Note { part, id } = anchor else {
                    continue;
                };
                if !seen.insert((*part as u8, &**id)) {
                    continue;
                }
                for &note in notes.get(&(*part as u8, &**id)).into_iter().flatten() {
                    for inline in &self.document.paragraphs[note].content {
                        let Inline::Text(run) = inline else { continue };
                        texts.push(run.text.clone());
                        if let Some(why) = run.hidden {
                            hidden.push((why, unseen(why, &run.text)));
                        }
                    }
                }
            }
            hidden.extend(remarks.remove(&at).into_iter().flatten());
            let mut add = |kind, excerpt| {
                found.push(ImportIssue {
                    paragraph: at as u32,
                    kind,
                    excerpt,
                });
            };
            if let Some((text, byte)) = texts
                .iter()
                .find_map(|text| garbled(text).map(|byte| (text, byte)))
            {
                let before = text[..byte].chars().rev().take(6).collect::<Vec<_>>();
                let shown: String = before
                    .into_iter()
                    .rev()
                    .chain(text[byte..].chars())
                    .collect();
                add(ImportIssueKind::Garbled, excerpt(&shown));
            }
            for (why, words) in hidden {
                add(ImportIssueKind::HiddenText { why }, words);
            }
            // 切开的长段只在头一截上说。
            let from = laid.from.iter().filter(|_| laid.place.piece == 1);
            for _ in 0..from.map(|&at| self.loaded_hints[at].numbers_lost).sum() {
                add(ImportIssueKind::NumberLost, excerpt(&laid.text));
            }
        }
        found.sort_by_key(|one| {
            let order = match one.kind {
                ImportIssueKind::RepeatedChapter { .. } => 0,
                ImportIssueKind::MissingChapter { .. } => 1,
                ImportIssueKind::EmptyChapter => 2,
                ImportIssueKind::Garbled => 3,
                ImportIssueKind::HiddenText { .. } => 4,
                ImportIssueKind::NumberLost => 5,
            };
            (one.paragraph, order)
        });
        found
    }

    /// 批注和回复里藏着的几处，各挂在圈着的那一段上：圈着几段的挂在头一段，注里的挂在引着它的那一段，哪里都没提到
    /// 的挂在开头。开头写明是批注里的还是回复里的。
    fn hidden_in_comments(&self) -> BTreeMap<usize, Vec<(HiddenWhy, String)>> {
        let comments = &self.document.comments;
        let mut found: BTreeMap<usize, Vec<(HiddenWhy, String)>> = BTreeMap::new();
        if self.body.is_empty() {
            return found;
        }
        let mut places: Vec<Option<usize>> = vec![None; comments.len()];
        let mut notes: HashMap<(u8, &str), usize> = HashMap::new();
        for (at, laid) in self.body.iter().enumerate() {
            for (_, anchor) in &laid.anchors {
                match anchor {
                    Anchor::CommentStart(one) | Anchor::CommentPoint(one) => {
                        places[*one].get_or_insert(at);
                    }
                    Anchor::Note { part, id } => {
                        notes.entry((*part as u8, id)).or_insert(at);
                    }
                    _ => {}
                }
            }
        }
        for paragraph in &self.document.paragraphs {
            let note = paragraph.note.as_deref();
            let note = note.and_then(|id| notes.get(&(paragraph.part as u8, id)));
            for inline in paragraph.content.iter().filter(|_| note.is_some()) {
                if let Inline::Anchor(Anchor::CommentStart(one) | Anchor::CommentPoint(one)) =
                    inline
                {
                    places[*one] = places[*one].or(note.copied());
                }
            }
        }
        let tops = marks::tops(&self.document);
        for (nth, (comment, veils)) in comments.iter().zip(self.sight.said()).enumerate() {
            let whose = match comment.parent {
                Some(_) => "回复里：",
                None => "批注里：",
            };
            let letters: Vec<_> = comment.text.chars().zip(veils.iter().copied()).collect();
            let mut hidden: Vec<(HiddenWhy, String)> = Vec::new();
            for part in letters.chunk_by(|one, two| one.1 == two.1) {
                let words: String = part.iter().map(|one| one.0).collect();
                if let Some(why) = part[0].1.filter(|_| !words.trim().is_empty()) {
                    hidden.push((why, unseen(why, &words)));
                }
            }
            if zero_width(&comment.text, None, None) {
                let why = HiddenWhy::ZeroWidth;
                hidden.push((why, unseen(why, &comment.text)));
            }
            // 回复自己没有写圈着哪里的，照它回的那一条。
            let place = places[nth].or(places[tops[nth]]);
            let hidden = hidden.into_iter();
            let hidden = hidden.map(|(why, words)| (why, format!("{whose}{words}")));
            found.entry(place.unwrap_or(0)).or_default().extend(hidden);
        }
        found
    }

    /// 这一段里藏着的几处。挨着的、同一种藏法的算一处。
    fn hidden_in(&self, laid: &Laid) -> Vec<(HiddenWhy, String)> {
        let start = laid.place.starts_at;
        let end = start + utf16_len(&laid.text);
        let mut at = 0;
        let mut found: Vec<(HiddenWhy, String)> = Vec::new();
        let mut last = None;
        for &from in &laid.from {
            for inline in &self.document.paragraphs[from].content {
                let Inline::Text(run) = inline else { continue };
                // 删掉的字不占位置；转为建议时它还在稿件里，藏着的同样列出来。
                if run.revised.deleted.is_some() {
                    if let Some(why) = run.hidden.filter(|_| at >= start && at <= end) {
                        found.push((why, unseen(why, &run.text)));
                        last = None;
                    }
                    continue;
                }
                let here = at;
                at += utf16_len(&run.text);
                let within = here >= start && here < end.max(start + 1);
                let why = run.hidden.filter(|_| within);
                // 只有看不见的字符的一截，取它两边的字给编辑认。
                let shown = |why| match unseen(why, &run.text) {
                    words if words.is_empty() => {
                        let near =
                            slice(&laid.text, here.saturating_sub(start + 6), here - start + 7);
                        unseen(HiddenWhy::ZeroWidth, near)
                    }
                    words => words,
                };
                match (why, found.last_mut()) {
                    (Some(why), Some(one)) if last == Some(why) => {
                        one.1 = excerpt(&format!("{}{}", one.1, shown(why)));
                    }
                    (Some(why), _) => found.push((why, shown(why))),
                    (None, _) => {}
                }
                last = why;
            }
        }
        found
    }

    /// 从第 `skip` 段起的一页正文。
    pub fn text(&self, skip: u32) -> ImportText {
        let paragraphs = self
            .body
            .iter()
            .enumerate()
            .skip(skip as usize)
            .take(PAGE)
            .map(|(at, laid)| ImportParagraph {
                text: laid.text.clone(),
                level: self.levels[at],
                opens: self.openers.contains_key(&at),
            });
        ImportText {
            total: self.body.len() as u32,
            paragraphs: paragraphs.collect(),
        }
    }

    /// 依次调整章节。
    pub fn adjust(&mut self, changes: &[ImportChange]) -> Result<(), NoSuchParagraph> {
        let mut openers = self.openers.clone();
        let mut levels = self.levels.clone();
        let place = |paragraph: u32| {
            let at = paragraph as usize;
            (at < self.body.len()).then_some(at).ok_or(NoSuchParagraph)
        };
        let new = |levels: &[u32], at: usize| Opener {
            styled: levels[at] > 0,
            title: None,
        };
        for change in changes {
            match change {
                ImportChange::Open { paragraph } => {
                    let at = place(*paragraph)?;
                    openers.entry(at).or_insert_with(|| new(&levels, at));
                }
                ImportChange::Join { paragraph } => {
                    openers.remove(&place(*paragraph)?);
                }
                ImportChange::Rename { paragraph, title } => {
                    let opener = openers.get_mut(&place(*paragraph)?);
                    let title = title.trim();
                    opener.ok_or(NoSuchParagraph)?.title =
                        (!title.is_empty()).then(|| title.to_string());
                }
                ImportChange::Level { paragraph, level } => {
                    let at = place(*paragraph)?;
                    levels[at] = (*level).min(9);
                    match levels[at] {
                        1 => {
                            openers.entry(at).or_insert_with(|| new(&levels, at)).styled = true;
                        }
                        _ => {
                            openers.remove(&at);
                        }
                    }
                }
                ImportChange::OneChapter => {
                    openers.clear();
                    if !self.body.is_empty() {
                        let title = Some("全书".to_string());
                        openers.insert(
                            0,
                            Opener {
                                styled: false,
                                title,
                            },
                        );
                    }
                }
            }
        }
        self.openers = openers;
        self.levels = levels;
        Ok(())
    }

    /// 确认时要存的样子。同一个预览、同样的选择，出来的一样。
    pub fn manuscript(
        &self,
        choice: ai7_protocol::ops::import::RevisionChoice,
    ) -> marks::Manuscript {
        let chapters = self.openers.iter().map(|(&at, opener)| marks::Chapter {
            from: self.body[at].from[0],
            piece: self.body[at].place.piece,
            title: self.chapter_title(at, opener),
        });
        let levels = self
            .body
            .iter()
            .zip(&self.levels)
            .filter(|(laid, level)| laid.level != **level)
            .map(|(laid, &level)| ((laid.from[0], laid.place.piece), level));
        marks::manuscript(
            &self.document,
            &self.own,
            choice,
            chapters.collect(),
            &levels.collect(),
        )
    }
}

/// 看不见的那几个字。零宽字符本身列出来也看不见，列它两边的字。
fn unseen(why: HiddenWhy, text: &str) -> String {
    if why != HiddenWhy::ZeroWidth {
        return excerpt(text);
    }
    let invisible = |one: char| matches!(one, '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}');
    let first = text.find(invisible).unwrap_or(0);
    let start = first
        - text[..first]
            .chars()
            .rev()
            .take(6)
            .map(char::len_utf8)
            .sum::<usize>();
    let around: String = text[start..]
        .chars()
        .filter(|one| !invisible(*one))
        .collect();
    excerpt(&around)
}
