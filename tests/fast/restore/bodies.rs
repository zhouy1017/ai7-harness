//! 合并时一本书的正文是一个整体：段落、先后、分章、标记和处置一起取哪一边，不拼（assumptions 第 81 条）。

use std::time::{Duration, Instant};

use ai7_protocol::ops::restore::{MergeBookResult, MergeConflict, MergeSide, MergeWhat};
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
#[test]
fn a_whole_imported_book_merges_quickly() {
    let mut here = Machine::empty();
    here.add_book(0, "长篇", &[]);
    let there = here.copy();
    let rows: Vec<_> = (0..5000_i64)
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
    assert_eq!(here.texts(0).len(), 5000);
    assert!(took < Duration::from_secs(20), "{took:?}");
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
