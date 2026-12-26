//! 两台“电脑”：各有一个数据目录。第二台靠恢复第一台的备份起步，和编辑的做法一样。

use std::{
    fs,
    ops::ControlFlow,
    path::{Path, PathBuf},
    sync::Arc,
};

use ai7_protocol::{
    error::ServiceError,
    ids::{BookId, PackageId},
    message::Area,
    ops::{
        backup::BackupScope,
        restore::{MergeChoice, MergeReport, MergeSide},
    },
};
use ai7_store::{
    backup::{self, IfDamaged, Scope},
    not_written,
    queue::DataDir,
    restore::{BookWork, Merge, Package, Step},
    shelf::Shelf,
};

pub const BOOKS: [&str; 3] = [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000003",
];

pub fn book(at: usize) -> BookId {
    format!("00000000-0000-4000-8000-{:012}", at + 1)
        .parse()
        .unwrap()
}

/// 服务合并时也这样给。
pub const WORK: BookWork = BookWork {
    keep_text: ai7_manuscript::books::keep_text,
    recheck: ai7_marks::recheck,
};

/// 测试里写短号，库里要真的编号：`'段0-1'` 是第 0 本书的第 1 段，`'稿0'`、`'章3'`、`'标2'`、`'决1'` 也一样。
/// 只认引号里正好是短号的，文字里的不动。
pub fn real(sql: &str) -> String {
    let full = |token: &str| {
        let first = token.chars().next()?;
        let kind = "段稿章标决".chars().position(|kind| kind == first)?;
        let numbers = &token[first.len_utf8()..];
        let (book, nth) = numbers.split_once('-').unwrap_or(("0", numbers));
        let (book, nth): (u32, u32) = (book.parse().ok()?, nth.parse().ok()?);
        Some(format!("00000000-0000-4000-8{kind}00-{book:04}{nth:08}"))
    };
    let parts: Vec<_> = sql
        .split('\'')
        .map(|token| full(token).unwrap_or_else(|| token.to_owned()))
        .collect();
    parts.join("'")
}

/// 第 `at` 本书的稿件号。
pub fn manuscript(at: usize) -> String {
    real(&format!("'稿{at}'")).replace('\'', "")
}

pub fn go(_: Step) -> ControlFlow<()> {
    ControlFlow::Continue(())
}

pub struct Machine {
    pub dir: PathBuf,
    shelf: Option<Shelf>,
}

pub fn shelf(dir: &Path, low_water: Option<u64>) -> Shelf {
    let mut data = DataDir::lock(dir).unwrap();
    if let Some(bytes) = low_water {
        data = data.with_low_water(bytes);
    }
    let shelf = Shelf::open(Arc::new(data), |_| Ok(()));
    shelf.library().opened().unwrap();
    shelf
}

impl Machine {
    pub fn empty() -> Self {
        let dir = ai7_tests::new_data_dir();
        let shelf = Some(shelf(&dir, Some(0)));
        Self { dir, shelf }
    }

    /// 两本书，各三段。
    pub fn with_two_books() -> Self {
        let machine = Self::empty();
        machine.add_book(0, "秋夜集", &["第一段。", "第二段。", "第三段。"]);
        machine.add_book(1, "渡口", &["渡口的灯还亮着。", "船来了。"]);
        machine
    }

    /// 第二台电脑：把这台现在的库整个恢复过去。
    pub fn copy(&self) -> Self {
        let mut other = Self::empty();
        let package = self.backup(Scope::Library);
        other.restore(&package, BackupScope::Library).unwrap();
        other
    }

    pub fn shelf(&self) -> &Shelf {
        self.shelf.as_ref().unwrap()
    }

    /// 像服务重启那样：放开数据目录再占上。
    pub fn restart(&mut self) {
        self.shelf = None;
        self.shelf = Some(shelf(&self.dir, Some(0)));
    }

    /// 放开数据目录，好动里面的文件。
    pub fn close(&mut self) {
        self.shelf = None;
    }

    /// 再占上。本社库打不开也留着，和服务启动时一样，好从备份恢复。
    pub fn start(&mut self) {
        let dir = DataDir::lock(&self.dir).unwrap().with_low_water(0);
        self.shelf = Some(Shelf::open(Arc::new(dir), |_| Ok(())));
    }

    /// 装作磁盘只剩一点点。
    pub fn restart_full(&mut self) {
        self.shelf = None;
        self.shelf = Some(shelf(&self.dir, Some(u64::MAX / 2)));
    }

    pub fn add_book(&self, at: usize, title: &str, texts: &[&str]) {
        let id = book(at);
        let title = title.to_owned();
        let rows: Vec<String> = texts
            .iter()
            .enumerate()
            .map(|(place, text)| {
                format!(
                    "INSERT INTO paragraphs (id, manuscript, place, text)
                     VALUES ('段{at}-{place}', '稿{at}', {}, '{text}')",
                    (place as i64 + 1) << 32
                )
            })
            .collect();
        let fill = real(&format!(
            "INSERT INTO manuscripts (id, book) VALUES ('稿{at}', '{id}'); {}",
            rows.join(";")
        ));
        let manuscript = manuscript(at);
        self.shelf()
            .create_book(
                id,
                None,
                move |write| {
                    write
                        .execute(
                            "INSERT INTO books (id, manuscript, title) VALUES (?1, ?2, ?3)",
                            [&id.to_string(), &manuscript, &title],
                        )
                        .map(drop)
                        .map_err(not_written)
                },
                |write| write.execute_batch(&fill).map_err(not_written),
                &mut |_| {},
            )
            .unwrap();
    }

    /// 改一本书的库，和编辑一样走写队列、版本加一。
    pub fn edit(&self, at: usize, sql: &str) {
        let (id, sql) = (book(at), real(sql));
        self.shelf()
            .book(id)
            .run(move |write| {
                write.execute_batch(&sql).map_err(not_written)?;
                write.touch(id, Area::Text)
            })
            .unwrap();
    }

    pub fn catalog(&self, sql: &str) {
        let sql = sql.to_owned();
        self.shelf()
            .library()
            .run(move |write| {
                write.execute_batch(&sql).map_err(not_written)?;
                write.touch(None, Area::Catalog)
            })
            .unwrap();
    }

    fn strings(&self, at: Option<usize>, sql: &str) -> Vec<String> {
        let store;
        let reader = match at {
            Some(at) => {
                store = self.shelf().book(book(at));
                store.read().unwrap()
            }
            None => self.shelf().library().read().unwrap(),
        };
        reader
            .prepare(&real(sql))
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    /// 一本书现在的正文，按先后。
    pub fn texts(&self, at: usize) -> Vec<String> {
        self.strings(Some(at), "SELECT text FROM paragraphs ORDER BY place, id")
    }

    pub fn in_book(&self, at: usize, sql: &str) -> Vec<String> {
        self.strings(Some(at), sql)
    }

    pub fn in_library(&self, sql: &str) -> Vec<String> {
        self.strings(None, sql)
    }

    pub fn titles(&self) -> Vec<String> {
        self.in_library("SELECT title FROM books WHERE state = 'ready' ORDER BY id")
    }

    pub fn text_version(&self, at: usize) -> i64 {
        self.shelf()
            .book(book(at))
            .read()
            .unwrap()
            .query_row(
                "SELECT version FROM partition_versions WHERE area = 'text'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    }

    pub fn backup(&self, scope: Scope) -> PathBuf {
        let to = ai7_tests::new_data_dir().join("包.zip");
        backup::write(
            self.shelf(),
            scope,
            &to,
            IfDamaged::BackUpTheRest,
            &mut |_| ControlFlow::Continue(()),
        )
        .unwrap();
        to
    }

    pub fn open(&self, package: &Path) -> Result<Package, ServiceError> {
        Package::open(self.shelf(), package, PackageId::random(), &mut go)
    }

    /// 恢复，换过整套就重启。
    pub fn restore(&mut self, package: &Path, scope: BackupScope) -> Result<bool, ServiceError> {
        let opened = self.open(package)?;
        let done = opened.restore(self.shelf(), scope, &mut go);
        drop(opened);
        if self.shelf().closed() {
            self.restart();
        }
        Ok(done?.restarting)
    }

    pub fn preview(&self, package: &Path) -> Merge {
        let opened = self.open(package).unwrap();
        opened.preview_merge(self.shelf(), &mut go).unwrap()
    }

    pub fn merge(&mut self, package: &Path, others: Option<MergeSide>) -> MergeReport {
        let opened = self.open(package).unwrap();
        let seen = opened.preview_merge(self.shelf(), &mut go).unwrap();
        let report = self.apply(&opened, &seen, &[], others).unwrap();
        drop(opened);
        if self.shelf().closed() {
            self.restart();
        }
        report
    }

    /// 照看过的预览合并，换过整套也不重启。
    pub fn apply(
        &self,
        opened: &Package,
        seen: &Merge,
        choices: &[MergeChoice],
        others: Option<MergeSide>,
    ) -> Result<MergeReport, ServiceError> {
        opened.apply_merge(self.shelf(), seen, choices, others, WORK, &mut go)
    }

    /// 存下的每个版本里依次有哪些段，按存的先后。
    pub fn version_texts(&self, at: usize) -> Vec<Vec<String>> {
        let ids = self.in_book(at, "SELECT id FROM versions ORDER BY seq");
        ids.iter()
            .map(|id| {
                self.in_book(
                    at,
                    &format!(
                        "SELECT body.text FROM version_chapters AS chapter
                         JOIN chapter_list_items AS item ON item.list = chapter.list
                         JOIN paragraph_contents AS body ON body.hash = item.content
                         WHERE chapter.version = '{id}' ORDER BY chapter.place, item.place"
                    ),
                )
            })
            .collect()
    }

    /// 换到一半的东西都收干净了没有。
    pub fn is_tidy(&self) -> bool {
        [
            "incoming",
            "staging",
            "switching",
            "replaced/library.sqlite",
        ]
        .iter()
        .all(|left| !self.dir.join(left).exists())
            && fs::read_dir(self.dir.join("packages"))
                .map_or(true, |mut inside| inside.next().is_none())
    }
}
