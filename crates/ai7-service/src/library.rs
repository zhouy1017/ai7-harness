//! 书目、人物、作者责编、书系：读写都在本社库，删书以前还要看一眼那本书自己的库。

use std::sync::Arc;

use ai7_manuscript::books;
use ai7_protocol::{
    error::ServiceError,
    message::{Area, DataVersion},
    ops::library::{
        BookDetail, BookSummary, ChangeBook, CreateBook, Credit, Person, ReadBook, ReadBooks,
        ReadCredits, ReadPeople, ReadSeries, RemovalImpact, RenamePerson, Series, ShelveBook,
    },
    page::Page,
};
use ai7_store::{
    queue::{Write, version},
    unreadable,
};

use crate::{
    books::Books,
    reads::{Found, InBook, Reading},
};

pub(crate) fn books(reading: &Reading, asked: &ReadBooks) -> Found<Page<BookSummary>> {
    reading.library(|library| {
        reading
            .trial
            .before_list(library, || reading.query.stopped())?;
        books::page(library, asked)
    })
}

pub(crate) fn book(reading: &Reading, asked: &ReadBook) -> Found<BookDetail> {
    reading.library(|library| {
        // 书目和它的版本号取自同一时刻。
        let now = library.transaction().map_err(unreadable)?;
        Ok((
            books::get(&now, asked.book)?,
            version(&now, None, Area::Catalog)?,
        ))
    })
}

pub(crate) fn people(reading: &Reading, asked: &ReadPeople) -> Found<Page<Person>> {
    reading.library(|library| books::people(library, asked))
}

pub(crate) fn credits(reading: &Reading, asked: &ReadCredits) -> Found<Page<Credit>> {
    reading.library(|library| books::credits(library, asked))
}

pub(crate) fn series(reading: &Reading, asked: &ReadSeries) -> Found<Page<Series>> {
    reading.library(|library| books::series(library, asked))
}

/// 删掉这本书会影响什么。看的是两个库里的几个分区，哪一个变了都要重看，版本号是它们加起来的。
pub(crate) fn removal(book: &InBook, asked: &ReadBook) -> Found<RemovalImpact> {
    book.reading.library(|library| {
        book.read(|store| {
            let mut seen = version(library, None, Area::Catalog)?.0;
            for area in [Area::Versions, Area::Marks] {
                seen += version(store, None, area)?.0;
            }
            let impact = books::removal_impact(library, store, asked.book)?;
            Ok((impact, DataVersion(seen)))
        })
    })
}

pub(crate) fn change_book(write: &mut Write<'_>, asked: &ChangeBook) -> Result<(), ServiceError> {
    books::change_entry(write, asked)
}

pub(crate) fn rename_person(
    write: &mut Write<'_>,
    asked: &RenamePerson,
) -> Result<(), ServiceError> {
    books::rename_person(write, asked)
}

pub(crate) fn shelve(write: &mut Write<'_>, asked: &ShelveBook) -> Result<(), ServiceError> {
    books::shelve(write, asked)
}

/// 新建一本空书。连点两下来了两次，后一次等前一次建好，看到的就是同一本。
pub(crate) fn create(books: &Arc<Books>, asked: &CreateBook) -> Result<(), ServiceError> {
    let _one = books.creating.lock().unwrap();
    books::create_empty(&books.shelf, asked)?;
    books.catalog_changed()
}
