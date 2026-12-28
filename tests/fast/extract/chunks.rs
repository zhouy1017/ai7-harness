use ai7_library::extract::{Chunk, Extracted, Kind, Limits, Why, chunks, extract, from_paragraphs};

use super::{
    files::{cn, column, lines, para, pdf},
    read,
};

/// 固定种子的乱数，出了错能照样重来。
struct Random(u64);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }

    fn text(&mut self, length: usize, alphabet: &[char]) -> String {
        (0..length)
            .map(|_| alphabet[self.below(alphabet.len())])
            .collect()
    }
}

fn prose(random: &mut Random, paragraphs: usize) -> Vec<String> {
    let alphabet: Vec<char> = "天色将晚河面起雾老船工收了缆绳把灯挂在桅杆上，。！"
        .chars()
        .collect();
    (0..paragraphs)
        .map(|_| {
            let length = 20 + random.below(300);
            format!("{}。", random.text(length, &alphabet))
        })
        .collect()
}

fn document(paragraphs: &[String]) -> Extracted {
    let given: Vec<(Option<u8>, &str)> = paragraphs.iter().map(|p| (None, p.as_str())).collect();
    from_paragraphs(Kind::Word, None, &given, &Limits::default()).unwrap()
}

fn check(of: &Extracted) -> Vec<Chunk> {
    let pieces = chunks(of);
    let body = of.body();
    assert_eq!(
        pieces.iter().map(|c| c.text.as_str()).collect::<String>(),
        body
    );
    for piece in &pieces {
        let span = piece.span.as_ref().expect("有字的块都有位置");
        assert_eq!(of.fetch(span).unwrap(), piece.text);
    }
    pieces
}

#[test]
fn chunks_add_up_to_the_body_keep_to_their_size_and_quote_back_exactly() {
    let mut random = Random(0x5eed);
    for round in 0..40 {
        let count = 1 + random.below(30);
        let pieces = check(&document(&prose(&mut random, count)));
        for piece in &pieces[..pieces.len() - 1] {
            let length = piece.text.chars().count();
            assert!((250..=500).contains(&length), "第 {round} 轮：{length}");
        }
        assert!(pieces.last().unwrap().text.chars().count() <= 500);
    }
    // 没有标点、全是同一个字的长段也切得开。
    let flat = check(&document(&["啊".repeat(3_000)]));
    assert!(flat.len() >= 6 && flat.iter().all(|c| c.text.chars().count() <= 500));
}

#[test]
fn the_same_bytes_cut_the_same_and_one_change_leaves_the_other_ids_alone() {
    let mut random = Random(7);
    let mut paragraphs = prose(&mut random, 80);
    let before = check(&document(&paragraphs));
    assert_eq!(before, chunks(&document(&paragraphs)));
    paragraphs[40].insert_str(0, "这里添了一句话。");
    let after = check(&document(&paragraphs));
    let ids: Vec<&str> = after.iter().map(|c| c.id.as_str()).collect();
    let lost = before
        .iter()
        .filter(|c| !ids.contains(&c.id.as_str()))
        .count();
    assert!((1..=4).contains(&lost), "{lost}/{}", before.len());
    assert_eq!(before.first().unwrap().id, after.first().unwrap().id);
    assert_eq!(before.last().unwrap().id, after.last().unwrap().id);
    assert_eq!(before.last().unwrap().digest, after.last().unwrap().digest);
    let mut all = ids.clone();
    all.sort_unstable();
    all.dedup();
    assert_eq!(all.len(), ids.len(), "编号不重");
}

#[test]
fn identical_chunks_keep_their_content_id_after_an_edit_or_deletion() {
    let text = "甲".repeat(500);
    let original = check(&document(&[text.repeat(6)]));
    assert_eq!(original.len(), 6);
    assert!(
        original
            .iter()
            .all(|one| one.text == text && one.id == original[0].id)
    );
    for pair in original.windows(2) {
        assert_ne!(pair[0].span, pair[1].span);
    }
    let edited = check(&document(&[format!("乙{}", "甲".repeat(2999))]));
    assert_eq!(edited.len(), 6);
    assert_ne!(edited[0].id, original[0].id);
    assert!(edited[1..].iter().all(|one| one.id == original[0].id));
    let deleted = check(&document(&[text.repeat(5)]));
    assert_eq!(deleted.len(), 5);
    assert!(deleted.iter().all(|one| one.id == original[0].id));
}

#[test]
fn intermediate_lengths_can_be_split_without_a_short_chunk() {
    let pieces = check(&document(&["甲".repeat(749)]));
    assert_eq!(pieces.len(), 2);
    assert!(
        pieces
            .iter()
            .all(|one| (300..=500).contains(&one.text.chars().count()))
    );
}

#[test]
fn a_paragraph_separator_has_an_exact_position_of_its_own() {
    let of = document(&["甲".repeat(399), "乙".repeat(400)]);
    let pieces = check(&of);
    assert_eq!(pieces[0].text.chars().last(), Some('\n'));
    assert_eq!(of.fetch(&of.span(399, 400).unwrap()).as_deref(), Some("\n"));
}

/// 正文加上列出的（页眉、藏字、乱码），等于取到的全部字。
#[test]
fn body_and_listed_text_together_are_everything_that_was_drawn() {
    let mut random = Random(0xfeed);
    let alphabet: Vec<char> = "河水船灯雾人夜渡岸桅缆风雨山月".chars().collect();
    for round in 0..12 {
        let mut drawn = String::new();
        let columns = 1 + random.below(2);
        let pages = (1..=3 + random.below(4))
            .map(|n| {
                let mut content = vec![
                    cn(40.0, 575.0, 9.0, "河上旧事"),
                    cn(200.0, 30.0, 9.0, &n.to_string()),
                ];
                drawn.push_str("河上旧事");
                drawn.push_str(&n.to_string());
                for at in 0..columns {
                    let length = 40 + random.below(120);
                    let text = random.text(length, &alphabet);
                    drawn.push_str(&text);
                    let across = if columns == 1 { 28 } else { 13 };
                    content.extend(column(
                        40.0 + at as f32 * 195.0,
                        540.0,
                        20.0,
                        &lines(&[text], across),
                    ));
                }
                if random.below(2) == 0 {
                    let secret = random.text(5, &alphabet);
                    drawn.push_str(&secret);
                    content.push(format!("1 1 1 rg {} 0 g\n", cn(40.0, 60.0, 12.0, &secret)));
                }
                content.concat().into()
            })
            .collect();
        let read = extract(&pdf(pages), &Limits::default()).unwrap();
        let mut got: Vec<char> = read
            .body()
            .chars()
            .chain(read.removed.iter().flat_map(|r| r.text.chars()))
            .filter(|c| !c.is_whitespace())
            .collect();
        let mut want: Vec<char> = drawn.chars().collect();
        got.sort_unstable();
        want.sort_unstable();
        assert_eq!(got, want, "第 {round} 轮，{columns} 栏");
        // 五页起单双页各有三页以上，页眉一定认得出。
        if read.pages >= Some(5) {
            assert!(
                read.removed.iter().any(|r| r.why == Why::RunningHead),
                "第 {round} 轮"
            );
        }
        check(&read);
    }
}

#[test]
fn a_chunk_over_pages_names_both_of_them() {
    let whole = para(1, 120);
    let rows = lines(std::slice::from_ref(&whole), 28);
    let read = read(&pdf(vec![
        column(40.0, 550.0, 20.0, &rows[..3]).concat().into(),
        column(40.0, 550.0, 20.0, &rows[3..]).concat().into(),
    ]));
    let pieces = check(&read);
    let span = pieces[0].span.as_ref().unwrap();
    let page = |p| match p {
        ai7_library::extract::Position::Page { page, .. } => page,
        ai7_library::extract::Position::Paragraph { .. } => 0,
    };
    assert_eq!((page(span.first), page(span.last)), (1, 2));
}
