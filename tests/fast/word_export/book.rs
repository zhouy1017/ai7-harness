//! 照服务确认导入的做法，从一份 Word 原件搭出“现在的稿件”，再像编辑那样改。

use std::collections::HashMap;

use ai7_docx::{
    export::{Built, ExportOptions, Failed, Mark, Origin, Paragraph, Reply, Request, build},
    import::{self, RevisionChoice},
    model::{Anchor as Model, PARSER},
};
use ai7_protocol::{
    ids::{MarkId, ParagraphId, SourceId},
    ops::{
        manuscript::{Anchor, Anchored, Part},
        marks::{MarkKind, MarkSource, MarkState, ModelTier},
    },
};

/// 2026-12-25 前后的一个时刻。
pub const AT: i64 = 1_798_156_800;

pub struct Book {
    pub original: Vec<u8>,
    pub choice: RevisionChoice,
    pub paragraphs: Vec<Paragraph>,
    pub origins: Vec<Origin>,
    pub marks: Vec<Mark>,
}

impl Book {
    pub fn open(original: Vec<u8>, choice: RevisionChoice) -> Self {
        let mut preview = import::open("稿.docx", &original).unwrap();
        preview.mark_own(&[], ai7_docx::export::comment_digest);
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
            let anchors = one
                .anchors
                .iter()
                .filter_map(|(at, anchor)| {
                    let what = match anchor {
                        Model::Note { part, id } => Anchored::Note {
                            note: notes[&(*part, id.clone())],
                        },
                        Model::Image { source: id } => Anchored::Image {
                            source: id.clone(),
                            original: source,
                        },
                        Model::Other { source } => Anchored::Other {
                            source: source.clone(),
                        },
                        _ => return None,
                    };
                    Some(Anchor { at: *at, what })
                })
                .collect();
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
        for one in &manuscript.suggestions {
            marks.push(Mark {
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
            });
        }
        for one in &manuscript.comments {
            let state = match one.resolved {
                true => MarkState::Resolved,
                false => MarkState::Open,
            };
            marks.push(Mark {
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
                group: None,
                replies: one
                    .replies
                    .iter()
                    .map(|reply| Reply {
                        author: reply.author.clone(),
                        body: reply.body.clone(),
                        at: AT - 50,
                    })
                    .collect(),
            });
        }
        Self {
            original,
            choice,
            paragraphs,
            origins,
            marks,
        }
    }

    pub fn request(&self, options: ExportOptions, at: i64) -> Request<'_> {
        Request {
            original: &self.original,
            parser: PARSER,
            choice: self.choice,
            paragraphs: &self.paragraphs,
            origins: &self.origins,
            marks: &self.marks,
            options,
            at,
        }
    }

    pub fn build(&self, options: ExportOptions) -> Result<Built, Failed> {
        build(&self.request(options, AT), &|| false)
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

    fn units(text: &str) -> u32 {
        text.encode_utf16().count() as u32
    }

    /// 把一段里头一处 `old` 换成 `new`，锚点照服务的做法挪。
    pub fn replace(&mut self, at: usize, old: &str, new: &str) {
        let paragraph = &mut self.paragraphs[at];
        let byte = paragraph.text.find(old).expect(old);
        let start = Self::units(&paragraph.text[..byte]);
        let (end, after) = (start + Self::units(old), start + Self::units(new));
        paragraph.text.replace_range(byte..byte + old.len(), new);
        for anchor in &mut paragraph.anchors {
            anchor.at = match anchor.at {
                one if one <= start => one,
                one if one >= end => one - end + after,
                _ => after,
            };
        }
    }

    /// 在 `before` 前面拆成两段，前一半留原来的号。返回新的那一段。
    pub fn split(&mut self, at: usize, before: &str) -> usize {
        let paragraph = &mut self.paragraphs[at];
        let byte = paragraph.text.find(before).expect(before);
        let cut = Self::units(&paragraph.text[..byte]);
        let rest = paragraph.text.split_off(byte);
        let (front, back): (Vec<_>, Vec<_>) =
            paragraph.anchors.drain(..).partition(|one| one.at <= cut);
        paragraph.anchors = front;
        let new = Paragraph {
            id: ParagraphId::random(),
            text: rest,
            level: 0,
            anchors: back
                .into_iter()
                .map(|one| Anchor {
                    at: one.at - cut,
                    ..one
                })
                .collect(),
            ..paragraph.clone()
        };
        self.paragraphs.insert(at + 1, new);
        at + 1
    }

    /// 和后一段并起来。
    pub fn merge(&mut self, at: usize) {
        let rear = self.paragraphs.remove(at + 1);
        let front = &mut self.paragraphs[at];
        let length = Self::units(&front.text);
        front.text.push_str(&rear.text);
        front
            .anchors
            .extend(rear.anchors.into_iter().map(|one| Anchor {
                at: one.at + length,
                ..one
            }));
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
