//! 开机：换格式、坏了的总库、没有列出来的书。

use ai7_protocol::ops::{ReadData, ReadOp, library::ReadBooks, system::DataState};

use super::support::{Client, hold, options, seed, status};

/// 换新格式的时候说正在准备，换完就能用；没有数过的书，第几稿是空的，不编数。
#[tokio::test]
async fn an_older_library_says_what_state_it_is_in() {
    let dir = ai7_tests::new_data_dir();
    crate::r1::old_format(&dir);
    let busy = hold(&dir.join("library.sqlite"));
    let mut client = Client::open(options(&dir)).await;
    assert_eq!(status(&mut client).await.data, DataState::Preparing);
    drop(busy);
    let books = ReadOp::Books(ReadBooks::default());
    let Ok(ReadData::Books(all)) = client.read(books.clone()).await else {
        panic!("应当读到书目");
    };
    assert_eq!(all.items, []);
    let now = status(&mut client).await;
    assert_eq!((now.data, now.unlisted), (DataState::Ready, None));
    client.close().await;

    seed(&dir, &[("自拟", "秋夜")]);
    let mut client = Client::open(options(&dir)).await;
    let Ok(ReadData::Books(all)) = client.read(books).await else {
        panic!("应当读到书目");
    };
    assert_eq!(all.items[0].round, None);
    client.close().await;
}
