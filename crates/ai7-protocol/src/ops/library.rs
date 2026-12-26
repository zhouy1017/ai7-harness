//! 书目和人物。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    ids::{BookId, ManuscriptId, PersonId, SeriesId},
    message::DataVersion,
    page::Cursor,
};

/// 取一页书目。应答里的版本号是书目分区的，书增减、改名都会变。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadBooks {
    /// 书名、作者、责编（包括以前用过的名字）、书系里有这几个字的。空的是全部。
    pub search: Option<String>,
    /// 筛选。和搜索一起给，两样都要符合。
    pub filter: BookFilter,
    pub order: BookOrder,
    /// 要在用的，还是删掉以后还能恢复的。
    pub shelf: BookShelf,
    pub after: Option<Cursor>,
}

/// 只要符合的书，给了几项就都要符合。空的是不筛。能选的从 `library.credits` 和 `library.series` 取。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BookFilter {
    pub author: Option<Credited>,
    pub editor: Option<Credited>,
    pub series: Option<SeriesId>,
}

/// 书目上署着的一个名字。同名的两个人是两条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "by", rename_all = "snake_case")]
pub enum Credited {
    Person {
        person: PersonId,
    },
    /// 旧版带来、还没拆成人的那一段文字，一字不差。拆成人的书不再算在里面。
    Text {
        text: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum BookOrder {
    /// 最近处理过的在前。
    #[default]
    Recent,
    /// 按书名的拼音。数字、英文开头的在前。
    Title,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum BookShelf {
    #[default]
    InUse,
    Removed,
}

/// 书目里的一本书。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BookSummary {
    pub id: BookId,
    pub manuscript: ManuscriptId,
    pub info: BookInfo,
    pub series_name: Option<String>,
    /// 作者和责编的名字，各按先后。旧版带来、还没拆成人的，是原来那一段文字。
    pub authors: Vec<String>,
    pub editors: Vec<String>,
    /// 正文的字数和段数。空的是还没数过。
    pub characters: Option<u32>,
    pub paragraphs: Option<u32>,
    /// 现在是第几稿，和字数一起数。空的是还没数过，或者没有收过稿。
    pub round: Option<u32>,
    /// 最近处理时间，Unix 秒。
    pub touched_at: i64,
}

/// 书目上编辑能改的。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BookInfo {
    pub title: String,
    /// 出版社自己编的书号，不是 ISBN。
    pub number: Option<String>,
    pub series: Option<SeriesId>,
    pub volume: Option<u32>,
    pub stage: Option<BookStage>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum BookStage {
    Editing,
    Published,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadBook {
    pub book: BookId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BookDetail {
    pub summary: BookSummary,
    pub people: Vec<BookPerson>,
    /// 旧版带来的两段原文，拆成人以后就没有了。
    pub credits: Option<BookCredits>,
    pub created_at: i64,
}

/// 谁在这本书里担任什么，按先后。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BookPerson {
    pub person: PersonId,
    pub name: String,
    pub role: PersonRole,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum PersonRole {
    Author,
    /// 责编。
    Editor,
    Proofreader,
    /// 美编。
    Designer,
    Translator,
    /// 外审专家。
    Reviewer,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BookCredits {
    pub authors: String,
    pub editors: String,
}

/// 新建一本还没有稿件内容的书。编号由发起方定，同一个号再来一次不会多建一本，书目和人照后来的改好。
/// 建书动两个库和文件，不是一次写入，所以是办事。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct CreateBook {
    pub book: BookId,
    pub manuscript: ManuscriptId,
    pub info: BookInfo,
    pub people: Vec<BookPerson>,
}

/// 改书目信息，整份换掉。`people` 里没见过的人就加上，见过的按现在的名字，不在这里改名。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ChangeBook {
    pub base: DataVersion,
    pub book: BookId,
    pub info: BookInfo,
    pub people: Vec<BookPerson>,
}

/// 改人名。以前的名字仍搜得到。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct RenamePerson {
    pub base: DataVersion,
    pub person: PersonId,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadPeople {
    /// 现在或以前的名字里有这几个字的。空的是全部。
    pub search: Option<String>,
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Person {
    pub id: PersonId,
    pub name: String,
    pub former_names: Vec<String>,
    /// 参与了几本书。
    pub books: u32,
}

/// 在用的书上署着哪些作者，或者哪些责编，供筛选时选。按名字排，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadCredits {
    pub role: CreditRole,
    pub after: Option<Cursor>,
}

/// 能按哪一种人筛选。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum CreditRole {
    Author,
    Editor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Credit {
    pub who: Credited,
    pub name: String,
    /// 有几本在用的书。
    pub books: u32,
}

/// 有哪些书系，按名字排，一次一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReadSeries {
    pub after: Option<Cursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Series {
    pub id: SeriesId,
    pub name: String,
    /// 有几本在用的书。
    pub books: u32,
}

/// 删掉一本书，或者把它找回来。删掉的还能恢复，内容都在。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ShelveBook {
    pub base: DataVersion,
    pub book: BookId,
    pub shelf: BookShelf,
}

/// 删掉这本书会影响什么，删以前给编辑看。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RemovalImpact {
    pub rounds: u32,
    pub versions: u32,
    pub marks: u32,
    /// 其中还没处置的。
    pub open_marks: u32,
    /// 在哪个书系里。
    pub series_name: Option<String>,
}
