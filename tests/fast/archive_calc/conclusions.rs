use std::collections::BTreeMap;

use ai7_archive::{
    AgeBasis, Baselines, BookTime, BookVerdict, Chapter, Conclusion, ConclusionKind, Event, Fact,
    Fate, Judged, Layer, Place, Reason, Structured, Thread, assess, lexicon, unchanged,
};

use super::{chapter, chapter_id, merging::fact, paragraph_id, refs, returned, thousand};

fn conclusion(key: u64, kind: ConclusionKind) -> Conclusion {
    Conclusion::new(key, kind)
}

fn judge(
    old: &[Chapter],
    new: &[Chapter],
    facts: (&[Fact], &[Fact]),
    conclusions: &[Conclusion],
) -> Vec<Judged> {
    let lexicon = lexicon(&["沈知远"]);
    let report = assess(
        &Baselines::all(old),
        new,
        &lexicon,
        &[],
        &BTreeMap::new(),
        facts,
        conclusions,
        false,
    );
    report.conclusions
}

/// 五章，每章两百字；第 `n` 章的号是 `n`。
fn book(parts: &[Vec<String>]) -> Vec<Chapter<'_>> {
    parts
        .iter()
        .enumerate()
        .map(|(at, part)| {
            let texts = refs(part);
            chapter(at as u32 + 1, &texts)
        })
        .collect()
}

fn parts() -> Vec<Vec<String>> {
    thousand().chunks(2).map(<[String]>::to_vec).collect()
}

#[test]
fn a_move_only_updates_the_whole_book_layer_and_keeps_chapter_entries() {
    let parts = parts();
    let old = book(&parts);
    let mut new = old.clone();
    new.swap(2, 4);
    let layer = conclusion(1, ConclusionKind::BookLayer);
    let judgment = conclusion(2, ConclusionKind::Judgment);
    let mut entry = conclusion(3, ConclusionKind::ChapterEntry);
    entry.chapters = vec![chapter_id(3)];
    let mut ordered = conclusion(4, ConclusionKind::Finding);
    ordered.ordered = true;
    ordered.chapters = vec![chapter_id(3)];
    let judged = judge(&old, &new, (&[], &[]), &[layer, judgment, entry, ordered]);
    let orders: Vec<Vec<(u32, u32)>> = judged
        .iter()
        .map(|one| one.order.iter().map(|at| (at.before, at.after)).collect())
        .collect();
    let fates: Vec<Fate> = judged.iter().map(|one| one.fate).collect();
    use Fate::{Keep, Update};
    assert_eq!(fates, [Update, Update, Keep, Update]);
    assert_eq!(orders[0], [(3, 5), (4, 4), (5, 3)]);
    assert_eq!(orders[1], orders[0]);
    assert!(orders[2].is_empty());
    assert_eq!(orders[3], [(3, 5)]);
    assert!(
        !judged[1].reasons.contains(&Reason::TextChanged),
        "一个字没改"
    );
}

#[test]
fn a_removed_chapter_updates_the_whole_book_layer() {
    // 十章，删一章不到两成。
    let parts: Vec<Vec<String>> = thousand().into_iter().map(|one| vec![one]).collect();
    let old = book(&parts);
    let mut new = old.clone();
    new.remove(9);
    let layer = conclusion(1, ConclusionKind::BookLayer);
    let judgment = conclusion(2, ConclusionKind::Judgment);
    let judged = judge(&old, &new, (&[], &[]), &[layer, judgment]);
    for one in judged {
        assert_eq!(one.fate, Fate::Update);
        assert!(one.reasons.contains(&Reason::ChapterList));
    }
}

#[test]
fn cited_paragraphs_facts_and_missing_queries_reopen_conclusions() {
    let mut parts = parts();
    let kept = parts.clone();
    let old = book(&kept);
    parts[1][0].push_str("后来沈知远拿出了那把铜钥匙。");
    let new = book(&parts);
    let age = fact("沈知远", "年龄", "十七", Layer::Narration);
    let other = fact("沈知远", "年龄", "十九", Layer::Narration);

    let mut quoting = conclusion(1, ConclusionKind::Finding);
    quoting.paragraphs = vec![paragraph_id(2000)];
    let mut elsewhere = conclusion(2, ConclusionKind::Finding);
    elsewhere.paragraphs = vec![paragraph_id(1000)];
    let mut searched = conclusion(3, ConclusionKind::BookLayer);
    searched.not_found = vec!["铜钥匙".to_owned()];
    let mut still_missing = conclusion(4, ConclusionKind::BookLayer);
    still_missing.not_found = vec!["银锁".to_owned()];
    let mut knows = conclusion(5, ConclusionKind::BookLayer);
    knows.facts = vec![age.content()];
    let judged = judge(
        &old,
        &new,
        (std::slice::from_ref(&age), std::slice::from_ref(&other)),
        &[quoting, elsewhere, searched, still_missing, knows],
    );
    let fates: Vec<Fate> = judged.iter().map(|one| one.fate).collect();
    use Fate::{Keep, Update};
    assert_eq!(fates, [Update, Keep, Update, Keep, Update]);
    assert!(judged[0].reasons.contains(&Reason::CitedChanged));
    assert!(judged[2].reasons.contains(&Reason::NowFound));
    assert!(judged[4].reasons.contains(&Reason::FactChanged));
}

#[test]
fn a_rewritten_chapter_and_a_major_revision_mean_redo() {
    let mut parts = parts();
    let kept = parts.clone();
    let old = book(&kept);
    super::rewrite(&mut parts[0], 0, 0, 100);
    super::rewrite(&mut parts[1], 0, 0, 100);
    super::rewrite(&mut parts[2], 0, 0, 11);
    let new = book(&parts);
    let entry = |key, number| {
        let mut one = conclusion(key, ConclusionKind::ChapterEntry);
        one.chapters = vec![chapter_id(number)];
        one
    };
    let all = [
        entry(1, 1),
        entry(2, 3),
        entry(3, 4),
        conclusion(4, ConclusionKind::Judgment),
        conclusion(5, ConclusionKind::BookLayer),
    ];
    let judged = judge(&old, &new, (&[], &[]), &all);
    let fates: Vec<Fate> = judged.iter().map(|one| one.fate).collect();
    use Fate::{Keep, Redo, Update};
    // 五章里重写了两章，超过两成。
    assert_eq!(fates, [Redo, Update, Keep, Redo, Redo]);
}

#[test]
fn the_same_structured_facts_stop_here() {
    let old = fact("沈知远", "年龄", "十七", Layer::Narration);
    let mut reworded = old.clone();
    reworded.value = "十七岁".to_owned();
    assert!(unchanged(std::slice::from_ref(&old), &[reworded]));
    let other = fact("沈知远", "年龄", "十九", Layer::Narration);
    assert!(!unchanged(&[old], &[other]));
}

#[test]
fn changed_text_reaches_the_judgment_and_a_cited_paragraph_lifts_the_grade() {
    let mut parts = parts();
    let kept = parts.clone();
    let old = book(&kept);
    super::rewrite(&mut parts[0], 0, 0, 5);
    let new = book(&parts);
    let judged = judge(
        &old,
        &new,
        (&[], &[]),
        &[conclusion(1, ConclusionKind::Judgment)],
    );
    // 没引用的话是小改，全书保留。
    assert_eq!(
        judged[0].fate,
        Fate::Keep,
        "{:?} {:?}",
        judged[0].reasons,
        old[0].paragraphs[0].text
    );
    let mut quoting = conclusion(1, ConclusionKind::ChapterEntry);
    quoting.chapters = vec![chapter_id(1)];
    quoting.paragraphs = vec![paragraph_id(1000)];
    let judged = judge(
        &old,
        &new,
        (&[], &[]),
        &[quoting, conclusion(2, ConclusionKind::Judgment)],
    );
    assert_eq!(judged[0].fate, Fate::Update);
    assert!(judged[0].reasons.contains(&Reason::ChapterChanged));
    assert!(judged[1].reasons.contains(&Reason::TextChanged));
}

#[test]
fn someones_facts_and_a_removed_chapter_reopen_what_used_them() {
    let parts: Vec<Vec<String>> = thousand().into_iter().map(|one| vec![one]).collect();
    let old = book(&parts);
    let mut new = old.clone();
    new.remove(9);
    let mut all_of_him = conclusion(1, ConclusionKind::BookLayer);
    all_of_him.people = vec!["沈知远".to_owned()];
    let mut entry = conclusion(2, ConclusionKind::ChapterEntry);
    entry.chapters = vec![chapter_id(10)];
    let age = fact("沈知远", "年龄", "十七", Layer::Narration);
    let other = fact("沈知远", "年龄", "十九", Layer::Narration);
    let judged = judge(&old, &new, (&[age], &[other]), &[all_of_him, entry]);
    assert!(judged[0].reasons.contains(&Reason::FactChanged));
    assert_eq!(judged[1].fate, Fate::Redo);
    assert!(judged[1].reasons.contains(&Reason::ChapterRemoved));
}

/// 章条目刚更新过，全书层和全书判断还是照旧稿做的。
#[test]
fn whole_book_conclusions_are_measured_from_their_own_start() {
    let mut parts = parts();
    let kept = parts.clone();
    let old = book(&kept);
    super::rewrite(&mut parts[0], 0, 0, 4);
    parts[0][0].push_str("那年他十九岁。");
    let new = book(&parts);
    let mut quoting = conclusion(1, ConclusionKind::Judgment);
    quoting.paragraphs = vec![paragraph_id(1000)];
    let mut layer_quoting = conclusion(4, ConclusionKind::BookLayer);
    layer_quoting.paragraphs = vec![paragraph_id(1000)];
    let all = [
        quoting,
        conclusion(2, ConclusionKind::Judgment),
        conclusion(3, ConclusionKind::BookLayer),
        layer_quoting,
    ];
    let run = |layer: &[Chapter], reread: bool| {
        let baselines = Baselines {
            updated: &new,
            chapter_read: &old,
            layer_updated: layer,
            judgment_updated: &old,
            book_read: &old,
        };
        assess(
            &baselines,
            &new,
            &lexicon(&[]),
            &[],
            &BTreeMap::new(),
            (&[], &[]),
            &all,
            reread,
        )
    };
    let report = run(&old, false);
    assert_eq!(report.verdict, BookVerdict::Update);
    assert_eq!(report.chapters[0].level, ai7_archive::Level::Untouched);
    assert!(
        report.conclusions[0]
            .reasons
            .contains(&Reason::CitedChanged)
    );
    assert!(report.conclusions[1].reasons.contains(&Reason::TextChanged));
    assert!(
        report.conclusions[3]
            .reasons
            .contains(&Reason::CitedChanged)
    );
    // 后台只更新了章条目和全书层：判断照样要更新。
    let report = run(&new, false);
    assert_eq!(report.verdict, BookVerdict::Update);
    let fates: Vec<Fate> = report.conclusions.iter().map(|one| one.fate).collect();
    assert_eq!(fates, [Fate::Update, Fate::Update, Fate::Keep, Fate::Keep]);
    // 编辑自己选了重新通读。
    let report = run(&new, true);
    assert_eq!(report.verdict, BookVerdict::Redo);
    assert!(report.conclusions.iter().all(|one| one.fate == Fate::Redo));
}

#[test]
fn one_more_or_one_less_event_or_thread_is_a_change() {
    let event = |gist: &str, paragraph: u32| Event {
        gist: gist.to_owned(),
        who: Vec::new(),
        place: None,
        time: BookTime::default(),
        at: (paragraph > 0).then(|| Place {
            chapter: chapter_id(1),
            paragraph: paragraph_id(paragraph),
            start: 0,
            end: 1,
            fingerprint: String::new(),
        }),
    };
    let back = event("沈知远回到镇上", 0);
    let died = event("沈知远在河边遇害", 0);
    let two = [back.clone(), died];
    assert!(!unchanged(std::slice::from_ref(&back), &two));
    assert!(!unchanged(&two, std::slice::from_ref(&back)));
    // 换了一件事，原文在别的段。
    assert!(!unchanged(&[event("回家", 1)], &[event("出门", 2)]));
    // 措辞和先后不算。
    assert!(unchanged(
        &[event("回家", 1), event("出门", 2)],
        &[event("出了门", 2), event("到家", 1)]
    ));
    let thread = Thread {
        gist: "铜钥匙的来历".to_owned(),
        opened: None,
        closed: None,
    };
    assert!(!unchanged(
        std::slice::from_ref(&thread),
        &[thread.clone(), thread.clone()]
    ));
}

#[test]
fn who_said_it_and_in_which_layer_are_part_of_a_fact() {
    let old = fact("沈知远", "年龄", "十七", Layer::Narration);
    let mut spoken = old.clone();
    spoken.layer = Layer::Dialogue;
    let mut someone = old.clone();
    someone.said_by = Some("三叔".to_owned());
    let mut counted = old.clone();
    counted.age_basis = AgeBasis::Nominal;
    let mut from = old.clone();
    from.time.from = Some("1910".to_owned());
    let mut to = old.clone();
    to.time.to = Some("1911".to_owned());
    for new in [spoken, someone, counted, from, to] {
        assert!(!unchanged(std::slice::from_ref(&old), &[new]));
    }
}

/// 连着两段一样的话，改一段、删一段：账要记在那一段头上，按段号认。
#[test]
fn a_change_to_a_repeated_line_is_charged_to_that_paragraph() {
    let filler = thousand();
    let mut before = refs(&filler);
    before.extend(["走！", "走！"]);
    let old = [chapter(1, &before)];
    let cite = |key, kind, at: u32| {
        let mut one = conclusion(key, kind);
        one.paragraphs = vec![paragraph_id(1000 + at)];
        one
    };
    let all = [
        cite(1, ConclusionKind::Finding, 10),
        cite(2, ConclusionKind::Finding, 11),
        cite(3, ConclusionKind::BookLayer, 10),
    ];
    let fates = |new: &[Chapter]| -> Vec<Fate> {
        let judged = judge(&old, new, (&[], &[]), &all);
        judged.iter().map(|one| one.fate).collect()
    };
    use Fate::{Keep, Update};
    for (changed, first, second) in [(10, Update, Keep), (11, Keep, Update)] {
        let mut new = old.clone();
        new[0].paragraphs[changed].text = "别走！";
        assert_eq!(fates(&new), [first, second, first], "改了第 {changed} 段");
        let mut removed = old.clone();
        removed[0].paragraphs.remove(changed);
        assert_eq!(
            fates(&removed),
            [first, second, first],
            "删了第 {changed} 段"
        );
    }
}

/// 短段对调后，引用其中一段的发现和全书判断都要更新。
#[test]
fn a_finding_on_a_swapped_short_paragraph_is_reopened() {
    let filler = thousand();
    for gap in [0, 1, 3, 8] {
        let mut before = refs(&filler);
        before.insert(1, "十七岁。");
        before.insert(2 + gap, "十九岁。");
        let old = [chapter(1, &before)];
        let mut new = old.clone();
        new[0].paragraphs[1].text = "十九岁。";
        new[0].paragraphs[2 + gap].text = "十七岁。";
        let mut quoting = conclusion(1, ConclusionKind::Finding);
        quoting.paragraphs = vec![paragraph_id(1001)];
        let judgment = conclusion(2, ConclusionKind::Judgment);
        let judged = judge(&old, &new, (&[], &[]), &[quoting, judgment]);
        for one in judged {
            assert_eq!(one.fate, Fate::Update, "隔 {gap} 段：{}", one.key);
        }
    }
}

/// 挪了位置的短段只差一个小数点：字一样，数字变了，引用它的发现要更新；只换标点的不用。
#[test]
fn a_moved_short_paragraph_still_has_its_numbers_compared() {
    let filler = thousand();
    for (from, to, fate) in [
        ("共3.5吨。", "共35吨。", Fate::Update),
        ("共35吨。", "共35吨！", Fate::Keep),
    ] {
        let mut before = refs(&filler);
        before.insert(1, from);
        let old = [chapter(1, &before)];
        let mut after = refs(&filler);
        after.insert(8, to);
        let new = [returned(&before, &after)];
        let mut quoting = conclusion(1, ConclusionKind::Finding);
        quoting.paragraphs = vec![paragraph_id(1001)];
        let judged = judge(&old, &new, (&[], &[]), &[quoting]);
        assert_eq!(judged[0].fate, fate, "{from} → {to}");
    }
}

/// 当时没搜到的词和新写的字，一边全角一边半角，也算搜到了。
#[test]
fn a_missing_query_is_found_across_full_and_half_width() {
    let mut parts = parts();
    let kept = parts.clone();
    let old = book(&kept);
    for (term, written) in [("ＡＢ公司", "AB公司"), ("AB公司", "ＡＢ公司")] {
        parts[1][0] = format!("{}后来他进了{written}做工。", kept[1][0]);
        let new = book(&parts);
        let mut searched = conclusion(1, ConclusionKind::Finding);
        searched.not_found = vec![term.to_owned()];
        let mut missing = conclusion(2, ConclusionKind::Finding);
        missing.not_found = vec!["ＡＣ公司".to_owned()];
        let judged = judge(&old, &new, (&[], &[]), &[searched, missing]);
        assert_eq!(judged[0].fate, Fate::Update, "{term}");
        assert!(judged[0].reasons.contains(&Reason::NowFound), "{term}");
        assert_eq!(judged[1].fate, Fate::Keep, "{term}");
    }
}
