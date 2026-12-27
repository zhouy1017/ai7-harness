//! 切块、分窗、范围、放行和抽样。文字全部是自拟的合成内容。

mod blocks;
mod gaps;
mod reading;
mod scopes;

use std::str::FromStr;

use ai7_protocol::{
    ids::{ChapterId, ParagraphId},
    position::Position,
};
use ai7_reading::windows::{Chapter, Paragraph, Role};
use ai7_text::TextRange;

pub(super) fn pid(number: u32) -> ParagraphId {
    ParagraphId::from_str(&format!("00000000-0000-4000-8000-{number:012}")).unwrap()
}

pub(super) fn cid(number: u32) -> ChapterId {
    ChapterId::from_str(&format!("00000000-0000-4000-9000-{number:012}")).unwrap()
}

/// 一本自拟的稿子：每章是 (段号, 是什么, 文字)。
#[derive(Debug, Clone, Default)]
pub(super) struct Draft {
    pub chapters: Vec<Vec<(u32, Role, String)>>,
}

impl Draft {
    pub fn view(&self) -> Vec<Chapter<'_>> {
        self.chapters
            .iter()
            .enumerate()
            .map(|(number, paragraphs)| Chapter {
                id: Some(cid(number as u32)),
                volume: None,
                paragraphs: paragraphs
                    .iter()
                    .map(|(id, role, text)| Paragraph {
                        id: pid(*id),
                        role: *role,
                        text,
                    })
                    .collect(),
            })
            .collect()
    }

    pub fn text_of(&self, at: Position) -> &str {
        let found = self
            .chapters
            .iter()
            .flatten()
            .find(|(id, ..)| pid(*id) == at.paragraph)
            .expect("段号在稿子里");
        TextRange::new(at.start, at.end).slice(&found.2).unwrap()
    }

    pub fn body(&self) -> String {
        self.chapters
            .iter()
            .flatten()
            .map(|(.., text)| text.as_str())
            .collect()
    }
}

/// 一段 `chars` 个字的话，每 20 字一句。
pub(super) fn prose(chars: usize) -> String {
    let mut text = String::new();
    for number in 0..chars {
        text.push(if number % 20 == 19 { '。' } else { '字' });
    }
    text
}

/// 一章若干段，每段 `chars` 字。
pub(super) fn even(first: u32, paragraphs: u32, chars: usize) -> Vec<(u32, Role, String)> {
    (first..first + paragraphs)
        .map(|id| (id, Role::Body, prose(chars)))
        .collect()
}
