use std::collections::BTreeMap;

use ai7_archive::{
    Baselines, BookVerdict, Chapter, Harmless, Level, assess_chapters, counted_change, lexicon,
};

use super::{chapter, chapter_id, paragraph_id, refs, returned, rewrite, thousand};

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

/// 读过以后更新过一次，两步各改一部分；大改要从上次通读算起。
fn verdict_in_two_steps(sizes: &[usize], steps: [&[(usize, usize)]; 2]) -> BookVerdict {
    let filler = thousand();
    let read: Vec<Vec<String>> = sizes
        .iter()
        .map(|&size| filler.iter().cycle().take(size).cloned().collect())
        .collect();
    // 每一步：第几章的哪一段整段换掉。
    let step = |from: &[Vec<String>], edits: &[(usize, usize)]| {
        let mut to = from.to_vec();
        for &(c, p) in edits {
            rewrite(&mut to[c], p, 0, 100);
        }
        to
    };
    let updated = step(&read, steps[0]);
    let current = step(&updated, steps[1]);
    fn book(parts: &[Vec<String>]) -> Vec<Chapter<'_>> {
        (1..)
            .zip(parts)
            .map(|(n, part)| chapter(n, &refs(part)))
            .collect()
    }
    let (read, updated, current) = (book(&read), book(&updated), book(&current));
    let baselines = Baselines {
        updated: &updated,
        chapter_read: &read,
        layer_updated: &updated,
        judgment_updated: &updated,
        book_read: &read,
    };
    assess_chapters(&baselines, &current, &lexicon(&[]), &[], &BTreeMap::new()).verdict
}

#[test]
fn small_steps_add_up_against_the_last_full_read_on_both_lines() {
    // 字数线：第一章占全书大半，两步各改八段；只重写了一章，过不了章数线。
    let mut uneven = [2; 10];
    uneven[0] = 54;
    let first: Vec<(usize, usize)> = (0..8).map(|p| (0, p)).collect();
    let second: Vec<(usize, usize)> = (8..16).map(|p| (0, p)).collect();
    assert_eq!(
        verdict_in_two_steps(&uneven, [&first, &second]),
        BookVerdict::Redo
    );
    // 章数线：三章分两步各改到两成五，全书只改了百分之七点五。
    assert_eq!(
        verdict_in_two_steps(
            &[8; 10],
            [&[(0, 0), (1, 0), (2, 0)], &[(0, 1), (1, 1), (2, 1)]]
        ),
        BookVerdict::Redo
    );
}

#[test]
fn a_keyword_change_counts_even_when_listed_as_harmless() {
    let filler = thousand();
    let mut before = refs(&filler);
    before.push("沈知远在镇上读书写字。");
    let mut after = refs(&filler);
    after.push("沈志远在镇上读书写字。");
    let listed = [Harmless::new("沈知远", "沈志远")];
    assert_eq!(
        level_with(&before, &after, &["沈知远"], &listed),
        Level::Changed
    );
}

#[test]
fn a_new_title_in_front_of_the_same_surname_counts() {
    assert_eq!(
        one("他在镇上认识张教授。", "他在镇上认识张警官。"),
        Level::Changed
    );
}

/// 两处短段的文字对调、段号不动：每一段都改了，隔几段都一样。
#[test]
fn swapping_the_words_of_two_short_paragraphs_is_a_change() {
    let filler = thousand();
    let keyword = [
        ("沈知远。", "陈默。"),
        ("十七岁。", "十九岁。"),
        ("“我去。”", "“我不去。”"),
        ("“好。”", "“不好。”"),
        ("沈知远：", "陈默："),
        ("三月初五。", "腊月二十。"),
    ];
    let plain = [("他爱她。", "她恨他。")];
    for gap in [0, 1, 3, 8] {
        for (at, &(first, second)) in keyword.iter().chain(&plain).enumerate() {
            let mut before = refs(&filler);
            before.insert(1, first);
            before.insert(2 + gap, second);
            let mut after = before.clone();
            after.swap(1, 2 + gap);
            let got = level_with(&before, &after, &["沈知远", "陈默"], &[]);
            if at < keyword.len() {
                assert_eq!(got, Level::Changed, "{first}{second} 隔 {gap} 段");
            } else {
                // 不碰关键词的，至少不能说“无改动”。
                assert_ne!(got, Level::Untouched, "{first}{second} 隔 {gap} 段");
            }
        }
    }
}

/// 短段连段号一起挪动，和长段一样算结构变化，隔几段都一样；字没改，不进待查。
#[test]
fn moving_a_short_paragraph_counts_like_moving_a_long_one() {
    let filler = thousand();
    let long: String = filler[9].chars().rev().take(40).collect();
    let short = [("十七岁。", "十九岁。"), ("“好。”", "灯亮了。")];
    for gap in [0, 1, 3, 8] {
        for (first, second) in short.into_iter().chain([("十七岁。", long.as_str())]) {
            let mut before = refs(&filler);
            before.insert(1, first);
            before.insert(2 + gap, second);
            let old = [chapter(1, &before)];
            let mut new = old.clone();
            new[0].paragraphs.swap(1, 2 + gap);
            let baselines = Baselines::all(&old);
            let report = assess_chapters(&baselines, &new, &lexicon(&[]), &[], &BTreeMap::new());
            let grade = &report.chapters[0];
            assert_eq!(grade.level, Level::Changed, "{first}{second} 隔 {gap} 段");
            assert!(grade.unchecked.is_empty(), "{first}{second} 隔 {gap} 段");
        }
    }
}

/// 只有标点的段换写法、增删、挪动，都不算改动：一个字没改，不能说章变了。
#[test]
fn a_paragraph_without_words_is_never_a_change() {
    let (first, last) = ("他把信又看了一遍。", "天慢慢黑下来了。");
    let before = ["　　他把信又看了一遍。", "　　“……”", "　　天慢慢黑下来了。"];
    let old = [chapter(1, &before)];
    let untouched = |new: Chapter, why: &str| {
        let baselines = Baselines::all(&old);
        let report = assess_chapters(&baselines, &[new], &lexicon(&[]), &[], &BTreeMap::new());
        assert_eq!(report.chapters[0].level, Level::Untouched, "{why}");
        assert!(report.chapters[0].unchecked.is_empty(), "{why}");
        assert_eq!(report.verdict, BookVerdict::Keep, "{why}");
    };
    let cases: [&[&str]; 8] = [
        &[first, "“……”", last],
        &[first, "「……」", last],
        &[first, "“......”", last],
        &[first, "＊＊＊", last],
        &[first, last],
        &[first, "……", "——", last],
        &["……", first, last],
        &[first, last, "　　“……”"],
    ];
    for after in cases {
        untouched(returned(&before, after), &format!("返稿 {after:?}"));
    }
    let mut own = old[0].clone();
    own.paragraphs.swap(1, 2);
    untouched(own.clone(), "本机连段号一起挪");
    own.paragraphs.pop();
    untouched(own, "本机删掉");
}

/// 有字的段改得只剩标点，段还在：算改了字，不算删一段。反过来也一样。
#[test]
fn a_paragraph_that_loses_its_words_is_an_edit_not_a_removal() {
    assert_eq!(one("“好。”", "“……”"), Level::Minor);
    assert_eq!(one("“……”", "“好。”"), Level::Minor);
}

/// 整本换引号，又挪了一个短段：和不换引号、只挪它一样，不算删一段加一段。
#[test]
fn a_short_paragraph_moved_and_requoted_is_only_moved() {
    let before = [
        "他把信又看了一遍。",
        "“好。”",
        "天慢慢黑下来了。",
        "灯一盏盏亮了。",
    ];
    let old = [chapter(1, &before)];
    let moved = |to: &str| {
        let mut own = old[0].clone();
        own.paragraphs[1].text = to;
        own.paragraphs[1..].rotate_left(1);
        let back = returned(&before, &[before[0], before[2], before[3], to]);
        [own, back].map(|new| {
            let baselines = Baselines::all(&old);
            assess_chapters(&baselines, &[new], &lexicon(&[]), &[], &BTreeMap::new()).chapters
        })
    };
    let [own, back] = moved("「好。」");
    assert_eq!(
        [own[0].level, back[0].level],
        moved(before[1]).map(|one| one[0].level)
    );
    assert_eq!(own[0].level, Level::Changed, "段号跟着挪的，看得出挪过");
    assert!(own[0].unchecked.is_empty() && back[0].unchecked.is_empty());
}

/// 在章末的“……”前面插进一章，它跟着归了新章：原来那章的字都在，不算拆开。
#[test]
fn a_trailing_paragraph_without_words_does_not_split_a_chapter() {
    let old = [chapter(
        1,
        &["他把信又看了一遍。", "天慢慢黑下来了。", "……", ""],
    )];
    let mut new = [old[0].clone(), chapter(2, &["第二天落了雪。"])];
    let tail = new[0].paragraphs.split_off(2);
    new[1].paragraphs.extend(tail);
    let baselines = Baselines::all(&old);
    let report = assess_chapters(&baselines, &new, &lexicon(&[]), &[], &BTreeMap::new());
    assert_eq!(report.chapters[0].level, Level::Untouched);
    assert_eq!(report.chapters[1].level, Level::Rewritten);
}

/// “社会计划”里没有会计，“机会长久”里没有会长：改到旁边的字，不算碰到称谓。
#[test]
fn a_title_that_is_part_of_other_words_is_not_a_keyword() {
    for (old, new) in [
        (
            "这是社会计划里的一部分内容。",
            "这是社会规划里的一部分内容。",
        ),
        ("他从来都不会计较这些小事。", "他从来都不会比较这些小事。"),
        ("这样的机会长久等不来。", "这样的机会很久等不来。"),
    ] {
        assert_eq!(one(old, new), Level::Minor, "{old}");
    }
    for (old, new) in [
        ("他去找会计把账算清楚。", "他去找秘书把账算清楚。"),
        // 切词会切出“记录”，前面有姓就照算。
        ("刘书记录下了这一句话。", "刘小宝录下了这一句话。"),
        ("他在镇上当了主簿。", "他在镇上当了典史。"),
    ] {
        assert_eq!(one(old, new), Level::Changed, "{old}");
    }
}
