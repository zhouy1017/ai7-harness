//! 原始发现和覆盖账：存、数、给页面供数。怎么分窗、哪几章放行、发什么给模型，都不在这里。
//!
//! 发现和标记分开存。找到的用 [`record`] 记下，以后不改；复审答复用 [`check`]，合并、舍弃这些去向用
//! [`dispose`]，要落稿的用 [`land`] 转成标记。查过哪里用 [`cover`]。读的几个函数照协议的
//! [`ops::findings`](ai7_protocol::ops::findings) 给出数据和版本号。
//!
//! # 哪几步要在同一个事务里
//!
//! 写的函数都收一次写入（[`Write`](ai7_store::queue::Write)），自己推进分区版本。一个窗口核验完，
//! [`record`]、[`check`]、[`cover`] 和存盘点放进**同一次写入**：发现记下了而覆盖没记，续审就会重发；
//! 反过来就把没存下的说成查过了。[`land`] 自己在一次写入里加标记并记去向。去向也一样：[`dispose`] 和存盘点
//! 在同一次写入里交，它只和现在的去向比，不认早先记过的。
//!
//! 同样的东西交两次什么也不添，版本号也不动。步骤号都传 `run_steps` 里带任务号的完整编号，复审答复靠它认重放。
//!
//! # 覆盖账怎么数
//!
//! - 细查、通读、本地检查、复审按段数。一段没有自己那一行，就看它那一章的整章结论；都没有是“未核”。记下
//!   整章的结论时，里面各段早先的行一起收掉（见 [`cover`]），之后另记的段照旧盖在整章上面。
//!   用不着查的段（如复审时没有候选的）要记“跳过”，不记就算没查。空白段不数。
//! - 通读和细查、汇总这三样总是列出来；别的阶段有一行才列。
//! - 跨卷疑点按卷数，没有分卷的和汇总一样整本算一个。只算最近一次的分法：记一卷或整本时，和它范围重叠的
//!   旧卷、旧整本一起收掉；同一次交来的互相不收。头尾的章没有了、次序颠倒了的卷不收别的卷。有卷的行而
//!   哪一卷都没包进去的章，挨着的算一处“未核”。分好卷、开始查以前，先给每一卷（不分卷的给整本）记一行
//!   带原因的“未核”：一行都没有的时候，账上看不出还有跨卷疑点要查，任务半路停了，缺口就列不出来。
//! - 记的时候的文字和现在的对不上，一律按“改动后未查”。照现在的文字记过的，不让晚到的旧结果盖掉。

mod coverage;
mod read;
mod write;

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ManuscriptId, ParagraphId},
    message::{Area, DataVersion},
    ops::manuscript::{Anchor, Anchored},
    position::Position,
    work::standard::Quoted,
};
use ai7_store::{digest::Digest, parse, queue::version, unreadable};
use ai7_text::utf16_len;
use rusqlite::Connection;
use serde_json::Value;

use crate::still_there;

pub use coverage::{chapters, coverage, gaps};
pub use read::{counts, page};
pub use write::{Batch, Covered, Disposal, NewFinding, Unit, check, cover, dispose, land, record};

/// 稿件里的一段。
struct Para {
    id: ParagraphId,
    /// 正文、脚注、尾注是 0、1、2。
    part: u8,
    /// 现在在哪一章，空的是第一章以前。脚注、尾注算在引用它的那一章里，一条注有几段的跟着头一段，没有哪里
    /// 引用它的放在最后一章。停用的段按它原处归。
    chapter: Option<ChapterId>,
    text: String,
    /// 停用了。占着原处，不算在覆盖账里。
    gone: bool,
}

/// 现在的稿件，按先后。
struct Layout {
    /// 正文、脚注、尾注。停用的段排在原处。
    paragraphs: Vec<Para>,
    at: HashMap<ParagraphId, usize>,
    /// 章名：没有另起名字的用开头那一段的文字。
    titles: HashMap<ChapterId, String>,
}

const PARAGRAPHS: &str =
    "SELECT p.id, p.part, p.place, p.text, c.id, coalesce(c.title, p.text), 0, p.attrs
     FROM paragraphs AS p LEFT JOIN chapters AS c ON c.opens = p.id WHERE p.manuscript = ?1
     UNION ALL
     SELECT id, part, place, text, NULL, NULL, 1, attrs FROM retired_paragraphs
     WHERE manuscript = ?1";

/// 这一段里引了哪几条注。读不出来的当作没有引。
fn notes_in(attrs: &str) -> Vec<ParagraphId> {
    if !attrs.contains("note") {
        return Vec::new();
    }
    let anchors = serde_json::from_str::<Value>(attrs).ok().and_then(|attrs| {
        serde_json::from_value::<Vec<Anchor>>(attrs.get("anchors")?.clone()).ok()
    });
    let notes = anchors.into_iter().flatten();
    notes
        .filter_map(|anchor| match anchor.what {
            Anchored::Note { note } => Some(note),
            _ => None,
        })
        .collect()
}

/// 一条标记现在记着的位置和原文。
struct Marked {
    at: Position,
    quote: String,
    placed: bool,
}

impl Layout {
    fn read(connection: &Connection, manuscript: ManuscriptId) -> Result<Self, ServiceError> {
        let mut query = connection.prepare_cached(PARAGRAPHS).map_err(unreadable)?;
        let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
        let mut found = Vec::new();
        let mut titles = HashMap::new();
        // 哪条注被哪一段引用。在用的注只看在用的段引不引它，和冻结的稿件一个算法（versions/compare.rs）；
        // 停用的注没有在用的段引它，才看停用的段。
        let mut refers: HashMap<ParagraphId, (ParagraphId, bool)> = HashMap::new();
        while let Some(row) = rows.next().map_err(unreadable)? {
            let text = |at: usize| row.get::<_, String>(at).map_err(unreadable);
            let part = match text(1)?.as_str() {
                "body" => 0,
                "footnote" => 1,
                _ => 2,
            };
            let place: i64 = row.get(2).map_err(unreadable)?;
            let opens: Option<String> = row.get(4).map_err(unreadable)?;
            let chapter = opens.as_deref().map(parse::<ChapterId>).transpose()?;
            if let Some(chapter) = chapter {
                titles.insert(chapter, text(5)?);
            }
            let id: ParagraphId = parse(&text(0)?)?;
            let gone: bool = row.get(6).map_err(unreadable)?;
            for note in notes_in(&text(7)?) {
                if gone {
                    refers.entry(note).or_insert((id, gone));
                } else {
                    refers.insert(note, (id, gone));
                }
            }
            found.push(((part, place, id), chapter, text(3)?, gone));
        }
        found.sort_by_key(|one| one.0);
        let mut current = None;
        // 正文排在前面：走到注的时候，引用它的那一段在哪一章已经知道了。
        let mut of: HashMap<ParagraphId, Option<ChapterId>> = HashMap::new();
        let mut before: Option<(u8, Option<ChapterId>)> = None;
        let mut paragraphs: Vec<Para> = found
            .into_iter()
            .map(|((part, _, id), opens, text, gone)| {
                let chapter = if part == 0 {
                    current = opens.or(current);
                    of.insert(id, current);
                    current
                } else {
                    let referred = refers
                        .get(&id)
                        .filter(|(_, by_retired)| gone || !by_retired)
                        .and_then(|(from, _)| of.get(from))
                        .copied();
                    let follows = before.filter(|one| one.0 == part).map(|one| one.1);
                    let chapter = referred.or(follows).unwrap_or(current);
                    if !gone {
                        before = Some((part, chapter));
                    }
                    chapter
                };
                Para {
                    id,
                    part,
                    chapter,
                    text,
                    gone,
                }
            })
            .collect();
        // 第一章以前的内容全停用了的，原处就是现在的第一章。
        let first = paragraphs.iter().find(|p| !p.gone).and_then(|p| p.chapter);
        let front = paragraphs.iter().any(|p| !p.gone && p.chapter.is_none());
        if !front && first.is_some() {
            for p in paragraphs.iter_mut().filter(|p| p.chapter.is_none()) {
                p.chapter = first;
            }
        }
        let at = paragraphs.iter().enumerate().map(|(at, p)| (p.id, at));
        Ok(Self {
            at: at.collect(),
            paragraphs,
            titles,
        })
    }

    fn get(&self, id: ParagraphId) -> Option<&Para> {
        self.at.get(&id).map(|at| &self.paragraphs[*at])
    }

    /// 在用的段，连同它在 [`Self::paragraphs`] 里的位置。
    fn live(&self) -> impl Iterator<Item = (usize, &Para)> {
        self.paragraphs.iter().enumerate().filter(|(_, p)| !p.gone)
    }

    /// 每一章里在用的段（连空段），是它们在 [`Self::paragraphs`] 里的位置：先正文，再脚注、尾注。
    fn within(&self) -> HashMap<Option<ChapterId>, Vec<usize>> {
        let mut within: HashMap<_, Vec<usize>> = HashMap::new();
        for (at, p) in self.live() {
            within.entry(p.chapter).or_default().push(at);
        }
        within
    }

    /// 这几段现在的文字合起来的摘要。
    fn digest(&self, all: &[usize]) -> [u8; 32] {
        digest_over(all.iter().map(|at| self.paragraphs[*at].text.as_str()))
    }

    /// 全书在用的段：全部正文，再全部脚注，再全部尾注。
    fn everything(&self) -> Vec<usize> {
        self.live().map(|(at, _)| at).collect()
    }

    /// 有在用段落的各章，按稿件先后。空的是第一章以前。
    fn chapters(&self) -> Vec<Option<ChapterId>> {
        let mut seen = HashSet::new();
        self.live()
            .map(|(_, p)| p.chapter)
            .filter(|chapter| seen.insert(*chapter))
            .collect()
    }

    /// 引文现在在哪里。
    ///
    /// 落了稿、标记还对得上的，用标记现在的段、起止和原文：标记是跟着改稿挪的。别的照找到时的位置核一遍，
    /// 对不上而引文在那一段里只有一处的用那一处；再不然原样交回，说的是早先的位置。
    fn current(&self, seen: Quoted, mark: Option<&Marked>) -> Quoted {
        if let Some(mark) = mark.filter(|mark| mark.placed)
            && self.get(mark.at.paragraph).is_some_and(|there| {
                !there.gone && still_there(&there.text, mark.at.start, mark.at.end, &mark.quote)
            })
        {
            return Quoted {
                at: mark.at,
                quote: mark.quote.clone(),
            };
        }
        let Some(there) = self.get(seen.at.paragraph) else {
            return seen;
        };
        let (text, quote) = (&there.text, seen.quote.as_str());
        if quote.is_empty() || still_there(text, seen.at.start, seen.at.end, quote) {
            return seen;
        }
        let Some(first) = text.find(quote) else {
            return seen;
        };
        let next = first + text[first..].chars().next().map_or(1, char::len_utf8);
        if text[next..].contains(quote) {
            return seen;
        }
        let start = utf16_len(&text[..first]);
        Quoted {
            at: Position {
                paragraph: seen.at.paragraph,
                start,
                end: start + utf16_len(quote),
            },
            quote: seen.quote,
        }
    }

    /// 整段。
    fn end_of(&self, at: usize) -> u32 {
        utf16_len(&self.paragraphs[at].text)
    }
}

/// 一段文字的摘要，和库里的 `ai7_digest(text)` 一样。
fn digest_of(text: &str) -> [u8; 32] {
    Digest::default().text(text).done()
}

/// 整章、整卷、整本的：里面各段的摘要依次再算一遍。
fn digest_over<'a>(texts: impl IntoIterator<Item = &'a str>) -> [u8; 32] {
    texts
        .into_iter()
        .fold(Digest::default(), |all, text| all.hash(&digest_of(text)))
        .done()
}

/// 这几个分区的版本之和。
fn versions(connection: &Connection, areas: &[Area]) -> Result<DataVersion, ServiceError> {
    let mut sum = 0;
    for area in areas {
        sum += version(connection, None, *area)?.0;
    }
    Ok(DataVersion(sum))
}

/// 去向是这几种的，哪种看法里都没有，覆盖账也不再管它。
macro_rules! live {
    () => {
        "f.fate NOT IN ('merged', 'dropped', 'withdrawn')"
    };
}
use live;

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use ai7_manuscript::books;
    use ai7_store::{queue::DataDir, shelf::Shelf};

    use super::*;

    #[test]
    fn digests_match_the_ones_the_database_makes() {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let manuscript = books::create(&shelf, "自拟", &[]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        let store = shelf.book(book);
        let both: (Vec<u8>, Vec<u8>) = store
            .run(|write| {
                write
                    .query_row(
                        "SELECT ai7_digest('渡口'), ai7_digest(ai7_digest('渡'), ai7_digest('口'))",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .map_err(ai7_store::not_written)
            })
            .unwrap();
        assert_eq!(both.0, digest_of("渡口"));
        assert_eq!(both.1, digest_over(["渡", "口"]));
        assert_ne!(both.1, digest_over(["渡口"]));
    }

    /// 按号、按发现查的几处不能把整张表走一遍。整本列出、整本数数的那几个本来就要走全。
    #[test]
    fn lookups_by_key_use_an_index() {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let manuscript = books::create(&shelf, "自拟", &[]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        let store = shelf.book(book);
        let reader = store.read().unwrap();
        for sql in write::LOOKUPS {
            let mut query = reader
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                .unwrap();
            let mut rows = query.raw_query();
            while let Some(row) = rows.next().unwrap() {
                let step: String = row.get(3).unwrap();
                assert!(
                    !step.starts_with("SCAN") && !step.contains("AUTOMATIC"),
                    "{step}\n{sql}"
                );
            }
        }
    }
}
