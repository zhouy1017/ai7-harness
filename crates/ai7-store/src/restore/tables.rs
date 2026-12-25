//! 合并认得的每一张表。加了会改的记录要写进这里。

use ai7_protocol::ops::restore::MergeWhat;

/// 会改的记录：有版次和来历。
pub(super) struct Mutable {
    pub name: &'static str,
    /// 来历里的类别。
    pub kind: &'static str,
    pub what: MergeWhat,
    /// 同一件东西只许有一条：这几列相同就是同一件，编号不同也一样。
    pub natural: &'static [&'static str],
}

/// 只追加的记录，按这几列认是不是同一条，取并集。
pub(super) struct Append {
    pub name: &'static str,
    pub keys: &'static [&'static str],
    /// 记在预览的哪一类里。空的跟着上一级记录走，不另数。
    pub what: Option<MergeWhat>,
    /// 只抄得进的条件，`t` 是包里的行。
    pub only: Option<&'static str>,
}

const fn mutable(
    name: &'static str,
    kind: &'static str,
    what: MergeWhat,
    natural: &'static [&'static str],
) -> Mutable {
    Mutable {
        name,
        kind,
        what,
        natural,
    }
}

/// 本社库会改的记录，按可以加进去的先后。
pub(super) const LIBRARY: &[Mutable] = &[
    mutable("series", "series", MergeWhat::Series, &[]),
    mutable("people", "person", MergeWhat::People, &[]),
    mutable("books", "book", MergeWhat::BookInfo, &[]),
    mutable(
        "book_people",
        "book_person",
        MergeWhat::BookInfo,
        &["book", "person", "role"],
    ),
    mutable(
        "book_credits",
        "book_credit",
        MergeWhat::BookInfo,
        &["book"],
    ),
    mutable(
        "word_lists",
        "word_list",
        MergeWhat::WordLists,
        &["builtin"],
    ),
    mutable("rules", "rule", MergeWhat::Rules, &[]),
    mutable("settings", "setting", MergeWhat::Settings, &[]),
];

/// 书库会改的记录里，合成正文一个整体的：`body.rs` 管。次序不能动。
pub(super) const BODY: &[Mutable] = &[
    mutable("paragraphs", "paragraph", MergeWhat::Text, &[]),
    mutable("chapters", "chapter", MergeWhat::Text, &[]),
    mutable("marks", "mark", MergeWhat::Marks, &[]),
];

/// 书库其余会改的记录，一条一条合，按可以加进去的先后；删的时候反着来。
pub(super) const BOOK: &[Mutable] = &[
    mutable("sources", "source", MergeWhat::Versions, &[]),
    mutable("briefs", "brief", MergeWhat::Rules, &["manuscript"]),
    mutable("versions", "version", MergeWhat::Versions, &[]),
    mutable("rounds", "round", MergeWhat::Rounds, &[]),
    mutable("rules", "rule", MergeWhat::Rules, &[]),
];

const fn append(name: &'static str, keys: &'static [&'static str]) -> Append {
    Append {
        name,
        keys,
        what: None,
        only: None,
    }
}

const fn counted(name: &'static str, keys: &'static [&'static str], what: MergeWhat) -> Append {
    Append {
        name,
        keys,
        what: Some(what),
        only: None,
    }
}

const fn under(name: &'static str, keys: &'static [&'static str], only: &'static str) -> Append {
    Append {
        name,
        keys,
        what: None,
        only: Some(only),
    }
}

pub(super) const LIBRARY_APPEND: &[Append] = &[
    counted("series_changes", &["id"], MergeWhat::Records),
    under(
        "person_former_names",
        &["person", "name"],
        "t.person IN (SELECT id FROM main.people)",
    ),
    under(
        "original_uses",
        &["original", "book"],
        "t.book IN (SELECT id FROM main.books)",
    ),
    append("legacy_sources", &["id"]),
    append("legacy_objects", &["source", "domain", "old_id"]),
    // 两台电脑的旧库副本略有差别，`core/done` 两边不同是正常的，留自己的。
    append("legacy_domains", &["source", "domain"]),
];

/// 跟着正文走的只追加记录：用哪一边的正文，就带哪一边的，见 `body.rs`。
pub(super) const BODY_APPEND: &[Append] = &[
    under(
        "retired_paragraphs",
        &["id"],
        "t.id NOT IN (SELECT id FROM main.paragraphs)",
    ),
    append("seams", &["id"]),
    counted("mark_decisions", &["id"], MergeWhat::Marks),
    counted("mark_replies", &["id"], MergeWhat::Marks),
    Append {
        name: "restores",
        keys: &["id"],
        what: Some(MergeWhat::Records),
        // 两台都从同一次恢复返回过的，留自己的那一笔。
        only: Some(
            "NOT EXISTS (SELECT 1 FROM main.restores AS own
                         WHERE own.returns = t.returns AND own.id <> t.id)",
        ),
    },
    under(
        "restore_marks",
        &["restore", "mark"],
        "t.restore IN (SELECT id FROM main.restores)",
    ),
];

/// 书库其余只追加的记录，按可以加进去的先后。
pub(super) const BOOK_APPEND: &[Append] = &[
    append("manuscripts", &["id"]),
    append("paragraph_contents", &["hash"]),
    append("chapter_lists", &["hash"]),
    append("chapter_list_items", &["list", "place"]),
    under(
        "version_chapters",
        &["version", "place"],
        "t.version IN (SELECT id FROM main.versions)",
    ),
    under(
        "round_paragraphs",
        &["round", "part", "number", "piece"],
        "t.round IN (SELECT id FROM main.rounds)",
    ),
    under(
        "final_versions",
        &["id"],
        "t.version IN (SELECT id FROM main.versions)",
    ),
    counted("exports", &["id"], MergeWhat::Records),
    under(
        "export_entries",
        &["export", "place"],
        "t.export IN (SELECT id FROM main.exports)",
    ),
    append("legacy_objects", &["source", "domain", "old_id"]),
    append("legacy_domains", &["source", "domain"]),
];

/// 判断“这一边有没有另一边没见过的东西”时，看哪些只追加的表：只看合并时总会带上的。
/// 处置和恢复的账跟着正文走，编辑没有选的那些一直不带，看它们就永远有“没见过的”。
pub(super) const BOOK_TRACES: &[&str] = &["mark_replies", "final_versions", "exports"];

pub(super) const WORD_LIST_APPEND: &[Append] = &[
    Append {
        name: "word_list_versions",
        keys: &["id"],
        what: Some(MergeWhat::WordLists),
        only: Some("t.list IN (SELECT id FROM main.word_lists)"),
    },
    under(
        "word_list_entries",
        &["version", "place"],
        "t.version IN (SELECT id FROM main.word_list_versions)",
    ),
];
