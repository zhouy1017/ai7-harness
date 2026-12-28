//! 照着写一份返稿和一本导出账。

use std::collections::HashMap;

use ai7_docx::{
    export::comment_digest,
    import::Exported,
    model::{Anchor, Comment, Document, Inline, Paragraph, Revised, Revision, RevisionKind, Run},
};
use ai7_protocol::ids::{DecisionId, MarkId, ParagraphId};
use ai7_reading::returned::{
    Chapter, Draft, Grade, Held, HeldId, Input, OldParagraph, Report, RevisionOrigin, Row, Sent,
    Span, reconcile,
};
use ai7_text::{TextRange, pair, utf16_len};

pub const EDITOR: &str = "编辑";

#[derive(Clone)]
pub enum Piece {
    Text(String),
    Del(String, String),
    Ins(String, String),
    Start(usize),
    End(usize),
    /// 别人插入、又被另一个人删掉的字。
    Both(String, String, String),
}

pub fn t(text: &str) -> Piece {
    Piece::Text(text.into())
}
pub fn del(by: &str, text: &str) -> Piece {
    Piece::Del(by.into(), text.into())
}
pub fn ins(by: &str, text: &str) -> Piece {
    Piece::Ins(by.into(), text.into())
}

fn revision(document: &mut Document, author: &str, kind: RevisionKind) -> usize {
    document.revisions.push(Revision {
        ids: Vec::new(),
        kind,
        author: Some(author.into()),
        at: None,
    });
    document.revisions.len() - 1
}

/// 由一段一段的片拼出返稿。同一个人紧挨着的几处修订合成一处，和读文件的一样；一个人插入、
/// 另一个人又删掉的各算各的。
pub fn document(paragraphs: &[Vec<Piece>], comments: Vec<Comment>) -> Document {
    let mut document = Document {
        comments,
        ..Default::default()
    };
    for (number, pieces) in paragraphs.iter().enumerate() {
        let mut content = Vec::new();
        // 紧挨着的前一截是谁的哪一处。
        let mut last: Option<(String, usize)> = None;
        for piece in pieces {
            let mut joined = |document: &mut Document, by: &str, kind: RevisionKind| match &last {
                Some((name, one)) if name == by => {
                    let into = &mut document.revisions[*one].kind;
                    if *into != kind {
                        *into = RevisionKind::Replace;
                    }
                    *one
                }
                _ => {
                    let one = revision(document, by, kind);
                    last = Some((by.to_string(), one));
                    one
                }
            };
            let (text, revised) = match piece {
                Piece::Text(text) => {
                    last = None;
                    (text, Revised::default())
                }
                Piece::Del(by, text) => {
                    let deleted = Some(joined(&mut document, by, RevisionKind::Delete));
                    let inserted = None;
                    (text, Revised { inserted, deleted })
                }
                Piece::Ins(by, text) => {
                    let inserted = Some(joined(&mut document, by, RevisionKind::Insert));
                    let deleted = None;
                    (text, Revised { inserted, deleted })
                }
                Piece::Both(inserter, deleter, text) => {
                    let inserted = Some(revision(&mut document, inserter, RevisionKind::Insert));
                    let deleted = Some(revision(&mut document, deleter, RevisionKind::Delete));
                    last = None;
                    (text, Revised { inserted, deleted })
                }
                Piece::Start(one) => {
                    content.push(Inline::Anchor(Anchor::CommentStart(*one)));
                    continue;
                }
                Piece::End(one) => {
                    content.push(Inline::Anchor(Anchor::CommentEnd(*one)));
                    continue;
                }
            };
            content.push(Inline::Text(Run {
                text: text.clone(),
                revised,
                ..Default::default()
            }));
        }
        document.paragraphs.push(Paragraph {
            number: number as u32,
            content,
            ..Default::default()
        });
    }
    document
}

/// 一条批注，三种编号都由 `id` 来。
pub fn comment(id: u32, author: &str, text: &str) -> Comment {
    Comment {
        id: id.to_string(),
        para_id: Some(format!("{id:08X}")),
        durable_id: Some(format!("{id:08X}")),
        parent: None,
        author: Some(author.into()),
        at: None,
        text: text.into(),
        resolved: false,
    }
}

/// 账上的一条批注：`comment` 是导出时写进文件的那一条。
pub fn noted(mark: MarkId, paragraph: ParagraphId, comment: &Comment) -> Row {
    let code = comment.text.rsplit_once('〔').expect("带短号").1;
    Row {
        mark: Some(mark),
        reply: None,
        paragraph,
        comment: Some(Sent {
            code: code.trim_end_matches('〕').into(),
            written: Exported {
                number: comment.id.parse().ok(),
                para_id: comment.para_id.clone(),
                durable_id: comment.durable_id.clone(),
                signed_by: comment.author.clone(),
                digest: comment_digest(&comment.text),
            },
        }),
        quote: String::new(),
        before: String::new(),
        after: String::new(),
        removed: None,
        inserted: None,
    }
}

/// 账上的一条建议：把 `text` 里从第几个字起的 `removed` 换成 `inserted`。
pub fn suggested(
    mark: MarkId,
    paragraph: ParagraphId,
    text: &str,
    from: usize,
    removed: &str,
    inserted: &str,
) -> Row {
    let all: Vec<char> = text.chars().collect();
    let to = from + removed.chars().count();
    Row {
        mark: Some(mark),
        reply: None,
        paragraph,
        comment: None,
        quote: removed.into(),
        before: all[from.saturating_sub(12)..from].iter().collect(),
        after: all[to..all.len().min(to + 12)].iter().collect(),
        removed: Some(removed.into()),
        inserted: Some(inserted.into()),
    }
}

/// `text` 里第几个字起的 `quote`。
pub fn span(paragraph: ParagraphId, text: &str, quote: &str) -> Span {
    let start = utf16_len(&text[..text.find(quote).expect("引文在段里")]);
    Span {
        paragraph,
        range: TextRange::new(start, start + utf16_len(quote)),
        quote: quote.into(),
    }
}

pub fn held(mark: MarkId, at: Span) -> Held {
    Held {
        id: HeldId::Mark(mark),
        at,
        basis: Vec::new(),
    }
}

pub fn agreement(at: Span, basis: Vec<Span>) -> Held {
    Held {
        id: HeldId::Agreement(DecisionId::random()),
        at,
        basis,
    }
}

/// 旧稿、账、上一轮的标记和返稿，走完一遍。
pub struct Case {
    pub ids: Vec<ParagraphId>,
    pub old: Vec<String>,
    pub ledger: Vec<Row>,
    pub held: Vec<Held>,
    pub old_chapters: Vec<Chapter>,
    pub new_chapters: Vec<Chapter>,
    pub grade: Grade,
    /// 导出时用过的署名。
    pub signers: Vec<String>,
}

impl Case {
    pub fn new(old: &[&str]) -> Self {
        Self {
            ids: old.iter().map(|_| ParagraphId::random()).collect(),
            old: old.iter().map(|one| one.to_string()).collect(),
            ledger: Vec::new(),
            held: Vec::new(),
            old_chapters: Vec::new(),
            new_chapters: Vec::new(),
            grade: Grade::Changed,
            signers: vec![EDITOR.to_string()],
        }
    }

    pub fn run(&self, document: &Document) -> (Report, Vec<String>) {
        self.run_confirmed(document, &HashMap::new())
    }

    pub fn run_confirmed(
        &self,
        document: &Document,
        confirmed: &HashMap<usize, RevisionOrigin>,
    ) -> (Report, Vec<String>) {
        let old: Vec<&str> = self.old.iter().map(String::as_str).collect();
        let paragraphs: Vec<OldParagraph<'_>> = self
            .ids
            .iter()
            .zip(&old)
            .map(|(&id, &text)| OldParagraph { id, text })
            .collect();
        let draft = if confirmed.is_empty() {
            Draft::new(document, &paragraphs, &self.ledger, &self.signers)
        } else {
            Draft::with_confirmed(
                document,
                &paragraphs,
                &self.ledger,
                &self.signers,
                confirmed,
            )
        };
        let new: Vec<&str> = draft.texts();
        let pairing = pair(&old, &new);
        let grade = self.grade;
        let input = Input {
            old: &paragraphs,
            old_chapters: &self.old_chapters,
            new_chapters: &self.new_chapters,
            held: &self.held,
            digest: comment_digest,
            grade: &|_, _| grade,
        };
        let report = reconcile(&input, &draft, &pairing);
        assert_eq!(report.comments.len(), document.comments.len());
        assert_eq!(report.revisions.len(), document.revisions.len());
        assert_eq!(report.held.len(), self.held.len());
        (report, new.iter().map(|one| one.to_string()).collect())
    }
}
