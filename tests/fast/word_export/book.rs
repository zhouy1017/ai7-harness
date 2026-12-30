//! 照服务确认导入的做法，从一份 Word 原件搭出“现在的稿件”，再像编辑那样改。

use std::collections::HashMap;

use ai7_docx::{
    export::{
        Built, ExportOptions, Failed, Imported, Mark, Origin, Paragraph, Reply, Request, Which,
        build,
    },
    import::{self, Exported, HiddenWhy, RevisionChoice, old_reply, own_mark, own_reply},
    model::{Anchor as Model, PARSER},
};
use ai7_protocol::{
    ids::{BundleId, MarkId, ParagraphId, SourceId},
    ops::{
        manuscript::{Anchor, Anchored, Part},
        marks::{MarkKind, MarkSource, MarkState, ModelTier},
    },
};
use ai7_text::{Edit, TextRange, carry};

use super::reader;

/// 2026-12-25 前后的一个时刻。
pub const AT: i64 = 1_798_156_800;

/// 东八区。
pub const OFFSET: i32 = 28_800;

pub struct Book {
    pub original: Vec<u8>,
    /// 这一次收下的来源号。
    pub source: SourceId,
    pub choice: RevisionChoice,
    pub paragraphs: Vec<Paragraph>,
    pub origins: Vec<Origin>,
    pub marks: Vec<Mark>,
    /// 作者的建议换上的字里藏着的几截：起、止、怎么藏的。
    pub veiled: HashMap<MarkId, Vec<(u32, u32, HiddenWhy)>>,
}

/// 盖着一截的锚点，到哪里为止。
fn end_of(what: &mut Anchored) -> Option<&mut u32> {
    match what {
        Anchored::Hidden { end, .. } => Some(end),
        _ => None,
    }
}

/// 锚点照 `to` 挪，盖着一截的两头都挪。
fn shifted(anchors: Vec<Anchor>, to: impl Fn(u32) -> u32) -> Vec<Anchor> {
    let one = |mut one: Anchor| {
        one.at = to(one.at);
        if let Some(end) = end_of(&mut one.what) {
            *end = to(*end);
        }
        one
    };
    anchors.into_iter().map(one).collect()
}

/// 去掉末尾的短号。
fn coded(text: String) -> String {
    let code = text
        .strip_suffix('〕')
        .and_then(|one| one.rsplit_once('〔'));
    let digits = |code: &str| !code.is_empty() && code.bytes().all(|one| one.is_ascii_digit());
    match code {
        Some((body, code)) if digits(code) => body.to_owned(),
        _ => text,
    }
}

impl Book {
    pub fn open(original: Vec<u8>, choice: RevisionChoice) -> Self {
        Self::back(original, choice, &[])
    }

    /// 从这里导出去的一份当新书收回来，`sent` 是导出账上的批注。哪一条是谁写的查不到。
    pub fn back(original: Vec<u8>, choice: RevisionChoice, sent: &[Exported]) -> Self {
        Self::known(original, choice, sent, |_| false)
    }

    /// 同上，账里哪几行查得到是编辑这边写的也给出来，和服务从书库里查的一样。
    pub fn known(
        original: Vec<u8>,
        choice: RevisionChoice,
        sent: &[Exported],
        typed: impl Fn(usize) -> bool,
    ) -> Self {
        let mut preview = import::open("稿.docx", &original).unwrap();
        preview.mark_own(sent, typed, ai7_docx::export::comment_digest);
        let original = preview.converted().map_or(original, <[u8]>::to_vec);
        let manuscript = preview.manuscript(choice);
        let document = preview.document();
        let ids: Vec<ParagraphId> = manuscript
            .paragraphs
            .iter()
            .map(|_| ParagraphId::random())
            .collect();
        let mut notes = HashMap::new();
        for (at, one) in manuscript.paragraphs.iter().enumerate() {
            let paragraph = &document.paragraphs[one.from[0]];
            if let Some(note) = &paragraph.note {
                notes.entry((one.part, note.clone())).or_insert(ids[at]);
            }
        }
        let source = SourceId::random();
        let mut paragraphs = Vec::new();
        let mut origins = Vec::new();
        for (at, one) in manuscript.paragraphs.iter().enumerate() {
            let mut anchors: Vec<Anchor> = one
                .anchors
                .iter()
                .filter_map(|(at, anchor)| {
                    let what = match anchor {
                        // 一个字也没有的注没有段，导入不记它的注号。
                        Model::Note { part, id } => Anchored::Note {
                            note: *notes.get(&(*part, id.clone()))?,
                        },
                        Model::Image { source: id } => Anchored::Image {
                            source: id.clone(),
                            original: source,
                            nth: None,
                        },
                        Model::Other { source } => Anchored::Other {
                            source: source.clone(),
                            original: None,
                            nth: None,
                        },
                        _ => return None,
                    };
                    Some(Anchor { at: *at, what })
                })
                .collect();
            // 藏着的字，和服务一样标上。
            let hidden = manuscript.hidden.iter().filter(|one| one.paragraph == at);
            anchors.extend(hidden.map(|one| Anchor {
                at: one.start,
                what: Anchored::Hidden {
                    end: one.end,
                    why: one.why,
                },
            }));
            anchors.sort_by_key(|one| one.at);
            paragraphs.push(Paragraph {
                id: ids[at],
                part: one.part,
                level: one.level,
                text: one.text.clone(),
                anchors,
                cell: one.cell,
            });
            origins.push(Origin {
                part: one.part,
                number: one.place.number,
                piece: one.place.piece,
                starts_at: one.place.starts_at,
                paragraph: ids[at],
            });
        }
        let author = |name: &str| MarkSource::Author { name: name.into() };
        let mut marks = Vec::new();
        let mut veiled = HashMap::new();
        let numbered = |which, mut mark: Mark, paragraph: usize| {
            mark.imported = Some(Imported::new(which, &mark, &origins[paragraph]));
            mark
        };
        for (nth, one) in manuscript.suggestions.iter().enumerate() {
            let mark = Mark {
                id: MarkId::random(),
                kind: MarkKind::Suggestion,
                state: MarkState::Open,
                paragraph: ids[one.paragraph],
                placed: true,
                start: one.start,
                end: one.end,
                replacement: Some(one.replacement.clone()),
                body: None,
                source: author(&one.author),
                at: AT - 100,
                group: None,
                replies: Vec::new(),
                imported: None,
            };
            veiled.insert(mark.id, one.hidden.clone());
            marks.push(numbered(Which::Suggestion(nth as u32), mark, one.paragraph));
        }
        let mut group = None;
        for (nth, one) in manuscript.comments.iter().enumerate() {
            let state = match one.resolved {
                true => MarkState::Resolved,
                false => MarkState::Open,
            };
            // 跨段的一条，各部分挨着，第一部分在前。
            group = match one.part_of {
                Some((1, _)) => Some(BundleId::random()),
                Some(_) => group,
                None => None,
            };
            let mut mark = Mark {
                id: MarkId::random(),
                kind: MarkKind::Comment,
                state,
                paragraph: ids[one.paragraph],
                placed: true,
                start: one.start,
                end: one.end,
                replacement: None,
                body: Some(one.body.clone()),
                source: author(&one.author),
                at: AT - 100,
                group,
                replies: one
                    .replies
                    .iter()
                    .map(|reply| Reply {
                        id: match reply.own {
                            true => own_reply(source, reply.comment),
                            false => old_reply(source, reply.comment),
                        },
                        author: reply.author.clone(),
                        body: reply.body.clone(),
                        at: AT - 50,
                    })
                    .collect(),
                imported: None,
            };
            // 从这里导出去的，和服务一样去掉末尾的短号：导入时加的说明先去掉再编号，别的算编辑自己的。
            let told = one.own && !one.typed && one.told().is_some();
            if told {
                mark.body = mark.body.map(coded);
            }
            mark = numbered(Which::Comment(nth as u32), mark, one.paragraph);
            if one.own && !told {
                mark.body = mark.body.map(coded);
                (mark.source, mark.imported) = (MarkSource::Editor, None);
                mark.id = own_mark(source, nth);
            }
            for (reply, from) in mark.replies.iter_mut().zip(&one.replies) {
                if from.own {
                    reply.body = coded(std::mem::take(&mut reply.body));
                }
            }
            marks.push(mark);
        }
        Self {
            original,
            source,
            choice,
            paragraphs,
            origins,
            marks,
            veiled,
        }
    }

    pub fn request(&self, options: ExportOptions, at: i64) -> Request<'_> {
        Request {
            original: &self.original,
            source: self.source,
            parser: PARSER,
            choice: self.choice,
            paragraphs: &self.paragraphs,
            origins: &self.origins,
            marks: &self.marks,
            options,
            at,
            offset: OFFSET,
        }
    }

    /// 导一份。导出来的每一份都看一遍编号重没重。
    pub fn build(&self, options: ExportOptions) -> Result<Built, Failed> {
        let built = build(&self.request(options, AT), &|| false)?;
        reader::apart(&built.bytes, &self.original);
        Ok(built)
    }

    pub fn export(&self, options: ExportOptions) -> Built {
        self.build(options).unwrap()
    }

    /// 第一个含这几个字的段。
    pub fn find(&self, words: &str) -> usize {
        self.paragraphs
            .iter()
            .position(|one| one.text.contains(words))
            .unwrap_or_else(|| panic!("没有这一段：{words}"))
    }

    pub fn units(text: &str) -> u32 {
        text.encode_utf16().count() as u32
    }

    /// 把一段里头一处 `old` 换成 `new`，锚点和标记照服务的做法挪。
    pub fn replace(&mut self, at: usize, old: &str, new: &str) {
        let text = &self.paragraphs[at].text;
        let start = Self::units(&text[..text.find(old).expect(old)]);
        self.change(at, start, start + Self::units(old), new);
    }

    /// 把一段里 `start..end`（UTF-16 码元）换成 `new`。
    pub fn change(&mut self, at: usize, start: u32, end: u32, new: &str) {
        let paragraph = &mut self.paragraphs[at];
        let units: Vec<u16> = paragraph.text.encode_utf16().collect();
        let (from, to) = (start as usize, end as usize);
        let new: Vec<u16> = new.encode_utf16().collect();
        paragraph.text =
            String::from_utf16([&units[..from], &new, &units[to..]].concat().as_slice()).unwrap();
        let after = start + new.len() as u32;
        let anchors = std::mem::take(&mut paragraph.anchors);
        paragraph.anchors = shifted(anchors, |at| match at {
            at if at <= start => at,
            at => at.max(end) - end + after,
        });
        let id = paragraph.id;
        let mine = self.marks.iter_mut().filter(|one| one.paragraph == id);
        let edit = Edit {
            old: TextRange::new(start, end),
            new: TextRange::new(start, after),
        };
        for mark in mine.filter(|one| one.placed) {
            match carry(&[edit], TextRange::new(mark.start, mark.end)) {
                Some(range) => (mark.start, mark.end) = (range.start, range.end),
                None => mark.placed = false,
            }
        }
    }

    /// 在 `before` 前面拆成两段，前一半留原来的号。返回新的那一段。
    pub fn split(&mut self, at: usize, before: &str) -> usize {
        let text = &self.paragraphs[at].text;
        let cut = Self::units(&text[..text.find(before).expect(before)]);
        self.cut(at, cut)
    }

    /// 在第几个 UTF-16 码元前面拆成两段。
    pub fn cut(&mut self, at: usize, cut: u32) -> usize {
        let paragraph = &mut self.paragraphs[at];
        let units: Vec<u16> = paragraph.text.encode_utf16().collect();
        let rest = String::from_utf16(&units[cut as usize..]).unwrap();
        paragraph.text = String::from_utf16(&units[..cut as usize]).unwrap();
        // 藏着的一截从中间断开的，两半都还藏着；从断开的地方起的归后一半。
        let (mut front, mut back) = (Vec::new(), Vec::new());
        for mut one in paragraph.anchors.drain(..) {
            let mut rear = one.clone();
            match end_of(&mut one.what) {
                Some(end) if one.at < cut && *end > cut => {
                    *end = cut;
                    rear.at = cut;
                    front.push(one);
                    back.push(rear);
                }
                Some(_) if one.at == cut => back.push(rear),
                _ if one.at <= cut => front.push(one),
                _ => back.push(rear),
            }
        }
        paragraph.anchors = front;
        let new = Paragraph {
            id: ParagraphId::random(),
            text: rest,
            level: 0,
            anchors: shifted(back, |at| at - cut),
            ..paragraph.clone()
        };
        let (old, second) = (paragraph.id, new.id);
        self.paragraphs.insert(at + 1, new);
        let mine = self.marks.iter_mut().filter(|one| one.paragraph == old);
        for mark in mine.filter(|one| one.placed && one.end > cut) {
            if mark.start >= cut {
                mark.paragraph = second;
                mark.start -= cut;
                mark.end -= cut;
            } else {
                mark.placed = false;
            }
        }
        at + 1
    }

    /// 和后一段并起来。前一段是空的，就留后一段的号。
    pub fn merge(&mut self, at: usize) {
        let mut rear = self.paragraphs.remove(at + 1);
        let front = &mut self.paragraphs[at];
        let length = Self::units(&front.text);
        if front.text.is_empty() {
            std::mem::swap(&mut front.id, &mut rear.id);
            front.level = rear.level;
        }
        front.text.push_str(&rear.text);
        front
            .anchors
            .extend(shifted(rear.anchors, |at| at + length));
        let kept = front.id;
        for mark in self.marks.iter_mut().filter(|one| one.paragraph == rear.id) {
            mark.paragraph = kept;
            mark.start += length;
            mark.end += length;
        }
    }

    /// 删掉一段。批在上面的标记没有地方了。
    pub fn remove(&mut self, at: usize) {
        let gone = self.paragraphs.remove(at).id;
        for mark in self.marks.iter_mut().filter(|one| one.paragraph == gone) {
            mark.placed = false;
        }
    }

    /// 把这条标记的导入编号换成别的，像接线时填错了那样。
    pub fn renumber(&mut self, mark: usize, which: Which) {
        self.marks[mark].imported.as_mut().unwrap().which = which;
    }

    /// 挪动一段，排到第几段。
    pub fn shift(&mut self, at: usize, to: usize) {
        let moved = self.paragraphs.remove(at);
        self.paragraphs.insert(to, moved);
    }

    pub fn insert(&mut self, at: usize, text: &str) {
        let like = &self.paragraphs[at.saturating_sub(1)];
        let new = Paragraph {
            id: ParagraphId::random(),
            part: like.part,
            level: 0,
            text: text.into(),
            anchors: Vec::new(),
            cell: None,
        };
        self.paragraphs.insert(at, new);
    }

    pub fn mark(&mut self, kind: MarkKind, at: usize, words: &str) -> &mut Mark {
        let paragraph = &self.paragraphs[at];
        let byte = paragraph.text.find(words).expect(words);
        let start = Self::units(&paragraph.text[..byte]);
        self.marks.push(Mark {
            id: MarkId::random(),
            kind,
            state: MarkState::Open,
            paragraph: paragraph.id,
            placed: true,
            start,
            end: start + Self::units(words),
            replacement: None,
            body: None,
            source: MarkSource::Editor,
            at: AT - 10,
            group: None,
            replies: Vec::new(),
            imported: None,
        });
        self.marks.last_mut().unwrap()
    }

    pub fn suggest(&mut self, at: usize, words: &str, replacement: &str) -> &mut Mark {
        let mark = self.mark(MarkKind::Suggestion, at, words);
        mark.replacement = Some(replacement.into());
        mark.source = MarkSource::Model {
            name: "m".into(),
            tier: Some(ModelTier::High),
        };
        mark
    }

    pub fn comment(&mut self, at: usize, words: &str, body: &str) -> &mut Mark {
        let mark = self.mark(MarkKind::Comment, at, words);
        mark.body = Some(body.into());
        mark
    }

    /// 现在稿件各部分的字，空段不算。
    pub fn texts(&self, part: Part) -> Vec<String> {
        self.paragraphs
            .iter()
            .filter(|one| one.part == part && !one.text.is_empty())
            .map(|one| one.text.clone())
            .collect()
    }
}
