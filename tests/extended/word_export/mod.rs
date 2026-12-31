//! 慢的：一百万字的书稿，和在每份样例上乱改很多次。

#[path = "../../fast/word_export/book.rs"]
#[allow(dead_code)]
mod book;
#[path = "../../fast/word_export/dice.rs"]
#[allow(dead_code)]
mod dice;
#[path = "../../fast/word_export/library.rs"]
#[allow(dead_code)]
mod library;
#[path = "../../fast/word_export/make.rs"]
#[allow(dead_code)]
mod make;
#[path = "../../fast/word_export/reader.rs"]
#[allow(dead_code)]
mod reader;
#[path = "../../fast/word_export/returned.rs"]
#[allow(dead_code)]
mod returned;
#[path = "../../fast/word_export/rings.rs"]
#[allow(dead_code)]
mod rings;
#[path = "../../fast/word_export/said.rs"]
#[allow(dead_code)]
mod said;
#[path = "../../fast/word_export/sweep.rs"]
#[allow(dead_code)]
mod sweep;
#[path = "../../fast/word_export/veils.rs"]
#[allow(dead_code)]
mod veils;
#[path = "../../fast/word_export/wrote.rs"]
#[allow(dead_code)]
mod wrote;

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
        // 表格里的段一动就整份拒绝，另有用例。
        let free = |one: &usize| book.paragraphs[*one].cell.is_none();
        let free: Vec<usize> = (0..book.paragraphs.len()).filter(free).collect();
        let Some(&at) = free.get(dice.under(free.len())) else {
            return;
        };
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
                    book.remove(at);
                }
            }
            (4, _) => book.insert(at + 1, "新添的一段。"),
            (5, _) if same(book, at + 1) => book.shift(at, at + 1),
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
    // 每份样例的每种收法各走各的，种子还是照样例和局数算。
    let each = |number: usize, name: &'static str, choice: RevisionChoice| {
        let mut refused = Vec::new();
        let mut wrong = Vec::new();
        let mut tried = 0;
        let bytes = std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join(name),
        )
        .unwrap();
        let rounds = if name.starts_with("SampleBooks") {
            12
        } else {
            150
        };
        for round in 0..rounds {
            let seed = (number as u64) << 32 | round;
            let mut dice = Dice(seed);
            let mut book = Book::open(bytes.clone(), choice);
            mess(&mut book, &mut dice);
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
            let options = ExportOptions {
                show_edits: dice.under(4) != 0,
                ..Default::default()
            };
            tried += 1;
            let built = match book.build(options) {
                Ok(built) => built,
                Err(Failed::Cancelled) => unreachable!(),
                Err(why) => {
                    let why = format!("{why:?}");
                    refused.push((name, choice, seed, why));
                    continue;
                }
            };
            reader::sound(&built.bytes);
            reader::lawful(&built.bytes);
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
        (tried, refused, wrong)
    };
    let all: Vec<_> = std::thread::scope(|scope| {
        let mut all = Vec::new();
        for (number, name) in samples.into_iter().enumerate() {
            for choice in [RevisionChoice::IntoText, RevisionChoice::AsMarks] {
                all.push(scope.spawn(move || each(number, name, choice)));
            }
        }
        all.into_iter().map(|one| one.join().unwrap()).collect()
    });
    let tried: usize = all.iter().map(|one| one.0).sum();
    let refused: Vec<_> = all.iter().flat_map(|one| &one.1).collect();
    let wrong: Vec<_> = all.iter().flat_map(|one| &one.2).collect();
    println!("试了 {tried} 次");
    assert!(refused.is_empty(), "{refused:?}");
    assert!(wrong.is_empty(), "{wrong:?}");
}

#[test]
fn hidden_words_stay_hidden_in_four_hundred_books() {
    veils::play_all((0..400).chain([614, 868]), veils::Kind::Alike);
}

#[test]
fn bold_and_italic_follow_their_words_in_four_hundred_books() {
    veils::play_all((0..400).chain([799]), veils::Kind::Unique);
}

/// 带着移动的稿子，批注里也有藏着的字。
#[test]
fn moved_words_stay_hidden_in_four_hundred_books() {
    veils::play_all(0..400, veils::Kind::Moved);
}

/// 批注圈着作者插进来的字的稿子。
#[test]
fn circled_insertions_stay_circled_in_four_hundred_books() {
    veils::play_all(0..400, veils::Kind::Inserted);
}

/// 同样的稿子，导出、收回来、再导出，走三遍。
#[test]
fn circled_insertions_go_out_and_come_back_three_times() {
    // 后面几个认错过。
    let known = [
        2_001_283, 2_002_048, 2_002_486, 2_003_199, 2_003_297, 2_003_590, 2_003_628,
    ];
    dice::rounds((0..400).chain(known), |seed| {
        returned::play(seed, returned::Lean::Inserted)
    });
}

/// 作者的插入、替换、删除建议，编辑改写过再导出。
#[test]
fn reworded_suggestions_go_out_and_come_back_three_times() {
    dice::rounds(0..200, |seed| {
        returned::play(seed, returned::Lean::Reworded)
    });
}

/// 圈着几段的批注，段落随便并、拆、挪、删、改。
#[test]
fn comments_circle_the_same_words_whatever_the_paragraphs_do() {
    // 末一个：整段照抄、只是挪了地方，圈着的字也算搬走了。
    dice::rounds((0..150).chain([30_953]), rings::play);
}

/// 批注圈着作者插进来的字，后一半的还改写。
#[test]
fn comments_keep_to_the_inserted_words_whatever_the_paragraphs_do() {
    for reworded in [false, true] {
        dice::rounds(0..150, |seed| rings::play_inserted(seed, reworded));
    }
}

/// 作者批注里藏着的字，怎么改都不露。
#[test]
fn hidden_letters_of_comments_never_show_in_three_hundred_books() {
    dice::rounds(0..300, said::play);
}

/// 导出、收回来、再导出，走三遍。
#[test]
fn four_hundred_books_go_out_and_come_back_three_times() {
    dice::rounds((0..400).chain([531]), |seed| {
        returned::play(seed, returned::Lean::None)
    });
}

/// 小稿穷举每一组实际走了几例、收回再导了几例次、各为什么跳过了几例。数写死：筛出零例、悄悄少走了，都要红。
const SWEPT: [&str; 38] = [
    "A 并正文：走 251，再导 502，跳过 没有这个字或这一笔×53",
    "A 转标记：走 364，再导 728，跳过 没有这个字或这一笔×125",
    "B 并正文：走 111，再导 222，跳过 没有这个字或这一笔×193",
    "B 转标记：走 191，再导 382，跳过 没有这个字或这一笔×298",
    "C 并正文：走 188，再导 376，跳过 没有这个字或这一笔×116",
    "C 转标记：走 289，再导 578，跳过 没有这个字或这一笔×200",
    "D 并正文：走 161，再导 322，跳过 没有这个字或这一笔×143",
    "D 转标记：走 253，再导 506，跳过 没有这个字或这一笔×236",
    "E 并正文：走 251，再导 502，跳过 没有这个字或这一笔×53",
    "E 转标记：走 364，再导 728，跳过 没有这个字或这一笔×125",
    "F 并正文：走 251，再导 502，跳过 没有这个字或这一笔×53",
    "F 转标记：走 364，再导 728，跳过 没有这个字或这一笔×125",
    "G 并正文：走 252，再导 504，跳过 没有这个字或这一笔×52",
    "G 转标记：走 329，再导 658，跳过 没有这个字或这一笔×160",
    "H 并正文：走 251，再导 502，跳过 没有这个字或这一笔×53",
    "H 转标记：走 251，再导 502，跳过 没有这个字或这一笔×238",
    "I 并正文：走 111，再导 222，跳过 没有这个字或这一笔×193",
    "I 转标记：走 282，再导 564，跳过 建议的位置待确认×4、没有这个字或这一笔×203",
    "J 并正文：走 111，再导 222，跳过 没有这个字或这一笔×193",
    "J 转标记：走 250，再导 500，跳过 没有这个字或这一笔×239",
    "K 并正文：走 111，再导 222，跳过 没有这个字或这一笔×196",
    "K 转标记：走 278，再导 556，跳过 没有这个字或这一笔×349",
    "L 并正文：走 111，再导 222，跳过 没有这个字或这一笔×197",
    "L 转标记：走 311，再导 622，跳过 没有这个字或这一笔×366",
    "M 并正文：走 265，再导 530，跳过 没有这个字或这一笔×39",
    "M 转标记：走 265，再导 530，跳过 没有这个字或这一笔×224",
    "N 并正文：走 265，再导 530，跳过 没有这个字或这一笔×39",
    "N 转标记：走 378，再导 756，跳过 没有这个字或这一笔×111",
    "O 并正文：走 258，再导 516，跳过 没有这个字或这一笔×46",
    "O 转标记：走 258，再导 516，跳过 没有这个字或这一笔×231",
    "P 并正文：走 2，再导 4，跳过 服务说只读×287、没有这个字或这一笔×15",
    "P 转标记：走 6，再导 12，跳过 服务说只读×432、没有这个字或这一笔×51",
    "Q 并正文：走 222，再导 444，跳过 服务不让：NoSuchParagraph×1、没有这个字或这一笔×81",
    "Q 转标记：走 329，再导 658，跳过 服务不让：NoSuchParagraph×1、没有这个字或这一笔×159",
    "R 并正文：走 7，再导 0，跳过 没有这个字或这一笔×3",
    "R 转标记：走 7，再导 0，跳过 没有这个字或这一笔×3",
    "S 并正文：走 251，再导 502，跳过 没有这个字或这一笔×53",
    "S 转标记：走 251，再导 502，跳过 没有这个字或这一笔×238",
];

/// 小稿穷举：十九种小稿，一步和两步连着改的改法全走，两种收法、两种带批注的导出，每条批注都核，都收回再导一遍。
/// 只想走其中一种时，把 `AI7_SWEEP` 设成它名字开头的那个字母（这时不核例数）。
#[test]
fn every_small_edit_keeps_every_circle() {
    let only = std::env::var("AI7_SWEEP").unwrap_or_default();
    let all: Vec<_> = sweep::shapes()
        .into_iter()
        .filter(|one| one.name.starts_with(&only))
        .collect();
    let found = std::sync::Mutex::new((sweep::Swept::default(), Vec::new()));
    let started = Instant::now();
    dice::rounds(0..all.len() as u64 * 2, |seed| {
        let choice = [RevisionChoice::AsMarks, RevisionChoice::IntoText][seed as usize % 2];
        let shape = &all[seed as usize / 2];
        let one = sweep::all_of(shape, choice, true);
        let mut found = found.lock().unwrap();
        found.1.push(sweep::tally(shape.name, choice, &one));
        found.0.add(one);
        Ok(())
    });
    println!("小稿穷举用了 {:?}", started.elapsed());
    let (found, counts) = found.into_inner().unwrap();
    match only.is_empty() {
        true => sweep::settle_with(found, counts, &SWEPT),
        false => sweep::settle(found),
    }
}
