//! 书目上的其余几样：按人和书系找书，列出能选的，改书目、改人名、删掉和找回。都读写本社库。

use std::collections::HashSet;

use ai7_protocol::{
    error::{ErrorKind, NotFound, ServiceError},
    ids::{BookId, PersonId},
    message::{Area, DataVersion},
    ops::library::{
        BookPerson, BookShelf, ChangeBook, CreateBook, Credit, CreditRole, Credited, Person,
        ReadCredits, ReadPeople, ReadSeries, RemovalImpact, RenamePerson, Series, ShelveBook,
    },
};
use ai7_store::{
    digest::Digest,
    not_written, parse,
    queue::{Write, version},
    shelf::Shelf,
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Row, params};

use super::{BookInfo, NewBook, change, create_with, set_info};
use crate::record::{self, FETCH, Page, expect, json, name, refused};

const PEOPLE: &str = "SELECT p.id, p.name,
        (SELECT json_group_array(f.name ORDER BY f.at, f.name) FROM person_former_names AS f
         WHERE f.person = p.id),
        (SELECT count(DISTINCT w.book) FROM book_people AS w JOIN books AS b ON b.id = w.book
         WHERE w.person = p.id AND b.state = 'ready')
     FROM people AS p
     WHERE (p.name, p.id) > (?2, ?3) AND (?4 IS NULL OR instr(lower(p.name), ?4) > 0 OR EXISTS (
         SELECT 1 FROM person_former_names AS f
         WHERE f.person = p.id AND instr(lower(f.name), ?4) > 0))
     ORDER BY p.name, p.id LIMIT ?1";

/// 搜索用的字：去掉两头的空，英文不分大小写（和 SQL 的 `lower` 一样，只管英文）。空的是没有搜。
pub(super) fn needle(search: Option<&str>) -> Option<String> {
    let search = search?.trim();
    (!search.is_empty()).then(|| search.to_ascii_lowercase())
}

/// 人物，按名字排；搜的字在现在或以前的名字里。
pub fn people(
    library: &mut Connection,
    request: &ReadPeople,
) -> Result<(Page<Person>, DataVersion), ServiceError> {
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let (after_name, after_id) = record::from(request.after.as_ref(), Default::default())?;
    let after_name: String = after_name;
    let after_id: String = after_id;
    let mut query = now.prepare_cached(PEOPLE).map_err(unreadable)?;
    let rows = query
        .query(params![
            FETCH,
            after_name,
            after_id,
            needle(request.search.as_deref())
        ])
        .map_err(unreadable)?;
    let read = |row: &Row<'_>| {
        Ok(Person {
            id: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
            name: row.get(1).map_err(unreadable)?,
            former_names: json(&row.get::<_, String>(2).map_err(unreadable)?)?,
            books: row.get(3).map_err(unreadable)?,
        })
    };
    let key = |row: &Row<'_>| Ok((row.get::<_, String>(1)?, row.get::<_, String>(0)?));
    let found = record::page(rows, read, key, |_| 0)?;
    Ok((found, version))
}

/// 在用的书上署着的作者或责编：拆成人的按人，没拆的按旧版那一段文字。
pub fn credits(
    library: &mut Connection,
    request: &ReadCredits,
) -> Result<(Page<Credit>, DataVersion), ServiceError> {
    let (role, column) = match request.role {
        CreditRole::Author => ("author", "authors"),
        CreditRole::Editor => ("editor", "editors"),
    };
    let sql = format!(
        "SELECT key, name, kind, books FROM (
             SELECT p.id AS key, p.name AS name, 0 AS kind, count(*) AS books
             FROM book_people AS w JOIN books AS b ON b.id = w.book AND b.state = 'ready'
                  JOIN people AS p ON p.id = w.person
             WHERE w.role = ?5 GROUP BY p.id
             UNION ALL
             SELECT c.{column}, c.{column}, 1, count(*)
             FROM book_credits AS c JOIN books AS b ON b.id = c.book AND b.state = 'ready'
             WHERE c.{column} <> '' AND NOT EXISTS
                 (SELECT 1 FROM book_people AS w WHERE w.book = c.book AND w.role = ?5)
             GROUP BY c.{column})
         WHERE (name, kind, key) > (?2, ?3, ?4) ORDER BY name, kind, key LIMIT ?1"
    );
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let start = (String::new(), -1i64, String::new());
    let (after_name, after_kind, after_key) = record::from(request.after.as_ref(), start)?;
    let mut query = now.prepare_cached(&sql).map_err(unreadable)?;
    let rows = query
        .query(params![FETCH, after_name, after_kind, after_key, role])
        .map_err(unreadable)?;
    let read = |row: &Row<'_>| {
        let key: String = row.get(0).map_err(unreadable)?;
        let who = if row.get::<_, i64>(2).map_err(unreadable)? == 0 {
            Credited::Person {
                person: parse(&key)?,
            }
        } else {
            Credited::Text { text: key }
        };
        Ok(Credit {
            who,
            name: row.get(1).map_err(unreadable)?,
            books: row.get(3).map_err(unreadable)?,
        })
    };
    let key = |row: &Row<'_>| {
        Ok((
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(0)?,
        ))
    };
    let found = record::page(rows, read, key, |_| 0)?;
    Ok((found, version))
}

/// 书系，按名字排。
pub fn series(
    library: &mut Connection,
    request: &ReadSeries,
) -> Result<(Page<Series>, DataVersion), ServiceError> {
    const SERIES: &str = "SELECT s.id, s.name,
             (SELECT count(*) FROM books AS b WHERE b.series = s.id AND b.state = 'ready')
         FROM series AS s WHERE (s.name, s.id) > (?2, ?3) ORDER BY s.name, s.id LIMIT ?1";
    let now = library.transaction().map_err(unreadable)?;
    let version = version(&now, None, Area::Catalog)?;
    let (after_name, after_id): (String, String) =
        record::from(request.after.as_ref(), Default::default())?;
    let mut query = now.prepare_cached(SERIES).map_err(unreadable)?;
    let rows = query
        .query(params![FETCH, after_name, after_id])
        .map_err(unreadable)?;
    let read = |row: &Row<'_>| {
        Ok(Series {
            id: parse(&row.get::<_, String>(0).map_err(unreadable)?)?,
            name: row.get(1).map_err(unreadable)?,
            books: row.get(2).map_err(unreadable)?,
        })
    };
    let key = |row: &Row<'_>| Ok((row.get::<_, String>(1)?, row.get::<_, String>(0)?));
    let found = record::page(rows, read, key, |_| 0)?;
    Ok((found, version))
}

/// 删掉这本书会影响什么。`library` 是本社库，`book_db` 是这本书的书库。
pub fn removal_impact(
    library: &Connection,
    book_db: &Connection,
    book: BookId,
) -> Result<RemovalImpact, ServiceError> {
    let series_name = library
        .query_row(
            "SELECT s.name FROM books AS b LEFT JOIN series AS s ON s.id = b.series
             WHERE b.id = ?1 AND b.state = 'ready'",
            [book.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(unreadable)?
        .ok_or(ErrorKind::NotFound(NotFound::Book))?;
    let count = |sql: &str| {
        book_db
            .query_row(sql, [], |row| row.get::<_, u32>(0))
            .map_err(unreadable)
    };
    Ok(RemovalImpact {
        rounds: count("SELECT count(*) FROM rounds")?,
        versions: count("SELECT count(*) FROM versions")?,
        marks: count("SELECT count(*) FROM marks")?,
        open_marks: count("SELECT count(*) FROM marks WHERE state = 'open'")?,
        series_name,
    })
}

/// 改书目信息和谁担任什么，整份换掉。
pub fn change_entry(write: &mut Write<'_>, request: &ChangeBook) -> Result<(), ServiceError> {
    let title = request.info.title.trim();
    if title.is_empty() {
        return Err(refused("书名不能空"));
    }
    let info = BookInfo {
        id: request.book,
        title: title.to_owned(),
        number: request.info.number.clone(),
        series: request.info.series,
        volume: request.info.volume,
        stage: request.info.stage,
    };
    change(
        write,
        &super::ChangeBook {
            base: request.base,
            info,
        },
    )?;
    set_people(write, request.book, &request.people)
}

/// 谁担任什么，整份换掉。同一本书里同一个人担任同一样，两台电脑上记成同一条。
fn set_people(
    write: &mut Write<'_>,
    book: BookId,
    people: &[BookPerson],
) -> Result<(), ServiceError> {
    let id = book.to_string();
    let now: Vec<(String, String, String, i64)> = write
        .prepare("SELECT id, person, role, place FROM book_people WHERE book = ?1")
        .and_then(|mut query| {
            query
                .query_map([&id], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })?
                .collect()
        })
        .map_err(not_written)?;
    let mut wanted = HashSet::new();
    for (place, one) in (0i64..).zip(people) {
        let (person, role) = (one.person.to_string(), name(&one.role));
        if !wanted.insert((person.clone(), role.clone())) {
            continue;
        }
        add_person(write, one.person, &one.name)?;
        match now.iter().find(|row| row.1 == person && row.2 == role) {
            Some(row) if row.3 == place => {}
            Some(row) => {
                write
                    .execute(
                        "UPDATE book_people SET place = ?2 WHERE id = ?1",
                        params![row.0, place],
                    )
                    .map_err(not_written)?;
            }
            None => {
                let hash = Digest::default().text(&id).text(&person).text(&role).done();
                let record: String = hash[..16].iter().map(|b| format!("{b:02x}")).collect();
                write
                    .execute(
                        "INSERT INTO book_people (id, book, person, role, place)
                         VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![record, id, person, role, place],
                    )
                    .map_err(not_written)?;
            }
        }
    }
    for (row, person, role, _) in now {
        if !wanted.contains(&(person, role)) {
            write
                .execute("DELETE FROM book_people WHERE id = ?1", [row])
                .map_err(not_written)?;
        }
    }
    // 旧版那两段文字都拆成人了才去掉，只拆了一段的话，另一段还要留着看。
    write
        .execute(
            "DELETE FROM book_credits WHERE book = ?1
             AND (authors = '' OR EXISTS
                 (SELECT 1 FROM book_people WHERE book = ?1 AND role = 'author'))
             AND (editors = '' OR EXISTS
                 (SELECT 1 FROM book_people WHERE book = ?1 AND role = 'editor'))
             AND EXISTS (SELECT 1 FROM book_people
                 WHERE book = ?1 AND role IN ('author', 'editor'))",
            [&id],
        )
        .map_err(not_written)?;
    Ok(())
}

/// 没见过的人加上；见过的按现在的名字，不在这里改名。
fn add_person(write: &mut Write<'_>, person: PersonId, name: &str) -> Result<(), ServiceError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(refused("人名不能空"));
    }
    write
        .execute(
            "INSERT OR IGNORE INTO people (id, name) VALUES (?1, ?2)",
            params![person.to_string(), name],
        )
        .map(drop)
        .map_err(not_written)
}

/// 改人名，以前的名字由库记下，仍搜得到。
pub fn rename_person(write: &mut Write<'_>, request: &RenamePerson) -> Result<(), ServiceError> {
    expect(write, Area::Catalog, request.base)?;
    let new = request.name.trim();
    if new.is_empty() {
        return Err(refused("人名不能空"));
    }
    let changed = write
        .execute(
            "UPDATE people SET name = ?2 WHERE id = ?1",
            params![request.person.to_string(), new],
        )
        .map_err(not_written)?;
    if changed == 0 {
        return Err(ErrorKind::NotFound(NotFound::Person).into());
    }
    write.touch(None, Area::Catalog)
}

/// 删掉一本书（还能找回），或者找回来。内容一点不动。
pub fn shelve(write: &mut Write<'_>, request: &ShelveBook) -> Result<(), ServiceError> {
    expect(write, Area::Catalog, request.base)?;
    let (from, to) = match request.shelf {
        BookShelf::Removed => ("ready", "removed"),
        BookShelf::InUse => ("removed", "ready"),
    };
    let changed = write
        .execute(
            "UPDATE books SET state = ?3 WHERE id = ?1 AND state = ?2",
            params![request.book.to_string(), from, to],
        )
        .map_err(not_written)?;
    if changed == 0 {
        return Err(ErrorKind::NotFound(NotFound::Book).into());
    }
    write.touch(None, Area::Catalog)
}

/// 新建一本还没有稿件内容的书。同一个书号再来一次，还是那一本，书目和人照后来填的改好。
pub fn create_empty(shelf: &Shelf, request: &CreateBook) -> Result<(), ServiceError> {
    let title = request.info.title.trim();
    if title.is_empty() {
        return Err(refused("书名不能空"));
    }
    // 记人在建书以后，不能等书建好了才说。
    if request.people.iter().any(|one| one.name.trim().is_empty()) {
        return Err(refused("人名不能空"));
    }
    let info = BookInfo {
        id: request.book,
        title: title.to_owned(),
        number: request.info.number.clone(),
        series: request.info.series,
        volume: request.info.volume,
        stage: request.info.stage,
    };
    let there: Option<String> = shelf
        .library()
        .read()?
        .query_row(
            // 没建成又没清掉的不算有。
            "SELECT manuscript FROM books WHERE id = ?1 AND state <> 'preparing'",
            [request.book.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(unreadable)?;
    match there {
        Some(manuscript) if manuscript != request.manuscript.to_string() => {
            return Err(refused("这个书号已经用过"));
        }
        Some(_) => {}
        None => {
            let new = NewBook {
                info: info.clone(),
                manuscript: request.manuscript,
                paragraphs: &[],
                original: None,
            };
            create_with(shelf, &new, |_| Ok(()))?;
            if request.people.is_empty() {
                return Ok(());
            }
        }
    }
    let people = request.people.clone();
    shelf.library().run(move |write| {
        set_info(write, &info)?;
        set_people(write, info.id, &people)?;
        write.touch(None, Area::Catalog)
    })
}

#[cfg(test)]
pub(super) const QUERIES: &[&str] = &[PEOPLE];
