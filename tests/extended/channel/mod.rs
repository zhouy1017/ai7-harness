//! 真的读 60 秒：心跳、保存和别的读一直照常，这个读也照常读完。

use std::time::{Duration, Instant};

use ai7_protocol::{
    ids::WriteId,
    message::Outcome,
    ops::{ReadData, ReadOp, library::ReadBooks},
};

#[allow(dead_code)]
#[path = "../../fast/channel/client.rs"]
mod client;

use client::{Client, edit, options, small_book};

#[tokio::test]
async fn a_minute_long_read_holds_nothing_up() {
    const SLOW: Duration = Duration::from_secs(60);
    let dir = ai7_tests::new_data_dir();
    let sample = small_book(&dir, &["秋夜"]);
    let mut client = Client::open(&dir, Some(sample)).await;
    let manuscript = client.first_book().await.manuscript;
    client.close().await;

    let mut slow = options(&dir, None);
    slow.trial.slow_list = Some(SLOW);
    let mut client = Client::open_with(slow).await;
    let begun = Instant::now();
    let list = client
        .send_read(ReadOp::Books(ReadBooks::default()), 180_000)
        .await;
    let (mut beats, mut longest) = (0, Duration::ZERO);
    while begun.elapsed() < SLOW - Duration::from_secs(2) {
        let asked = Instant::now();
        beats += 1;
        client.ping(beats).await;
        assert_eq!(client.next_pong().await, beats);
        let (all, version) = client.paragraphs(manuscript).await;
        let op = edit(manuscript, version, &[(all[0].id, 0, 0, "甲")]);
        client.write(WriteId::random(), op).await.unwrap();
        longest = longest.max(asked.elapsed());
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let outcome = client.response(list).await;
    assert!(begun.elapsed() >= SLOW);
    let Outcome::Read {
        data: ReadData::Books(all),
        ..
    } = outcome
    else {
        panic!("慢的读没有读完：{outcome:?}");
    };
    assert_eq!(all.items[0].manuscript, manuscript);
    println!("心跳 {beats} 次，每次连同一读一写最久 {longest:?}");
    assert!(longest < Duration::from_secs(5));
    client.close().await;
}
