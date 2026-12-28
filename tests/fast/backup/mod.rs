//! 备份包：写出、核对、取消和中断、两本书互不夹带、坏包和坏名字。
//!
//! 强杀在这里留一个代表，逐个步骤的和逐字节改动的在 `tests/extended/backup/`。

mod damaged;
mod hostile;
mod kill;

use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Read,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, ServiceError, StorageFailed},
    ids::BookId,
};
use ai7_store::{
    backup::{
        self, BOOK_TABLES, IfDamaged, LIBRARY_TABLES, Manifest, Omitted, Outcome, Scope, Step,
    },
    migrate::{self, BOOK, LIBRARY},
    not_written,
    queue::{DataDir, Store},
    shelf::Shelf,
};
use rusqlite::Connection;

use crate::store::rows;

/// 两本书。同一个作者、同一份原件、同一个旧库来源，其余各是各的。
struct Fixture {
    dir: PathBuf,
    shelf: Shelf,
    books: [BookId; 2],
}

const BOOKS: [&str; 2] = [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
];
/// 只属于某一本书的字，另一本的单书包里一处也不许有。
const OWN: [[&str; 7]; 2] = [
    [
        "甲书正文秋夜",
        "甲书书名",
        "甲书标记批语",
        "甲书署名",
        "甲书责编",
        "甲书删掉的段",
        "甲书任务里的字",
    ],
    [
        "乙书正文冬晨",
        "乙书书名",
        "乙书标记批语",
        "乙书署名",
        "乙书责编",
        "乙书删掉的段",
        "乙书任务里的字",
    ],
];
/// 只在本社库、几本书共用的字，单书包里不许有。
const SHARED: [&str; 4] = [
    "本社规则措辞",
    "字表词条写法",
    "公用设置内容",
    "技能配方经验",
];
const LOCAL: &str = "只留本机的设置内容";

fn run(store: &Store, sql: String) {
    store
        .run(move |write| write.execute_batch(&sql).map_err(not_written))
        .unwrap();
}

fn one<T: rusqlite::types::FromSql>(connection: &Connection, sql: &str) -> T {
    connection.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn shelf(dir: &Path) -> Shelf {
    Shelf::open(Arc::new(DataDir::lock(dir).unwrap()), |_| Ok(()))
}

impl Fixture {
    fn new() -> Self {
        let dir = ai7_tests::new_data_dir();
        let shelf = shelf(&dir);
        let original = dir.join("原件.docx");
        fs::write(&original, "自拟的共用原件").unwrap();
        run(
            shelf.library(),
            format!(
                "INSERT INTO people (id, name) VALUES ('人', '共同作者');
                 INSERT INTO legacy_sources (id, revision) VALUES ('旧源', 1);
                 INSERT INTO legacy_domains (source, domain) VALUES ('旧源', 'books');
                 INSERT INTO rules (id, layer, kind, text) VALUES ('规', 'house', 'term', '{}');
                 INSERT INTO word_lists (id, kind, name) VALUES ('表', 'glossary', '本社词表');
                 INSERT INTO word_list_versions (id, list, name, entries) VALUES ('版', '表', '一', 1);
                 INSERT INTO word_list_entries (version, place, preferred) VALUES ('版', 0, '{}');
                 INSERT INTO settings (id, value) VALUES ('偏好', '{}'), ('改过', '旧值');
                 UPDATE settings SET value = '新值' WHERE id = '改过';
                 INSERT INTO settings (id, value, local) VALUES ('本机', '{LOCAL}', 1);
                 INSERT INTO service_runs (epoch) VALUES ('一次运行'); {}",
                SHARED[0],
                SHARED[1],
                SHARED[2],
                rows::library(SHARED[3])
            ),
        );
        let books = BOOKS.map(|id| id.parse::<BookId>().unwrap());
        for (at, id) in BOOKS.into_iter().enumerate() {
            let [text, title, mark, authors, editor, gone, work] = OWN[at];
            let register = format!(
                "INSERT INTO books (id, manuscript, title) VALUES ('{id}', '稿{at}', '{title}');
                 INSERT INTO book_people (id, book, person, role) VALUES ('任{at}', '{id}', '人', 'author');
                 INSERT INTO book_credits (id, book, authors, editors) VALUES ('署{at}', '{id}', '{authors}', '{editor}');
                 INSERT INTO legacy_objects (source, domain, old_id, record) VALUES ('旧源', 'books', '旧{at}', '{id}'); {}",
                rows::listed(at, id, work)
            );
            let fill = format!(
                "INSERT INTO manuscripts (id, book) VALUES ('稿{at}', '{id}');
                 INSERT INTO paragraphs (id, manuscript, place, text) VALUES
                     ('段{at}', '稿{at}', 0, '{text}'), ('删{at}', '稿{at}', 1, '{gone}');
                 DELETE FROM paragraphs WHERE id = '删{at}';
                 INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote, body)
                     VALUES ('记{at}', '稿{at}', 'note', '段{at}', 0, 1, '甲', '{mark}'); {}",
                rows::book(at, work)
            );
            let hash = sha256(b"\xe8\x87\xaa\xe6\x8b\x9f\xe7\x9a\x84\xe5\x85\xb1\xe7\x94\xa8\xe5\x8e\x9f\xe4\xbb\xb6");
            shelf
                .create_book(
                    books[at],
                    Some(&original),
                    move |write| write.execute_batch(&register).map_err(not_written),
                    |write| {
                        write.execute_batch(&fill).map_err(not_written)?;
                        write
                            .execute(
                                &format!("INSERT INTO sources (id, original, name) VALUES ('源{at}', ?1, '稿.docx')"),
                                [hash],
                            )
                            .map(drop)
                            .map_err(not_written)
                    },
                    &mut |_| {},
                )
                .unwrap();
        }
        fs::create_dir_all(dir.join("legacy/旧源")).unwrap();
        fs::write(dir.join("legacy/旧源/ai7.sqlite"), "自拟的旧库原件").unwrap();
        // 不在清单上的目录，里面的东西哪种包都不带。
        fs::write(dir.join("会话记录.txt"), "不该进包").unwrap();
        Self { dir, shelf, books }
    }

    fn write(&self, scope: Scope, to: &Path) -> Manifest {
        match self.try_write(scope, to, IfDamaged::Stop).unwrap() {
            Outcome::Written(manifest) => manifest,
            Outcome::Damaged(damage) => panic!("不该有坏的：{damage:?}"),
        }
    }

    fn try_write(
        &self,
        scope: Scope,
        to: &Path,
        if_damaged: IfDamaged,
    ) -> Result<Outcome, ServiceError> {
        backup::write(&self.shelf, scope, to, if_damaged, &mut |_| {
            ControlFlow::Continue(())
        })
    }

    fn package(&self) -> PathBuf {
        ai7_tests::new_data_dir().join("包.ai7backup")
    }
}

fn sha256(bytes: &[u8]) -> Vec<u8> {
    use sha2::Digest;
    sha2::Sha256::digest(bytes).to_vec()
}

/// 包里每个文件解压后的内容。
fn contents(package: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut zip = zip::ZipArchive::new(File::open(package).unwrap()).unwrap();
    (0..zip.len())
        .map(|at| {
            let mut file = zip.by_index(at).unwrap();
            let name = file.name().unwrap().into_owned();
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).unwrap();
            (name, bytes)
        })
        .collect()
}

fn holds(bytes: &[u8], text: &str) -> bool {
    bytes
        .windows(text.len())
        .any(|part| part == text.as_bytes())
}

/// 解开包，打开里面的一个库。
fn unpacked(package: &Path) -> PathBuf {
    let into = ai7_tests::new_data_dir().join("解开");
    backup::unpack(package, &into, &mut |_| ControlFlow::Continue(())).unwrap();
    into
}

#[test]
fn every_table_is_classified() {
    let dir = ai7_tests::new_data_dir();
    let library: Vec<&str> = LIBRARY_TABLES.iter().map(|(table, _)| *table).collect();
    for (format, classified) in [(&LIBRARY, library), (&BOOK, BOOK_TABLES.to_vec())] {
        let target = migrate::Target {
            path: &dir.join(format!("{}.sqlite", format.kind)),
            copies: &dir,
            low_water: 0,
        };
        let connection = migrate::open(&target, format, Some("号"), &mut |_| {}).unwrap();
        let mut tables: Vec<String> = connection
            .prepare(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        tables.sort();
        let mut classified = classified;
        classified.sort_unstable();
        assert_eq!(
            tables, classified,
            "{} 库的表变了：在 backup/staging.rs 里决定它进哪种包",
            format.kind
        );
    }
}

#[test]
fn a_library_package_holds_everything_but_what_stays_on_this_machine() {
    let fixture = Fixture::new();
    let package = fixture.package();
    let manifest = fixture.write(Scope::Library, &package);
    assert_eq!(
        manifest.omitted,
        [Omitted::LocalSettings, Omitted::ServiceRuns]
    );
    assert_eq!(manifest.books.len(), 2);

    let files = contents(&package);
    let original = format!("originals/{}", hex(&sha256("自拟的共用原件".as_bytes())));
    let mut expected = vec![
        format!("books/{}.sqlite", BOOKS[0]),
        format!("books/{}.sqlite", BOOKS[1]),
        "legacy/旧源/ai7.sqlite".to_owned(),
        "library.sqlite".to_owned(),
        "manifest.json".to_owned(),
        original,
    ];
    expected.sort();
    assert_eq!(files.keys().cloned().collect::<Vec<_>>(), expected);
    for (name, bytes) in &files {
        assert!(!holds(bytes, LOCAL), "{name} 里有只留本机的设置");
        assert!(!holds(bytes, rows::LOGIN), "{name} 里有这台上的登录");
        assert!(!holds(bytes, "不该进包"));
    }

    let into = unpacked(&package);
    let library = Connection::open(into.join("library.sqlite")).unwrap();
    for local in [
        "service_runs",
        "failure_counts",
        "quota_snapshots",
        "login_slots",
    ] {
        let left = format!("SELECT count(*) FROM {local}");
        assert_eq!(one::<i64>(&library, &left), 0, "{local}");
    }
    // 连接只有说明，照样带走。
    let accounts = "SELECT count(*) FROM model_accounts";
    assert_eq!(one::<i64>(&library, accounts), 1);
    assert_eq!(one::<i64>(&library, "SELECT count(*) FROM settings"), 2);
    // 删掉本机设置不算编辑删的，不许留删除记号。
    assert_eq!(one::<i64>(&library, "SELECT count(*) FROM tombstones"), 0);
    drop(library);

    // 原库和包里那份都记下了来历写到哪一行。
    for (name, live) in [
        (
            "library.sqlite".to_owned(),
            fixture.dir.join("library.sqlite"),
        ),
        (
            format!("books/{}.sqlite", BOOKS[0]),
            fixture.dir.join(format!("books/{}.sqlite", BOOKS[0])),
        ),
    ] {
        let sql = "SELECT group_concat(last_seq) FROM copy_points";
        let last = "SELECT max(seq) FROM record_history";
        for path in [into.join(&name), live] {
            let connection = Connection::open(path).unwrap();
            assert_eq!(
                one::<String>(&connection, sql),
                one::<i64>(&connection, last).to_string(),
                "{name}"
            );
        }
    }

    // 解开的东西照数据目录放好就能用。
    fs::remove_file(into.join("legacy/旧源/ai7.sqlite")).unwrap();
    let restored = shelf(&into);
    let book = restored.book(fixture.books[1]);
    let reader = book.read().unwrap();
    assert_eq!(
        one::<String>(&reader, "SELECT text FROM paragraphs"),
        OWN[1][0]
    );
}

#[test]
fn a_book_package_carries_nothing_of_the_other_book() {
    let fixture = Fixture::new();
    for (at, other) in [(0, 1), (1, 0)] {
        let package = fixture.package();
        let id = fixture.books[at];
        let manifest = fixture.write(Scope::Book { book: id }, &package);
        assert!(manifest.omitted.contains(&Omitted::LegacyOriginals));
        assert_eq!(manifest.books.len(), 1);

        let files = contents(&package);
        assert_eq!(files.len(), 4, "清单、本社库、书库、原件");
        for (name, bytes) in &files {
            for text in
                OWN[other]
                    .iter()
                    .chain(&SHARED)
                    .chain([&LOCAL, &BOOKS[other], &rows::LOGIN])
            {
                assert!(!holds(bytes, text), "{name} 里有 {text}");
            }
        }
        // 反过来确认这样搜是搜得到的。
        let database = &files[&format!("books/{id}.sqlite")];
        for text in [OWN[at][0], OWN[at][2], OWN[at][6]] {
            assert!(holds(database, text), "{text}");
        }
        for text in [OWN[at][1], OWN[at][3], OWN[at][6], "共同作者"] {
            assert!(holds(&files["library.sqlite"], text), "{text}");
        }

        // 书目条目连版次和来历原样带走，触发器没有另算一遍。
        let into = unpacked(&package);
        let library = Connection::open(into.join("library.sqlite")).unwrap();
        migrate::check(&library).unwrap();
        let source = Connection::open(fixture.dir.join("library.sqlite")).unwrap();
        let history = |connection: &Connection, record: &str| -> Vec<(i64, Vec<u8>)> {
            connection
                .prepare("SELECT seq, rev FROM record_history WHERE record = ?1 ORDER BY seq")
                .unwrap()
                .query_map([record], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        };
        for record in [BOOKS[at], "人", &format!("任{at}"), &format!("署{at}")] {
            assert!(!history(&source, record).is_empty());
            assert_eq!(
                history(&library, record),
                history(&source, record),
                "{record}"
            );
        }
        assert_eq!(
            one::<i64>(&library, "SELECT count(*) FROM record_history"),
            5,
            "这本书、它的作者、任职、署名和它的书系"
        );
        assert_eq!(
            one::<i64>(&library, "SELECT count(*) FROM legacy_objects"),
            1
        );
        // 这本书的任务、等着的那次修复和它修的是什么，跟着走；在做的都停下了。
        let tasks = "SELECT group_concat(state) FROM (SELECT state FROM task_list ORDER BY task)";
        assert_eq!(
            one::<String>(&library, tasks),
            "interrupted,done,interrupted"
        );
        let repairs = "SELECT count(*) FROM repair_queue JOIN revocations ON id = revocation";
        assert_eq!(one::<i64>(&library, repairs), 1);
        assert_eq!(
            one::<String>(&library, "SELECT id FROM store_identity"),
            one::<String>(&source, "SELECT id FROM store_identity")
        );
        // 触发器装回去了。
        assert_eq!(
            one::<i64>(
                &library,
                "SELECT count(*) FROM sqlite_schema WHERE type = 'trigger'"
            ),
            one::<i64>(
                &source,
                "SELECT count(*) FROM sqlite_schema WHERE type = 'trigger'"
            )
        );
    }
}

/// 规范文件和资料的原件：书里的跟着书走，本社的只进整库包；用着的一份不在了，和 Word 原件一样要说出来。
#[test]
fn the_files_of_standards_and_materials_come_along() {
    let fixture = Fixture::new();
    let keep = |text: &str| {
        let hash = sha256(text.as_bytes());
        let name = format!("originals/{}", hex(&hash));
        fs::write(fixture.dir.join(&name), text).unwrap();
        (name, format!("x'{}'", hex(&hash)))
    };
    let (own, own_hash) = keep("书里资料的原件");
    let (clauses, clauses_hash) = keep("书里规范文件的原件");
    let (shared, shared_hash) = keep("本社资料的原件");
    run(
        &fixture.shelf.book(fixture.books[0]),
        format!(
            "UPDATE materials SET original = {own_hash};
             INSERT INTO standard_versions (id, standard, original) VALUES ('又一版', '规范0', {clauses_hash});"
        ),
    );
    run(
        fixture.shelf.library(),
        format!("UPDATE materials SET original = {shared_hash};"),
    );
    let packed = |scope: Scope| {
        let package = fixture.package();
        fixture.write(scope, &package);
        let files = contents(&package);
        [&own, &clauses, &shared].map(|name| files.contains_key(name))
    };
    let [first, second] = fixture.books.map(|book| Scope::Book { book });
    assert_eq!(packed(Scope::Library), [true, true, true]);
    assert_eq!(packed(first), [true, true, false]);
    assert_eq!(packed(second), [false, false, false]);

    fs::remove_file(fixture.dir.join(&shared)).unwrap();
    fs::remove_file(fixture.dir.join(&own)).unwrap();
    let outcome = fixture.try_write(Scope::Library, &fixture.package(), IfDamaged::Stop);
    let Outcome::Damaged(damage) = outcome.unwrap() else {
        panic!("缺了两份原件，没有说");
    };
    let lost: Vec<_> = damage
        .iter()
        .map(|one| match one {
            backup::Damage::Original { sha256, books, .. } => {
                (format!("originals/{sha256}"), books.len())
            }
            backup::Damage::Book { .. } => panic!("{one:?}"),
        })
        .collect();
    let mut expected = [(own, 1), (shared, 0)];
    expected.sort();
    assert_eq!(lost, expected);
}

/// 删掉的资料，它的字在包里一处也不留，全文索引里也没有。没有删的照样搜得到。
#[test]
fn a_deleted_material_leaves_no_words_in_the_package() {
    let fixture = Fixture::new();
    let add = |id: &str, word: &str| {
        format!(
            "INSERT INTO materials (id, use_state, title, kind) VALUES ('{id}', 'waiting', '{word}', 'text');
             INSERT INTO material_chunks (id, material, place, text, words, digest)
                 VALUES ('{id}块', '{id}', 0, '{word}', '{word}', x'01');
             INSERT INTO material_translations (id, chunk, language, task, model, text, words)
                 VALUES ('{id}译', '{id}块', 'zh', '任务0', '模型', '{word}', '{word}');"
        )
    };
    let gone = "zqxjkvanish";
    let all = [
        add("留着", "zqxjkremain"),
        add("删掉", gone),
        "DELETE FROM materials WHERE id = '删掉'".into(),
    ];
    let book = fixture.shelf.book(fixture.books[0]);
    for sql in all {
        run(&book, sql.clone());
        run(fixture.shelf.library(), sql);
    }
    for scope in [
        Scope::Library,
        Scope::Book {
            book: fixture.books[0],
        },
    ] {
        let package = fixture.package();
        fixture.write(scope, &package);
        for (name, bytes) in contents(&package) {
            assert!(!holds(&bytes, gone), "{name}");
        }
        let into = unpacked(&package);
        let mut databases = vec![format!("books/{}.sqlite", BOOKS[0])];
        if scope == Scope::Library {
            databases.push("library.sqlite".into());
        }
        for name in databases {
            let copy = Connection::open(into.join(name)).unwrap();
            for index in ["material_index", "translation_index"] {
                let found = |word: &str| -> i64 {
                    let sql = format!("SELECT count(*) FROM {index} WHERE {index} MATCH '{word}'");
                    one(&copy, &sql)
                };
                assert_eq!((found("zqxjkremain"), found(gone)), (1, 0), "{index}");
            }
        }
    }
}

/// 一边备份一边不停地改：每次改动同时写两段同一个数，包里两段一定相同。
#[test]
fn editing_goes_on_and_each_database_is_from_one_moment() {
    let fixture = Fixture::new();
    let id = fixture.books[0];
    let book = fixture.shelf.book(id);
    run(
        &book,
        "INSERT INTO paragraphs (id, manuscript, place, text) VALUES
             ('左', '稿0', 10, '0'), ('右', '稿0', 11, '0')"
            .into(),
    );
    // 大一些，抄的过程分好几批，中间有写入插得进来。
    run(
        &book,
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
         INSERT INTO paragraphs (id, manuscript, place, text)
         SELECT 'x' || i, '稿0', 100 + i, hex(randomblob(2000)) FROM n"
            .into(),
    );
    let bump = "UPDATE paragraphs SET text = CAST(text AS INTEGER) + 1 WHERE id IN ('左', '右')";
    let stop = AtomicBool::new(false);
    let package = fixture.package();
    let mut during = Vec::new();
    let mut at_snapshot = 0;
    thread::scope(|scope| {
        scope.spawn(|| {
            while !stop.load(Ordering::Relaxed) {
                run(&book, bump.to_owned());
            }
        });
        let count = || -> i64 {
            let reader = book.read().unwrap();
            one(
                &reader,
                "SELECT CAST(text AS INTEGER) FROM paragraphs WHERE id = '左'",
            )
        };
        backup::write(
            &fixture.shelf,
            Scope::Library,
            &package,
            IfDamaged::Stop,
            &mut |step| {
                if step == Step::Snapshot {
                    at_snapshot = count();
                    run(
                        fixture.shelf.library(),
                        "UPDATE books SET number = '快照以后'".into(),
                    );
                }
                if matches!(step, Step::Snapshot | Step::Copied { .. }) {
                    // 备份停在这里时，写入照样做得完。
                    let before = count();
                    run(&book, bump.to_owned());
                    assert!(count() > before);
                    during.push(step);
                }
                ControlFlow::Continue(())
            },
        )
        .unwrap();
        stop.store(true, Ordering::Relaxed);
    });
    assert!(during.len() > 3, "抄大库时应该分批报进度：{during:?}");

    let into = unpacked(&package);
    let copy = Connection::open(into.join(format!("books/{id}.sqlite"))).unwrap();
    let pair: (String, String) = copy
        .query_row(
            "SELECT (SELECT text FROM paragraphs WHERE id = '左'),
                    (SELECT text FROM paragraphs WHERE id = '右')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(pair.0, pair.1);
    // 抄的途中改的没有混进来：停在快照那一刻。
    assert!(pair.0.parse::<i64>().unwrap() <= at_snapshot);
    let library = Connection::open(into.join("library.sqlite")).unwrap();
    assert_eq!(
        one::<i64>(
            &library,
            "SELECT count(*) FROM books WHERE number IS NOT NULL"
        ),
        0
    );
}

#[test]
fn cancelling_at_any_step_leaves_the_old_package_and_nothing_else() {
    let fixture = Fixture::new();
    let package = fixture.package();
    fs::write(&package, "上一次的包").unwrap();
    let mut steps = Vec::new();
    let mut seen = |step| {
        steps.push(step);
        ControlFlow::Continue(())
    };
    backup::write(
        &fixture.shelf,
        Scope::Library,
        &fixture.package(),
        IfDamaged::Stop,
        &mut seen,
    )
    .unwrap();

    for stop in steps.into_iter().filter(|step| *step != Step::Noted) {
        let cancel = &mut |step| {
            if step == stop {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            }
        };
        let error = backup::write(
            &fixture.shelf,
            Scope::Library,
            &package,
            IfDamaged::Stop,
            cancel,
        )
        .unwrap_err();
        assert_eq!(
            error.kind,
            ErrorKind::Cancelled(Cancelled::NothingWritten),
            "{stop:?}"
        );
        assert_eq!(fs::read(&package).unwrap(), "上一次的包".as_bytes());
        assert_eq!(fs::read_dir(package.parent().unwrap()).unwrap().count(), 1);
        assert!(!fixture.dir.join("staging").exists());
    }
}

#[test]
fn a_backup_is_not_written_over_the_library_or_for_an_unknown_book() {
    let fixture = Fixture::new();
    let package = fixture.package();
    // 不许盖掉正在用的库。
    let over = fixture.dir.join("library.sqlite");
    assert!(
        fixture
            .try_write(Scope::Library, &over, IfDamaged::Stop)
            .is_err()
    );
    let book = BookId::random();
    let error = fixture.try_write(Scope::Book { book }, &package, IfDamaged::BackUpTheRest);
    assert!(matches!(error.unwrap_err().kind, ErrorKind::NotFound(_)));
    assert!(!package.exists());
}

#[test]
fn a_changed_byte_fails_the_check() {
    let fixture = Fixture::new();
    let package = fixture.package();
    fixture.write(
        Scope::Book {
            book: fixture.books[0],
        },
        &package,
    );
    // 抽着改，逐字节的在扩展集。
    let length = fs::metadata(&package).unwrap().len() as usize;
    let places = (0..length)
        .step_by(97)
        .chain(0..40)
        .chain(length - 200..length);
    changed_bytes_fail(&package, places);

    let mut longer = fs::read(&package).unwrap();
    longer.push(0);
    fs::write(&package, &longer).unwrap();
    assert!(backup::verify(&package, &mut |_| ControlFlow::Continue(())).is_err());
}

/// 逐个改掉这些位置上的一个字节，每次都要核不过。
fn changed_bytes_fail(package: &Path, places: impl Iterator<Item = usize>) {
    let good = fs::read(package).unwrap();
    let go = &mut |_| ControlFlow::Continue(());
    backup::verify(package, go).unwrap();
    for at in places {
        let mut bad = good.clone();
        bad[at] ^= 1;
        fs::write(package, bad).unwrap();
        let error = backup::verify(package, go).expect_err(&format!("改了第 {at} 个字节"));
        assert!(
            matches!(error.kind, ErrorKind::StorageFailed(_)),
            "{error:?}"
        );
    }
    fs::write(package, good).unwrap();
}

#[test]
fn a_book_from_a_newer_program_is_not_packed() {
    let fixture = Fixture::new();
    fixture.shelf.book(fixture.books[0]).close();
    Connection::open(fixture.dir.join(format!("books/{}.sqlite", BOOKS[0])))
        .unwrap()
        .pragma_update(None, "user_version", 9999)
        .unwrap();
    // 更新的软件存的不算坏，同意了也不许丢下它。
    let error = fixture
        .try_write(Scope::Library, &fixture.package(), IfDamaged::BackUpTheRest)
        .unwrap_err();
    assert!(matches!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::NewerFormat { found: 9999, .. })
    ));
}

/// 档案更正和只追加撤销随整库包与单书包完整往返，触发器照旧拦改删，另一本书的单书包绝不夹带。
#[test]
fn archive_corrections_survive_backup_and_restore_roundtrip() {
    let fixture = Fixture::new();
    let book0 = fixture.shelf.book(fixture.books[0]);
    run(
        &book0,
        "INSERT INTO archive_corrections (id, mark, reason, at)
             VALUES ('更正甲独有', '记0', '甲书独有更正理由', 200);
         DELETE FROM marks WHERE id = '记0';
         INSERT INTO archive_corrections (id, finding, conflict, reason, revokes, at)
             VALUES ('撤回甲更正', '发现0', '冲突0', '撤销说明', '更正0', 201);"
            .into(),
    );
    for scope in [
        Scope::Library,
        Scope::Book {
            book: fixture.books[0],
        },
    ] {
        let package = fixture.package();
        fixture.write(scope, &package);
        let into = unpacked(&package);
        let restored = Connection::open(into.join(format!("books/{}.sqlite", BOOKS[0]))).unwrap();
        let active: String = one(
            &restored,
            "SELECT group_concat(id || ':' || reason, ';') FROM (
                SELECT one.id, one.reason FROM archive_corrections AS one
                WHERE one.revokes IS NULL
                    AND NOT EXISTS (SELECT 1 FROM archive_corrections AS later WHERE later.revokes = one.id)
                ORDER BY one.at, one.seq
            )",
        );
        assert_eq!(active, "更正甲独有:甲书独有更正理由");
        assert_eq!(
            one::<String>(
                &restored,
                "SELECT id FROM archive_corrections WHERE mark = '记0'"
            ),
            "更正甲独有"
        );
        assert_eq!(
            one::<i64>(&restored, "SELECT count(*) FROM marks WHERE id = '记0'"),
            0
        );
        assert!(
            restored
                .execute_batch("UPDATE archive_corrections SET reason = '篡改'")
                .is_err()
        );
        assert!(
            restored
                .execute_batch("DELETE FROM archive_corrections")
                .is_err()
        );
    }
    let other_package = fixture.package();
    fixture.write(
        Scope::Book {
            book: fixture.books[1],
        },
        &other_package,
    );
    for (name, bytes) in contents(&other_package) {
        assert!(
            !holds(&bytes, "甲书独有更正理由"),
            "{name} 夹带了甲书的档案更正"
        );
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
