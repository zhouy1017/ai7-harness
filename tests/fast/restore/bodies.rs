//! 合并时一本书的正文是一个整体：段落、先后、分章、标记和处置一起取哪一边，不拼（assumptions 第 81 条）。

use std::time::{Duration, Instant};

use ai7_protocol::ops::restore::{
    MergeBookResult, MergeChoice, MergeConflict, MergeSide, MergeWhat,
};
use ai7_store::backup::Scope;

use super::*;

/// 一本四段的书 `甲、乙、丙、丁`，两台各有一份。
fn two() -> (Machine, Machine) {
    let here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙", "丁"]);
    let there = here.copy();
    (here, there)
}

const REWRITE_B: &str = "UPDATE paragraphs SET text = '乙（这边改）' WHERE id = '段0-1'";
/// 把丙并进乙。
const JOIN: &str = "DELETE FROM paragraphs WHERE id = '段0-2';
     UPDATE paragraphs SET text = '乙丙' WHERE id = '段0-1'";
/// 把甲挪到最后。
const MOVE_A_LAST: &str = "UPDATE paragraphs SET place = 1 << 40 WHERE id = '段0-0'";

fn conflicts(here: &Machine, package: &std::path::Path) -> Vec<MergeConflict> {
    here.preview(package).conflicts(None).items
}

/// 整本正文算一处冲突，选哪边就完整是哪边；没选上的那份存成一个版本；再合一次没有变化。
fn whole_text_is_asked(
    scene: impl Fn(&Machine, &Machine),
    ours: &[&str],
    theirs: &[&str],
) -> (Machine, Machine) {
    let mut results = [MergeSide::Ours, MergeSide::Theirs].map(|side| {
        let (mut here, there) = two();
        scene(&here, &there);
        let package = there.backup(Scope::Library);
        let asked = conflicts(&here, &package);
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert_eq!(asked[0].what, MergeWhat::Text);
        assert_eq!(asked[0].record, manuscript(0));
        assert_ne!(asked[0].ours, asked[0].theirs);
        here.merge(&package, Some(side));
        let (taken, kept) = match side {
            MergeSide::Ours => (ours, theirs),
            MergeSide::Theirs => (theirs, ours),
        };
        assert_eq!(here.texts(0), taken, "{side:?}");
        assert_eq!(here.version_texts(0), [kept], "没选上的那份要存成版本");
        assert!(!here.preview(&package).changes, "{side:?}");
        Some(here)
    });
    (results[0].take().unwrap(), results[1].take().unwrap())
}

/// 那边并过段、这边改了其中一段：选这边，并走的那一段不能跟着没了。
#[test]
fn a_paragraph_joined_there_is_not_lost_when_ours_is_kept() {
    whole_text_is_asked(
        |here, there| {
            here.edit(0, REWRITE_B);
            there.edit(0, JOIN);
        },
        &["甲", "乙（这边改）", "丙", "丁"],
        &["甲", "乙丙", "丁"],
    );
}

/// 那边把一段拆成两段、这边改了这一段：选这边，拆出去的后半段不会再出现一遍。
#[test]
fn a_paragraph_split_there_is_not_doubled_when_ours_is_kept() {
    whole_text_is_asked(
        |here, there| {
            here.edit(
                0,
                "UPDATE paragraphs SET text = '乙一乙二改' WHERE id = '段0-1'",
            );
            there.edit(
                0,
                "UPDATE paragraphs SET text = '乙一' WHERE id = '段0-1';
                 INSERT INTO paragraphs (id, manuscript, place, text)
                     VALUES ('段0-9', '稿0', 10000000000, '乙二')",
            );
        },
        &["甲", "乙一乙二改", "丙", "丁"],
        &["甲", "乙一", "乙二", "丙", "丁"],
    );
}

/// 挪过段和另一边的任何改动撞上，都不拼出两边没有过的先后。
#[test]
fn a_moved_paragraph_never_makes_an_order_nobody_had() {
    let moved = ["乙", "丙", "丁", "甲"];
    whole_text_is_asked(
        |here, there| {
            here.edit(0, MOVE_A_LAST);
            there.edit(0, "UPDATE paragraphs SET text = '乙改' WHERE id = '段0-1'");
        },
        &moved,
        &["甲", "乙改", "丙", "丁"],
    );
    // 那边改了又改回。
    whole_text_is_asked(
        |here, there| {
            here.edit(0, MOVE_A_LAST);
            there.edit(0, "UPDATE paragraphs SET text = '甲改' WHERE id = '段0-0'");
            there.edit(0, "UPDATE paragraphs SET text = '甲' WHERE id = '段0-0'");
        },
        &moved,
        &["甲", "乙", "丙", "丁"],
    );
    // 两边挪到不同的地方。
    whole_text_is_asked(
        |here, there| {
            here.edit(0, MOVE_A_LAST);
            there.edit(
                0,
                "UPDATE paragraphs SET place = 9000000000 WHERE id = '段0-0'",
            );
        },
        &moved,
        &["乙", "甲", "丙", "丁"],
    );
}

/// 只有一边动过的，不管怎么动，都整个取那一边，不问。
#[test]
fn a_text_changed_on_one_side_only_is_taken_whole() {
    let shuffle = [JOIN, MOVE_A_LAST].join(";");
    let (mut here, there) = two();
    there.edit(0, &shuffle);
    let package = there.backup(Scope::Library);
    assert_eq!(conflicts(&here, &package), []);
    here.merge(&package, None);
    assert_eq!(here.texts(0), ["乙丙", "丁", "甲"]);
    assert!(!here.preview(&package).changes);

    let (here, there) = two();
    here.edit(0, &shuffle);
    let seen = here.preview(&there.backup(Scope::Library));
    assert!(!seen.changes, "{:?}", seen.preview.lines);
    assert_eq!(seen.books(None).items[0].result, MergeBookResult::Kept);
}

const NOTE_ON_C: &str =
    "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end,
         quote, body) VALUES ('标1', '稿0', 'comment', '段0-2', 0, 1, '丙', '这边的批注')";

/// 标记跟着正文走，走完按现在的字重新核对：对不上的进“位置待确认”，不会挂在停用的段上装作没事。
#[test]
fn marks_are_checked_again_after_a_merge() {
    let hanging = "SELECT id FROM marks WHERE placed = 1
         AND paragraph NOT IN (SELECT id FROM paragraphs)";
    let (ours, theirs) = whole_text_is_asked(
        |here, there| {
            here.edit(0, NOTE_ON_C);
            there.edit(0, JOIN);
        },
        &["甲", "乙", "丙", "丁"],
        &["甲", "乙丙", "丁"],
    );
    assert_eq!(
        ours.in_book(0, "SELECT body FROM marks WHERE placed = 1")
            .len(),
        1
    );
    assert!(theirs.in_book(0, hanging).is_empty());

    // 包里换掉了这一段的字，标记的位置却没有重算过。
    let (mut here, there) = two();
    there.edit(0, NOTE_ON_C);
    there.edit(
        0,
        "UPDATE paragraphs SET text = '换过了' WHERE id = '段0-2'",
    );
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    assert_eq!(
        here.in_book(0, "SELECT body FROM marks WHERE placed = 0"),
        ["这边的批注"]
    );
    assert!(!here.preview(&package).changes);
}

/// 一段和改过它的处置是一处：不会显示“已接受”，稿子里却没有改。
#[test]
fn a_decision_goes_with_the_text_it_changed() {
    let suggest =
        "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote,
             replacement) VALUES ('标1', '稿0', 'suggestion', '段0-1', 0, 1, '已', '己')";
    let accept = "UPDATE paragraphs SET text = '己末' WHERE id = '段0-1';
         UPDATE marks SET state = 'accepted', placed = 0 WHERE id = '标1';
         INSERT INTO mark_decisions (id, mark, decision) VALUES ('决1', '标1', 'accepted')";
    let other = "UPDATE paragraphs SET text = '已末，别处改' WHERE id = '段0-1'";
    let both = "SELECT p.text || ' ' || m.state || ' ' || (SELECT count(*) FROM mark_decisions)
         FROM marks AS m JOIN paragraphs AS p ON p.id = m.paragraph";
    for accepted_here in [false, true] {
        for side in [MergeSide::Ours, MergeSide::Theirs] {
            let mut here = Machine::empty();
            here.add_book(0, "秋夜集", &["甲", "已末"]);
            here.edit(0, suggest);
            let there = here.copy();
            let (accepting, editing) = if accepted_here {
                (&here, &there)
            } else {
                (&there, &here)
            };
            accepting.edit(0, accept);
            editing.edit(0, other);
            let package = there.backup(Scope::Library);
            let asked = conflicts(&here, &package);
            assert_eq!(asked.len(), 1, "{asked:?}");
            here.merge(&package, Some(side));
            let takes_accepted = accepted_here == (side == MergeSide::Ours);
            // 决定的记录只加不改：这边自己做过的，换成那边的正文以后仍留着。
            let expected = match (takes_accepted, accepted_here) {
                (true, _) => "己末 accepted 1",
                (false, true) => "已末，别处改 open 1",
                (false, false) => "已末，别处改 open 0",
            };
            assert_eq!(
                here.in_book(0, both),
                [expected],
                "{accepted_here} {side:?}"
            );
            assert!(!here.preview(&package).changes);
        }
    }
}

/// 分章跟着正文走：重新设过的章不会丢，换了开头的章也合得进来。
#[test]
fn chapters_survive_being_set_again_or_moved() {
    let chapter = |id: &str, opens: &str| {
        format!("INSERT INTO chapters (id, manuscript, opens) VALUES ('{id}', '稿0', '{opens}')")
    };
    let opens = "SELECT p.text FROM chapters AS c JOIN paragraphs AS p ON p.id = c.opens
         ORDER BY p.place";
    let mut here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙", "丁"]);
    here.edit(0, &chapter("章1", "段0-1"));
    here.edit(0, &chapter("章2", "段0-3"));

    // 取消以后又设上，换了章号。
    let there = here.copy();
    there.edit(0, "DELETE FROM chapters WHERE id = '章1'");
    there.edit(0, &chapter("章3", "段0-1"));
    let package = there.backup(Scope::Library);
    here.merge(&package, Some(MergeSide::Ours));
    assert_eq!(here.in_book(0, opens), ["乙", "丁"]);
    assert!(!here.preview(&package).changes);

    // 删了一章，让后一章从它原来那段开始。
    let there = here.copy();
    there.edit(0, "DELETE FROM chapters WHERE id = '章3'");
    there.edit(0, "UPDATE chapters SET opens = '段0-1' WHERE id = '章2'");
    let package = there.backup(Scope::Library);
    here.merge(&package, None);
    assert_eq!(here.in_book(0, opens), ["乙"]);
    assert_eq!(
        here.in_book(0, "SELECT id FROM chapters"),
        [real("'章2'").replace('\'', "")]
    );
    assert!(!here.preview(&package).changes);

    // 两边都改过分章：一处冲突，选哪边都完整。
    let there = here.copy();
    here.edit(0, "UPDATE chapters SET title = '这边的名字'");
    there.edit(0, &chapter("章4", "段0-2"));
    let package = there.backup(Scope::Library);
    let asked = conflicts(&here, &package);
    assert_eq!(asked.len(), 1);
    assert_ne!(asked[0].ours, asked[0].theirs, "要说清差在哪");
    here.merge(&package, Some(MergeSide::Theirs));
    assert_eq!(here.in_book(0, opens), ["乙", "丙"]);
}

/// 两边改了不同的段，段落、先后、分章都没动：逐段取，不问；改了同一段的，只问那一段。
#[test]
fn edits_to_different_paragraphs_are_both_kept() {
    let (mut here, there) = two();
    here.edit(0, REWRITE_B);
    here.edit(
        0,
        "UPDATE paragraphs SET text = '丁（这边改）' WHERE id = '段0-3'",
    );
    there.edit(
        0,
        "UPDATE paragraphs SET text = '甲（那边改）' WHERE id = '段0-0'",
    );
    there.edit(
        0,
        "UPDATE paragraphs SET text = '丁（那边改）' WHERE id = '段0-3'",
    );
    there.edit(0, NOTE_ON_C);
    let package = there.backup(Scope::Library);
    let asked = conflicts(&here, &package);
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].ours.as_deref(), Some("丁（这边改）"));
    assert_eq!(asked[0].theirs.as_deref(), Some("丁（那边改）"));
    here.merge(&package, Some(MergeSide::Theirs));
    assert_eq!(
        here.texts(0),
        ["甲（那边改）", "乙（这边改）", "丙", "丁（那边改）"]
    );
    assert_eq!(here.in_book(0, "SELECT body FROM marks"), ["这边的批注"]);
    assert!(!here.preview(&package).changes);
}

/// 一组标记要么全接受，要么全不接受：组里的几段合起来是一处。
#[test]
fn a_bundle_decided_there_is_not_taken_by_halves() {
    let mark = |id: &str, on: &str, quote: &str| {
        format!(
            "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote,
                 replacement, source) VALUES ('{id}', '稿0', 'suggestion', '{on}', 0, 1, '{quote}',
                 '改', '{{\"from\":\"model\",\"bundle\":{{\"id\":\"一组\"}}}}')"
        )
    };
    let mut here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙", "丁"]);
    here.edit(0, &mark("标1", "段0-0", "甲"));
    here.edit(0, &mark("标2", "段0-3", "丁"));
    let there = here.copy();
    there.edit(
        0,
        "UPDATE paragraphs SET text = '改' WHERE id IN ('段0-0', '段0-3');
         UPDATE marks SET state = 'accepted', placed = 0",
    );
    here.edit(
        0,
        "UPDATE paragraphs SET text = '甲（这边改）' WHERE id = '段0-0'",
    );
    let package = there.backup(Scope::Library);
    assert_eq!(conflicts(&here, &package).len(), 1);
    here.merge(&package, Some(MergeSide::Ours));
    assert_eq!(here.texts(0), ["甲（这边改）", "乙", "丙", "丁"]);
    assert_eq!(
        here.in_book(0, "SELECT DISTINCT state FROM marks"),
        ["open"]
    );
}

/// 处置按做的先后抄过来，不按随机的编号。
#[test]
fn decisions_arrive_in_the_order_they_were_made() {
    let decide = |id: &str, state: &str| {
        format!(
            "UPDATE marks SET state = '{state}' WHERE id = '标1';
             INSERT INTO mark_decisions (id, mark, decision, at)
                 VALUES ('{id}', '标1', '{state}', 1700000000)"
        )
    };
    let (mut here, there) = two();
    there.edit(0, NOTE_ON_C);
    there.edit(0, &decide("决9", "accepted"));
    there.edit(0, &decide("决5", "rejected"));
    there.edit(0, &decide("决1", "open"));
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(
        here.in_book(0, "SELECT decision FROM mark_decisions ORDER BY seq"),
        ["accepted", "rejected", "open"]
    );
}

/// 看过预览以后，这边又改了那一段：编辑没见过的字不能被盖掉，要重新看。
#[test]
fn a_conflict_edited_after_the_preview_is_shown_again() {
    let (here, there) = two();
    here.edit(0, REWRITE_B);
    there.edit(
        0,
        "UPDATE paragraphs SET text = '乙（那边改）' WHERE id = '段0-1'",
    );
    let package = there.backup(Scope::Library);
    let opened = here.open(&package).unwrap();
    let seen = opened.preview_merge(here.shelf(), &mut go).unwrap();
    here.edit(
        0,
        "UPDATE paragraphs SET text = '乙（又改了）' WHERE id = '段0-1'",
    );
    let theirs = Some(MergeSide::Theirs);
    let error = here.apply(&opened, &seen, &[], theirs).unwrap_err();
    assert!(
        matches!(error.kind, ai7_protocol::error::ErrorKind::EditStale(_)),
        "{error:?}"
    );
    assert_eq!(here.texts(0)[1], "乙（又改了）");
}

/// 字一样、只差格式或层级的冲突，两边要看得出差在哪。
#[test]
fn conflicts_that_read_the_same_say_what_differs() {
    let (here, there) = two();
    here.edit(0, "UPDATE paragraphs SET level = 2 WHERE id = '段0-0'");
    there.edit(0, "UPDATE paragraphs SET level = 1 WHERE id = '段0-0'");
    here.edit(
        0,
        r#"UPDATE paragraphs SET attrs = '{"b":1}' WHERE id = '段0-1'"#,
    );
    there.edit(
        0,
        r#"UPDATE paragraphs SET attrs = '{"b":2}' WHERE id = '段0-1'"#,
    );
    let asked = conflicts(&here, &there.backup(Scope::Library));
    let text = |one: &Option<String>| one.clone().unwrap();
    assert_eq!(asked.len(), 2);
    assert!(text(&asked[0].ours).contains("第 2 级标题"), "{asked:?}");
    assert!(text(&asked[0].theirs).contains("第 1 级标题"), "{asked:?}");
    assert!(text(&asked[1].ours).contains("格式"), "{asked:?}");
}

/// 另一台给空书导进了整部稿件：几千段也很快。旧的做法随段数的三次方增长，五千段要一分多钟。
///
/// 只比两种段数差几倍，不看几秒：机器忙，两种一起慢。段数四倍，三次方的要六十四倍的时间。
/// 两种交替着各量三次，各取最快的，一阵子忙不会只落在一种上。
#[test]
fn a_whole_imported_book_merges_quickly() {
    let merge = |count: i64| {
        let mut here = Machine::empty();
        here.add_book(0, "长篇", &[]);
        let there = here.copy();
        let rows: Vec<_> = (0..count)
            .map(|nth| format!("('段0-{nth}', '稿0', {}, '第 {nth} 段。')", (nth + 1) << 32))
            .collect();
        there.edit(
            0,
            &format!(
                "INSERT INTO paragraphs (id, manuscript, place, text) VALUES {}",
                rows.join(",")
            ),
        );
        let package = there.backup(Scope::Library);
        let start = Instant::now();
        here.merge(&package, None);
        let took = start.elapsed();
        assert_eq!(here.texts(0).len() as i64, count);
        took
    };
    let [mut few, mut many] = [Duration::MAX; 2];
    for _ in 0..3 {
        few = few.min(merge(1250));
        many = many.min(merge(5000));
    }
    println!("1250 段 {few:?}，5000 段 {many:?}");
    assert!(many < few * 12, "1250 段 {few:?}，5000 段 {many:?}");
}

/// 这次没要那边的改法，以后自己又改成一模一样的：这是新的改动，那边再改别处时不能把它当成旧的盖掉。
#[test]
fn a_change_turned_down_and_made_again_later_is_not_lost() {
    let (mut here, mut there) = two();
    there.edit(0, JOIN);
    here.edit(
        0,
        "UPDATE paragraphs SET text = '丁（这边改）' WHERE id = '段0-3'",
    );
    here.merge(&there.backup(Scope::Library), Some(MergeSide::Ours));
    let ours = ["甲", "乙", "丙", "丁（这边改）"];
    assert_eq!(here.texts(0), ours);
    // 并回那台：这边已经定了，不用再问。
    let back = here.backup(Scope::Library);
    assert_eq!(conflicts(&there, &back), []);
    there.merge(&back, None);
    assert_eq!(there.texts(0), ours);

    here.edit(0, JOIN);
    there.edit(
        0,
        "UPDATE paragraphs SET text = '甲（那边改）' WHERE id = '段0-0'",
    );
    let package = there.backup(Scope::Library);
    assert_eq!(conflicts(&here, &package).len(), 1);
    here.merge(&package, Some(MergeSide::Ours));
    assert_eq!(here.texts(0), ["甲", "乙丙", "丁（这边改）"]);
}

fn write(at: &str, text: &str) -> String {
    format!("UPDATE paragraphs SET text = '{text}' WHERE id = '段0-{at}'")
}

/// 合并时哪一处选哪边，按段号给。没有给的不该问到。
fn merge_by(here: &mut Machine, package: &std::path::Path, sides: &[(&str, MergeSide)]) {
    let opened = here.open(package).unwrap();
    let seen = opened.preview_merge(here.shelf(), &mut go).unwrap();
    let asked = seen.conflicts(None).items;
    assert_eq!(asked.len(), sides.len(), "{asked:?}");
    let choices: Vec<_> = sides
        .iter()
        .map(|(at, take)| {
            let id = real(&format!("'段0-{at}'")).replace('\'', "");
            let one = asked.iter().find(|one| one.record.ends_with(&id));
            MergeChoice {
                record: one.unwrap().record.clone(),
                take: *take,
            }
        })
        .collect();
    here.apply(&opened, &seen, &choices, None).unwrap();
    drop(opened);
    here.restart();
}

/// 一句话剪到了另一段，再逐段选，可能丢了它、也可能出现两遍：没选上的那边整本正文要存成版本。
#[test]
fn a_sentence_cut_into_another_paragraph_can_be_found_in_a_version() {
    use MergeSide::{Ours, Theirs};
    let start = ["甲句。要挪的话。", "乙句。", "丙句。"];
    let theirs = ["甲句。", "要挪的话。乙句。", "丙句（那边改）。"];
    let scene = |at: &str, text: &str| {
        let here = Machine::empty();
        here.add_book(0, "秋夜集", &start);
        let there = here.copy();
        there.edit(0, &write("0", theirs[0]));
        there.edit(0, &write("1", theirs[1]));
        there.edit(0, &write("2", theirs[2]));
        here.edit(0, &write(at, text));
        let package = there.backup(Scope::Library);
        (here, there, package)
    };
    // 这边改的是贴进去的那一段：选自己的，那句话正文里就没有了。
    let (mut here, mut there, package) = scene("1", "乙句（改）。");
    merge_by(&mut here, &package, &[("1", Ours)]);
    assert_eq!(
        here.texts(0),
        ["甲句。", "乙句（改）。", "丙句（那边改）。"]
    );
    // 别的段取了那边的，合成的样子两边都没有过：自己的也存。
    let ours = [start[0], "乙句（改）。", start[2]];
    assert_eq!(here.version_texts(0), [ours, theirs]);
    assert!(!here.preview(&package).changes);
    // 那一台也找得到。
    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(there.texts(0), here.texts(0));
    assert_eq!(there.version_texts(0), [ours, theirs]);

    // 选那边的，存自己的。
    let (mut here, _, package) = scene("1", "乙句（改）。");
    merge_by(&mut here, &package, &[("1", Theirs)]);
    assert_eq!(here.texts(0), theirs);
    assert_eq!(
        here.version_texts(0),
        [[start[0], "乙句（改）。", start[2]]]
    );

    // 两处各选一边：两边各有没选上的，各存一份。
    let (mut here, _, package) = scene("1", "乙句（改）。");
    here.edit(0, &write("2", "丙句（改）。"));
    merge_by(&mut here, &package, &[("1", Ours), ("2", Theirs)]);
    assert_eq!(
        here.texts(0),
        ["甲句。", "乙句（改）。", "丙句（那边改）。"]
    );
    let mut kept = here.version_texts(0);
    kept.sort();
    let mut expected = [[start[0], "乙句（改）。", "丙句（改）。"], theirs];
    expected.sort();
    assert_eq!(kept, expected);
}

/// 两台各从同一段剪走同一句、贴到不同的段：不用问，合成两遍。编辑两边各删一处，再合又不用问，
/// 那句就从正文里没了。它总要能在正文或者某个版本里找到。
#[test]
fn a_sentence_pasted_in_two_places_and_deleted_from_each_can_still_be_found() {
    let mut here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲句。要挪的话。", "乙句。", "丙句。"]);
    let mut there = here.copy();
    here.edit(0, &write("0", "甲句。"));
    here.edit(0, &write("1", "乙句。要挪的话。"));
    there.edit(0, &write("0", "甲句。"));
    there.edit(0, &write("2", "丙句。要挪的话。"));
    let ours = here.texts(0);
    let found = |machine: &Machine| {
        let mut all = machine.version_texts(0);
        all.push(machine.texts(0));
        all.iter().flatten().any(|text| text.contains("要挪的话。"))
    };

    let package = there.backup(Scope::Library);
    assert_eq!(conflicts(&here, &package), []);
    here.merge(&package, None);
    assert_eq!(
        here.texts(0),
        ["甲句。", "乙句。要挪的话。", "丙句。要挪的话。"]
    );
    assert_eq!(here.version_texts(0), [ours]);
    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(there.texts(0), here.texts(0));

    here.edit(0, &write("1", "乙句。"));
    there.edit(0, &write("2", "丙句。"));
    let package = there.backup(Scope::Library);
    assert_eq!(conflicts(&here, &package), []);
    here.merge(&package, None);
    assert_eq!(here.texts(0), ["甲句。", "乙句。", "丙句。"]);
    assert!(found(&here));
    assert!(!here.preview(&package).changes);
    there.merge(&here.backup(Scope::Library), None);
    assert_eq!(there.texts(0), here.texts(0));
    assert!(found(&there));
}

/// 合成的样子和这边原来的字一样，就没有什么要存的：那边只动了批注，或者只有一边改过字。
#[test]
fn no_version_is_kept_when_the_words_do_not_mix() {
    let (mut here, there) = two();
    here.edit(0, REWRITE_B);
    there.edit(0, NOTE_ON_C);
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(here.texts(0), ["甲", "乙（这边改）", "丙", "丁"]);
    assert_eq!(here.version_texts(0).len(), 0);

    let (mut here, there) = two();
    here.edit(0, NOTE_ON_C);
    there.edit(0, REWRITE_B);
    here.merge(&there.backup(Scope::Library), None);
    assert_eq!(here.texts(0), ["甲", "乙（这边改）", "丙", "丁"]);
    assert_eq!(here.version_texts(0).len(), 0);
}

/// 两边都没有了的段，这边的删除记号是后来的：包里那个旧的不能盖掉它，不然这边以后的改动会被当成旧的。
#[test]
fn an_older_tombstone_does_not_replace_a_newer_one() {
    const GONE: &str = "SELECT hex(rev) FROM tombstones WHERE record = '段0-3'";
    const DROP_D: &str = "DELETE FROM paragraphs WHERE id = '段0-3'";
    for ours_changed in [false, true] {
        let (here, mut there) = two();
        here.edit(0, DROP_D);
        there.merge(&here.backup(Scope::Library), None);
        // 这边撤销了删除，后来又删掉。
        here.edit(
            0,
            "INSERT INTO paragraphs (id, manuscript, place, text)
                 VALUES ('段0-3', '稿0', 1 << 40, '丁')",
        );
        here.edit(0, DROP_D);
        there.edit(0, &write("0", "甲（那边改）"));
        if ours_changed {
            here.edit(0, REWRITE_B);
        }
        let mut here = here;
        let newer = here.in_book(0, GONE);
        assert_ne!(newer, there.in_book(0, GONE));
        let package = there.backup(Scope::Library);
        assert_eq!(conflicts(&here, &package), []);
        here.merge(&package, None);
        assert_eq!(here.texts(0)[0], "甲（那边改）");
        assert_eq!(here.in_book(0, GONE), newer, "{ours_changed}");
        assert!(!here.preview(&package).changes);
        // 反过来，新的要收下。
        there.merge(&here.backup(Scope::Library), None);
        if ours_changed {
            assert_eq!(there.in_book(0, GONE), newer);
        }
    }
}

/// 正文没有什么要取的，这本书别的地方合了：那边删除记号的来历也收下，以后认得出谁先谁后。
#[test]
fn the_other_sides_history_is_taken_even_when_the_text_is_not() {
    let (mut here, there) = two();
    here.edit(0, &write("3", "丁丁"));
    for machine in [&here, &there] {
        machine.edit(0, "DELETE FROM paragraphs WHERE id = '段0-3'");
    }
    there.edit(
        0,
        "INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
             VALUES ('版', '稿0', 'milestone', '那边存的', 4, 4)",
    );
    let gone = there.in_book(0, "SELECT hex(rev) FROM tombstones WHERE record = '段0-3'");
    here.merge(&there.backup(Scope::Library), None);
    let known = here.in_book(
        0,
        "SELECT hex(rev) FROM record_history WHERE record = '段0-3'",
    );
    assert!(known.contains(&gone[0]));
}

/// 两台各选各的，来来回回：内容一样的版本只存一份。
#[test]
fn the_same_text_is_not_kept_twice() {
    let (mut here, mut there) = two();
    here.edit(0, &write("1", "乙（这边改）"));
    there.edit(0, JOIN);
    let (ours, theirs) = (here.texts(0), there.texts(0));
    for _ in 0..3 {
        // 改过去又改回来：字没有变，两边都算动过。
        here.edit(0, &write("0", "甲甲"));
        here.edit(0, &write("0", "甲"));
        here.merge(&there.backup(Scope::Library), Some(MergeSide::Ours));
        there.merge(&here.backup(Scope::Library), Some(MergeSide::Theirs));
        there.edit(0, JOIN);
        there.edit(0, &write("1", "乙丙"));
        assert_eq!(here.texts(0), ours);
        assert_eq!(there.texts(0), theirs);
        for machine in [&here, &there] {
            let mut kept = machine.version_texts(0);
            kept.sort();
            let all = kept.len();
            kept.dedup();
            assert_eq!(kept.len(), all, "{kept:?}");
        }
    }
}

/// 同一条脚注、同一张图，一边挂到了另一段上：逐段选会丢了它或者有两个，算结构变了，整本选一边。
#[test]
fn a_note_or_picture_hung_on_another_paragraph_is_asked_as_a_whole() {
    let hung = |at: &str, what: &str| {
        format!(
            r#"UPDATE paragraphs SET attrs = '{{"anchors":[{{"at":1,{what}}}]}}' WHERE id = '段0-{at}'"#
        )
    };
    let bare = |at: &str| format!("UPDATE paragraphs SET attrs = '{{}}' WHERE id = '段0-{at}'");
    let note = r#""what":"note","note":"00000000-0000-4000-8000-0000000000aa""#;
    let picture =
        r#""what":"image","source":"rId5","original":"00000000-0000-4000-8000-0000000000bb""#;
    for what in [note, picture] {
        let mut here = Machine::empty();
        here.add_book(0, "秋夜集", &["甲甲", "乙乙", "丙丙"]);
        here.edit(0, &hung("0", what));
        let there = here.copy();
        there.edit(0, &bare("0"));
        // 只是删掉了，还能逐段比，不用问。
        assert_eq!(conflicts(&here, &there.backup(Scope::Library)), []);
        there.edit(0, &hung("1", what));
        // 挪开位置、同在一段的不算。
        here.edit(0, &hung("0", what).replace(r#""at":1"#, r#""at":2"#));
        there.edit(0, &bare("1"));
        here.edit(0, &write("2", "丙丙（改）"));
        let asked = conflicts(&here, &there.backup(Scope::Library));
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert_ne!(asked[0].record, manuscript(0));
        there.edit(0, &hung("1", what));
        here.edit(0, &write("1", "乙乙（改）"));
        let package = there.backup(Scope::Library);
        let asked = conflicts(&here, &package);
        assert_eq!(asked.len(), 1, "{asked:?}");
        assert_eq!(asked[0].record, manuscript(0));
        assert_ne!(asked[0].ours, asked[0].theirs);
        here.merge(&package, Some(MergeSide::Ours));
        let on = "SELECT id FROM paragraphs WHERE attrs LIKE '%anchors%'";
        assert_eq!(here.in_book(0, on), [real("'段0-0'").replace('\'', "")]);
        assert!(!here.preview(&package).changes);
    }
}

/// 三台轮流合并：那台没有这一段、也没有删除记号，只是听说过。留下自己的以后，同一个包不再问。
#[test]
fn a_choice_made_against_a_third_machine_is_not_asked_again() {
    let mut here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "乙", "丙", "丁"]);
    let second = here.copy();
    let mut third = here.copy();
    second.edit(
        0,
        "INSERT INTO paragraphs (id, manuscript, place, text)
             VALUES ('段0-9', '稿0', 1 << 40, '戊')",
    );
    here.merge(&second.backup(Scope::Library), None);
    second.edit(0, "DELETE FROM paragraphs WHERE id = '段0-9'");
    second.edit(0, "DELETE FROM paragraphs WHERE id = '段0-2'");
    third.edit(0, &write("1", "乙（第三台改）"));
    third.merge(&second.backup(Scope::Library), Some(MergeSide::Ours));

    here.edit(0, &write("0", "甲（这边改）"));
    let package = third.backup(Scope::Library);
    here.merge(&package, Some(MergeSide::Ours));
    let ours = ["甲（这边改）", "乙", "丙", "丁", "戊"];
    assert_eq!(here.texts(0), ours);
    assert_eq!(conflicts(&here, &package), []);
    assert!(!here.preview(&package).changes);
    // 并回第三台：这边是后来定的，不用再选。
    let back = here.backup(Scope::Library);
    assert_eq!(conflicts(&third, &back), []);
    third.merge(&back, None);
    assert_eq!(third.texts(0), ours);
}

/// 先选过自己的，后来同一段又选了那边的：标记是“已接受”，那条处置记录也要跟着来。
#[test]
fn a_decision_comes_along_when_its_text_is_taken_later() {
    let mut here = Machine::empty();
    here.add_book(0, "秋夜集", &["甲", "已末"]);
    here.edit(
        0,
        "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote,
             replacement) VALUES ('标1', '稿0', 'suggestion', '段0-1', 0, 1, '已', '己')",
    );
    let there = here.copy();
    there.edit(
        0,
        "UPDATE paragraphs SET text = '己末' WHERE id = '段0-1';
         UPDATE marks SET state = 'accepted', placed = 0 WHERE id = '标1';
         INSERT INTO mark_decisions (id, mark, decision) VALUES ('决1', '标1', 'accepted')",
    );
    here.edit(0, &write("1", "已末，这边改"));
    here.merge(&there.backup(Scope::Library), Some(MergeSide::Ours));
    there.edit(0, &write("1", "己末，那边又改"));
    let package = there.backup(Scope::Library);
    here.merge(&package, Some(MergeSide::Theirs));
    assert_eq!(here.in_book(0, "SELECT state FROM marks"), ["accepted"]);
    assert_eq!(
        here.in_book(0, "SELECT decision FROM mark_decisions"),
        ["accepted"]
    );
    assert!(!here.preview(&package).changes);
}

/// 那边加过又删掉的批注，处置记录还在包里：不能让同一个包第二次合并又说有变化、白重启一次。
#[test]
fn decisions_on_a_mark_that_is_gone_do_not_make_a_second_merge() {
    let (mut here, there) = two();
    there.edit(0, NOTE_ON_C);
    there.edit(
        0,
        "INSERT INTO mark_decisions (id, mark, decision) VALUES ('决1', '标1', 'resolved')",
    );
    there.edit(0, "DELETE FROM marks");
    here.edit(0, &write("1", "乙（这边改）"));
    there.edit(0, &write("1", "乙（那边改）"));
    let package = there.backup(Scope::Library);
    here.merge(&package, Some(MergeSide::Theirs));
    let again = here.preview(&package);
    assert!(!again.changes, "{:?}", again.preview.lines);
    assert!(!here.merge(&package, None).restarting);
}

/// 整本选一边时，两边差在哪几样都要说到，不能两边写一样的话。
#[test]
fn a_whole_text_conflict_says_everything_that_differs() {
    let note = |id: &str, place: u32, text: &str| {
        format!(
            "INSERT INTO paragraphs (id, manuscript, part, place, text)
                 VALUES ('段0-{id}', '稿0', 'footnote', {place}, '{text}')"
        )
    };
    let said = |here: &str, there: &str| {
        let ours = Machine::empty();
        ours.add_book(0, "秋夜集", &["甲", "乙", "丙", "丁"]);
        ours.edit(0, &note("8", 1, "旧注"));
        let theirs = ours.copy();
        ours.edit(0, here);
        theirs.edit(0, there);
        let asked = conflicts(&ours, &theirs.backup(Scope::Library));
        assert_eq!(asked.len(), 1);
        [asked[0].ours.clone(), asked[0].theirs.clone()].map(Option::unwrap)
    };
    // 这边改脚注的字，那边加一条脚注。
    let [ours, theirs] = said(
        "UPDATE paragraphs SET text = '改过的注' WHERE id = '段0-8'",
        &note("9", 2, "新注"),
    );
    assert!(ours.contains("脚注") && ours.contains("改过的注"), "{ours}");
    assert!(theirs.contains("旧注"), "{theirs}");
    assert!(!ours.contains("看上去都一样") && !theirs.contains("看上去都一样"));
    // 这边改标题层级，那边设章：两样都说。
    let [ours, theirs] = said(
        "UPDATE paragraphs SET level = 2 WHERE id = '段0-1'",
        "INSERT INTO chapters (id, manuscript, opens, title) VALUES ('章1', '稿0', '段0-2', '尾声')",
    );
    assert!(ours.contains("第 2 段是第 2 级标题"), "{ours}");
    assert!(ours.contains("没有分章"), "{ours}");
    assert!(theirs.contains("第 2 段是普通段落"), "{theirs}");
    assert!(theirs.contains("尾声"), "{theirs}");
}

/// 几千字的一段，差别在最后：给出差别所在的那一截，不是两边一样的开头。
#[test]
fn a_difference_deep_in_a_long_paragraph_is_shown() {
    let long = "风".repeat(3000);
    let scene = |shape: bool| {
        let here = Machine::empty();
        here.add_book(0, "秋夜集", &["甲", &long, "丙"]);
        let there = here.copy();
        here.edit(0, &write("1", &format!("{long}这边的结尾")));
        there.edit(0, &write("1", &format!("{long}那边的结尾")));
        if shape {
            there.edit(0, "DELETE FROM paragraphs WHERE id = '段0-2'");
        }
        let asked = conflicts(&here, &there.backup(Scope::Library));
        assert_eq!(asked.len(), 1);
        [asked[0].ours.clone(), asked[0].theirs.clone()].map(Option::unwrap)
    };
    for shape in [false, true] {
        let [ours, theirs] = scene(shape);
        assert!(ours.contains("这边的结尾"), "{shape} {ours}");
        assert!(theirs.contains("那边的结尾"), "{shape} {theirs}");
    }
}
