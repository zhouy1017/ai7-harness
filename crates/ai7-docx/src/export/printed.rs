//! 打印出来的样子。错误和日志里会打印这些东西，所以只有编号、种类和长度，
//! 没有稿件、批注和署名的字，也没有整个文件。

use std::fmt::{Debug, Formatter, Result};

use ai7_protocol::ops::marks::MarkSource;

use super::{Built, Entry, Imported, Lost, Mark, Paragraph, Reply, Request, Written};

struct Letters(usize);

impl Debug for Letters {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        write!(f, "{} 字", self.0)
    }
}

fn letters(text: &str) -> Letters {
    Letters(text.chars().count())
}

struct Bytes(usize);

impl Debug for Bytes {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        write!(f, "{} 字节", self.0)
    }
}

fn source(from: &MarkSource) -> &'static str {
    match from {
        MarkSource::Editor => "编辑",
        MarkSource::Model { .. } => "模型",
        MarkSource::Author { .. } => "作者",
    }
}

impl Debug for Paragraph {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Paragraph")
            .field("id", &self.id)
            .field("part", &self.part)
            .field("level", &self.level)
            .field("text", &letters(&self.text))
            .field("anchors", &self.anchors.len())
            .field("cell", &self.cell)
            .finish()
    }
}

impl Debug for Mark {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Mark")
            .field("id", &self.id)
            .field("kind", &self.kind)
            .field("state", &self.state)
            .field("paragraph", &self.paragraph)
            .field("placed", &self.placed)
            .field("start", &self.start)
            .field("end", &self.end)
            .field("replacement", &self.replacement.as_deref().map(letters))
            .field("body", &self.body.as_deref().map(letters))
            .field("source", &source(&self.source))
            .field("imported", &self.imported)
            .field("at", &self.at)
            .field("group", &self.group)
            .field("replies", &self.replies)
            .finish()
    }
}

/// 短话的摘要猜得回去，不打印。
impl Debug for Imported {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        self.which.fmt(f)
    }
}

impl Debug for Reply {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Reply")
            .field("author", &letters(&self.author))
            .field("body", &letters(&self.body))
            .field("at", &self.at)
            .finish()
    }
}

impl Debug for Request<'_> {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Request")
            .field("original", &Bytes(self.original.len()))
            .field("parser", &self.parser)
            .field("choice", &self.choice)
            .field("paragraphs", &self.paragraphs.len())
            .field("origins", &self.origins.len())
            .field("marks", &self.marks.len())
            .field("options", &self.options)
            .field("at", &self.at)
            .field("offset", &self.offset)
            .finish()
    }
}

impl Debug for Built {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Built")
            .field("bytes", &Bytes(self.bytes.len()))
            .field("number", &self.number)
            .field("ledger", &self.ledger)
            .field("suggestions", &self.suggestions)
            .field("comments", &self.comments)
            .field("edits", &self.edits)
            .field("left_out", &self.left_out)
            .field("unsaid", &self.unsaid.len())
            .field("lost", &self.lost)
            .finish()
    }
}

impl Debug for Lost {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Lost")
            .field("author", &letters(&self.author))
            .field("body", &letters(&self.body))
            .finish()
    }
}

impl Debug for Entry {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Entry")
            .field("mark", &self.mark)
            .field("paragraph", &self.paragraph)
            .field("comment", &self.comment)
            .field("quote", &letters(&self.quote))
            .field("before", &letters(&self.before))
            .field("after", &letters(&self.after))
            .field("removed", &self.removed.as_deref().map(letters))
            .field("inserted", &self.inserted.as_deref().map(letters))
            .finish()
    }
}

impl Debug for Written {
    fn fmt(&self, f: &mut Formatter<'_>) -> Result {
        f.debug_struct("Written")
            .field("number", &self.number)
            .field("code", &self.code)
            .field("signed_by", &letters(&self.signed_by))
            .field("signed_at", &self.signed_at)
            .finish()
    }
}
