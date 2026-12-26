//! 整条路：从进库到出门。各块接通以后接在后面。

use ai7_protocol::ops::{ReadData, ReadOp, WriteOp, library::*};

use super::support::{Client, options, seed};

/// 改了书目和稿件，关掉再开：两边都在，字数和稿次照实。
#[tokio::test]
async fn what_was_written_is_there_after_a_restart() {
    let dir = ai7_tests::new_data_dir();
    let id = seed(&dir, &[("自拟", "秋夜")])[0];
    let mut client = Client::open(options(&dir)).await;
    let read = ReadOp::Book(ReadBook { book: id });
    let Ok((ReadData::Book(found), base)) = client.read_at(read.clone()).await else {
        panic!("应当读到这本书");
    };
    let change = WriteOp::ChangeBook(ChangeBook {
        base,
        book: id,
        info: BookInfo {
            title: "自拟的书".into(),
            volume: Some(2),
            ..found.summary.info
        },
        people: vec![],
    });
    client
        .write(ai7_protocol::ids::WriteId::random(), change)
        .await
        .unwrap();
    client.edit("自拟的书", "很冷的").await;
    client.close().await;

    let mut client = Client::open(options(&dir)).await;
    let Ok(ReadData::Book(found)) = client.read(read).await else {
        panic!("应当读到这本书");
    };
    assert_eq!(found.summary.info.volume, Some(2));
    assert_eq!(found.summary.characters, Some(5));
    assert_eq!(found.summary.round, None);
    let (_, page, _) = client.open_book("自拟的书").await;
    assert_eq!(page.paragraphs[0].text, "很冷的秋夜");
    client.close().await;
}
