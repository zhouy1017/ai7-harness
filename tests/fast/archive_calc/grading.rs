use std::collections::BTreeMap;

use ai7_archive::{
    Baselines, BookVerdict, Chapter, Harmless, Level, assess_chapters, counted_change, lexicon,
};

use super::{chapter, chapter_id, paragraph_id, refs, rewrite, thousand};

/// 三个起点都是 `old` 时，第一章判成什么级。
fn level(old: &[&str], new: &[&str]) -> Level {
    level_with(old, new, &["沈知远"], &[])
}

fn level_with(old: &[&str], new: &[&str], names: &[&str], harmless: &[Harmless]) -> Level {
    let old = [chapter(1, old)];
    let new = [chapter(1, new)];
    let baselines = Baselines::all(&old);
    let report = assess_chapters(
        &baselines,
        &new,
        &lexicon(names),
        harmless,
        &BTreeMap::new(),
    );
    report.chapters[0].level
}

fn one(old: &str, new: &str) -> Level {
    let filler = thousand();
    let mut before = refs(&filler);
    before.push(old);
    let mut after = refs(&filler);
    after.push(new);
    level(&before, &after)
}

#[test]
fn a_full_width_name_is_still_a_name() {
    let rename = |name: &str, old: &str, new: &str| {
        let filler = thousand();
        let mut before = refs(&filler);
        before.push(old);
        let mut after = refs(&filler);
        after.push(new);
        level_with(&before, &after, &[name], &[])
    };
    assert_eq!(
        rename(
            "阿Ｑ",
            "那天阿Ｑ从村口慢慢走来。",
            "那天阿Ｄ从村口慢慢走来。"
        ),
        Level::Changed
    );
    assert_eq!(
        rename("ＡＢ公司", "他在ＡＢ公司里做工。", "他在甲乙公司里做工。"),
        Level::Changed
    );
}

#[test]
fn a_moved_or_split_paragraph_is_a_structural_change() {
    let texts = thousand();
    let before = refs(&texts);
    let mut swapped = before.clone();
    swapped.swap(2, 7);
    assert_eq!(level(&before, &swapped), Level::Changed, "挪段");
    let (front, rear) = texts[0].split_at(texts[0].char_indices().nth(50).unwrap().0);
    let mut split = before.clone();
    split.splice(..1, [front, rear]);
    let old = [chapter(1, &before)];
    let mut new = [chapter(1, &split)];
    // 拆开的前半段沿用段号，后面的段号不变。
    new[0].paragraphs[1].id = paragraph_id(999);
    for (at, one) in new[0].paragraphs.iter_mut().enumerate().skip(2) {
        one.id = paragraph_id(1000 + at as u32 - 1);
    }
    let report = assess_chapters(
        &Baselines::all(&old),
        &new,
        &lexicon(&[]),
        &[],
        &BTreeMap::new(),
    );
    assert_eq!(report.chapters[0].level, Level::Changed, "拆段");
}

/// 十章的书，各章字数按 `sizes`（段数，每段一百字）。
fn verdict_after(sizes: &[usize], edits: &[(usize, usize)]) -> BookVerdict {
    let filler = thousand();
    let old: Vec<Vec<String>> = sizes
        .iter()
        .map(|&size| filler.iter().cycle().take(size).cloned().collect())
        .collect();
    let mut new = old.clone();
    for &(c, count) in edits {
        for p in 0..count / 100 {
            rewrite(&mut new[c], p, 0, 100);
        }
    }
    fn book(parts: &[Vec<String>]) -> Vec<Chapter<'_>> {
        (1..)
            .zip(parts)
            .map(|(n, part)| chapter(n, &refs(part)))
            .collect()
    }
    let report = assess_chapters(
        &Baselines::all(&book(&old)),
        &book(&new),
        &lexicon(&[]),
        &[],
        &BTreeMap::new(),
    );
    report.verdict
}

#[test]
fn each_of_the_two_lines_alone_makes_a_major_revision() {
    // 章数线：十章一样大，重写的字数只占全书的一成左右。
    let even = [4; 10];
    let two = [(0, 100), (1, 100)];
    let three = [(0, 100), (1, 100), (2, 100)];
    assert_eq!(verdict_after(&even, &two), BookVerdict::Update);
    assert_eq!(verdict_after(&even, &three), BookVerdict::Redo);
    // 字数线：只重写了一章，可它占了全书四分之三。
    let mut uneven = [2; 10];
    uneven[0] = 54;
    assert_eq!(verdict_after(&uneven, &[(0, 1400)]), BookVerdict::Update);
    assert_eq!(verdict_after(&uneven, &[(0, 1500)]), BookVerdict::Redo);
}

#[test]
fn punctuation_typos_and_reverting_do_not_count() {
    assert_eq!(
        one("他走了，天黑了。", "他走了。天黑了！"),
        Level::Untouched
    );
    assert_eq!(one("版本是ＡＢ型。", "版本是AB型。"), Level::Untouched);
    let filler = thousand();
    assert_eq!(level(&refs(&filler), &refs(&filler)), Level::Untouched);
    let fix = [Harmless::new("按装", "安装")];
    let before = ["请师傅按装好门窗，再回去歇着。"];
    let after = ["请师傅安装好门窗，再回去歇着。"];
    assert_eq!(level_with(&before, &after, &[], &fix), Level::Untouched);
    // 反过来是新写出了一个错别字，要算。
    assert_ne!(level_with(&after, &before, &[], &fix), Level::Untouched);
}

#[test]
fn names_numbers_and_negations_always_count() {
    assert_eq!(
        one("他今年十七岁，在镇上读书。", "他今年十九岁，在镇上读书。"),
        Level::Changed
    );
    assert_eq!(
        one("沈知远在镇上读书写字。", "沈志远在镇上读书写字。"),
        Level::Changed
    );
    assert_eq!(
        one("利润涨了3.5个百分点呢。", "利润涨了35个百分点呢。"),
        Level::Changed
    );
    assert_eq!(
        one("他说明天跟大家一起去。", "他说明天不跟大家一起去。"),
        Level::Changed
    );
    assert_eq!(
        one("甲不去，乙去看看热闹。", "甲去，乙不去看看热闹。"),
        Level::Changed
    );
    // 称谓表在本包里，名称不必另传。
    assert_eq!(
        one("门口站着一位先生模样的人。", "门口站着一位太太模样的人。"),
        Level::Changed
    );
    // 同一段别处有数字，改的不是它：小改。
    assert_eq!(
        one(
            "他十七岁那年的春天到镇上读书。",
            "他十七岁那年的春天到镇里读书。"
        ),
        Level::Minor
    );
    // “非常”不是否定词。
    assert_eq!(
        one("院子里非常安静，只有虫声。", "院子里十分安静，只有虫声。"),
        Level::Minor
    );
}

/// 一千字的一章按 `edits`（第几段、换几个字）改过以后的级别。
fn after_rewriting(edits: &[(usize, usize)], largest_return: usize) -> Level {
    let old = thousand();
    let mut new = old.clone();
    for &(p, count) in edits {
        rewrite(&mut new, p, 0, count);
    }
    let (old, new) = (refs(&old), refs(&new));
    let old = [chapter(1, &old)];
    let returns = BTreeMap::from([(chapter_id(1), largest_return)]);
    let new = [chapter(1, &new)];
    let report = assess_chapters(&Baselines::all(&old), &new, &lexicon(&[]), &[], &returns);
    report.chapters[0].level
}

#[test]
fn minor_change_boundaries() {
    // 单段不超过三十字。
    assert_eq!(after_rewriting(&[(0, 30)], 0), Level::Minor);
    assert_eq!(after_rewriting(&[(0, 31)], 0), Level::Changed);
    // 累计不超过百分之五。
    assert_eq!(after_rewriting(&[(0, 25), (1, 25)], 0), Level::Minor);
    assert_eq!(after_rewriting(&[(0, 25), (1, 26)], 0), Level::Changed);
    // 其中一次返稿不超过百分之二。
    assert_eq!(after_rewriting(&[(0, 25)], 20), Level::Minor);
    assert_eq!(after_rewriting(&[(0, 25)], 21), Level::Changed);
}

#[test]
fn rewrite_is_more_than_a_fifth() {
    assert_eq!(after_rewriting(&[(0, 100), (1, 100)], 0), Level::Changed);
    assert_eq!(
        after_rewriting(&[(0, 100), (1, 100), (2, 1)], 0),
        Level::Rewritten
    );
    let old = thousand();
    let before = refs(&old);
    let mut with = before.clone();
    with.extend(["他回来了。", "门开着。"]);
    assert_eq!(level(&before, &with), Level::Changed, "增两段正好两成");
    with.push("灯亮着。");
    assert_eq!(level(&before, &with), Level::Rewritten);
    assert_eq!(level(&with, &before), Level::Rewritten);
}

#[test]
fn heading_level_new_and_split_chapters_are_rewrites() {
    let texts = thousand();
    let texts = refs(&texts);
    let old = [chapter(1, &texts)];
    let mut lower = old.clone();
    lower[0].level = 2;
    let names = lexicon(&[]);
    let grade = |old: &[Chapter], new: &[Chapter]| {
        assess_chapters(&Baselines::all(old), new, &names, &[], &BTreeMap::new())
    };
    assert_eq!(grade(&old, &lower).chapters[0].level, Level::Rewritten);
    // 第一段分出去成了新的一章。
    let mut split = vec![old[0].clone(), chapter(2, &[])];
    split[1].paragraphs = split[0].paragraphs.drain(..1).collect();
    let report = grade(&old, &split);
    assert!(
        report
            .chapters
            .iter()
            .all(|one| one.level == Level::Rewritten)
    );
    // 再并回去。
    let report = grade(&split, &old);
    assert_eq!(report.chapters[0].level, Level::Rewritten);
    assert_eq!(report.removed, [chapter_id(2)]);
}

#[test]
fn many_small_steps_cannot_dodge_a_full_reread() {
    let read = thousand();
    let mut updated = read.clone();
    rewrite(&mut updated, 0, 0, 100);
    rewrite(&mut updated, 1, 0, 90);
    let mut current = updated.clone();
    rewrite(&mut current, 2, 0, 20);
    let (read, updated, current) = (refs(&read), refs(&updated), refs(&current));
    let read = [chapter(1, &read)];
    let updated = [chapter(1, &updated)];
    let baselines = Baselines {
        updated: &updated,
        chapter_read: &read,
        layer_updated: &updated,
        judgment_updated: &updated,
        book_read: &read,
    };
    let current = [chapter(1, &current)];
    let report = assess_chapters(&baselines, &current, &lexicon(&[]), &[], &BTreeMap::new());
    assert_eq!(report.chapters[0].level, Level::Rewritten);
    assert_eq!(report.verdict, BookVerdict::Redo);
}

#[test]
fn moving_a_chapter_changes_the_book_but_not_the_chapter() {
    let texts = thousand();
    let parts: Vec<Vec<&str>> = texts.chunks(2).map(refs).collect();
    let old: Vec<Chapter> = (1..=5)
        .map(|n| chapter(n, &parts[n as usize - 1]))
        .collect();
    let mut new = old.clone();
    new.swap(2, 4);
    let report = assess_chapters(
        &Baselines::all(&old),
        &new,
        &lexicon(&[]),
        &[],
        &BTreeMap::new(),
    );
    assert!(
        report
            .chapters
            .iter()
            .all(|one| one.level == Level::Untouched)
    );
    assert!(report.chapters.iter().any(|one| one.moved));
    assert_eq!(report.verdict, BookVerdict::Update);
    let same = assess_chapters(
        &Baselines::all(&old),
        &old,
        &lexicon(&[]),
        &[],
        &BTreeMap::new(),
    );
    assert_eq!(same.verdict, BookVerdict::Keep);
}

#[test]
fn a_repeated_line_is_not_guessed_at() {
    let filler = thousand();
    let mut before = refs(&filler);
    before.insert(3, "“知道了。”");
    before.insert(7, "“知道了。”");
    let mut after = before.clone();
    after.remove(3);
    assert_eq!(level(&before, &after), Level::Changed, "少了一段是结构变化");
    assert_eq!(level(&before, &before), Level::Untouched);
}

#[test]
fn one_return_is_measured_the_same_way() {
    let old = thousand();
    let mut new = old.clone();
    rewrite(&mut new, 0, 0, 21);
    let (old, new) = (refs(&old), refs(&new));
    let count = counted_change(&chapter(1, &old), &chapter(1, &new), &lexicon(&[]), &[]);
    assert_eq!(count, 21);
}

/// 只改一段：待查的正好是那一段。
#[test]
fn only_the_changed_paragraph_is_left_unchecked() {
    let mut texts = thousand();
    let kept = texts.clone();
    let before = refs(&kept);
    let old = [chapter(1, &before)];
    rewrite(&mut texts, 3, 0, 4);
    let after = refs(&texts);
    let new = [chapter(1, &after)];
    let baselines = Baselines::all(&old);
    let report = assess_chapters(&baselines, &new, &lexicon(&[]), &[], &BTreeMap::new());
    assert_eq!(report.chapters[0].unchecked, [paragraph_id(1003)]);
}

/// 拆章并章就是重写，算大改的章数时也一样（ADR 0012 第 3、7 条）。
#[test]
fn splitting_and_merging_chapters_counts_toward_a_major_revision() {
    // 十章，每章十五段。
    let texts = thousand();
    let fifteen: Vec<String> = (0..150)
        .map(|n| {
            let mut text: Vec<char> = texts[n % 10].chars().collect();
            text.rotate_left(n / 10);
            text.into_iter().collect()
        })
        .collect();
    let parts: Vec<Vec<&str>> = fifteen.chunks(15).map(refs).collect();
    let old: Vec<Chapter> = (1..=10)
        .map(|n| chapter(n, &parts[n as usize - 1]))
        .collect();
    let grade = |new: &[Chapter]| {
        let baselines = Baselines::all(&old);
        assess_chapters(&baselines, new, &lexicon(&[]), &[], &BTreeMap::new())
    };
    // 前两章各把最后两段分出去成了新章，一个字没改：四章重写。
    let mut split = old.clone();
    for (at, id) in [(1, 12), (0, 11)] {
        let mut part = chapter(id, &[]);
        part.paragraphs = split[at].paragraphs.split_off(13);
        split.insert(at + 1, part);
    }
    assert_eq!(grade(&split).verdict, BookVerdict::Redo);
    // 删掉最后一章的标题，段落散进前九章。
    let mut merged = old.clone();
    let loose = merged.pop().unwrap().paragraphs;
    for (at, paragraph) in loose.into_iter().enumerate() {
        merged[at % 9].paragraphs.push(paragraph);
    }
    assert_eq!(grade(&merged).verdict, BookVerdict::Redo);
}
