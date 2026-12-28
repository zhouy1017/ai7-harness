//! 段落，和段落里的一处属于叙述、对白、引文、诗词还是人名。

use std::ops::Range;

use ai7_protocol::ids::{ChapterId, ParagraphId};

/// 段落本身的样子，由调用方按稿件的样式给。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Form {
    #[default]
    Prose,
    Heading,
    Quotation,
    Verse,
    Note,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    pub id: ParagraphId,
    /// 空的是不知道在哪一章；这时标题段当作分界。
    pub chapter: Option<ChapterId>,
    pub form: Form,
    pub text: String,
}

/// 一处写法在什么里面。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Context {
    Narration,
    Dialogue,
    Quotation,
    Verse,
    Name,
}

/// 一段里引号括起来的部分和它是什么。里面的引号跟着最外层走。
#[derive(Debug, Clone, Default)]
pub(crate) struct Spans {
    quoted: Vec<(Range<usize>, Context)>,
    whole: Option<Context>,
}

impl Spans {
    pub fn at(&self, byte: usize) -> Context {
        if let Some(whole) = self.whole {
            return whole;
        }
        self.quoted
            .iter()
            .find(|(range, _)| range.contains(&byte))
            .map_or(Context::Narration, |(_, context)| *context)
    }

    /// 这一段实际有哪些语境。整段有样式时和 at 一样，以整段为准。
    pub fn contexts(&self, text: &str) -> Vec<Context> {
        if let Some(whole) = self.whole {
            return vec![whole];
        }
        let mut contexts = Vec::new();
        let mut end = 0;
        let mut narration = false;
        for (range, context) in &self.quoted {
            narration |= !text[end..range.start].trim().is_empty();
            if !contexts.contains(context) {
                contexts.push(*context);
            }
            end = range.end;
        }
        if narration || !text[end..].trim().is_empty() {
            contexts.push(Context::Narration);
        }
        contexts
    }

    pub fn has(&self, context: Context) -> bool {
        self.whole == Some(context) || self.quoted.iter().any(|(_, one)| *one == context)
    }
}

pub(crate) const OPENERS: [char; 4] = ['“', '‘', '「', '『'];

pub(crate) fn closer_of(opener: char) -> char {
    match opener {
        '“' => '”',
        '‘' => '’',
        '「' => '」',
        '『' => '』',
        '（' => '）',
        '《' => '》',
        '〈' => '〉',
        '【' => '】',
        '〔' => '〕',
        other => other,
    }
}

pub(crate) fn spans(paragraph: &Paragraph) -> Spans {
    let text = paragraph.text.as_str();
    let whole = match paragraph.form {
        Form::Quotation => Some(Context::Quotation),
        Form::Verse => Some(Context::Verse),
        _ if is_verse(text) => Some(Context::Verse),
        _ => None,
    };
    let mut quoted = Vec::new();
    let mut open: Vec<(usize, char)> = Vec::new();
    for (at, one) in text.char_indices() {
        if OPENERS.contains(&one) {
            open.push((at, one));
        } else if matches!(one, '”' | '’' | '」' | '』') {
            match open
                .iter()
                .rposition(|(_, opener)| closer_of(*opener) == one)
            {
                Some(nth) => {
                    let (start, _) = open[nth];
                    open.truncate(nth);
                    if open.is_empty() {
                        let end = at + one.len_utf8();
                        quoted.push((start..end, kind(text, start, end)));
                    }
                }
                // 上一段开的引号在这一段收。
                None if open.is_empty() && quoted.is_empty() => {
                    let end = at + one.len_utf8();
                    quoted.push((0..end, kind(text, 0, end)));
                }
                None => {}
            }
        }
    }
    if let Some(&(start, _)) = open.first() {
        quoted.push((start..text.len(), kind(text, start, text.len())));
    }
    Spans { quoted, whole }
}

/// 引号里是对白、引来的话和词，还是诗词。
fn kind(text: &str, start: usize, end: usize) -> Context {
    let inner = text[start..end]
        .trim_start_matches(OPENERS)
        .trim_end_matches(['”', '’', '」', '』']);
    if is_verse(inner) {
        return Context::Verse;
    }
    let before = text[..start].trim_end_matches(['：', '，', ':', ',', ' ', '\u{3000}']);
    let said = before
        .chars()
        .next_back()
        .is_some_and(|last| "道说問问笑喊叫答嚷喝骂想".contains(last));
    let sentence = inner.ends_with(['。', '！', '？', '…', '—', '~', '～']);
    if said || sentence {
        Context::Dialogue
    } else {
        Context::Quotation
    }
}

/// 整齐的五言、七言：至少两句，句数成双，字数一样。认不出长短句的词。
pub(crate) fn is_verse(text: &str) -> bool {
    let lines: Vec<usize> = text
        .split(['，', '。', '？', '！', '；', '\n'])
        .map(|one| one.trim().chars().count())
        .filter(|count| *count > 0)
        .collect();
    lines.len() >= 2
        && lines.len().is_multiple_of(2)
        && matches!(lines[0], 5 | 7)
        && lines.iter().all(|one| *one == lines[0])
}
