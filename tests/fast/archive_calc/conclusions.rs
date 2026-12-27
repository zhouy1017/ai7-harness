use std::collections::BTreeMap;

use ai7_archive::{
    Baselines, Chapter, Conclusion, ConclusionKind, Fact, Fate, Judged, Layer, Reason, Structured,
    assess, lexicon, unchanged,
};

use super::{chapter, chapter_id, merging::fact, paragraph_id, refs, thousand};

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
