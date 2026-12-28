use super::{numbers::all_kept, *};

#[test]
fn numbers_are_compared_after_normalising() {
    for (source, translation) in [
        ("3 million people", "300 万人"),
        ("3 million people", "三百万人"),
        ("$1.5 billion", "15亿美元"),
        ("2.5 trillion", "2.5万亿"),
        ("1,200,000 copies", "一百二十万册"),
        ("12 thousand", "1.2万"),
        ("In 1984, 50% left", "一九八四年，百分之五十的人走了"),
        ("50 per cent", "50％"),
        ("the 1990s", "20世纪90年代"),
        ("chapter 21", "第二十一章"),
        ("10,005 votes", "一万零五票"),
        ("３ cats", "三只猫"),
    ] {
        assert!(all_kept(source, translation), "{source} / {translation}");
    }
    for (source, translation) in [
        ("3 million people", "30 万人"),
        ("In 1984 he left", "他在 1948 年走了"),
        ("50% left", "50 人走了"),
        ("50% left", "百分之十五的人走了"),
        ("2 cats and 7 dogs", "两只猫和几条狗"),
    ] {
        assert!(!all_kept(source, translation), "{source} / {translation}");
    }
}

#[test]
fn long_paragraphs_are_cut_by_sentence_and_nothing_is_lost() {
    let long = "This sentence is long enough to matter. ".repeat(100);
    let solid = "字".repeat(3_100);
    let spaced = "word ".repeat(700);
    for text in [long, solid, spaced] {
        let job = Job::new(&["Short.", "", &text], Vec::new());
        let pieces = &job.pieces()[1..];
        assert!(pieces.len() > 1);
        assert_eq!((pieces[0].label.as_str(), pieces[0].part), ("3.1", 1));
        assert!(pieces.iter().all(|one| one.text.chars().count() <= 1_500));
        let joined: String = pieces.iter().map(|one| one.text.as_str()).collect();
        assert_eq!(joined, text);
    }
}

fn said(job: &Job, items: &[(&str, &str)]) -> Vec<Line> {
    let mut kept = Kept::new();
    while let Some(batch) = next(job, &kept) {
        let sent: Vec<String> = batch.labels().map(str::to_owned).collect();
        let reply = Reply {
            end: End::Done,
            items: items
                .iter()
                .map(|(label, text)| ((*label).to_owned(), (*text).to_owned()))
                .collect(),
        };
        receive(job, &mut kept, &sent, &reply).unwrap();
    }
    report(job, &kept)
}

#[test]
fn what_was_not_translated_is_not_called_done() {
    let english = "Nobody in the village slept that night because the river kept rising higher.";
    let other = "The accounts are filed every quarter by the clerk who keeps the old ledger.";
    let job = Job::new(&[english, other], Vec::new());
    let half = "那一夜村里没有人睡着，因为 the river kept rising higher and higher until the morning \
                came over the hills。";
    for items in [
        [("1", english), ("2", "文书每季度归档账目。")],
        [("1", half), ("2", "文书每季度归档账目。")],
        [
            ("1", "文书每季度归档一次账目。"),
            ("2", "文书每季度归档一次账目。"),
        ],
    ] {
        assert!(!said(&job, &items)[0].complete(), "{items:?}");
    }
    let lines = said(&job, &[("1", "那一夜村里没有人睡着。"), ("2", "")]);
    assert!(lines[0].complete());
    assert_eq!(lines[1].doubts, [Doubt::Missing]);
    // 多出没发过的号、同一个号给两次，都不认。
    let lines = said(
        &job,
        &[
            ("1", "那一夜没人睡着。"),
            ("2", "账目归档。"),
            ("3", "多出的。"),
        ],
    );
    assert!(lines.iter().all(|one| !one.complete()));
    let lines = said(
        &job,
        &[
            ("1", "那一夜没人睡着。"),
            ("1", "另一种说法。"),
            ("2", "账目归档。"),
        ],
    );
    assert!(!lines[0].complete() && lines[1].complete());
}

#[test]
fn a_web_address_does_not_excuse_a_paragraph_left_in_english() {
    let prose = format!(
        "The full record is kept at https://example.org for anyone. {}",
        "Nobody in the village slept that night because the river kept rising. ".repeat(5)
    );
    let answer = "Nobody slept in the village as the river rose through the night.";
    let lines = said(&Job::new(&[&prose], Vec::new()), &[("1", answer)]);
    assert!(!lines[0].complete());
    // 书目照原样留着不算没翻。
    let entry = "Marlow, Ada. The Hollow Creek Flood. Oxford University Press, 1984.";
    let lines = said(&Job::new(&[entry], Vec::new()), &[("1", entry)]);
    assert!(lines[0].complete() && lines[0].doubts.is_empty());
}

#[test]
fn context_is_the_two_pieces_before() {
    let texts: Vec<String> = (1..=10).map(|n| format!("Line {n}.")).collect();
    let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
    let job = Job::new(&refs, Vec::new());
    let mut kept = Kept::new();
    let first = next(&job, &kept).unwrap();
    assert!(first.context.is_empty());
    assert_eq!(first.pieces.len(), 8);
    let sent: Vec<String> = first.labels().map(str::to_owned).collect();
    let items = sent.iter().map(|one| (one.clone(), format!("第{one}行。")));
    let reply = Reply {
        end: End::Done,
        items: items.collect(),
    };
    receive(&job, &mut kept, &sent, &reply).unwrap();
    assert_eq!(
        next(&job, &kept).unwrap().context,
        [
            ("Line 7.".to_owned(), "第7行。".to_owned()),
            ("Line 8.".to_owned(), "第8行。".to_owned()),
        ]
    );
}
