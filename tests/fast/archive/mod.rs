//! 本书档案的存取、归并的账和改稿以后的处理。书里的字全是自拟的。

mod book;
mod corrections;
mod extraction;
mod merging;
mod rechecked;
mod refresh;

use std::sync::Arc;

use ai7_archive::{
    Chapter, EntryKind, Held, NewEntry, NewLink, NewPerson, Paragraph, Reading, Saved, Table,
    decide, save, settle, table,
};
use ai7_protocol::{
    ids::{BookId, ChapterId, ManuscriptId, ParagraphId, TaskId},
    work::{
        archive::{DecidedBy, Verdict},
        samples::sample,
    },
};
use ai7_store::{
    not_written,
    queue::{DataDir, Store},
    shelf::Shelf,
};
use rusqlite::params;
use serde_json::json;

/// 一本空书和一个任务。
pub(crate) struct Book {
    dir: std::path::PathBuf,
    _shelf: Shelf,
    pub(crate) store: Arc<Store>,
    task: TaskId,
}

impl Book {
    pub(crate) fn new() -> Self {
        let dir = ai7_tests::new_data_dir();
        let held = Arc::new(DataDir::lock(&dir).unwrap());
        let shelf = Shelf::open(held, |_| Ok(()));
        let id = BookId::random();
        let task = TaskId::random();
        shelf
            .create_book(
                id,
                None,
                move |write| {
                    write
                        .execute(
                            "INSERT INTO books (id, manuscript, title) VALUES (?1, ?2, '自拟')",
                            params![id.to_string(), ManuscriptId::random().to_string()],
                        )
                        .map(drop)
                        .map_err(not_written)
                },
                |write| {
                    write
                        .execute(
                            "INSERT INTO tasks (id, kind, title, frozen)
                             VALUES (?1, 'review', '自拟', '{}')",
                            [task.to_string()],
                        )
                        .map(drop)
                        .map_err(not_written)
                },
                &mut |_| {},
            )
            .unwrap();
        Self {
            dir,
            store: shelf.book(id),
            _shelf: shelf,
            task,
        }
    }

    pub(crate) fn one<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        let reader = self.store.read().unwrap();
        reader.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    pub(crate) fn run(&self, sql: String) {
        self.store
            .run(move |write| write.execute_batch(&sql).map_err(not_written))
            .unwrap();
    }

    pub(crate) fn entry(&self, chapter: ChapterId, people: &[&[&str]]) -> NewEntry {
        let people = (1..)
            .zip(people)
            .map(|(number, names)| NewPerson {
                number,
                names: names.iter().map(|&one| one.to_owned()).collect(),
            })
            .collect();
        NewEntry {
            kind: EntryKind::Chapter,
            chapter: Some(chapter),
            version: "版一".to_owned(),
            read_version: "版一".to_owned(),
            model: "自拟模型".to_owned(),
            skills: Vec::new(),
            task: self.task,
            body: json!({ "summary": "概要" }),
            people,
            facts: Vec::new(),
            events: Vec::new(),
            threads: Vec::new(),
            reveals: Vec::new(),
            inputs: Vec::new(),
        }
    }

    pub(crate) fn save(&self, now: i64, live: &[ChapterId], entry: NewEntry) -> Saved {
        let live = live.to_vec();
        self.store
            .run(move |write| save(write, now, &live, &entry))
            .unwrap()
    }

    pub(crate) fn link(&self, now: i64, first: &str, second: &str, verdict: Verdict) -> String {
        self.decided(now, first, second, verdict, DecidedBy::Editor)
    }

    pub(crate) fn decided(
        &self,
        now: i64,
        first: &str,
        second: &str,
        verdict: Verdict,
        by: DecidedBy,
    ) -> String {
        let link = NewLink {
            first: first.to_owned(),
            second: second.to_owned(),
            verdict,
            by,
            basis: "自拟依据".to_owned(),
            revealed: None,
            evidence: Vec::new(),
        };
        self.store
            .run(move |write| decide(write, now, &link))
            .unwrap()
    }

    pub(crate) fn settle(&self, chapters: &[Draft]) -> usize {
        let chapters = chapters.to_vec();
        self.store
            .run(move |write| settle(write, 10, &borrowed(&chapters)))
            .unwrap()
    }

    pub(crate) fn table(&self, chapters: &[Draft]) -> Held<Table> {
        let reader = self.store.read().unwrap();
        table(&reader, &reading(), &borrowed(chapters), &[]).unwrap()
    }

    /// 测完删掉数据。
    pub(crate) fn done(self) {
        let Self {
            dir, store, _shelf, ..
        } = self;
        drop((store, _shelf));
        let _ = std::fs::remove_dir_all(dir);
    }
}

pub(crate) fn reading() -> Reading {
    Reading::for_step(&sample("normal").order)
}

/// 自拟的一章。
#[derive(Debug, Clone)]
pub(crate) struct Draft {
    pub(crate) id: ChapterId,
    pub(crate) paragraphs: Vec<(ParagraphId, String)>,
}

impl Draft {
    pub(crate) fn new(texts: &[&str]) -> Self {
        Self {
            id: ChapterId::random(),
            paragraphs: texts
                .iter()
                .map(|&one| (ParagraphId::random(), one.to_owned()))
                .collect(),
        }
    }

    pub(crate) fn chapter(&self) -> Chapter<'_> {
        Chapter {
            id: self.id,
            level: 1,
            paragraphs: self
                .paragraphs
                .iter()
                .map(|(id, text)| Paragraph { id: *id, text })
                .collect(),
        }
    }
}

pub(crate) fn borrowed(chapters: &[Draft]) -> Vec<Chapter<'_>> {
    chapters.iter().map(Draft::chapter).collect()
}

pub(crate) fn ids(chapters: &[Draft]) -> Vec<ChapterId> {
    chapters.iter().map(|one| one.id).collect()
}

/// 表里每个人有哪几章的记录，章号换成在 `chapters` 里排第几。
pub(crate) fn groups(found: &Table, chapters: &[Draft]) -> Vec<Vec<usize>> {
    found
        .people
        .iter()
        .map(|person| {
            person
                .records
                .iter()
                .map(|record| {
                    chapters
                        .iter()
                        .position(|one| one.id == record.chapter)
                        .unwrap()
                })
                .collect()
        })
        .collect()
}
