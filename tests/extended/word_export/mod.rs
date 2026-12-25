//! 慢的：一百万字的书稿，和在每份样例上乱改很多次。

#[path = "../../fast/word_export/book.rs"]
#[allow(dead_code)]
mod book;
#[path = "../../fast/word_export/make.rs"]
#[allow(dead_code)]
mod make;
#[path = "../../fast/word_export/reader.rs"]
#[allow(dead_code)]
mod reader;

use std::time::Instant;

use ai7_docx::{
    export::{ExportOptions, Failed},
    import::RevisionChoice,
};
use ai7_protocol::ops::manuscript::Part;

use book::{AT, Book};

const PARTS: [(Part, &str); 3] = [
    (Part::Body, "word/document.xml"),
    (Part::Footnote, "word/footnotes.xml"),
    (Part::Endnote, "word/endnotes.xml"),
];

#[test]
fn a_book_of_a_million_characters() {
    assert!(ai7_tests::task_id().is_some());
    let body: String = (0..5000)
        .map(|at| {
            let text = format!("第{at:05}段{}", "潮水记得每一条船。".repeat(22));
            make::plain(&text.chars().take(200).collect::<String>())
        })
        .collect();
    let original = make::docx(&body, &[]);
    let mut book = Book::open(original, RevisionChoice::IntoText);
    let count: usize = book
        .paragraphs
        .iter()
        .map(|one| one.text.chars().count())
        .sum();
    assert_eq!(count, 1_000_000);
    for at in (0..5000).step_by(5) {
        book.replace(at, "记得", "认得");
    }
    for at in (2..5000).step_by(10) {
        book.suggest(at, "一条", "一艘").body = Some("量词。".into());
    }
    let start = Instant::now();
    let built = book.export(ExportOptions::default());
    println!(
        "百万字导出（改一千段、五百条建议带批注）：{:?}，{} 字节",
        start.elapsed(),
        built.bytes.len()
    );
    assert_eq!(
        (built.edits, built.suggestions, built.comments),
        (1000, 500, 500)
    );
    assert_eq!(
        reader::read(&built.bytes, PARTS[0].1, reader::View::Reject),
        reader::read(&book.original, PARTS[0].1, reader::View::Reject)
    );
}

/// 固定种子的小随机数，失败了能照样重来。
struct Dice(u64);

impl Dice {
    fn under(&mut self, n: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        ((self.0 >> 33) as usize) % n.max(1)
    }
}

/// 段里随便挑几个字。
fn words(text: &str, dice: &mut Dice) -> Option<String> {
    let all: Vec<char> = text.chars().collect();
    if all.is_empty() {
        return None;
    }
    let from = dice.under(all.len());
    let to = (from + 1 + dice.under(6)).min(all.len());
    Some(all[from..to].iter().collect())
}

fn mess(book: &mut Book, dice: &mut Dice) {
    for _ in 0..1 + dice.under(8) {
        let count = book.paragraphs.len();
        let at = dice.under(count);
        let same = |book: &Book, other: usize| {
            book.paragraphs.get(other).is_some_and(|one| {
                (one.part, one.cell) == (book.paragraphs[at].part, book.paragraphs[at].cell)
            })
        };
        let text = book.paragraphs[at].text.clone();
        let picked = words(&text, dice);
        match (dice.under(7), picked) {
            (0, Some(old)) => {
                let new = ["", "改过", "𠮷<&>", "一\t二", "上\n下"][dice.under(5)];
                book.replace(at, &old, new);
            }
            (1, Some(before)) => {
                let new = book.split(at, &before);
                book.paragraphs[new].level = book.paragraphs[at].level;
            }
            (2, _) if same(book, at + 1) => book.merge(at),
            (3, _) if same(book, at + 1) || (at > 0 && same(book, at - 1)) => {
                if book.paragraphs[at].anchors.is_empty() {
                    book.paragraphs.remove(at);
                }
            }
            (4, _) => {
                book.insert(at + 1, "新添的一段。");
                book.paragraphs[at + 1].cell = book.paragraphs[at].cell;
            }
            (5, _) if same(book, at + 1) && book.paragraphs[at].anchors.is_empty() => {
                let moved = book.paragraphs.remove(at);
                book.paragraphs.insert(at + 1, moved);
            }
            (6, _) => book.paragraphs[at].level = dice.under(4) as u32,
            _ => {}
        }
    }
}

#[test]
fn every_sample_edited_at_random() {
    let samples = [
        "tests/fixtures09/word/revised.docx",
        "tests/fixtures09/word/chapters.docx",
        "tests/fixtures09/word/point-comment.docx",
        "tests/fixtures09/word/embedded-object.docx",
        "tests/fixtures09/word-doc/sample.doc",
        "SampleBooks/sample1.docx",
        "SampleBooks/luxun-zhaohua-xishi.docx",
    ];
    let mut refused = std::collections::BTreeMap::new();
    let mut wrong = Vec::new();
    let mut tried = 0;
    for (number, name) in samples.iter().enumerate() {
        let bytes = std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join(name),
        )
        .unwrap();
        for choice in [RevisionChoice::IntoText, RevisionChoice::AsMarks] {
            let rounds = if name.starts_with("SampleBooks") {
                12
            } else {
                150
            };
            for round in 0..rounds {
                let seed = (number as u64) << 32 | round;
                let mut dice = Dice(seed);
                let mut book = Book::open(bytes.clone(), choice);
                // 导进来的记号照原来的位置说话，改字之前先拿掉。
                let imported = std::mem::take(&mut book.marks);
                mess(&mut book, &mut dice);
                if imported.is_empty() {
                    for _ in 0..dice.under(5) {
                        let at = dice.under(book.paragraphs.len());
                        let text = book.paragraphs[at].text.clone();
                        let Some(old) = words(&text, &mut dice) else {
                            continue;
                        };
                        match dice.under(2) {
                            0 => drop(book.suggest(at, &old, "提议")),
                            _ => drop(book.comment(at, &old, "看看。")),
                        }
                    }
                }
                let options = ExportOptions {
                    show_edits: dice.under(4) != 0,
                    ..Default::default()
                };
                tried += 1;
                let built = match book.build(options) {
                    Ok(built) => built,
                    Err(Failed::Refused { detail, .. }) => {
                        refused.entry(detail).or_insert((name, choice, seed, 0)).3 += 1;
                        continue;
                    }
                    Err(Failed::Cancelled) => unreachable!(),
                };
                reader::sound(&built.bytes);
                // 独立读法再对一遍原稿：记修订时全部拒绝就是原件。
                if choice == RevisionChoice::IntoText && options.show_edits {
                    for (_, part) in PARTS {
                        let flat = |list: Vec<String>| list.join("\n").replace('\n', "");
                        let original = reader::read(&book.original, part, reader::View::Reject);
                        let back = reader::read(&built.bytes, part, reader::View::Reject);
                        if flat(back) != flat(original) {
                            wrong.push((name, choice, seed, part));
                        }
                    }
                }
                assert_eq!(
                    built.number,
                    ai7_docx::export::build(&book.request(options, AT), &|| false)
                        .unwrap()
                        .number
                );
            }
        }
    }
    println!("试了 {tried} 次");
    // 眼下唯一拒得有道理的一种：原件里由几段连成的一段又被挪了地方。
    assert!(
        refused.keys().all(|one| one.contains("由几段连成")),
        "{refused:?}"
    );
    for (detail, (name, choice, seed, count)) in &refused {
        println!("拒绝 {count} 次：{detail}（例：{name} {choice:?} 种子 {seed}）");
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}
