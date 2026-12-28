use ai7_protocol::position::Position;
use ai7_reading::windows::{Block, Chapter, Role, chunk, count};
use ai7_text::{sentences, utf16_len};

use super::{Draft, even, pid, prose};

/// 简单的可复现随机数。
struct Dice(u64);

impl Dice {
    fn roll(&mut self, below: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        (self.0 >> 33) % below
    }
}

fn random_draft(seed: u64) -> Draft {
    let mut dice = Dice(seed);
    let mut draft = Draft::default();
    let mut id = 0;
    for _ in 0..1 + dice.roll(6) {
        let mut chapter = Vec::new();
        // 空章、只有一段、只有标题都要出现。
        let paragraphs = match dice.roll(6) {
            0 => 0,
            1 => 1,
            _ => dice.roll(40),
        };
        for number in 0..paragraphs {
            id += 1;
            let role = match dice.roll(10) {
                0 => Role::Divider,
                1 => Role::Heading,
                _ if number == 0 => Role::Heading,
                _ => Role::Body,
            };
            let text = match dice.roll(12) {
                0 => String::new(),
                1 => "　　".to_owned(),
                2 => prose(5000 + dice.roll(9000) as usize),
                3 => "没有句号的长段𠮷👨‍👩‍👧".repeat(1 + dice.roll(900) as usize),
                _ => format!("　　{}", prose(1 + dice.roll(900) as usize)),
            };
            chapter.push((id, role, text));
        }
        draft.chapters.push(chapter);
    }
    draft
}

fn own_text(draft: &Draft, blocks: &[Block]) -> String {
    blocks
        .iter()
        .flat_map(|block| &block.own)
        .map(|piece| draft.text_of(piece.at))
        .collect()
}

/// 每段的各片按位置首尾相接，从 0 盖到段尾。重复的文字比不出位置错，要单看。
fn check_places(draft: &Draft, blocks: &[Block]) {
    for (id, _, text) in draft.chapters.iter().flatten() {
        let mut reached = 0;
        for piece in blocks.iter().flat_map(|block| &block.own) {
            if piece.at.paragraph == pid(*id) {
                assert_eq!(piece.at.start, reached, "段 {id} 的片没接上");
                reached = piece.at.end;
            }
        }
        assert_eq!(reached, utf16_len(text), "段 {id} 没盖到段尾");
    }
}

/// 一块不超过 5000 字，章尾并进来的不足 1000 字可以多出来；单单一句就超过的不切。
fn check_size(draft: &Draft, block: &Block) {
    let sentence = block
        .own
        .iter()
        .map(|one| draft.text_of(one.at))
        .filter(|text| sentences(text).len() == 1)
        .map(count)
        .max()
        .unwrap_or(0);
    assert!(
        block.chars < 6000 || block.chars - sentence < 1000,
        "一块 {} 字",
        block.chars
    );
}

/// 每个字恰好归一块，块不超长、不跨章；只读部分出自同一章，紧贴在自有部分前后，不重叠。
fn check(draft: &Draft, blocks: &[Block]) {
    assert_eq!(own_text(draft, blocks), draft.body());
    check_places(draft, blocks);
    let chapters = draft.view();
    for block in blocks {
        let chapter = chapters.iter().find(|one| one.id == block.chapter).unwrap();
        let inside = |at: &Position| chapter.paragraphs.iter().any(|one| one.id == at.paragraph);
        assert!(block.own.iter().all(|one| inside(&one.at)));
        assert!(block.before.iter().chain(&block.after).all(inside));
        let chars: u32 = block
            .own
            .iter()
            .map(|one| {
                let text = draft.text_of(one.at);
                if one.at.start == 0 {
                    count(text)
                } else {
                    text.chars().count() as u32
                }
            })
            .sum();
        assert_eq!(chars, block.chars);
        check_size(draft, block);
        check_context(draft, chapter, block);
    }
}

/// 只读的前文一片接一片地顶到本块第一片之前，后文从本块最后一片之后接起；中间只许隔空白。
fn check_context(draft: &Draft, chapter: &Chapter<'_>, block: &Block) {
    let body: String = chapter.paragraphs.iter().map(|one| one.text).collect();
    let span = |at: &Position| {
        let mut base = 0;
        for one in &chapter.paragraphs {
            if one.id == at.paragraph {
                let piece = draft.text_of(*at);
                let whole = draft.text_of(Position {
                    paragraph: at.paragraph,
                    start: 0,
                    end: at.end,
                });
                return base + whole.len() - piece.len()..base + whole.len();
            }
            base += one.text.len();
        }
        panic!("段不在这一章");
    };
    let blank = |from: usize, to: usize| body[from..to].trim().is_empty();
    let mut edge = span(&block.own[0].at).start;
    for at in block.before.iter().rev() {
        let one = span(at);
        assert!(one.end <= edge && blank(one.end, edge), "前文没贴着本块");
        edge = one.start;
    }
    assert!(!block.before.is_empty() || blank(0, edge), "少了前文");
    let mut edge = span(&block.own.last().unwrap().at).end;
    for at in &block.after {
        let one = span(at);
        assert!(
            edge <= one.start && blank(edge, one.start),
            "后文没贴着本块"
        );
        edge = one.end;
    }
    assert!(
        !block.after.is_empty() || blank(edge, body.len()),
        "少了后文"
    );
}

#[test]
fn every_character_belongs_to_exactly_one_block_in_random_drafts() {
    for seed in 0..60 {
        let draft = random_draft(seed);
        let blocks = chunk(&draft.view(), &[]);
        check(&draft, &blocks);
        assert_eq!(blocks, chunk(&draft.view(), &[]), "种子 {seed}");
        // 拿旧块表再切一次没改的稿子，一块不变。
        assert_eq!(blocks, chunk(&draft.view(), &blocks), "种子 {seed}");
    }
}

#[test]
fn every_character_still_belongs_to_one_block_after_random_edits() {
    for seed in 0..60 {
        let mut draft = random_draft(seed);
        let old = chunk(&draft.view(), &[]);
        let mut dice = Dice(seed ^ 0xabcd);
        for step in 0..8 {
            let at = dice.roll(draft.chapters.len() as u64) as usize;
            let chapter = &mut draft.chapters[at];
            let many = chapter.len() as u64;
            match dice.roll(5) {
                0 => {
                    let to = dice.roll(many + 1) as usize;
                    let text = prose(dice.roll(7000) as usize);
                    chapter.insert(to, (10_000 + step, Role::Body, text));
                }
                1 if many > 0 => {
                    chapter.remove(dice.roll(many) as usize);
                }
                2 if many > 1 => {
                    let one = chapter.remove(dice.roll(many) as usize);
                    chapter.insert(dice.roll(many) as usize, one);
                }
                3 if many > 0 => {
                    let one = &mut chapter[dice.roll(many) as usize].2;
                    *one = format!("改过。{one}又加一句。");
                }
                _ if many > 0 => {
                    // 长段中间删一截。
                    let one = &mut chapter[dice.roll(many) as usize].2;
                    let chars: Vec<char> = one.chars().collect();
                    let from = chars.len() / 3;
                    *one = chars[..from]
                        .iter()
                        .chain(&chars[chars.len() * 2 / 3..])
                        .collect();
                }
                _ => {}
            }
        }
        check(&draft, &chunk(&draft.view(), &old));
    }
}

#[test]
fn blocks_add_whole_paragraphs_to_the_target_and_keep_no_small_tail() {
    let draft = Draft {
        chapters: vec![even(0, 13, 500), even(100, 9, 500), even(200, 1, 300)],
    };
    let blocks = chunk(&draft.view(), &[]);
    check(&draft, &blocks);
    let sizes: Vec<u32> = blocks.iter().map(|one| one.chars).collect();
    // 第一章 6500 字：3000、3500（末尾 500 字并进前一块）。第二章 4500 字：3000、1500。
    // 第三章很短，不并到别的章里。
    assert_eq!(sizes, [3000, 3500, 3000, 1500, 300]);
}

#[test]
fn a_scene_break_near_the_target_wins_over_a_plain_paragraph_end() {
    let mut chapter = even(0, 12, 500);
    chapter[4].1 = Role::Divider;
    let draft = Draft {
        chapters: vec![chapter.clone()],
    };
    assert_eq!(chunk(&draft.view(), &[])[0].chars, 2500);
    chapter[4].1 = Role::Body;
    chapter[7].1 = Role::Heading;
    let draft = Draft {
        chapters: vec![chapter],
    };
    assert_eq!(chunk(&draft.view(), &[])[0].chars, 3500);
}

#[test]
fn only_a_paragraph_over_the_limit_is_cut_and_only_between_sentences() {
    let draft = Draft {
        chapters: vec![even(0, 1, 4800), even(1, 1, 12_000)],
    };
    let blocks = chunk(&draft.view(), &[]);
    check(&draft, &blocks);
    assert_eq!(blocks[0].own.len(), 1);
    assert_eq!(blocks[0].chars, 4800);
    assert!(blocks.len() > 3);
    for piece in blocks[1..].iter().flat_map(|block| &block.own) {
        assert!(draft.text_of(piece.at).ends_with('。'));
    }
}

#[test]
fn read_only_context_is_whole_paragraphs_or_the_nearest_sentences() {
    let mut chapter = even(0, 6, 1000);
    chapter.extend(even(6, 6, 150));
    let draft = Draft {
        chapters: vec![chapter],
    };
    let blocks = chunk(&draft.view(), &[]);
    let second = &blocks[1];
    // 前一段有 1000 字：只取贴边的几句。
    let before: String = second.before.iter().map(|&at| draft.text_of(at)).collect();
    assert_eq!((second.before.len(), count(&before)), (1, 400));
    assert_eq!(second.before[0].end, 1000);
    assert_eq!(second.before[0].paragraph, pid(2));
    let after = &blocks[0].after;
    assert_eq!(after[0].paragraph, pid(3));
    assert_eq!(
        (after[0].start, draft.text_of(after[0]).chars().count()),
        (0, 200)
    );
}

#[test]
fn read_only_context_comes_from_the_paragraphs_next_to_the_block() {
    let draft = Draft {
        chapters: vec![even(0, 30, 300)],
    };
    let blocks = chunk(&draft.view(), &[]);
    check(&draft, &blocks);
    let ids = |at: &[Position]| at.iter().map(|one| one.paragraph).collect::<Vec<_>>();
    assert_eq!(ids(&blocks[1].before), [pid(8), pid(9)]);
    assert_eq!(ids(&blocks[1].after), [pid(20)]);
}

#[test]
fn a_paragraph_added_or_removed_elsewhere_leaves_other_blocks_alone() {
    let mut draft = Draft {
        chapters: vec![even(0, 30, 500), even(100, 30, 500)],
    };
    let old = chunk(&draft.view(), &[]);
    draft.chapters[0].insert(8, (500, Role::Body, prose(400)));
    draft.chapters[1].remove(14);
    let new = chunk(&draft.view(), &old);
    check(&draft, &new);
    assert_eq!(new.len(), old.len());
    let changed: Vec<usize> = (0..old.len())
        .filter(|&at| old[at].own != new[at].own)
        .collect();
    assert_eq!(changed.len(), 2, "只有加段和删段的那两块变：{changed:?}");
    // 新段并进前一段所在的块。
    assert!(
        new[changed[0]]
            .own
            .iter()
            .any(|one| one.at.paragraph == pid(500))
    );
}

#[test]
fn a_moved_paragraph_does_not_drag_later_blocks_with_it() {
    let mut draft = Draft {
        chapters: vec![even(0, 30, 500)],
    };
    let old = chunk(&draft.view(), &[]);
    let one = draft.chapters[0].remove(27);
    draft.chapters[0].insert(3, one);
    let new = chunk(&draft.view(), &old);
    check(&draft, &new);
    let same = new
        .iter()
        .filter(|block| old.iter().any(|was| was.own == block.own));
    assert_eq!(same.count(), old.len() - 2);
}

#[test]
fn an_old_block_is_cut_again_only_when_it_grows_past_the_limit() {
    let mut draft = Draft {
        chapters: vec![even(0, 12, 500)],
    };
    let old = chunk(&draft.view(), &[]);
    draft.chapters[0].insert(1, (500, Role::Body, prose(1500)));
    let kept = chunk(&draft.view(), &old);
    assert_eq!(kept.len(), old.len());
    assert_eq!(kept[0].chars, 4500);
    draft.chapters[0].insert(1, (501, Role::Body, prose(1500)));
    let cut = chunk(&draft.view(), &old);
    check(&draft, &cut);
    assert!(cut.len() > old.len());
    assert_eq!(cut.last().unwrap().own, old.last().unwrap().own);
}

#[test]
fn an_edit_inside_a_split_paragraph_keeps_the_other_pieces() {
    let mut draft = Draft {
        chapters: vec![even(0, 1, 15_000)],
    };
    let old = chunk(&draft.view(), &[]);
    assert_eq!(old.len(), 5);
    let text = &mut draft.chapters[0][0].2;
    let middle = text.char_indices().nth(7000).unwrap().0;
    text.insert_str(middle, "插进一句话。");
    let new = chunk(&draft.view(), &old);
    check(&draft, &new);
    let words = |draft: &Draft, block: &Block| -> String {
        block
            .own
            .iter()
            .map(|one| draft.text_of(one.at).to_owned())
            .collect()
    };
    assert_eq!(new.len(), 5);
    for at in [0, 1, 3, 4] {
        assert_eq!(
            new[at].own[0].piece_print, old[at].own[0].piece_print,
            "{at}"
        );
    }
    assert!(words(&draft, &new[2]).contains("插进一句话"));
}

#[test]
fn text_added_to_a_split_paragraph_goes_to_one_piece_and_leaves_the_rest() {
    // 每句都不同：片错开一点，文字就对不上。
    let mut long = String::new();
    for number in 0..600 {
        long.push_str(&format!("这是第{number:05}句，各不相同。"));
    }
    let draft = Draft {
        chapters: vec![vec![(1, Role::Body, long)]],
    };
    let old = chunk(&draft.view(), &[]);
    let pieces = |draft: &Draft, blocks: &[Block]| -> Vec<String> {
        blocks
            .iter()
            .flat_map(|block| &block.own)
            .map(|one| draft.text_of(one.at).to_owned())
            .collect()
    };
    let was = pieces(&draft, &old);
    assert_eq!((old.len(), was.len()), (3, 3));
    let added = "插进一句话。";
    let first = was[0].len();
    let cases = [
        // (插在哪个字节, 归第几片, 在那一片里的位置)
        ("段尾", draft.body().len(), 2, was[2].len()),
        ("段首", 0, 0, 0),
        ("两片之间", first, 0, first),
        ("中间", first + was[1].len() / 2, 1, was[1].len() / 2),
    ];
    for (name, at, piece, inside) in cases {
        let mut edited = draft.clone();
        edited.chapters[0][0].2.insert_str(at, added);
        let new = chunk(&edited.view(), &old);
        check(&edited, &new);
        let mut wanted = was.clone();
        wanted[piece].insert_str(inside, added);
        assert_eq!(pieces(&edited, &new), wanted, "{name}");
    }
}

#[test]
fn a_split_paragraph_that_grows_past_the_limit_is_cut_again_where_it_grew() {
    // 每句都不同：片的位置错了，文字就对不上。
    let numbered = |numbers: std::ops::Range<u32>| -> Vec<String> {
        numbers
            .map(|number| format!("这是第{number:05}句，各不相同。"))
            .collect()
    };
    let mut sentences = numbered(0..600);
    let draft = Draft {
        chapters: vec![vec![(1, Role::Body, sentences.concat())]],
    };
    let old = chunk(&draft.view(), &[]);
    assert_eq!(old.len(), 3);
    sentences.splice(300..300, numbered(10_000..10_400));
    let edited = Draft {
        chapters: vec![vec![(1, Role::Body, sentences.concat())]],
    };
    let new = chunk(&edited.view(), &old);
    check(&edited, &new);
    assert!(new.iter().all(|one| one.chars <= 5000));
}

#[test]
fn a_cut_from_repeated_sentences_still_gives_each_character_one_block() {
    let mut draft = Draft {
        chapters: vec![even(0, 1, 15_000)],
    };
    let old = chunk(&draft.view(), &[]);
    // 每片文字都一样：删掉一截以后，从前面认和从后面认的片会叠在一起。
    draft.chapters[0] = even(0, 1, 11_000);
    check(&draft, &chunk(&draft.view(), &old));
}

#[test]
fn a_finding_goes_to_the_block_its_start_is_in() {
    let draft = Draft {
        chapters: vec![even(0, 13, 500)],
    };
    let blocks = chunk(&draft.view(), &[]);
    let at = |paragraph: u32, start: u32| Position {
        paragraph: pid(paragraph),
        start,
        end: start + 2,
    };
    let second = &blocks[1];
    let found = [
        at(second.own_first(), 0),
        // 只读的前文、后文和别处的都丢掉。
        at(5, 0),
        at(999, 0),
        // 从本块末尾起、越过段尾的，归起点这一块。
        at(12, 499),
    ];
    let claimed = second.claim(&found);
    assert_eq!((claimed.kept, claimed.dropped), (vec![0, 3], 2));
    assert_eq!(blocks[0].claim(&found).kept, [1]);
}

#[test]
fn in_a_split_paragraph_only_the_owning_piece_claims() {
    let draft = Draft {
        chapters: vec![even(0, 1, 9000)],
    };
    let blocks = chunk(&draft.view(), &[]);
    let start = blocks[1].own[0].at.start;
    let found = [start - 1, start].map(|start| Position {
        paragraph: pid(0),
        start,
        end: start + 1,
    });
    assert_eq!(blocks[0].claim(&found).kept, [0]);
    assert_eq!(blocks[1].claim(&found).kept, [1]);
}

trait First {
    fn own_first(&self) -> u32;
}

impl First for Block {
    fn own_first(&self) -> u32 {
        (0..1000)
            .find(|&number| pid(number) == self.own[0].at.paragraph)
            .unwrap()
    }
}

#[test]
fn a_book_made_of_one_huge_paragraph_is_still_quick() {
    let draft = Draft {
        chapters: vec![even(0, 1, 300_000)],
    };
    let blocks = chunk(&draft.view(), &[]);
    assert!(blocks.len() >= 100);
    assert_eq!(chunk(&draft.view(), &blocks).len(), blocks.len());
}

#[test]
fn empty_chapters_title_only_chapters_and_blank_paragraphs() {
    let draft = Draft {
        chapters: vec![
            Vec::new(),
            vec![(1, Role::Heading, "第二章".to_owned())],
            vec![(2, Role::Body, String::new())],
        ],
    };
    let blocks = chunk(&draft.view(), &[]);
    check(&draft, &blocks);
    let sizes: Vec<u32> = blocks.iter().map(|one| one.chars).collect();
    assert_eq!(sizes, [3, 0]);
}

#[test]
fn an_old_table_in_any_order_gives_the_same_blocks() {
    let mut draft = Draft {
        chapters: vec![even(0, 30, 500), even(100, 2, 8000)],
    };
    let old = chunk(&draft.view(), &[]);
    draft.chapters[0].insert(8, (500, Role::Body, prose(400)));
    let wanted = chunk(&draft.view(), &old);
    let mut reversed = old.clone();
    reversed.reverse();
    assert_eq!(chunk(&draft.view(), &reversed), wanted);
    let mut rotated = old.clone();
    rotated.rotate_left(old.len() / 2);
    assert_eq!(chunk(&draft.view(), &rotated), wanted);
}

#[test]
fn a_missing_or_holed_old_table_never_loses_a_character() {
    let draft = Draft {
        chapters: vec![even(0, 12, 500), vec![(100, Role::Body, prose(15_000))]],
    };
    let old = chunk(&draft.view(), &[]);
    for missing in 0..old.len() {
        let mut holed = old.clone();
        holed.remove(missing);
        check(&draft, &chunk(&draft.view(), &holed));
    }
    // 长段改过，同时缺了一片。
    let mut edited = draft.clone();
    edited.chapters[1][0].2.push_str("又添了一句。");
    for missing in 0..old.len() {
        let mut holed = old.clone();
        holed.remove(missing);
        check(&edited, &chunk(&edited.view(), &holed));
    }
}

#[test]
fn splitting_a_chapter_in_two_does_not_cut_unchanged_blocks_again() {
    let mut whole = Draft {
        chapters: vec![even(0, 30, 500)],
    };
    let first = chunk(&whole.view(), &[]);
    // 第三块长过一段，和从头切出来的不一样。
    whole.chapters[0].insert(14, (500, Role::Body, prose(1500)));
    let old = chunk(&whole.view(), &first);
    // 从第二块末尾分成两章：分界正好是块界，每一块都不变。
    let at = old[..2].iter().map(|one| one.own.len()).sum::<usize>();
    let split = Draft {
        chapters: vec![
            whole.chapters[0][..at].to_vec(),
            whole.chapters[0][at..].to_vec(),
        ],
    };
    let new = chunk(&split.view(), &old);
    check(&split, &new);
    let owns = |blocks: &[Block]| blocks.iter().map(|one| one.own.clone()).collect::<Vec<_>>();
    assert_eq!(owns(&new), owns(&old));
}

#[test]
fn read_only_context_has_a_hard_cap_even_without_a_full_stop() {
    // 整段没有句号：前后文不许把整段带上。
    let draft = Draft {
        chapters: vec![vec![
            (0, Role::Body, "字".repeat(4000)),
            (1, Role::Body, prose(3000)),
            (2, Role::Body, "字".repeat(4000)),
        ]],
    };
    let blocks = chunk(&draft.view(), &[]);
    check(&draft, &blocks);
    let size = |at: &[Position]| -> u32 { at.iter().map(|&one| count(draft.text_of(one))).sum() };
    assert_eq!(size(&blocks[1].before), 800);
    assert_eq!(blocks[1].before.last().unwrap().end, 4000);
    assert_eq!(size(&blocks[1].after), 400);
    assert_eq!(blocks[1].after[0].start, 0);
}

#[test]
fn five_thousand_characters_is_the_most_a_block_takes_on_purpose() {
    let sizes = |paragraphs: &[usize]| -> Vec<u32> {
        let chapter = paragraphs
            .iter()
            .enumerate()
            .map(|(at, &chars)| (at as u32, Role::Body, prose(chars)))
            .collect();
        let draft = Draft {
            chapters: vec![chapter],
        };
        chunk(&draft.view(), &[])
            .iter()
            .map(|one| one.chars)
            .collect()
    };
    assert_eq!(sizes(&[5000]), [5000]);
    assert!(sizes(&[5001]).len() > 1);
    assert_eq!(sizes(&[1000, 4000]), [5000]);
    assert_eq!(sizes(&[1000, 4001]), [1000, 4001]);
}

#[test]
fn a_scene_break_far_from_the_target_is_not_preferred() {
    // 目标 3000：1500 处的分隔不在“附近”，照常在 3000 处断。
    let mut chapter = even(0, 12, 500);
    chapter[2].1 = Role::Divider;
    let draft = Draft {
        chapters: vec![chapter],
    };
    assert_eq!(chunk(&draft.view(), &[])[0].chars, 3000);
}

/// 旧表里的块原样留下几块。
fn untouched(old: &[Block], new: &[Block]) -> usize {
    old.iter()
        .filter(|was| new.iter().any(|one| one.own == was.own))
        .count()
}

#[test]
fn moving_what_follows_a_cut_paragraph_does_not_cut_the_rest_again() {
    let draft = Draft {
        chapters: vec![[even(0, 1, 5200), even(1, 1, 700), even(10, 300, 500)].concat()],
    };
    // 第二块是长段的尾片加第二段。
    let old = chunk(&draft.view(), &[]);
    assert_eq!(old[1].own.len(), 2);
    // 第二段挪到章尾、挪到后面一章；长段整个挪到章尾。
    let mut to_end = draft.clone();
    let second = to_end.chapters[0].remove(1);
    to_end.chapters[0].push(second.clone());
    let mut next_chapter = draft.clone();
    next_chapter.chapters[0].remove(1);
    next_chapter.chapters.push(vec![second]);
    let mut long_moved = draft.clone();
    let long = long_moved.chapters[0].remove(0);
    long_moved.chapters[0].push(long);
    for (name, edited) in [
        ("章尾", to_end),
        ("后一章", next_chapter),
        ("长段", long_moved),
    ] {
        let new = chunk(&edited.view(), &old);
        check(&edited, &new);
        let kept = untouched(&old, &new);
        assert!(
            kept + 3 >= old.len(),
            "{name}：{} 块只留下 {kept}",
            old.len()
        );
    }
}

#[test]
fn moving_a_title_off_a_cut_paragraph_does_not_cut_the_rest_again() {
    let mut chapter = [even(0, 1, 200), even(1, 1, 5200), even(10, 200, 500)].concat();
    chapter[0].1 = Role::Heading;
    let mut draft = Draft {
        chapters: vec![chapter],
    };
    let old = chunk(&draft.view(), &[]);
    let title = draft.chapters[0].remove(0);
    draft.chapters[0].push(title);
    let new = chunk(&draft.view(), &old);
    check(&draft, &new);
    let kept = untouched(&old, &new);
    // 只有标题原来那一块和接了它的末一块变了。
    assert_eq!(kept, old.len() - 2, "{} 块", old.len());
}

#[test]
fn merging_chapters_with_the_old_table_backwards_keeps_every_block() {
    let uneven = |first: u32| -> Vec<(u32, Role, String)> {
        (0..40)
            .map(|at| (first + at, Role::Body, prose(200 + at as usize * 137 % 600)))
            .collect()
    };
    let mut draft = Draft {
        chapters: vec![uneven(0), uneven(100)],
    };
    let first = chunk(&draft.view(), &[]);
    // 加过字以后的旧表，和从头切出来的不一样。
    draft.chapters[0].insert(1, (500, Role::Body, prose(1300)));
    draft.chapters[1].insert(1, (501, Role::Body, prose(1300)));
    let mut old = chunk(&draft.view(), &first);
    let owns = |blocks: &[Block]| blocks.iter().map(|one| one.own.clone()).collect::<Vec<_>>();
    let merged = Draft {
        chapters: vec![draft.chapters.concat()],
    };
    let wanted = owns(&old);
    old.reverse();
    let new = chunk(&merged.view(), &old);
    check(&merged, &new);
    assert_eq!(owns(&new), wanted);
}
