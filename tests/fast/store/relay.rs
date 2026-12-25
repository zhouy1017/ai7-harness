//! 跨库补投：投两次与投一次相同，做不成的停在原处。

use ai7_protocol::error::ServiceError;
use ai7_store::{
    not_written,
    queue::{Target, Write},
    relay::{self, Event},
};

use super::{Fixture, failure, kill, one};

fn add(write: &mut Write<'_>, event: &Event) -> Result<(), ServiceError> {
    if event.kind == "坏的" {
        return Err(failure());
    }
    write
        .execute(
            "UPDATE books SET characters = coalesce(characters, 0) * 10 + ?1",
            [event.body.parse::<i64>().unwrap()],
        )
        .map(drop)
        .map_err(not_written)
}

fn send(fixture: &Fixture) -> Result<usize, ServiceError> {
    let library = (fixture.shelf.library(), Target::Library);
    relay::deliver(&fixture.book, library, add)
}

fn sum(fixture: &Fixture) -> Option<i64> {
    one(fixture.shelf.library(), "SELECT characters FROM books")
}

#[test]
fn delivering_twice_is_the_same_as_once() {
    let fixture = Fixture::new(&[]);
    fixture
        .book
        .run(|write| write.post(Target::Library, "加", &1).map(drop))
        .unwrap();
    // 业务没写成，事也不会送出去。
    let failed = fixture.book.run(|write| {
        write.post(Target::Library, "加", &9)?;
        Err::<(), _>(failure())
    });
    failed.unwrap_err();
    assert_eq!(send(&fixture).unwrap(), 1);
    // 来源库从旧备份恢复：标记没了，又送来一次。
    fixture
        .sql("UPDATE outbox SET delivered_at = NULL")
        .unwrap();
    assert_eq!(send(&fixture).unwrap(), 1);
    assert_eq!(sum(&fixture), Some(1));
    assert_eq!(send(&fixture).unwrap(), 0);
}

#[test]
fn an_event_that_fails_holds_the_later_ones_back() {
    let fixture = Fixture::new(&[]);
    fixture
        .book
        .run(|write| {
            write.post(Target::Library, "加", &1)?;
            write.post(Target::Library, "坏的", &2)?;
            write.post(Target::Library, "加", &3).map(drop)
        })
        .unwrap();
    assert_eq!(send(&fixture), Err(failure()));
    assert_eq!(sum(&fixture), Some(1));
    // 修好了接着送，前面那件不再做第二遍。
    fixture.sql("UPDATE outbox SET kind = '加'").unwrap();
    assert_eq!(send(&fixture).unwrap(), 2);
    assert_eq!(sum(&fixture), Some(123));
}

#[test]
fn a_kill_between_the_two_stores_is_made_good() {
    kill::relay_killed("applying 2");
}
