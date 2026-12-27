//! 定审阅标准时抽哪几段给模型看。
//!
//! 开头、结尾、落款、引文集中处、体裁和全书多数不同的地方各有自己的份额，再从全书各处取。
//! 只看文字本身，不掷骰子，同一本书每次取的一样。

use std::collections::BTreeSet;

use ai7_protocol::position::Position;
use ai7_text::{TextRange, clusters};

use super::{
    Chapter, Paragraph, contiguous, count, position,
    tuning::{
        CLASSICAL_PER_MILLE, QUOTED_SPAN, SAMPLE_EACH, SAMPLE_ENDING, SAMPLE_OPENING,
        SAMPLE_OTHER_GENRE, SAMPLE_PARTS, SAMPLE_PLACES, SAMPLE_QUOTED, SAMPLE_SIGNATURES,
        SIGNATURE_CHARS, VERSE_CHARS, VERSE_LINES,
    },
};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Sample {
    /// 按稿件先后。
    pub at: Vec<Position>,
    pub chars: u32,
}

struct Taking<'a, 'b> {
    paragraphs: Vec<&'b Paragraph<'a>>,
    taken: BTreeSet<usize>,
    out: Vec<(usize, Position)>,
    chars: u32,
}

impl Taking<'_, '_> {
    /// 取这一段开头或末尾的一截，不超过 `most` 字，返回取了多少字。
    fn take(&mut self, number: usize, most: u32, tail: bool) -> u32 {
        if self.taken.contains(&number) {
            return 0;
        }
        let paragraph = self.paragraphs[number];
        let mut all: Vec<(TextRange, &str)> =
            contiguous(paragraph.text, clusters(paragraph.text)).collect();
        if tail {
            all.reverse();
        }
        let most = most.min(SAMPLE_EACH);
        let mut held = 0;
        let mut at: Option<TextRange> = None;
        for (one, piece) in all {
            // 段首空白不算字数。
            let blank = !tail && held == 0 && piece.trim().is_empty();
            let chars = if blank {
                0
            } else {
                u32::try_from(piece.chars().count()).unwrap_or(u32::MAX)
            };
            if held + chars > most {
                break;
            }
            held += chars;
            at = Some(at.map_or(one, |at| {
                TextRange::new(at.start.min(one.start), at.end.max(one.end))
            }));
        }
        if let Some(at) = at.filter(|_| held > 0) {
            self.taken.insert(number);
            self.out.push((number, position(paragraph.id, at)));
            self.chars += held;
        }
        held
    }

    /// 依次取，直到这一份额用完。
    fn run(&mut self, numbers: impl IntoIterator<Item = usize>, share: u32, tail: bool) {
        let mut left = share;
        for number in numbers {
            if left == 0 {
                break;
            }
            left -= self.take(number, left, tail);
        }
    }

    /// 一类地方太多时隔开取，头尾都在。
    fn spread(&mut self, numbers: &[usize], share: u32) {
        let fits = (share / SAMPLE_EACH.min(share).max(1)).max(2) as usize;
        let chars: u32 = numbers
            .iter()
            .map(|&at| count(self.paragraphs[at].text).min(SAMPLE_EACH))
            .sum();
        if chars <= share || numbers.len() <= fits {
            self.run(numbers.iter().copied(), share, false);
            return;
        }
        let picked: Vec<usize> = (0..fits)
            .map(|step| numbers[step * (numbers.len() - 1) / (fits - 1)])
            .collect();
        let each = share / fits as u32;
        for number in picked {
            self.take(number, each, false);
        }
    }
}

pub fn sample(chapters: &[Chapter<'_>]) -> Sample {
    let paragraphs: Vec<_> = chapters
        .iter()
        .flat_map(|chapter| &chapter.paragraphs)
        .filter(|one| !one.text.trim().is_empty())
        .collect();
    let many = paragraphs.len();
    let signatures: Vec<usize> = (0..many)
        .filter(|&at| signature(paragraphs[at].text))
        .collect();
    let mut quoted: Vec<(u32, usize)> = (0..many)
        .map(|at| (quoting(paragraphs[at].text), at))
        .filter(|&(score, _)| score > 0)
        .collect();
    quoted.sort_by_key(|&(score, at)| (std::cmp::Reverse(score), at));
    let other = other_genre(&paragraphs);
    let mut taking = Taking {
        paragraphs,
        taken: BTreeSet::new(),
        out: Vec::new(),
        chars: 0,
    };
    taking.run(0..many, SAMPLE_OPENING, false);
    taking.run((0..many).rev(), SAMPLE_ENDING, true);
    taking.spread(&signatures, SAMPLE_SIGNATURES);
    taking.run(quoted.into_iter().map(|(_, at)| at), SAMPLE_QUOTED, false);
    // 每一处体裁不同的地方先各取开头一段，有余再取别的。
    let starts: Vec<usize> = other
        .iter()
        .enumerate()
        .filter(|&(at, &number)| at == 0 || other[at - 1] + 1 != number)
        .map(|(_, &number)| number)
        .collect();
    let before = taking.chars;
    taking.spread(&starts, SAMPLE_OTHER_GENRE);
    let left = SAMPLE_OTHER_GENRE.saturating_sub(taking.chars - before);
    taking.run(other, left, false);
    let each = SAMPLE_PLACES / SAMPLE_PARTS as u32;
    for part in 0..SAMPLE_PARTS {
        let range = many * part / SAMPLE_PARTS..many * (part + 1) / SAMPLE_PARTS;
        taking.run(range, each, false);
    }
    taking.out.sort_by_key(|&(number, _)| number);
    Sample {
        chars: taking.chars,
        at: taking.out.into_iter().map(|(_, at)| at).collect(),
    }
}

/// 落款：很短的一段，写着出处、署名或者年月。
fn signature(text: &str) -> bool {
    let text = text.trim();
    if count(text) > SIGNATURE_CHARS {
        return false;
    }
    let dated = text.char_indices().any(|(at, c)| {
        c == '年'
            && text[..at]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_digit() || "〇○零一二三四五六七八九十元".contains(c))
    });
    dated && !text.contains(['“', '「', '！', '？'])
        || ["——", "──", "原载", "（原载", "录自", "选自"]
            .iter()
            .any(|start| text.starts_with(start))
}

/// 引了多少别处的话：引号里的长串字数，加书名号。短对话不算。
fn quoting(text: &str) -> u32 {
    let mut score = 0;
    let (mut depth, mut inside) = (0_u32, 0);
    for c in text.chars() {
        match c {
            '“' | '「' | '『' => depth += 1,
            '”' | '」' | '』' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    if inside >= QUOTED_SPAN {
                        score += inside;
                    }
                    inside = 0;
                }
            }
            '《' => score += QUOTED_SPAN,
            _ if depth > 0 => inside += 1,
            _ => {}
        }
    }
    score
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Genre {
    Plain,
    Classical,
    Verse,
}

/// 体裁和全书多数不一样的段。
fn other_genre(paragraphs: &[&Paragraph<'_>]) -> Vec<usize> {
    let line = |text: &str| {
        let chars = count(text);
        (4..=VERSE_CHARS).contains(&chars) && !text.contains(['“', '”', '「', '」', '：'])
    };
    let mut genres: Vec<Genre> = paragraphs
        .iter()
        .map(|one| {
            let chars = count(one.text);
            let particles = one
                .text
                .chars()
                .filter(|c| "之乎者也矣焉哉曰".contains(*c))
                .count();
            if chars >= 10 && particles as u32 * 1000 >= chars * CLASSICAL_PER_MILLE {
                Genre::Classical
            } else {
                Genre::Plain
            }
        })
        .collect();
    let mut at = 0;
    for run in paragraphs.chunk_by(|left, right| line(left.text) && line(right.text)) {
        if run.len() >= VERSE_LINES {
            genres[at..at + run.len()].fill(Genre::Verse);
        }
        at += run.len();
    }
    let weight = |genre| -> u64 {
        genres
            .iter()
            .zip(paragraphs)
            .filter(|&(&one, _)| one == genre)
            .map(|(_, one)| u64::from(count(one.text)))
            .sum()
    };
    let most = [Genre::Classical, Genre::Verse]
        .into_iter()
        .fold(Genre::Plain, |most, one| {
            if weight(one) > weight(most) {
                one
            } else {
                most
            }
        });
    (0..genres.len()).filter(|&at| genres[at] != most).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signatures_and_quotations_are_recognised() {
        assert!(signature("　　一九三六年五月于上海"));
        assert!(signature("——节自某书"));
        assert!(!signature("那年春天，他走了。"));
        assert!(!signature("他问：“一九三六年？”"));
        assert_eq!(quoting("他说：“走吧。”"), 0);
        assert!(quoting("他引道：“这是一段很长很长的别处的话，一直说到这里为止。”") > 0);
        assert!(quoting("《书名》") > 0);
    }
}
