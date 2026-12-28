//! 第四阶段的表带到另一台电脑、恢复回来、两台合并，各是什么样子。

use ai7_protocol::ops::{
    backup::BackupScope,
    restore::{MergeSide, MergeWhat},
};
use ai7_store::{
    backup::Scope,
    migrate::{Format, LIBRARY},
};

use super::{
    rows,
    tables::{open, tables},
};
use crate::restore::{BOOKS, Machine, book};

/// 一张表一行一行的。`seq` 是各库自己排的，不比；`except` 里的几列另外看。
fn rows_of(machine: &Machine, at: Option<usize>, table: &str, except: &[&str]) -> Vec<String> {
    let read = |sql: &str| match at {
        Some(at) => machine.in_book(at, sql),
        None => machine.in_library(sql),
    };
    let columns = read(&format!(
        "SELECT name FROM pragma_table_info('{table}') WHERE name <> 'seq'"
    ));
    let columns: Vec<String> = columns
        .iter()
        .filter(|column| !except.contains(&&***column))
        .map(|column| format!("'{column}=' || quote({column})"))
        .collect();
    let row = columns.join(" || ' ' || ");
    read(&format!("SELECT {row} FROM {table} ORDER BY 1"))
}

/// 第四阶段加的表。
fn new_tables(format: &Format) -> Vec<String> {
    let before = format.migrations.partition_point(|one| one.0 <= 30);
    let old = tables(&open(&Format {
        kind: format.kind,
        application_id: format.application_id,
        migrations: &format.migrations[..before],
    }));
    let mut all = tables(&open(format));
    all.retain(|table| !old.contains(table));
    all
}

/// 一台电脑，第四阶段的各表都有内容。
fn at_work() -> Machine {
    let machine = Machine::with_two_books();
    machine.edit(0, &rows::book(0, "甲书的字"));
    machine.catalog(&rows::library("自拟"));
    machine.catalog(&rows::listed(0, BOOKS[0], "甲书"));
    machine
}

const SLOTS: &str = "SELECT id FROM login_slots ORDER BY id";

/// 本社库的各表：并过去一行不少，再并一次什么也不变；整库恢复换成包里的。登录只留在各自那台上。
#[test]
fn what_the_house_holds_arrives_whole() {
    let there = at_work();
    let mut here = Machine::with_two_books();
    here.catalog(
        "INSERT INTO login_slots (id, client, own, name) VALUES ('这台的', 'agy', 1, '自拟')",
    );
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    assert!(!here.preview(&package).changes);
    let mut whole = here.copy();
    let compared = |here: &Machine, merged: bool| {
        for table in new_tables(&LIBRARY) {
            // 那边看到的是那边的第几代指针，并过来以后这张卡不能拿来批准。
            let except: &[&str] = match &*table {
                "login_slots" => continue,
                "release_cards" if merged => &["seen_epoch"],
                _ => &[],
            };
            let theirs = rows_of(&there, None, &table, except);
            assert!(!theirs.is_empty(), "{table} 没有放内容");
            assert_eq!(rows_of(here, None, &table, except), theirs, "{table}");
        }
    };
    compared(&here, true);
    let epoch = "SELECT seen_epoch || '' FROM release_cards";
    assert_eq!(here.in_library(epoch), ["0"]);
    assert_eq!(here.in_library(SLOTS), ["这台的"]);
    assert!(whole.in_library(SLOTS).is_empty(), "包里没有登录");

    whole.catalog(
        "INSERT INTO login_slots (id, client, own, name) VALUES ('第三台', 'codex', 1, '自拟')",
    );
    whole.restore(&package, BackupScope::Library).unwrap();
    compared(&whole, false);
    assert_eq!(whole.in_library(epoch), ["1"]);
    assert_eq!(whole.in_library(SLOTS), ["第三台"]);
}

/// 一本书单独带走：录过的实际结果、不让学的开关、并进书系的那一份跟着走，总开关和两卷之间的不带。
/// 再恢复一次，并进书系的那一份换成包里的。
#[test]
fn a_book_takes_along_what_is_known_about_it() {
    let there = at_work();
    let package = there.backup(Scope::Book { book: book(0) });
    let mut here = Machine::empty();
    let scope = BackupScope::Book { book: book(0) };
    here.restore(&package, scope).unwrap();
    let known = |machine: &Machine| {
        machine.in_library(
            "SELECT 'outcomes ' || id FROM outcomes UNION ALL SELECT 'switch ' || id FROM learning_switches
             UNION ALL SELECT 'volume ' || series || entries FROM series_volumes
             UNION ALL SELECT 'fact ' || value FROM series_facts ORDER BY 1",
        )
    };
    let expected = [
        "fact 甲书",
        "outcomes 实际0",
        "switch 不学0",
        "volume 甲书系[]",
    ];
    assert_eq!(known(&here), expected);
    for table in [
        "series_links",
        "series_verdicts",
        "reuse_grants",
        "habits",
        "exemplars",
    ] {
        let rows = format!("SELECT count(*) || '' FROM {table}");
        assert_eq!(here.in_library(&rows), ["0"], "{table}");
    }

    let again = "DELETE FROM series_volumes;
         INSERT INTO series_volumes (series, book, entries) SELECT series, id, '[\"新的\"]' FROM books;
         INSERT INTO series_facts (series, book, number, kind, subject, value)
             SELECT series, id, 7, 'fact', '新的', '新的' FROM books;";
    // 正在用着的书只换它自己的书库，书系的那一份说的还是退回以前的：标成要重新并。
    here.catalog(again);
    here.restore(&package, scope).unwrap();
    let stale = "SELECT entries || stale FROM series_volumes";
    assert_eq!(here.in_library(stale), ["[\"新的\"]1"]);
    // 连书目一起换的，换成包里的。
    here.catalog("UPDATE books SET state = 'removed'");
    here.restore(&package, scope).unwrap();
    assert_eq!(known(&here), expected);
    assert_eq!(here.in_library(stale), ["[]0"]);
}

/// 一处两台都会改的记录：在哪张表，这台怎么改，那台怎么改。
type Changed = (&'static str, &'static str, &'static str);

const IN_LIBRARY: [Changed; 7] = [
    ("standards", "title = '甲'", "enabled = 0"),
    ("materials", "use_state = 'not_now'", "cross_book = 1"),
    ("exemplars", "usable = 0", "title = '乙'"),
    ("skill_uses", "retired = 1", "version = '技二'"),
    (
        "rule_suggestions",
        "state = 'withdrawn'",
        "state = 'excluded'",
    ),
    ("habits", "state = 'off'", "text = '乙'"),
    ("skill_drafts", "text = '甲'", "text = '乙'"),
];
const IN_BOOK: [Changed; 7] = [
    ("standards", "title = '甲'", "enabled = 0"),
    ("materials", "language = 'fr'", "language = 'de'"),
    ("skill_uses", "retired = 1", "version = '技二'"),
    ("rule_suggestions", "words = '甲'", "words = '乙'"),
    ("agreements", "state = 'dropped'", "state = 'compromised'"),
    ("conversations", "title = '甲'", "closed_at = 5"),
    ("work_files", "content = '甲'", "tainted = 1"),
];

/// 会改的那几张表，两台都改过的要问编辑，两边各是什么样子都说得出来；选了哪边就是哪边，问过不再问。
#[test]
fn what_both_machines_changed_is_put_to_the_editor() {
    let start = at_work().copy();
    let write = |machine: &Machine, which: fn(&Changed) -> &'static str| {
        let all = |changed: &[Changed]| -> String {
            let set = changed
                .iter()
                .map(|one| format!("UPDATE {} SET {};", one.0, which(one)));
            set.collect()
        };
        machine.catalog(&all(&IN_LIBRARY));
        machine.edit(0, &all(&IN_BOOK));
    };
    let mut here = start.copy();
    let mut there = start.copy();
    write(&here, |one| one.1);
    write(&there, |one| one.2);
    let (ours, theirs) = (here.backup(Scope::Library), there.backup(Scope::Library));

    let seen = here.preview(&theirs);
    assert_eq!(seen.preview.conflicts, 14);
    let conflicts = seen.conflicts(None).items;
    for (at, changed) in [(None, IN_LIBRARY), (Some(0), IN_BOOK)] {
        for (table, ..) in changed {
            let conflict = conflicts
                .iter()
                .find(|one| {
                    one.record.contains(&format!("/{table}/")) && one.book.is_some() == at.is_some()
                })
                .unwrap_or_else(|| panic!("{table} 没有问"));
            let [ours, theirs] =
                [&conflict.ours, &conflict.theirs].map(|text| text.clone().unwrap());
            assert_ne!(ours, theirs, "{table}");
            for said in [ours, theirs] {
                let plain = ["_", "waiting", "in_use", "附带的说明"];
                assert!(
                    !plain.iter().any(|word| said.contains(word)),
                    "{table}：{said}"
                );
            }
            let what = match table {
                "agreements" => MergeWhat::Rounds,
                "standards" | "materials" | "exemplars" => MergeWhat::Materials,
                "skill_uses" | "skill_drafts" => MergeWhat::Skills,
                "rule_suggestions" | "habits" => MergeWhat::Learning,
                "conversations" | "work_files" => MergeWhat::Talks,
                _ => panic!("未归类的表 {table}"),
            };
            assert_eq!(conflict.what, what, "{table}");
        }
    }

    let sides = |machine: &Machine| -> Vec<Vec<String>> {
        let library = IN_LIBRARY
            .iter()
            .map(|one| rows_of(machine, None, one.0, &[]));
        let book = IN_BOOK
            .iter()
            .map(|one| rows_of(machine, Some(0), one.0, &[]));
        library.chain(book).collect()
    };
    let mine = sides(&here);
    here.merge(&theirs, Some(MergeSide::Ours));
    assert_eq!(sides(&here), mine);
    assert!(!here.preview(&theirs).changes);
    there.merge(&ours, Some(MergeSide::Theirs));
    assert_eq!(sides(&there), mine);
    assert_eq!(there.preview(&ours).preview.conflicts, 0);
}

const CHUNKS: &str = "SELECT id FROM material_chunks ORDER BY id";
const TRANSLATED: &str = "SELECT id FROM material_translations ORDER BY id";
/// 索引里登记的和各块一样多，搜出来的是哪一块。
const INDEXED: &str = "SELECT (SELECT count(*) FROM material_chunks) = (SELECT count(*) FROM material_index_docsize)
     AND (SELECT count(*) FROM material_translations) = (SELECT count(*) FROM translation_index_docsize)";

fn found(machine: &Machine, at: Option<usize>, word: &str) -> Vec<String> {
    let sql = format!(
        "SELECT chunk.id FROM material_index JOIN material_chunks AS chunk ON chunk.seq = material_index.rowid
         WHERE material_index MATCH '\"{}\"' ORDER BY chunk.id",
        rows::spaced(word)
    );
    match at {
        Some(at) => machine.in_book(at, &sql),
        None => machine.in_library(&sql),
    }
}

fn cut(material: &str, id: &str, place: u32, text: &str) -> String {
    format!(
        "INSERT INTO material_chunks (id, material, place, text, words, digest)
             VALUES ('{id}', '{material}', {place}, '{text}', '{}', x'07');",
        rows::spaced(text)
    )
}

fn translated(id: &str, chunk: &str) -> String {
    format!(
        "INSERT INTO material_translations (id, chunk, language, task, model, text, words)
             VALUES ('{id}', '{chunk}', 'zh', '任务', '模型', '译', '译');"
    )
}

/// 一份资料切成的几块是一个整体：照那边的改就整份换成那边的，两种切法不掺在一起；索引跟着走。没有重切的，
/// 两台各译的都留着。
#[test]
fn a_material_is_never_cut_two_ways() {
    let start = at_work().copy();
    let (mut here, mut there) = (start.copy(), start.copy());
    there.catalog(&format!(
        "DELETE FROM material_chunks WHERE material = '社资料';
         UPDATE materials SET missed = '[\"第三页\"]' WHERE id = '社资料'; {}{}{}",
        cut("社资料", "新一", 0, "王冕画荷花"),
        cut("社资料", "新二", 1, "另一半"),
        translated("新译", "新一"),
    ));
    here.catalog(&translated("旧译", "社块"));
    here.edit(
        0,
        &translated("这边译的", "块0").replace("'任务'", "'任务0'"),
    );
    there.edit(
        0,
        &translated("那边译的", "块0").replace("'任务'", "'任务0'"),
    );
    let (ours, theirs) = (here.backup(Scope::Library), there.backup(Scope::Library));
    here.merge(&theirs, None);
    there.merge(&ours, None);
    for machine in [&here, &there] {
        assert_eq!(machine.in_library(CHUNKS), ["新一", "新二"]);
        assert_eq!(machine.in_library(TRANSLATED), ["新译"]);
        assert_eq!(found(machine, None, "王冕"), ["新一"]);
        assert!(
            found(machine, None, "自拟").is_empty(),
            "旧的那一块还搜得到"
        );
        assert_eq!(
            machine.in_library(&format!("SELECT ({INDEXED}) || ''")),
            ["1"]
        );
        assert_eq!(machine.in_book(0, CHUNKS), ["块0"]);
        assert_eq!(
            machine.in_book(0, TRANSLATED),
            ["译0", "这边译的", "那边译的"]
        );
        assert_eq!(
            machine.in_book(0, &format!("SELECT ({INDEXED}) || ''")),
            ["1"]
        );
    }
    assert!(!here.preview(&theirs).changes);
    let agree = ["material_index", "translation_index"]
        .map(|index| format!("INSERT INTO {index} ({index}, rank) VALUES ('integrity-check', 1);"));
    here.catalog(&agree.concat());
    here.edit(0, &agree.concat());
}

/// 那边把一份资料、一份规范文件整个删了，这边没有动过的跟着没有，块、译文、条款和索引一样不留。
#[test]
fn what_was_deleted_there_leaves_nothing_here() {
    let mut here = at_work().copy();
    let there = here.copy();
    let gone = "DELETE FROM materials; DELETE FROM standards;";
    there.catalog(gone);
    there.edit(0, gone);
    here.merge(&there.backup(Scope::Library), None);
    for at in [None, Some(0)] {
        for table in [
            "materials",
            "material_chunks",
            "material_translations",
            "material_index_docsize",
            "translation_index_docsize",
            "standards",
            "standard_versions",
            "standard_clauses",
        ] {
            assert!(rows_of(&here, at, table, &[]).is_empty(), "{table}");
        }
    }
}

/// 那边收起来、删掉的文档，这边跟着；这边已经放进交付包的，不跟着删。
#[test]
fn a_document_delivered_here_is_not_deleted_from_there() {
    let mut here = at_work().copy();
    let write = |machine: &Machine, sql: &str| machine.edit(0, sql);
    let version = |id: &str| {
        format!(
            "INSERT INTO documents (id, kind, channel) VALUES ('{id}', 'press', 'external');
             INSERT INTO document_versions (id, document, made_by, title, digest, content)
                 VALUES ('{id}版', '{id}', 'editor', '自拟', x'01', '自拟');"
        )
    };
    for id in ["交付了的", "没交付的", "收起的"] {
        write(&here, &version(id));
    }
    let there = here.copy();
    write(
        &here,
        "INSERT INTO delivery_packages (id, final, version, reviewed, digest)
             SELECT '新包', id, version, 'partly', x'01' FROM final_versions;
         INSERT INTO delivery_items (package, place, kind, ref, digest, included)
             VALUES ('新包', 0, 'document', '交付了的版', x'01', 1);",
    );
    write(
        &there,
        "INSERT INTO document_shelves (id, document, shelf) VALUES
             ('一', '交付了的', 'deleted'), ('二', '没交付的', 'deleted'), ('三', '收起的', 'archived')",
    );
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    let shelves = "SELECT document || ' ' || shelf FROM document_shelves WHERE id IN ('一', '二', '三') ORDER BY 1";
    assert_eq!(
        here.in_book(0, shelves),
        ["收起的 archived", "没交付的 deleted"]
    );
    assert!(!here.preview(&package).changes);
}

/// 那边对着一个版本发了稿、交付了，这边已经把那个版本删了：版本从包里补回来，交付包指得着。
#[test]
fn a_delivery_brings_back_the_version_it_is_about() {
    let mut here = at_work().copy();
    here.edit(
        0,
        "INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
             SELECT '00000000-0000-4000-9009-000000000001', id, 'milestone', '自拟', 0, 0 FROM manuscripts",
    );
    let there = here.copy();
    here.edit(0, "DELETE FROM versions WHERE name = '自拟'");
    there.edit(
        0,
        "INSERT INTO final_versions (id, version, scope) SELECT '又发稿', id, '全书' FROM versions WHERE name = '自拟';
         INSERT INTO delivery_packages (id, final, version, reviewed, digest)
             SELECT '又交付', id, version, 'done', x'01' FROM final_versions WHERE id = '又发稿';",
    );
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    let about = "SELECT package.id || version.name || final.scope FROM delivery_packages AS package
         JOIN final_versions AS final ON final.id = package.final
         JOIN versions AS version ON version.id = package.version WHERE package.id = '又交付'";
    assert_eq!(here.in_book(0, about), ["又交付自拟全书"]);
    assert!(!here.preview(&package).changes);
}

/// 两台各加了一版评估方案，号会撞：接着排，哪一版也不丢。
#[test]
fn schemes_added_on_both_machines_are_numbered_on() {
    let mut here = at_work().copy();
    let there = here.copy();
    let add = |version: &str| {
        format!(
            "INSERT INTO evaluation_versions (scheme, version, number, body, origin)
                 VALUES ('方案', '{version}', 2, '自拟', '{{}}')"
        )
    };
    here.catalog(&add("案二"));
    there.catalog(&add("案三"));
    here.merge(&there.backup(Scope::Library), None);
    let all = "SELECT number || version FROM evaluation_versions ORDER BY number";
    assert_eq!(here.in_library(all), ["1案一", "2案二", "3案三"]);
}

/// 并进书系的一卷可以重算：两台并的不是同一版的，用这边的，标成略旧；这边没有的那一卷带着它的事实过来；那边把
/// 一卷移出书系的，这边不留它的事实。编辑定过的都留着。
#[test]
fn a_volume_merged_two_ways_is_marked_to_be_done_again() {
    let start = at_work().copy();
    start.catalog(&format!(
        "UPDATE books SET series = '甲书系', volume = 2 WHERE id = '{}'",
        BOOKS[1]
    ));
    let (mut here, mut there) = (start.copy(), start.copy());
    let volume = |book: usize, entries: &str| {
        format!(
            "DELETE FROM series_volumes WHERE book = '{id}';
             INSERT INTO series_volumes (series, book, entries) VALUES ('甲书系', '{id}', '[\"{entries}\"]');
             INSERT INTO series_facts (series, book, number, kind, subject, value)
                 VALUES ('甲书系', '{id}', 1, 'fact', '自拟', '{entries}');",
            id = BOOKS[book]
        )
    };
    let decided = |id: &str| {
        format!(
            "INSERT INTO series_links (id, series, first, second, verdict, decided_by, basis)
                 VALUES ('{id}', '甲书系', '甲人', '丙人', 'different', 'editor', '自拟')"
        )
    };
    here.catalog(&volume(0, "这边并的"));
    here.catalog(&decided("这边定的"));
    there.catalog(&(volume(0, "那边并的") + &volume(1, "第二卷")));
    there.catalog(&decided("那边定的"));
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    let state = "SELECT f.value || v.stale FROM series_volumes AS v JOIN series_facts AS f USING (series, book)
         ORDER BY book";
    assert_eq!(here.in_library(state), ["这边并的1", "第二卷0"]);
    let links = "SELECT id FROM series_links WHERE series = '甲书系' ORDER BY seq";
    assert_eq!(here.in_library(links), ["这边定的", "那边定的"]);
    assert!(!here.preview(&package).changes);

    there.merge(&here.backup(Scope::Library), None);
    there.catalog(&format!(
        "UPDATE books SET series = NULL, volume = NULL WHERE id = '{}'",
        BOOKS[1]
    ));
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(here.in_library(state), ["这边并的1"]);
}

/// 只在书库里加了一笔的，也算有新东西：恢复以前要说出来，合并要带过来。
#[test]
fn one_new_line_in_the_book_is_something_new() {
    let mut here = at_work().copy();
    let there = here.copy();
    let steps = [
        (
            "结论",
            "INSERT INTO claim_verdicts (id, key, verdict, body, volatility, checked_day, task)
                 VALUES ('又查', '说法键0', 'confirmed', '{}', 'slow', 20001, '任务0')",
        ),
        (
            "证据",
            "INSERT INTO claim_evidence (id, verdict, url, title, tier, stance, fetched_at)
                 VALUES ('又一条', '结论0', 'https://example.com/', '自拟', 'a', 'supports', 2)",
        ),
        (
            "返稿批注的去向",
            "INSERT INTO returned_note_fates (id, note, fate) VALUES ('不管', '返批0', 'ignored')",
        ),
        (
            "收起一篇文档",
            "INSERT INTO document_shelves (id, document, shelf) VALUES ('拿回', '文档0', 'active')",
        ),
        (
            "说了一句话",
            "INSERT INTO messages (id, conversation, role, body) VALUES ('又说', '对话0', 'ai7', '{}')",
        ),
        (
            "又一条提议",
            "INSERT INTO proposals (id, conversation, batch, place, quote, becomes, reason)
                 VALUES ('又提', '对话0', '组', '{}', '自拟', '自拟', '自拟')",
        ),
        (
            "一次交付",
            "INSERT INTO delivery_packages (id, final, version, reviewed, digest)
                 SELECT '又交', id, version, 'done', x'01' FROM final_versions",
        ),
        (
            "一条档案更正",
            "INSERT INTO archive_corrections (id, finding, conflict, reason)
                 VALUES ('又更正', '发现0', NULL, '作者有意安排')",
        ),
    ];
    for (what, sql) in steps {
        there.edit(0, sql);
        let package = there.backup(Scope::Library);
        assert!(here.preview(&package).changes, "{what}");
        here.merge(&package, None);
        assert!(!here.preview(&package).changes, "{what}");
        let table = sql.split_whitespace().nth(2).unwrap();
        assert_eq!(
            rows_of(&here, Some(0), table, &[]),
            rows_of(&there, Some(0), table, &[]),
            "{what}"
        );
    }
}

/// 两台电脑各自写下档案更正和撤销：合并按 id 取并集、不出冲突，两边最终看到同一组有效更正。
#[test]
fn archive_corrections_and_revocations_merge_across_machines() {
    let start = at_work().copy();
    let (mut here, mut there) = (start.copy(), start.copy());
    here.edit(
        0,
        "INSERT INTO archive_corrections (id, mark, reason, person_link, at)
             VALUES ('这边更正', '已删标记', '两处写的是同一个人', '归并0', 100)",
    );
    there.edit(
        0,
        "INSERT INTO archive_corrections (id, finding, conflict, reason, at)
             VALUES ('那边更正', NULL, '冲突0', '此系回忆倒叙', 101);
         INSERT INTO archive_corrections (id, finding, conflict, reason, revokes, at)
             VALUES ('那边撤回', '发现0', '冲突0', '复核后撤回', '更正0', 102);",
    );
    let (ours, theirs) = (here.backup(Scope::Library), there.backup(Scope::Library));
    let seen = here.preview(&theirs);
    assert!(seen.changes);
    assert_eq!(seen.preview.conflicts, 0);
    here.merge(&theirs, None);
    there.merge(&ours, None);
    assert!(!here.preview(&theirs).changes);
    assert!(!there.preview(&ours).changes);

    assert_eq!(
        there.in_book(
            0,
            "SELECT p.verdict FROM archive_corrections c
        JOIN person_links p ON p.id = c.person_link WHERE c.mark = '已删标记'"
        ),
        ["same"]
    );
    let active = "SELECT one.id || ':' || one.reason FROM archive_corrections AS one
        WHERE one.revokes IS NULL
            AND NOT EXISTS (SELECT 1 FROM archive_corrections AS later WHERE later.revokes = one.id)
        ORDER BY one.at, one.id";
    let expected = ["这边更正:两处写的是同一个人", "那边更正:此系回忆倒叙"];
    assert_eq!(here.in_book(0, active), expected);
    assert_eq!(there.in_book(0, active), expected);
    assert_eq!(
        rows_of(&here, Some(0), "archive_corrections", &[]),
        rows_of(&there, Some(0), "archive_corrections", &[])
    );
}

/// 两台都撤销同一决定，撤销历史都保留，两边都不再采用原更正。
#[test]
fn concurrent_person_undos_survive_restore_and_merge() {
    let start = at_work();
    start.edit(
        0,
        "INSERT INTO person_links (id, first, second, verdict, decided_by, basis)
        VALUES ('两人', '甲', '乙', 'different', 'editor', '同名');
        INSERT INTO archive_corrections (id, mark, reason, person_link)
        VALUES ('同名', '旧标记', '同名', '两人')",
    );
    let (mut here, there) = (start.copy(), start.copy());
    for (machine, id) in [(&here, "甲撤"), (&there, "乙撤")] {
        machine.edit(
            0,
            &format!(
                "INSERT INTO person_links (id, first, second, decided_by, basis, revokes)
            VALUES ('{id}', '甲', '乙', 'editor', '', '两人');
            INSERT INTO archive_corrections (id, mark, reason, person_link, revokes)
            VALUES ('{id}', '旧标记', '', '{id}', '同名')"
            ),
        );
    }
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    assert!(!here.preview(&package).changes);
    let package = here.backup(Scope::Book { book: book(0) });
    let mut restored = Machine::empty();
    restored
        .restore(&package, BackupScope::Book { book: book(0) })
        .unwrap();
    for machine in [&here, &restored] {
        assert_eq!(
            machine.in_book(
                0,
                "SELECT c.id FROM archive_corrections c JOIN person_links p
            ON p.id = c.person_link WHERE c.mark = '旧标记' AND c.revokes = '同名'
            AND p.revokes = '两人' ORDER BY c.id"
            ),
            ["乙撤", "甲撤"]
        );
        assert!(machine.in_book(0, "SELECT c.id FROM archive_corrections c WHERE c.mark = '旧标记'
            AND c.revokes IS NULL AND NOT EXISTS (SELECT 1 FROM archive_corrections u WHERE u.revokes = c.id)").is_empty());
    }
}
