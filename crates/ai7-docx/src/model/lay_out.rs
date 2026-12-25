//! 按一种读法，把原件的段落排成稿件里的段落。
//!
//! 导入、导出和自检都用这一份：两边数的位置才对得上。

use ai7_text::utf16_len;

use super::{Anchor, Document, Inline, Paragraph, Part, Revised, TableCell};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum View {
    /// 修订全部采纳。
    Clean,
    /// 修订一处也不采纳。
    Original,
}

impl View {
    fn keeps(self, revised: Revised) -> bool {
        match self {
            Self::Clean => revised.deleted.is_none(),
            Self::Original => revised.inserted.is_none(),
        }
    }
}

/// 稿件里的一段。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Laid {
    pub part: Part,
    pub place: Place,
    /// 有字留下的是原件的哪几段，是 [`Document::paragraphs`] 里的第几个，按先后。通常只有一个。
    pub from: Vec<usize>,
    pub level: u32,
    /// 在哪个表格的哪一格。
    pub cell: Option<TableCell>,
    pub text: String,
    /// 在第几个 UTF-16 码元以前，按位置排；同一个位置的照原件的先后。
    pub anchors: Vec<(u32, Anchor)>,
}

/// 在原件里的位置，存进稿次，返稿和导出靠它找回来。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Place {
    /// 这一部分里的第几个 `w:p`。几段连成的，是有字留下的头一段。
    pub number: u32,
    /// 太长、拆成几截导入的，这是第几截，从 1 数起。排出来的都是 1，要拆由导入来拆。
    pub piece: u32,
    /// 从排好的那一段的第几个 UTF-16 码元起。
    pub starts_at: u32,
}

impl Document {
    /// 没有字也没有锚点的段不要。只有锚点的留着，如单独一张图，导出时才知道它在哪里。
    pub fn lay_out(&self, view: View) -> Vec<Laid> {
        let mut all = Vec::new();
        let mut open: Option<Laid> = None;
        for (nth, paragraph) in self.paragraphs.iter().enumerate() {
            // 段落标记没有了，就和后一段连成一段；不同的注、不同的格子各是各的，连不起来。
            let continues = open.as_ref().is_some_and(|laid| {
                let before = &self.paragraphs[laid.from[laid.from.len() - 1]];
                (before.part, &before.note, before.cell)
                    == (paragraph.part, &paragraph.note, paragraph.cell)
            });
            if !continues {
                all.extend(open.take());
            }
            let laid = open.get_or_insert_with(|| Laid {
                part: paragraph.part,
                place: Place {
                    number: paragraph.number,
                    piece: 1,
                    starts_at: 0,
                },
                from: Vec::new(),
                level: 0,
                cell: paragraph.cell,
                text: String::new(),
                anchors: Vec::new(),
            });
            laid.take(nth, paragraph, view);
            if view.keeps(paragraph.mark) {
                all.extend(open.take());
            }
        }
        all.extend(open);
        // 只有自动编号、没打字的标题照样是一段，不然那一章就没了：套了标题样式的，
        // 和编号本身就是章名的（“第%1章”）。
        all.retain(|laid| {
            let numbered = |&at: &usize| {
                let paragraph = &self.paragraphs[at];
                let number = paragraph.numbering.as_deref();
                view.keeps(paragraph.mark)
                    && number.is_some_and(|number| laid.level > 0 || names_a_chapter(number))
            };
            !laid.text.is_empty() || !laid.anchors.is_empty() || laid.from.iter().any(numbered)
        });
        all
    }
}

/// 这个编号写出来像不像章名：“第一章”“第3回”“卷二”。
fn names_a_chapter(number: &str) -> bool {
    let number = number.trim();
    number.starts_with('卷')
        || number.starts_with('第') && number.contains(['章', '回', '节', '卷', '部', '篇'])
}

impl Laid {
    fn take(&mut self, nth: usize, paragraph: &Paragraph, view: View) {
        // 前面的几段一个字也没有留下，这一段就从自己算起。
        if self.text.is_empty() && self.anchors.is_empty() {
            self.from.clear();
            self.place.number = paragraph.number;
        }
        self.from.push(nth);
        // 格式记在段落标记上，留下来的是最后一个标记。
        self.level = paragraph.level;
        for inline in &paragraph.content {
            match inline {
                Inline::Text(run) if view.keeps(run.revised) => self.text.push_str(&run.text),
                Inline::Text(_) => {}
                // 所在的字没有了，锚点停在那里，不丢。
                Inline::Anchor(anchor) => {
                    self.anchors.push((utf16_len(&self.text), anchor.clone()));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DELETED: Revised = Revised {
        inserted: None,
        deleted: Some(0),
    };
    const INSERTED: Revised = Revised {
        inserted: Some(0),
        deleted: None,
    };

    fn text(text: &str, revised: Revised) -> Inline {
        Inline::Text(super::super::Run {
            text: text.into(),
            revised,
            ..Default::default()
        })
    }

    fn paragraph(number: u32, content: Vec<Inline>, mark: Revised) -> Paragraph {
        Paragraph {
            number,
            content,
            mark,
            level: number,
            ..Default::default()
        }
    }

    fn texts(laid: &[Laid]) -> Vec<(&str, u32, u32)> {
        let each = laid.iter();
        each.map(|one| (&*one.text, one.place.number, one.level))
            .collect()
    }

    /// 和 `tests/fixtures09/word/expected.json` 里的 `clean`、`original` 是一回事：
    /// 替换、合并段落、插入整段、删除整段、空段。
    #[test]
    fn both_readings_come_from_one_document() {
        let plain = Revised::default();
        let document = Document {
            paragraphs: vec![
                paragraph(
                    0,
                    vec![
                        text("看了看𠮷", plain),
                        Inline::Anchor(Anchor::CommentStart(0)),
                        text("表", DELETED),
                        text("怀表", INSERTED),
                        Inline::Anchor(Anchor::CommentEnd(0)),
                        text("。", plain),
                    ],
                    plain,
                ),
                paragraph(1, vec![text("他点起一袋烟，", plain)], DELETED),
                paragraph(2, vec![text("等船都回来。", plain)], plain),
                paragraph(3, vec![text("多余的。", DELETED)], DELETED),
                paragraph(4, vec![], plain),
                paragraph(5, vec![text("孩子们跑过来。", INSERTED)], INSERTED),
                paragraph(6, vec![text("气味还在。", plain)], plain),
            ],
            ..Default::default()
        };
        let clean = document.lay_out(View::Clean);
        assert_eq!(
            texts(&clean),
            [
                ("看了看𠮷怀表。", 0, 0),
                ("他点起一袋烟，等船都回来。", 1, 2),
                ("孩子们跑过来。", 5, 5),
                ("气味还在。", 6, 6),
            ]
        );
        assert_eq!(clean[1].from, [1, 2]);
        let original = document.lay_out(View::Original);
        assert_eq!(
            texts(&original),
            [
                ("看了看𠮷表。", 0, 0),
                ("他点起一袋烟，", 1, 1),
                ("等船都回来。", 2, 2),
                ("多余的。", 3, 3),
                ("气味还在。", 6, 6),
            ]
        );
        // 同一条批注，两种读法里范围各自量。
        let span = |laid: &Laid| [laid.anchors[0].0, laid.anchors[1].0];
        assert_eq!(span(&clean[0]), [5, 7]);
        assert_eq!(span(&original[0]), [5, 6]);
    }

    /// 一格里最后一段的标记删掉了，字也不会跑进后一格。
    #[test]
    fn cells_never_run_into_each_other() {
        let cell = |column| TableCell {
            table: 0,
            rows: 1,
            columns: 2,
            row: 0,
            column,
            row_span: 1,
            column_span: 1,
        };
        let within = |number, column, words, mark| Paragraph {
            cell: Some(cell(column)),
            ..paragraph(number, vec![text(words, Revised::default())], mark)
        };
        let document = Document {
            paragraphs: vec![
                within(0, 0, "年", DELETED),
                within(1, 0, "份", DELETED),
                within(2, 1, "事", DELETED),
                paragraph(3, vec![text("表外", Revised::default())], DELETED),
            ],
            ..Default::default()
        };
        let clean = document.lay_out(View::Clean);
        let found: Vec<_> = clean.iter().map(|one| (&*one.text, one.cell)).collect();
        let expected = [
            ("年份", Some(cell(0))),
            ("事", Some(cell(1))),
            ("表外", None),
        ];
        assert_eq!(found, expected);
    }

    #[test]
    fn notes_never_run_into_each_other_and_a_lone_picture_stays() {
        let note = |number, id: &str, mark| Paragraph {
            part: Part::Footnote,
            note: Some(id.into()),
            ..paragraph(number, vec![text(id, Revised::default())], mark)
        };
        let picture = Inline::Anchor(Anchor::Image {
            source: "rId5".into(),
        });
        let document = Document {
            paragraphs: vec![
                paragraph(0, vec![picture], Revised::default()),
                note(0, "2", DELETED),
                note(1, "3", DELETED),
            ],
            ..Default::default()
        };
        let clean = document.lay_out(View::Clean);
        assert_eq!(texts(&clean), [("", 0, 0), ("2", 0, 0), ("3", 1, 1)]);
    }
}
