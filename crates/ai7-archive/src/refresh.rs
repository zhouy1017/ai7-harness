//! 改过稿以后：哪些条目还能给模型、哪些章要更新和重读、哪些旧结论凭的东西变了。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{ChapterId, ParagraphId},
    work::{
        inputs::{Input, InputKind, Seen, Weight},
        keys::Digest,
    },
};
use ai7_runtime::gate::text_digest;
use ai7_store::unreadable;
use ai7_text::{LinkKind, pair};
use rusqlite::Connection;

use crate::{
    Chapter, Entry, EntryKind, Held, Level, Reading, Report, Table,
    book::{digest_bytes, live_entries, written},
    tuning::QUIET_SECONDS,
};

/// 原文写明别名的说法。
const ALIAS_MARKS: &[&str] = &[
    "又名", "原名", "别名", "别号", "人称", "外号", "绰号", "诨号", "化名", "笔名", "小名", "乳名",
    "字", "号",
];

/// 从正文里扫出“甲，字乙”“甲又名乙”这类话。两边都得是 `names` 里的称呼。
pub fn aliases<'t>(texts: impl Iterator<Item = &'t str>, names: &[&str]) -> Vec<(String, String)> {
    let between = |c: char| "，,、：:“”‘’「」『』\"'（）() 　".contains(c);
    let names: BTreeSet<&str> = names.iter().copied().filter(|n| !n.is_empty()).collect();
    let longest = |found: &dyn Fn(&str) -> bool| {
        let all = names.iter().copied().filter(|name| found(name));
        all.max_by_key(|name| name.len())
    };
    let mut pairs = BTreeSet::new();
    for text in texts {
        for mark in ALIAS_MARKS {
            for (at, _) in text.match_indices(mark) {
                let before = text[..at].trim_end_matches(between);
                let after = text[at + mark.len()..]
                    .trim_start_matches(|c| between(c) || "叫作为是曰".contains(c));
                let first = longest(&|name| before.ends_with(name));
                let second = longest(&|name| after.starts_with(name));
                if let (Some(first), Some(second)) = (first, second)
                    && first != second
                {
                    pairs.insert((first.to_owned(), second.to_owned()));
                }
            }
        }
    }
    pairs.into_iter().collect()
}

/// 一章的条目还能不能给模型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Freshness {
    Fresh,
    /// 照给，注明有小改。
    Minor,
    /// 照给，注明以正文为准。
    Stale,
    /// 失效，不给。
    Void,
    /// 本章没有记录。
    Missing,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChapterView {
    pub chapter: ChapterId,
    pub freshness: Freshness,
    /// 失效和没有记录的没有。
    pub entry: Option<Entry>,
}

/// 照 [`assess`](crate::assess) 给的各章级别交条目，按现稿先后。删掉的章不在里面。
pub fn for_model(
    connection: &Connection,
    _reading: &Reading,
    kind: EntryKind,
    report: &Report,
) -> Result<Held<Vec<ChapterView>>, ServiceError> {
    let live: Vec<ChapterId> = report.chapters.iter().map(|one| one.chapter).collect();
    let mut entries: BTreeMap<ChapterId, Entry> = live_entries(connection, kind, &live)?
        .into_iter()
        .filter_map(|one| Some((one.chapter?, one)))
        .collect();
    let views = report.chapters.iter().map(|grade| {
        let entry = entries.remove(&grade.chapter);
        let freshness = match (&entry, grade.level) {
            (None, _) => Freshness::Missing,
            (_, Level::Untouched) => Freshness::Fresh,
            (_, Level::Minor) => Freshness::Minor,
            (_, Level::Changed) => Freshness::Stale,
            (_, Level::Rewritten) => Freshness::Void,
        };
        ChapterView {
            chapter: grade.chapter,
            freshness,
            entry: entry.filter(|_| freshness != Freshness::Void),
        }
    });
    Ok(Held::new(views.collect()))
}

/// 返稿里配对器说不清挪到哪里的段。这些章的级别可能是“无改动”，也要照“待重定位”告诉编辑。
pub fn unplaced(before: &[Chapter], after: &[Chapter]) -> BTreeMap<ChapterId, Vec<ParagraphId>> {
    let flat = |book: &[Chapter<'_>]| {
        let all = book.iter().flat_map(|chapter| {
            let paragraphs = chapter.paragraphs.iter();
            paragraphs.map(move |one| (chapter.id, one.id, one.text.to_owned()))
        });
        all.collect::<Vec<_>>()
    };
    let (old, new) = (flat(before), flat(after));
    let old_texts: Vec<&str> = old.iter().map(|one| one.2.as_str()).collect();
    let new_texts: Vec<&str> = new.iter().map(|one| one.2.as_str()).collect();
    let mut found: BTreeMap<ChapterId, Vec<ParagraphId>> = BTreeMap::new();
    for link in pair(&old_texts, &new_texts).links() {
        if link.kind == LinkKind::Unclear {
            let now = link.new.iter().map(|&at| &new[at]);
            let was = link.old.iter().map(|&at| &old[at]);
            let side: Vec<_> = match link.new.is_empty() {
                true => was.collect(),
                false => now.collect(),
            };
            for &(chapter, paragraph, _) in side {
                found.entry(chapter).or_default().push(paragraph);
            }
        }
    }
    found
}

/// 要动的章。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Due {
    /// 按改动更新。
    pub update: Vec<ChapterId>,
    /// 重读。
    pub reread: Vec<ChapterId>,
}

/// `changed_at` 是各章最近一次改动的时刻。自动刷新不碰 10 分钟内改过的章（时钟往回拨了、改动时刻在
/// 将来的也算刚改过）；编辑亲自发起的任务照常包含。`before` 是各章条目依据的稿，`after` 是现稿：
/// 级别是“内容有变”、可是一个字没改只挪了段的章，没有正文可发，不在按改动更新里。删掉的章不会出现。
pub fn due(
    report: &Report,
    (before, after): (&[Chapter], &[Chapter]),
    changed_at: &BTreeMap<ChapterId, i64>,
    now: i64,
    automatic: bool,
) -> Due {
    let mut due = Due::default();
    for grade in &report.chapters {
        let quiet = changed_at
            .get(&grade.chapter)
            .is_none_or(|&at| now.saturating_sub(at) >= QUIET_SECONDS);
        if automatic && !quiet {
            continue;
        }
        let texts = |book: &[Chapter]| {
            let found = book.iter().find(|one| one.id == grade.chapter);
            let mut texts: Vec<String> = found
                .into_iter()
                .flat_map(|one| &one.paragraphs)
                .map(|one| one.text.to_owned())
                .collect();
            texts.sort_unstable();
            texts
        };
        match grade.level {
            Level::Changed if texts(before) == texts(after) => {}
            Level::Changed => due.update.push(grade.chapter),
            Level::Rewritten => due.reread.push(grade.chapter),
            Level::Untouched | Level::Minor => {}
        }
    }
    due
}

/// 现在的章节清单，作决定性输入。挪法不同，摘要就不同。
pub fn chapter_list_input(book: &[Chapter]) -> Input {
    let list: Vec<(String, u8)> = book
        .iter()
        .map(|one| (one.id.to_string(), one.level))
        .collect();
    let written = serde_json::to_string(&list).expect("章号写得成 JSON");
    Input {
        read: Seen::ChapterList {
            digest: text_digest(&written),
        },
        weight: Weight::Decisive,
    }
}

/// 某个称呼的全部事实的摘要。叫这个名字的每个人各出一份，所以事实变了、归并变了（合上或拆开）它都变。
pub fn person_digest(table: &Table, name: &str) -> Digest {
    use crate::Structured;
    let json = "事实写得成 JSON";
    let mut people: Vec<String> = table
        .people
        .iter()
        .filter(|person| person.names.contains(name))
        .map(|person| {
            let mut facts: Vec<String> = person
                .records
                .iter()
                .flat_map(|record| record.facts.iter().map(move |fact| (record.chapter, fact)))
                .map(|(chapter, fact)| {
                    serde_json::to_string(&(chapter, fact.content())).expect(json)
                })
                .collect();
            facts.sort_unstable();
            serde_json::to_string(&facts).expect(json)
        })
        .collect();
    people.sort_unstable();
    text_digest(&people.join("\n"))
}

/// 现在各样输入是什么样，用来和结果当时读过的比。
#[derive(Debug, Clone, Default)]
pub struct Now {
    /// 哪一种、哪一个（写法和输入表一样）到现在的摘要。没有给的当作没了。
    pub current: BTreeMap<(InputKind, String), Digest>,
    /// 当时没搜到、现在搜得到的词。
    pub found: BTreeSet<String>,
}

impl Now {
    pub fn set(&mut self, kind: InputKind, input: impl Into<String>, digest: Digest) {
        self.current.insert((kind, input.into()), digest);
    }
}

/// 一条结果的决定性输入里变了的。参考性的不看。空的就是凭的东西都没变。
///
/// 普通调用不能凭结果号读出人名和查询词。
/// ```compile_fail,E0061
/// fn read(db: &rusqlite::Connection) {
///     let _ = ai7_archive::changed_inputs(db, "known", &ai7_archive::Now::default());
/// }
/// ```
pub fn changed_inputs(
    connection: &Connection,
    _reading: &crate::Reading,
    result: &str,
    now: &Now,
) -> Result<Vec<(InputKind, String)>, ServiceError> {
    let mut statement = connection
        .prepare(
            "SELECT input_kind, input, digest FROM result_inputs
             WHERE result = ?1 AND weight = 'decisive' ORDER BY input_kind, input",
        )
        .map_err(unreadable)?;
    let rows = statement
        .query_map([result], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<Vec<u8>>>(2)?,
            ))
        })
        .map_err(unreadable)?;
    let mut changed = Vec::new();
    for row in rows {
        let (kind, input, digest) = row.map_err(unreadable)?;
        let Some(kind) = InputKind::ALL.into_iter().find(|one| written(one) == kind) else {
            continue;
        };
        let same = match digest {
            None => !now.found.contains(&input),
            Some(digest) => now
                .current
                .get(&(kind, input.clone()))
                .is_some_and(|one| digest_bytes(*one) == digest),
        };
        if !same {
            changed.push((kind, input));
        }
    }
    Ok(changed)
}
