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
//! 反过来就把没存下的说成查过了。[`land`] 自己在一次写入里加标记并记去向。
//!
//! 同样的东西交两次什么也不添，版本号也不动。
//!
//! # 覆盖账怎么数
//!
//! - 细查、通读、本地检查、复审按段数。一段没有自己那一行，就看它那一章的整章结论；都没有是“未核”。
//!   用不着查的段（如复审时没有候选的）要记“跳过”，不记就算没查。空白段不数。
//! - 通读和细查、汇总这三样总是列出来；别的阶段有一行才列。
//! - 跨卷疑点按卷数（有一卷记了就每一卷都要记），没有分卷的和汇总一样整本算一个。
//! - 记的时候的文字和现在的对不上，一律按“改动后未查”。

mod coverage;
mod read;
mod write;

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ManuscriptId, ParagraphId},
    message::{Area, DataVersion},
};
use ai7_store::{digest::Digest, parse, queue::version, unreadable};
use ai7_text::utf16_len;
use rusqlite::Connection;

pub use coverage::{chapters, coverage, gaps};
pub use read::{counts, page};
pub use write::{Batch, Covered, Disposal, NewFinding, Unit, check, cover, dispose, land, record};

/// 稿件里的一段。
struct Para {
    id: ParagraphId,
    /// 第一章以前的是空的。脚注、尾注不知道属于哪一章，算在最后一章。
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

const PARAGRAPHS: &str = "SELECT p.id, p.part, p.place, p.text, c.id, coalesce(c.title, p.text), 0
     FROM paragraphs AS p LEFT JOIN chapters AS c ON c.opens = p.id WHERE p.manuscript = ?1
     UNION ALL
     SELECT id, part, place, text, NULL, NULL, 1 FROM retired_paragraphs WHERE manuscript = ?1";

impl Layout {
    fn read(connection: &Connection, manuscript: ManuscriptId) -> Result<Self, ServiceError> {
        let mut query = connection.prepare_cached(PARAGRAPHS).map_err(unreadable)?;
        let mut rows = query.query([manuscript.to_string()]).map_err(unreadable)?;
        let mut found = Vec::new();
        let mut titles = HashMap::new();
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
            found.push(((part, place, id), chapter, text(3)?, gone));
        }
        found.sort_by_key(|one| one.0);
        let mut current = None;
        let paragraphs: Vec<Para> = found
            .into_iter()
            .map(|((_, _, id), opens, text, gone)| {
                current = opens.or(current);
                Para {
                    id,
                    chapter: current,
                    text,
                    gone,
                }
            })
            .collect();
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

    /// 有在用段落的各章，按稿件先后。空的是第一章以前。
    fn chapters(&self) -> Vec<Option<ChapterId>> {
        let mut seen = HashSet::new();
        self.live()
            .map(|(_, p)| p.chapter)
            .filter(|chapter| seen.insert(*chapter))
            .collect()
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
