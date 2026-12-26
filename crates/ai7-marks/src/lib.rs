//! 原始发现和标记的唯一读写处。
//!
//! 标记记着位置和当时的原文。每次读都拿现在的稿件核一遍，对不上的说成待重定位（`placed` 为假），
//! 不猜它挪到了哪里。写和读的规矩见 [`ai7_manuscript`] 的包文档。
//!
//! 位置有两种读法，只差在整段删掉的标记上：
//!
//! - 给稿面和标记栏的 [`wire`]：页面上没有那一段了，报在原处附近看得见的地方，只能拿来摆。
//! - 库内的 [`get`]、[`page`]：报真正记着的那一段、那几个字。导出、合并、处置都用它，拿附近的位置去
//!   写，标记就挂到了别的段上。

#[cfg(test)]
use ai7_tests as _;

pub mod editor;
pub mod findings;
mod read;
pub mod wire;
mod word;
mod write;

use ai7_protocol::{
    ids::{BundleId, DecisionId, FindingId, ManuscriptId, MarkId, ParagraphId, RoundId},
    message::DataVersion,
    position::Position,
};
use serde::Serialize;

pub use ai7_protocol::ops::marks::{
    MarkKind as Kind, MarkOrigin as Origin, MarkSource as Source, MarkState as State,
    ModelTier as Tier,
};
pub use read::{Counts, Filter, before, counts, decisions, get, page, replies};
pub use word::{Digest, FromWord, Hidden, Imported, ImportedKind, from_word, set_from_word};
pub use write::{add, bundle, change, clash, follow, put_back, recheck, snapshot};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mark {
    pub id: MarkId,
    pub kind: Kind,
    /// `placed` 为假时，是最后一次认得的位置，不能拿来改稿。
    pub position: Position,
    pub placed: bool,
    /// 冲突：接受了另一条建议，这处文字照它改掉了，是哪一条。由 [`clash`] 记下。
    pub conflict: Option<MarkId>,
    /// 当时的原文。
    pub quote: String,
    /// 修改建议才有：换成什么。
    pub replacement: Option<String>,
    pub body: Option<String>,
    pub state: State,
    /// 从哪条原始发现来的。
    pub finding: Option<FindingId>,
    pub round: Option<RoundId>,
    pub source: Source,
    pub bundle: Option<Bundle>,
    /// Unix 秒。
    pub created_at: i64,
}

/// 同一组的标记要一起处置，处置其中一条就是处置整组。两种情形用同一个办法：几处要一起改的建议；
/// 跨几段的一条批注，每段各挂一条。用 [`bundle`] 连起来。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bundle {
    pub id: BundleId,
    /// 跨段批注的第几部分，从 1 起。没有先后的是空的。
    pub place: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AddMarks {
    pub manuscript: ManuscriptId,
    /// 位置是按哪一版“正文与结构”给的。加标记不盖掉别的标记，所以不核标记分区。
    pub text: DataVersion,
    pub marks: Vec<NewMark>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewMark {
    pub id: MarkId,
    pub kind: Kind,
    pub anchor: Anchor,
    /// 修改建议一定要有，别的一定没有。
    pub replacement: Option<String>,
    pub body: Option<String>,
    pub finding: Option<FindingId>,
    pub round: Option<RoundId>,
    pub source: Source,
    /// Unix 秒，空的是现在。
    pub created_at: Option<i64>,
}

/// 标记挂在哪里。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Anchor {
    /// 现在稿件里的位置。原文由程序从稿件里取，位置用不上就不收。
    /// 空的区间没有原文可核，只要还在段内就算对得上。
    At(Position),
    /// 自带当时的原文，如旧库的标记。和现在的稿件对不上，就收成待重定位，不丢。
    Remembered { position: Position, quote: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChangeMarks {
    pub manuscript: ManuscriptId,
    /// 改之前看到的“标记与处置”分区版本。
    pub base: DataVersion,
    pub changes: Vec<MarkChange>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MarkChange {
    /// 换掉种类和内容，批注转为修改建议也用它。
    Rewrite {
        mark: MarkId,
        kind: Kind,
        replacement: Option<String>,
        body: Option<String>,
    },
    /// 重新定位。原文跟着换成新位置上的，冲突也就没有了。`text` 是给位置时看到的“正文与结构”分区版本。
    Place {
        mark: MarkId,
        position: Position,
        text: DataVersion,
    },
    /// 记下编辑的决定。只记决定，不动稿件；接受并应用的，改稿要放在同一次写入里。
    Decide(Decision),
    Reply(Reply),
    /// 删掉标记。对它的决定和回复仍留着。
    Remove(MarkId),
}

/// 编辑对一条标记的一次决定。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub id: DecisionId,
    pub mark: MarkId,
    /// 决定以后的状态。改回 `Open` 就是重新打开。
    pub state: State,
    pub reason: Option<String>,
    /// 改过再接受时，实际写进稿件的文字。
    pub applied: Option<String>,
    /// Unix 秒，写的时候空的是现在，读出来都有。
    pub at: Option<i64>,
}

/// 标记下面的一条回复。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reply {
    /// 是 [`ReplyId`](ai7_protocol::ids::ReplyId) 的写法，别的不收。
    pub id: String,
    pub mark: MarkId,
    /// 署名。
    pub author: String,
    pub body: String,
    /// Unix 秒，写的时候空的是现在，读出来都有。
    pub at: Option<i64>,
}

/// 位置在稿件里现在的文字上还对不对得上。
fn still_there(text: &str, start: u32, end: u32, quote: &str) -> bool {
    ai7_text::TextRange::new(start, end).slice(text) == Ok(quote)
}

fn text_ids(paragraphs: &[ParagraphId]) -> String {
    serde_json::to_string(paragraphs).expect("编号都能写成 JSON")
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use ai7_manuscript::books;
    use ai7_store::{queue::DataDir, shelf::Shelf};

    /// 每个查询都走索引。`json_each` 展开的是参数里的几个段号，不是表。
    ///
    /// 一个书库只有一部稿件，索引只用上了稿件这一列，就等于把整本书的标记都走一遍。只有数数该这样。
    #[test]
    fn no_query_scans_a_whole_table() {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let manuscript = books::create(&shelf, "自拟", &[]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        let store = shelf.book(book);
        let reader = store.read().unwrap();
        let all = [
            crate::read::QUERIES,
            crate::write::QUERIES,
            crate::editor::QUERIES,
            crate::wire::QUERIES,
            crate::word::QUERIES,
        ];
        for sql in all.concat() {
            let mut query = reader
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                .unwrap();
            let mut rows = query.raw_query();
            while let Some(row) = rows.next().unwrap() {
                let step: String = row.get(3).unwrap();
                let fine = !step.starts_with("SCAN") || step.starts_with("SCAN wanted VIRTUAL");
                assert!(fine && !step.contains("AUTOMATIC"), "{step}\n{sql}");
                let whole_book = step.ends_with("(manuscript=?)");
                assert!(!whole_book || sql.contains("count(*)"), "{step}\n{sql}");
            }
        }
    }
}
