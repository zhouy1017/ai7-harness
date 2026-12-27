//! 从 Word 带进来的标记，除了内容还要记住的两样：它是原件里的哪一条，替换文字里哪几处原来看不见。
//! 都存在 `source` 里，标记怎么挪、怎么撤销都跟着它。只由导入写，导出、处置和标记栏读。
//!
//! 有看不见的字的建议转成了批注，替换文字和那几处一起放在一边（[`SetAside`]）：转回来的字一样就都回来，
//! 不一样的不收，和改写它一样。放在一边的不算这条标记的来历，导出看不到。

use std::fmt;

use ai7_manuscript::{
    books::book_of,
    record::{corrupt, refused},
};
use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{ManuscriptId, MarkId},
    message::Area,
    ops::import::HiddenWhy,
};
use ai7_store::{not_written, queue::Write, unreadable};
use ai7_text::TextRange;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de::Error};
use serde_json::{Value, json};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct FromWord {
    /// 只有作者的标记有。编辑和模型的没有原件可对，填了不收。
    pub imported: Option<Imported>,
    /// 按先后排，不重叠。只有修改建议有。
    pub hidden: Vec<Hidden>,
}

/// 它是原件里的哪一条。导入时算好，以后标记怎么改都不变。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Imported {
    pub kind: ImportedKind,
    /// 这一类里的第几条，从 0 数。
    pub number: u32,
    pub digest: Digest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportedKind {
    /// 原件里的修订。
    Suggestion,
    Comment,
}

/// 导入时那一条的摘要，由读文件的那一边算。库里写成十六进制。
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Digest(pub [u8; 16]);

impl fmt::Debug for Digest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:032x}", u128::from_be_bytes(self.0))
    }
}

impl Serialize for Digest {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&format_args!("{self:?}"))
    }
}

impl<'de> Deserialize<'de> for Digest {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        let sum = u128::from_str_radix(&text, 16).ok();
        sum.filter(|_| text.len() == 32)
            .map(|sum| Self(sum.to_be_bytes()))
            .ok_or_else(|| D::Error::custom("not a digest"))
    }
}

/// 替换文字里原来看不见的一处，第几个 UTF-16 单位起、到第几个以前。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hidden {
    pub start: u32,
    pub end: u32,
    pub why: HiddenWhy,
}

/// 转成批注以后放在一边的：原来的替换文字，和里面看不见的几处。怎么放、怎么放回来见
/// [`source_after_rewrite`]。
#[derive(Deserialize)]
struct SetAside {
    replacement: String,
}

/// 记下这几条标记的来历。加标记以后在同一次写入里叫；再记一次就换成新的，给空的就是没有。
pub fn set_from_word(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    marks: &[(MarkId, FromWord)],
) -> Result<(), ServiceError> {
    let book = book_of(write, manuscript)?;
    for (mark, from) in marks {
        let kept = kept(write, *mark, Some(manuscript))?;
        if from.imported.is_some() && kept.origin.as_deref() != Some("author") {
            return Err(refused("only an author's mark comes from the original"));
        }
        if !in_place(&from.hidden, kept.replacement.as_deref()) {
            return Err(refused("hidden words outside the replacement"));
        }
        // 空的那一样写成 null，`json_patch` 就把它去掉；别的几项不动。
        let hidden = Some(&from.hidden).filter(|hidden| !hidden.is_empty());
        let from = json!({ "imported": from.imported, "hidden": hidden });
        write
            .prepare_cached("UPDATE marks SET source = json_patch(source, ?2) WHERE id = ?1")
            .and_then(|mut update| update.execute([mark.to_string(), from.to_string()]))
            .map_err(not_written)?;
    }
    write.touch(book, Area::Marks)
}

/// 这条标记的来历。不是从 Word 带进来的，两样都是空的。
pub fn from_word(connection: &Connection, mark: MarkId) -> Result<FromWord, ServiceError> {
    let mut kept = kept(connection, mark, None)?;
    let mut take = |name: &str| kept.source.get_mut(name).map(Value::take);
    let imported = take("imported")
        .map(serde_json::from_value)
        .transpose()
        .map_err(|_| corrupt())?;
    let hidden = kept.hidden()?;
    Ok(FromWord { imported, hidden })
}

/// 替换文字里看不见的几处，给标记栏看。记坏了的当作没有：不能因为一条就整页都读不出来，接受时还会核。
pub(crate) fn hidden_words(
    connection: &Connection,
    mark: MarkId,
) -> Result<Vec<Hidden>, ServiceError> {
    Ok(kept(connection, mark, None)?.hidden().unwrap_or_default())
}

/// 替换文字能不能写成这几个字。有看不见的字的，只能还是原来那几个：字一改，哪几个看不见就对不上了。放在一边的
/// 也一样。
pub(crate) fn may_say(
    connection: &Connection,
    mark: MarkId,
    words: &str,
) -> Result<bool, ServiceError> {
    let mut kept = kept(connection, mark, None)?;
    if kept.replacement.as_deref() == Some(words) {
        return Ok(true);
    }
    let aside = kept.source.get_mut("set_aside").map(Value::take);
    let aside = aside.map(serde_json::from_value::<SetAside>).transpose();
    let aside = aside.map_err(|_| corrupt())?;
    Ok(kept.hidden()?.is_empty() && aside.is_none_or(|aside| aside.replacement == words))
}

/// 改写标记时叫，`?4` 是新的替换文字。有看不见的字的：
///
/// - 转成了批注，替换文字和那几处放到一边；
/// - 从批注转回来，字和放在一边的一样，那几处就跟着回来；
/// - 换成了别的字，那几处对不上了，都去掉。编辑这样改在 [`may_say`] 那里就拦下了。
macro_rules! source_after_rewrite {
    () => {
        "CASE WHEN replacement IS ?4 OR NOT json_valid(source) THEN source
              WHEN ?4 IS NULL AND json_type(source, '$.hidden') IS NOT NULL
                  THEN json_set(json_remove(source, '$.hidden'), '$.set_aside', json_object(
                      'replacement', replacement, 'hidden', json_extract(source, '$.hidden')))
              WHEN replacement IS NULL AND source ->> '$.set_aside.replacement' = ?4
                  THEN json_set(json_remove(source, '$.set_aside'),
                      '$.hidden', json_extract(source, '$.set_aside.hidden'))
              ELSE json_remove(source, '$.hidden', '$.set_aside') END"
    };
}
pub(crate) use source_after_rewrite;

struct Kept {
    source: Value,
    origin: Option<String>,
    replacement: Option<String>,
}

impl Kept {
    /// 替换文字里看不见的几处。和替换文字对不上的就是记坏了。
    fn hidden(&mut self) -> Result<Vec<Hidden>, ServiceError> {
        let hidden = self.source.get_mut("hidden").map(Value::take);
        let hidden = hidden.map(serde_json::from_value::<Vec<Hidden>>);
        let hidden = hidden.transpose().map_err(|_| corrupt())?;
        let hidden = hidden.unwrap_or_default();
        if !in_place(&hidden, self.replacement.as_deref()) {
            return Err(corrupt());
        }
        Ok(hidden)
    }
}

const KEPT: &str = "SELECT source, origin, replacement FROM marks
     WHERE id = ?1 AND (?2 IS NULL OR manuscript = ?2)";

fn kept(
    connection: &Connection,
    mark: MarkId,
    manuscript: Option<ManuscriptId>,
) -> Result<Kept, ServiceError> {
    let manuscript = manuscript.map(|manuscript| manuscript.to_string());
    let found: Option<(String, Option<String>, Option<String>)> = connection
        .prepare_cached(KEPT)
        .and_then(|mut query| {
            query
                .query_row(params![mark.to_string(), manuscript], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .optional()
        })
        .map_err(unreadable)?;
    let (source, origin, replacement) = found.ok_or(ErrorKind::NotFound(NotFound::Mark))?;
    let source: Value = serde_json::from_str(&source).map_err(|_| corrupt())?;
    if !source.is_object() {
        return Err(corrupt());
    }
    Ok(Kept {
        source,
        origin,
        replacement,
    })
}

/// 每一处都在替换文字里，不空、不重叠、不把一个字切开。
fn in_place(hidden: &[Hidden], replacement: Option<&str>) -> bool {
    let words = replacement.unwrap_or_default();
    let mut last = 0;
    hidden.iter().all(|one| {
        let after = one.start >= last && one.start < one.end;
        last = one.end;
        after && TextRange::new(one.start, one.end).slice(words).is_ok()
    })
}

#[cfg(test)]
pub(crate) const QUERIES: &[&str] = &[KEPT];

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use ai7_manuscript::{
        books,
        paragraphs::{self, Part},
    };
    use ai7_protocol::{
        error::StorageFailed,
        ids::{BundleId, ParagraphId},
        position::Position,
    };
    use ai7_store::{
        queue::{DataDir, Store, version},
        shelf::Shelf,
    };

    use super::*;
    use crate::{
        AddMarks, Anchor, ChangeMarks, Kind, Mark, MarkChange, NewMark, Source, add, bundle,
        change, get, put_back, snapshot,
    };

    struct Fixture {
        store: Arc<Store>,
        manuscript: ManuscriptId,
        paragraph: ParagraphId,
    }

    fn fixture() -> Fixture {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let manuscript = books::create(&shelf, "自拟", &["秋夜的后园".into()]).unwrap();
        let book = books::find(&shelf.library().read().unwrap(), manuscript).unwrap();
        let store = shelf.book(book);
        let mut reader = store.read().unwrap();
        let (page, _) = paragraphs::page(&mut reader, manuscript, Part::Body, None).unwrap();
        drop(reader);
        let paragraph = page.items[0].id;
        Fixture {
            store,
            manuscript,
            paragraph,
        }
    }

    impl Fixture {
        fn add(&self, source: Source, replacement: Option<&str>) -> MarkId {
            let mark = MarkId::random();
            let new = NewMark {
                id: mark,
                kind: replacement.map_or(Kind::Comment, |_| Kind::Suggestion),
                anchor: Anchor::At(Position {
                    paragraph: self.paragraph,
                    start: 0,
                    end: 2,
                }),
                replacement: replacement.map(str::to_owned),
                body: None,
                finding: None,
                round: None,
                source,
                created_at: Some(7),
            };
            let manuscript = self.manuscript;
            self.store
                .run(move |write| {
                    let marks = AddMarks {
                        manuscript,
                        text: version(write, None, Area::Text)?,
                        marks: vec![new.clone()],
                    };
                    add(write, &marks)
                })
                .unwrap();
            mark
        }

        fn set(&self, mark: MarkId, from: &FromWord) -> Result<(), ServiceError> {
            let (manuscript, marks) = (self.manuscript, vec![(mark, from.clone())]);
            self.store
                .run(move |write| set_from_word(write, manuscript, &marks))
        }

        fn change(&self, changes: Vec<MarkChange>) {
            let manuscript = self.manuscript;
            self.store
                .run(move |write| {
                    let changes = ChangeMarks {
                        manuscript,
                        base: version(write, None, Area::Marks)?,
                        changes: changes.clone(),
                    };
                    change(write, &changes)
                })
                .unwrap();
        }

        /// 改写成这几个字的建议，空的是转成批注。
        fn say(&self, mark: MarkId, replacement: Option<&str>) {
            self.change(vec![MarkChange::Rewrite {
                mark,
                kind: replacement.map_or(Kind::Comment, |_| Kind::Suggestion),
                replacement: replacement.map(str::to_owned),
                body: None,
            }]);
        }

        fn source(&self, mark: MarkId) -> Value {
            let reader = self.store.read().unwrap();
            super::kept(&reader, mark, None).unwrap().source
        }

        fn origin(&self, mark: MarkId) -> FromWord {
            from_word(&self.store.read().unwrap(), mark).unwrap()
        }

        fn mark(&self, mark: MarkId) -> Mark {
            get(&self.store.read().unwrap(), mark).unwrap()
        }
    }

    fn author() -> Source {
        Source::Author {
            name: "作者甲".into(),
        }
    }

    fn hidden(start: u32, end: u32) -> Hidden {
        Hidden {
            start,
            end,
            why: HiddenWhy::SameColour,
        }
    }

    fn from(number: u32, hidden: &[Hidden]) -> FromWord {
        FromWord {
            imported: Some(Imported {
                kind: ImportedKind::Suggestion,
                number,
                // 头上是零的，写成十六进制也不能少一位。
                digest: Digest([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 255]),
            }),
            hidden: hidden.to_vec(),
        }
    }

    /// 记下的照样读出来，和来源、分组互不相干；改了说明、处置、撤销以后都还在。
    #[test]
    fn what_came_from_word_stays_with_the_mark() {
        let fixture = fixture();
        let mark = fixture.add(author(), Some("春夜𠮷啊"));
        assert_eq!(fixture.origin(mark), FromWord::default());
        let from = from(3, &[hidden(0, 1), hidden(2, 4)]);
        fixture.set(mark, &from).unwrap();
        let (manuscript, group) = (fixture.manuscript, BundleId::random());
        fixture
            .store
            .run(move |write| bundle(write, manuscript, group, &[(mark, Some(1))]))
            .unwrap();
        fixture.set(mark, &from).unwrap();
        let read = fixture.mark(mark);
        assert_eq!((read.source, read.bundle.unwrap().id), (author(), group));
        assert_eq!(fixture.origin(mark), from);

        fixture.change(vec![MarkChange::Rewrite {
            mark,
            kind: Kind::Suggestion,
            replacement: Some("春夜𠮷啊".into()),
            body: Some("加一句说明".into()),
        }]);
        assert_eq!(fixture.origin(mark), from);

        // 删掉以后撤销，来历跟着回来。
        let step = fixture
            .store
            .run(move |write| {
                let before = snapshot(write, mark)?;
                write
                    .execute("DELETE FROM marks WHERE id = ?1", [mark.to_string()])
                    .map_err(not_written)?;
                Ok(ai7_manuscript::edit::MarkStep {
                    mark,
                    paragraph: ParagraphId::random(),
                    before,
                    after: None,
                })
            })
            .unwrap();
        fixture
            .store
            .run(move |write| put_back(write, manuscript, std::slice::from_ref(&step)).map(drop))
            .unwrap();
        assert_eq!(fixture.origin(mark), from);
    }

    /// 替换文字改过了，或者不再是建议，原来看不见的那几处就不能还指着新的文字。编号不变。
    #[test]
    fn rewritten_words_do_not_keep_the_old_hidden_places() {
        let fixture = fixture();
        for replacement in [Some("新换的一句很长的话"), None] {
            let mark = fixture.add(author(), Some("春夜"));
            let from = from(0, &[hidden(0, 2)]);
            fixture.set(mark, &from).unwrap();
            fixture.say(mark, replacement);
            let left = FromWord {
                hidden: vec![],
                ..from
            };
            assert_eq!(fixture.origin(mark), left);
        }
    }

    /// 转成批注再转回来：字一样，看不见的几处都回来，中间改过批注的话、又转成别的也不丢；字不一样，一处也
    /// 不留，以后再写回原来的字也没有了。
    #[test]
    fn hidden_places_come_back_with_the_same_words() {
        let fixture = fixture();
        let from = from(0, &[hidden(0, 1), hidden(2, 4)]);
        let words = Some("春夜𠮷啊");
        let may_say = |mark, words| {
            let reader = fixture.store.read().unwrap();
            super::may_say(&reader, mark, words).unwrap()
        };
        let plain = |mark| fixture.origin(mark).hidden.is_empty();
        let mark = fixture.add(author(), words);
        fixture.set(mark, &from).unwrap();
        let before = fixture.source(mark);
        for turns in [vec![None], vec![None, None]] {
            for to in turns {
                fixture.say(mark, to);
                assert!(plain(mark));
                assert!(may_say(mark, "春夜𠮷啊") && !may_say(mark, "春夜"));
            }
            fixture.say(mark, words);
            assert_eq!(fixture.origin(mark), from);
            assert!(may_say(mark, "春夜𠮷啊") && !may_say(mark, "春夜"));
            assert_eq!(fixture.source(mark), before, "没有剩下放在一边的");
        }
        for words in [Some("春夜"), None, Some("春夜𠮷啊")] {
            fixture.say(mark, None);
            fixture.say(mark, Some("别的字"));
            fixture.say(mark, words);
            assert!(plain(mark));
        }
        assert!(may_say(mark, "什么都行"));
        // 本来就没有看不见的，转来转去什么也不多记。
        let mark = fixture.add(author(), Some("春夜"));
        let before = fixture.source(mark);
        fixture.say(mark, None);
        assert_eq!(fixture.source(mark), before);
        assert!(may_say(mark, "别的字"));
    }

    /// 记坏了的一条：接受时说得出坏了，标记栏照样列得出来。
    #[test]
    fn a_broken_record_does_not_hide_the_mark() {
        let fixture = fixture();
        let mark = fixture.add(author(), Some("春夜"));
        fixture.set(mark, &from(0, &[hidden(0, 1)])).unwrap();
        fixture
            .store
            .run(move |write| {
                let sql = "UPDATE marks SET source = json_set(source, '$.hidden[0].end', 9)";
                write.execute(sql, []).map(drop).map_err(not_written)
            })
            .unwrap();
        let reader = fixture.store.read().unwrap();
        assert!(from_word(&reader, mark).is_err());
        assert_eq!(hidden_words(&reader, mark).unwrap(), []);
    }

    /// 编辑和模型的标记填了编号，整份 Word 都导不出去，所以在这里就拦下。
    #[test]
    fn what_cannot_have_come_from_word_is_refused() {
        let fixture = fixture();
        let model = Source::Model {
            name: "某模型".into(),
            tier: None,
        };
        let (ours, theirs) = (
            fixture.add(Source::Editor, Some("春夜")),
            fixture.add(author(), Some("𠮷夜")),
        );
        let model = fixture.add(model, Some("春夜"));
        let comment = fixture.add(author(), None);
        let nothing = ErrorKind::StorageFailed(StorageFailed::NothingWritten);
        for (mark, from) in [
            (ours, from(0, &[])),
            (model, from(0, &[])),
            // 切开一个字、空的、倒着的、重叠的、出界的，和没有替换文字的。
            (theirs, from(0, &[hidden(0, 1)])),
            (theirs, from(0, &[hidden(2, 2)])),
            (theirs, from(0, &[hidden(3, 2)])),
            (theirs, from(0, &[hidden(0, 3), hidden(2, 3)])),
            (theirs, from(0, &[hidden(2, 9)])),
            (comment, from(0, &[hidden(0, 1)])),
        ] {
            assert_eq!(fixture.set(mark, &from).unwrap_err().kind, nothing);
            assert_eq!(fixture.origin(mark), FromWord::default());
        }
        let missing = fixture.set(MarkId::random(), &from(0, &[]));
        let not_found = ErrorKind::NotFound(NotFound::Mark);
        assert_eq!(missing.unwrap_err().kind, not_found);
    }
}
