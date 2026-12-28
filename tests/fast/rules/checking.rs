//! 规则、标准的归属、语境分组、专名、重复、取消和取规则。

use std::cell::Cell;

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{Level, SetBy, StandardPart},
};
use ai7_rules::{
    Check, Collapsed, Condition, Context, Form, Job, Kind, Layer, Paragraph, Repeat, tables,
};

use super::*;

#[test]
fn a_kept_usage_folds_the_candidate_away_without_dropping_it() {
    let keep = rule(Layer::Book, Kind::Keep, "帐本", &[]);
    let id = keep.rule.id;
    let report = check_with(
        &paragraphs(&["老帐本还在。"]),
        &standard(Level::Contemporary),
        &rules(vec![keep]),
        &usual_tables(),
        &[],
    );
    assert_eq!(report.candidates.len(), 1);
    assert_eq!(report.candidates[0].collapsed, Some(Collapsed::Keep(id)));
    assert!(ai7_rules::group(&report.candidates).is_empty());
}

#[test]
fn house_word_rules_do_not_rewrite_a_book_kept_as_printed() {
    let texts = paragraphs(&["他在学堂里唸书。"]);
    let house = rules(vec![rule(Layer::House, Kind::Word, "念书", &["唸书"])]);
    let book = rules(vec![rule(Layer::Book, Kind::Word, "念书", &["唸书"])]);
    let original = standard(Level::Original);
    let found = check_with(&texts, &original, &house, &[], &[]).candidates;
    assert_eq!(found[0].collapsed, Some(Collapsed::Standard));
    let found = check_with(&texts, &original, &book, &[], &[]).candidates;
    assert_eq!(found[0].collapsed, None, "本书自己的规则照查");
    assert_eq!(found[0].suggestion.as_deref(), Some("念书"));
}

#[test]
fn an_allowed_writing_is_folded_away() {
    let mut allowing = standard(Level::Light);
    allowing.book.allowed = vec!["“帐本、笔划”的旧写法".to_owned()];
    let report = check_with(
        &paragraphs(&["帐本上的笔划很乱。"]),
        &allowing,
        &rules(Vec::new()),
        &usual_tables(),
        &[],
    );
    assert!(
        report
            .candidates
            .iter()
            .all(|one| one.collapsed == Some(Collapsed::Allowed))
    );
    assert_eq!(report.candidates.len(), 2);
}

#[test]
fn each_part_is_judged_by_its_own_standard_and_the_editor_comes_first() {
    let chapter = ChapterId::random();
    let mut texts = paragraphs(&["帐本。", "帐本。"]);
    texts[1].chapter = Some(chapter);
    let mut mixed = standard(Level::Original);
    mixed.parts.push(part(
        StandardPart::Chapters {
            chapters: vec![chapter],
        },
        Level::Contemporary,
        SetBy::Ai7,
    ));
    let run = |standard: &_, texts: &[Paragraph]| {
        check_with(texts, standard, &rules(Vec::new()), &usual_tables(), &[]).candidates
    };
    let found = run(&mixed, &texts);
    assert_eq!(found.len(), 1, "只有导读那一章按当代标准");
    assert_eq!(found[0].at.paragraph, texts[1].id);
    assert_eq!(found[0].level, Level::Contemporary);

    // 同时归两份：同是 AI7 定的取最宽；编辑定的优先。
    texts[1].form = Form::Quotation;
    let mut both = mixed.clone();
    both.parts.push(part(
        StandardPart::Quotations {},
        Level::Original,
        SetBy::Ai7,
    ));
    assert!(run(&both, &texts).is_empty());
    both.parts[0].standard.set_by = SetBy::Editor;
    assert_eq!(run(&both, &texts).len(), 1);
}

#[test]
fn one_writing_is_grouped_by_where_it_stands() {
    let texts = [
        "帐本就在桌上。",
        "他说：“帐本呢？”",
        "所谓“帐本”，不过几页纸。",
        "帐本就在桌上。",
    ];
    let found = check(&texts, Level::Contemporary);
    let groups = ai7_rules::group(&found);
    let contexts: Vec<(Context, usize)> = groups
        .iter()
        .map(|one| (one.context, one.places.len()))
        .collect();
    assert_eq!(
        contexts,
        [
            (Context::Narration, 2),
            (Context::Dialogue, 1),
            (Context::Quotation, 1)
        ]
    );
}

#[test]
fn a_name_off_by_one_character_is_offered_only_while_it_is_rare() {
    let names = ["申子平", "王冕"];
    let run = |texts: &[&str]| {
        let report = check_with(
            &paragraphs(texts),
            &standard(Level::Original),
            &rules(Vec::new()),
            &[],
            &names,
        );
        open(&report.candidates)
    };
    let main = "申子平来了。申子平坐下。王冕画荷。";
    assert_eq!(run(&[main, "申子萍起身。"]), ["ProperName 申子萍"]);
    assert_eq!(run(&[main, "申小平起身。"]), ["ProperName 申小平"]);
    assert_eq!(
        run(&[main, "王勉起身。"]),
        ["ProperName 王勉"],
        "两个字的只收同音、形近的"
    );
    assert!(run(&[main, "王五起身。"]).is_empty());
    assert!(run(&[main, "申子平又走了。"]).is_empty());
    // 出现得多的，是另一个人。
    let often = "申子萍来。".repeat(4);
    assert!(
        run(&[main, &often]).is_empty(),
        "超过 3 次和主写法 5% 中较大的一个"
    );
    // 长名称在头尾差的字，不同音不形近的不收。
    assert!(run(&[main, "申子说道。"]).is_empty());
}

#[test]
fn a_quotation_that_runs_over_several_paragraphs_is_paired() {
    let found = check(
        &["他写道：“第一件事。", "“第二件事。", "“第三件事。”"],
        Level::Contemporary,
    );
    assert!(open(&found).is_empty(), "{found:?}");
    let found = check(&["（见前文。", "下一段。）"], Level::Contemporary);
    assert_eq!(found.len(), 2, "括号不跨段：{found:?}");
    let found = check(&["他说：“好』，就走了。"], Level::Contemporary);
    assert_eq!(
        found
            .iter()
            .filter(|one| one.check == Check::Unpaired)
            .count(),
        1,
        "一处错只报一条"
    );
    for text in [
        "看门的说：”你家老爷知道了。”",
        "他道：“前面说：‘甲在此。”后面乙也在。”",
    ] {
        let found = check(&[text], Level::Contemporary);
        assert_eq!(open(&found).len(), 1, "一处错只报一条：{text} {found:?}");
    }
}

#[test]
fn repeated_runs_of_thirty_characters_are_listed_with_both_places() {
    let long = "山路弯弯曲曲向上伸去，两旁的松树在风里低声响着，远处有人吹笛，天边的云慢慢散开了。";
    let verse = "床前明月光，疑是地上霜。举头望明月，低头思故乡。".repeat(2);
    let texts = paragraphs(&[long, "中间另有一段。", long, "春眠不觉晓。"]);
    let report = check_with(
        &texts,
        &standard(Level::Original),
        &rules(Vec::new()),
        &[],
        &[],
    );
    assert_eq!(report.duplicates.len(), 1);
    let one = &report.duplicates[0];
    assert_eq!(one.first[0].paragraph, texts[0].id);
    assert_eq!(one.second[0].paragraph, texts[2].id);
    assert_eq!(one.kind, Repeat::Text);
    assert!(one.chars >= 30);

    for (chars, found) in [(29, 0), (30, 1)] {
        let run: String = long
            .chars()
            .filter(|one| !"，。".contains(*one))
            .take(chars)
            .collect();
        let texts = paragraphs(&[&format!("甲{run}乙"), &format!("丙{run}丁")]);
        let original = standard(Level::Original);
        let report = check_with(&texts, &original, &rules(Vec::new()), &[], &[]);
        assert_eq!(report.duplicates.len(), found, "{chars} 个字相同");
    }

    let short = &long.chars().take(20).collect::<String>();
    let poems = paragraphs(&[short, short, &verse, "又一段。", &verse]);
    let report = check_with(
        &poems,
        &standard(Level::Original),
        &rules(Vec::new()),
        &[],
        &[],
    );
    assert!(
        report
            .duplicates
            .iter()
            .all(|one| one.kind == Repeat::Verse),
        "{:?}",
        report.duplicates
    );
    assert!(!report.duplicates.is_empty());
}

#[test]
fn overlapping_runs_with_different_sources_keep_both_pairs_of_positions() {
    let [a, b, c] = ["甲", "乙", "丙"].map(|one| one.repeat(15));
    let texts = paragraphs(&[&format!("{a}{b}丁{b}{c}戊{a}{b}{c}")]);
    let report = check_with(&texts, &standard(Level::Original), &rules(vec![]), &[], &[]);
    let pairs: Vec<_> = report
        .duplicates
        .iter()
        .map(|one| {
            assert_eq!(one.chars, 30);
            assert_eq!(one.kind, Repeat::Text);
            let [first] = one.first.as_slice() else {
                panic!("第一处应在一段内")
            };
            let [second] = one.second.as_slice() else {
                panic!("第二处应在一段内")
            };
            assert_eq!(
                (first.paragraph, second.paragraph),
                (texts[0].id, texts[0].id)
            );
            (first.start..first.end, second.start..second.end)
        })
        .collect();
    assert_eq!(pairs, [(0..30, 62..92), (31..61, 77..107)]);
}

#[test]
fn a_scan_can_be_cancelled_and_gives_the_same_answer_twice() {
    let texts = paragraphs(&["帐本,笔划…身分。"; 20]);
    let standard = standard(Level::Contemporary);
    let rules = rules(Vec::new());
    let tables = usual_tables();
    let job = Job {
        paragraphs: &texts,
        standard: &standard,
        rules: &rules,
        tables: &tables,
        names: &[],
    };
    let first = ai7_rules::run(&job, &|| false).unwrap();
    assert_eq!(first, ai7_rules::run(&job, &|| false).unwrap());
    assert_eq!(first.tables.len(), tables.len());
    let asked = Cell::new(0);
    let stopped = ai7_rules::run(&job, &|| {
        asked.set(asked.get() + 1);
        asked.get() > 5
    });
    assert!(stopped.is_none());
    assert!(asked.get() < 10, "取消以后不再往下扫");
}

#[test]
fn positions_count_utf16_units() {
    let found = check(&["𠀀𠀀帐本"], Level::Contemporary);
    let one = found
        .iter()
        .find(|one| one.check == Check::WordForm)
        .unwrap();
    assert_eq!((one.at.start, one.at.end), (4, 6));
}

#[test]
fn a_narrower_lower_rule_takes_over_where_it_applies() {
    let mut house = rule(Layer::House, Kind::Word, "账号", &["帐号"]);
    let mut book = rule(Layer::Book, Kind::Word, "户头", &["帐号"]);
    book.rule.scope = Some("对话".to_owned());
    house.yields_to.push(book.rule.id);
    let report = check_with(
        &paragraphs(&["帐号不对。他说：“帐号不对。”"]),
        &standard(Level::Contemporary),
        &rules(vec![book, house]),
        &[],
        &[],
    );
    let suggested: Vec<_> = report
        .candidates
        .iter()
        .map(|one| (one.context, one.suggestion.clone().unwrap()))
        .collect();
    assert_eq!(
        suggested,
        [
            (Context::Narration, "账号".to_owned()),
            (Context::Dialogue, "户头".to_owned())
        ]
    );
}

#[test]
fn two_rules_of_one_layer_that_fight_are_left_to_the_editor() {
    let one = rule(Layer::Book, Kind::Word, "账本", &["帐本"]);
    let other = rule(Layer::Book, Kind::Word, "帐本", &["账本"]);
    let report = check_with(
        &paragraphs(&["账本和帐本。"]),
        &standard(Level::Contemporary),
        &rules(vec![one, other]),
        &[],
        &[],
    );
    assert_eq!(report.conflicts.len(), 1);
    assert!(report.candidates.is_empty());
}

#[test]
fn only_rules_that_bear_on_the_window_are_picked_and_long_lists_are_batched() {
    let mut in_force: Vec<_> = (0..30)
        .map(|nth| rule(Layer::House, Kind::Preference, &format!("偏好{nth}"), &[]))
        .collect();
    let mut spoken = rule(Layer::House, Kind::Preference, "对话里用口语", &[]);
    spoken.rule.applies_when = Some(Condition::HasDialogue);
    in_force.push(spoken);
    in_force.push(rule(Layer::House, Kind::Word, "账本", &["帐本"]));
    in_force.push(rule(Layer::House, Kind::Name, "王冕", &[]));
    let mut all = rules(in_force);
    all.unreadable.push("坏掉的一条".to_owned());
    let window = paragraphs(&["帐本在此。"]);
    let picked = ai7_rules::select(&all, &window);
    let sizes: Vec<usize> = picked.batches.iter().map(Vec::len).collect();
    assert_eq!(sizes, [12, 12, 6], "超出就分批，不截断；没有对话的不带");
    assert_eq!(picked.literal.len(), 1, "正文里没有的字面规则不带");
    assert_eq!(picked.literal[0].hits.len(), 1);
    assert_eq!(picked.unreadable, ["坏掉的一条"]);
    let window = paragraphs(&["他说：“王冕来了。”"]);
    let picked = ai7_rules::select(&all, &window);
    assert_eq!(picked.batches.iter().map(Vec::len).sum::<usize>(), 31);
}

#[test]
fn narration_preferences_need_narration_in_the_window() {
    let mut narrative = rule(Layer::House, Kind::Preference, "叙述尽量简短", &[]);
    narrative.rule.scope = Some("叙述".to_owned());
    let all = rules(vec![narrative]);
    for text in [
        Paragraph {
            form: Form::Quotation,
            ..paragraph("引来的话")
        },
        Paragraph {
            form: Form::Verse,
            ..paragraph("山外有青山")
        },
        paragraph("“你来了。”"),
    ] {
        assert!(ai7_rules::select(&all, &[text]).batches.is_empty());
    }
    assert_eq!(
        ai7_rules::select(&all, &paragraphs(&["他说：“你来了。”"]))
            .batches
            .len(),
        1
    );
}

#[test]
fn a_preference_yields_only_where_the_lower_preference_applies() {
    let mut book = rule(Layer::Book, Kind::Preference, "引文照录", &[]);
    book.rule.scope = Some("引文".to_owned());
    let mut house = rule(Layer::House, Kind::Preference, "统一数字写法", &[]);
    for one in [&mut book, &mut house] {
        one.rule.topic = Some("数字".to_owned());
    }
    let (lower, upper) = (book.rule.id, house.rule.id);
    house.yields_to.push(lower);
    let mut all = rules(vec![book, house]);
    let quote = Paragraph {
        form: Form::Quotation,
        ..paragraph("十里长街")
    };
    let picked = ai7_rules::select(&all, std::slice::from_ref(&quote));
    assert_eq!(
        picked.batches[0]
            .iter()
            .map(|one| one.rule.id)
            .collect::<Vec<_>>(),
        [lower]
    );
    assert_eq!(picked.covered, [(upper, lower)]);
    let mixed = ai7_rules::select(&all, &paragraphs(&["书上写着“十里长街”。"]));
    assert_eq!(
        mixed.batches[0]
            .iter()
            .map(|one| one.rule.id)
            .collect::<Vec<_>>(),
        [lower, upper]
    );
    assert!(mixed.covered.is_empty());

    all.in_force[0].rule.applies_when = Some(Condition::HasForeign);
    let picked = ai7_rules::select(&all, &[quote]);
    assert_eq!(
        picked.batches[0]
            .iter()
            .map(|one| one.rule.id)
            .collect::<Vec<_>>(),
        [upper]
    );
    assert!(picked.covered.is_empty());
}

#[test]
fn disabled_and_waiting_entries_are_skipped_and_single_characters_are_not_word_errors() {
    let mut off = entry("账本", &["帐本"]);
    off.detail.insert("enabled".to_owned(), false.into());
    let mut waiting = entry("笔画", &["笔划"]);
    waiting
        .detail
        .insert("status".to_owned(), "to-confirm".into());
    let tables = [table(
        tables::WORD_FORMS,
        vec![off, waiting, entry("做", &["作"])],
    )];
    let report = check_with(
        &paragraphs(&["帐本的笔划，当作没看见。"]),
        &standard(Level::Contemporary),
        &rules(Vec::new()),
        &tables,
        &[],
    );
    assert!(report.candidates.is_empty(), "{:?}", report.candidates);
}

#[test]
fn a_narrower_lower_rule_also_takes_over_from_an_upper_kept_usage() {
    let series = Layer::Series(ai7_protocol::ids::SeriesId::random());
    for upper in [Layer::House, series] {
        let mut keep = rule(upper, Kind::Keep, "帐号", &[]);
        let mut book = rule(Layer::Book, Kind::Word, "账号", &["帐号"]);
        book.rule.scope = Some("对话".to_owned());
        keep.yields_to.push(book.rule.id);
        let id = keep.rule.id;
        let texts = paragraphs(&["帐号不对。他说：“帐号不对。”"]);
        let all = rules(vec![book, keep]);
        let found = check_with(&texts, &standard(Level::Contemporary), &all, &[], &[]).candidates;
        let [spoken] = &found[..] else {
            panic!("{found:?}");
        };
        assert_eq!(spoken.context, Context::Dialogue);
        assert_eq!(spoken.collapsed, None, "本书管得更窄的规则不让上层压掉");

        let picked = ai7_rules::select(&all, &texts);
        let kept = picked.literal.iter().find(|one| one.rule.rule.id == id);
        let hits: Vec<_> = kept.unwrap().hits.iter().map(|one| one.start).collect();
        assert_eq!(hits, [0], "对话里的那一处让给本书");
    }
}

#[test]
fn what_is_picked_for_a_window_does_not_hand_over_two_rules_for_one_place() {
    let mut house = rule(Layer::House, Kind::Word, "账号", &["帐号"]);
    let mut book = rule(Layer::Book, Kind::Word, "户头", &["帐号"]);
    book.rule.scope = Some("对话".to_owned());
    house.yields_to.push(book.rule.id);
    let texts = paragraphs(&["帐号不对。他说：“帐号不对。”"]);
    let all = rules(vec![book, house]);
    let picked = ai7_rules::select(&all, &texts);
    let hits: Vec<Vec<(u32, u32)>> = picked
        .literal
        .iter()
        .map(|one| one.hits.iter().map(|at| (at.start, at.end)).collect())
        .collect();
    assert_eq!(hits, [vec![(9, 11)], vec![(0, 2)]]);

    // 本书一条保留用法管对话里，上层要改掉它的那条在那里也让开。
    let mut house = rule(Layer::House, Kind::Word, "账号", &["帐号"]);
    let mut keep = rule(Layer::Book, Kind::Keep, "帐号", &[]);
    keep.rule.scope = Some("对话".to_owned());
    house.yields_to.push(keep.rule.id);
    let all = rules(vec![keep, house]);
    let picked = ai7_rules::select(&all, &texts);
    let hits: Vec<Vec<u32>> = picked
        .literal
        .iter()
        .map(|one| one.hits.iter().map(|at| at.start).collect())
        .collect();
    assert_eq!(hits, [vec![9], vec![0]]);

    // 同一层打架的两条：列出来，争的那个写法两条都不带。
    for other in [
        rule(Layer::Book, Kind::Keep, "帐本", &[]),
        rule(Layer::Book, Kind::Word, "帐本", &["账本"]),
    ] {
        let one = rule(Layer::Book, Kind::Word, "账本", &["帐本"]);
        let all = rules(vec![one, other]);
        let picked = ai7_rules::select(&all, &paragraphs(&["账本和帐本。"]));
        assert_eq!(picked.conflicts.len(), 1);
        assert!(
            picked
                .literal
                .iter()
                .flat_map(|one| &one.hits)
                .all(|at| at.start != 3),
            "{:?}",
            picked.literal
        );
    }
}

#[test]
fn house_terms_and_watched_words_are_folded_in_a_book_kept_as_printed() {
    let texts = paragraphs(&["他译过戈理基的小说，在学堂里唸书。"]);
    let original = standard(Level::Original);
    let watched = [table(tables::HOUSE_WORDS, vec![entry("唸书", &[])])];
    let series = Layer::Series(ai7_protocol::ids::SeriesId::random());
    for layer in [Layer::House, series] {
        let all = rules(vec![rule(layer, Kind::Name, "高尔基", &["戈理基"])]);
        let found = check_with(&texts, &original, &all, &watched, &[]).candidates;
        let folded: Vec<_> = found.iter().map(|one| (one.check, one.collapsed)).collect();
        assert_eq!(
            folded,
            [
                (Check::Term, Some(Collapsed::Standard)),
                (Check::WatchedWord, Some(Collapsed::Standard))
            ]
        );
    }
    let all = rules(vec![rule(Layer::Book, Kind::Name, "高尔基", &["戈理基"])]);
    let found = check_with(&texts, &original, &all, &[], &[]).candidates;
    assert_eq!(found[0].collapsed, None, "本书自己的术语照查");
    let found = check_with(
        &texts,
        &standard(Level::Light),
        &rules(Vec::new()),
        &watched,
        &[],
    );
    assert_eq!(found.candidates[0].collapsed, None);
}

fn slips(text: &str, names: &[&str]) -> Vec<String> {
    let report = check_with(
        &paragraphs(&[text]),
        &standard(Level::Original),
        &rules(Vec::new()),
        &[],
        names,
    );
    open(&report.candidates)
}

#[test]
fn another_person_a_dictionary_word_or_a_name_written_right_is_not_a_slip() {
    // 主名单里两个人只差一个字；另一处是词典里的词。
    let cast = ["杜少卿", "杜慎卿", "李明"];
    assert!(slips("杜少卿来了，杜慎卿也来了。天快黎明。", &cast).is_empty());
    // “丰”和“峰”同音，但它是写对了的“张三丰”的一部分。
    assert!(slips("张三丰下山。", &["张三丰", "三峰"]).is_empty());
    assert!(slips("葛玉梓下山。", &["葛玉梓", "玉紫"]).is_empty());
}

#[test]
fn a_look_alike_or_a_flat_for_a_curled_sound_is_enough_to_ask() {
    // 戊、戌只是形近，读音不同；志、字只差平翘舌。
    assert_eq!(slips("王戌起身。", &["王戊"]), ["ProperName 王戌"]);
    assert_eq!(slips("李自起身。", &["李志"]), ["ProperName 李自"]);
}

#[test]
fn a_writing_inside_its_recommended_form_written_right_is_not_reported() {
    let texts = paragraphs(&["他是念书人。"]);
    let words = [table(tables::WORD_FORMS, vec![entry("念书人", &["念书"])])];
    let by_table = check_with(
        &texts,
        &standard(Level::Contemporary),
        &rules(Vec::new()),
        &words,
        &[],
    );
    assert!(by_table.candidates.is_empty(), "{:?}", by_table.candidates);
    let by_rule = check_with(
        &texts,
        &standard(Level::Contemporary),
        &rules(vec![rule(Layer::Book, Kind::Word, "念书人", &["念书"])]),
        &[],
        &[],
    );
    assert!(by_rule.candidates.is_empty(), "{:?}", by_rule.candidates);
}

#[test]
fn a_standard_character_stays_protected_with_the_character_table_switched_off() {
    let forms = [table(tables::CHARACTER_FORMS, vec![entry("著", &["着"])])];
    let report = check_with(
        &paragraphs(&["他看着。"]),
        &standard(Level::Contemporary),
        &rules(Vec::new()),
        &forms,
        &[],
    );
    assert!(report.candidates.is_empty(), "{:?}", report.candidates);
}

#[test]
fn a_repeated_quotation_is_listed_apart() {
    let long = "“山路弯弯曲曲向上伸去，两旁的松树在风里低声响着，远处有人吹笛，天边的云慢慢散开了”";
    let report = check_with(
        &paragraphs(&[long, "中间另有一段。", long]),
        &standard(Level::Original),
        &rules(Vec::new()),
        &[],
        &[],
    );
    let kinds: Vec<_> = report.duplicates.iter().map(|one| one.kind).collect();
    assert_eq!(kinds, [Repeat::Quotation]);
}

#[test]
fn a_lower_rule_whose_scope_cannot_be_read_does_not_push_the_upper_one_aside() {
    let mut house = rule(Layer::House, Kind::Word, "账号", &["帐号"]);
    let mut book = rule(Layer::Book, Kind::Word, "户头", &["帐号"]);
    book.rule.scope = Some("写掌柜的那几段".to_owned());
    house.yields_to.push(book.rule.id);
    let report = check_with(
        &paragraphs(&["帐号不对。"]),
        &standard(Level::Contemporary),
        &rules(vec![book, house]),
        &[],
        &[],
    );
    let mut suggested: Vec<_> = report
        .candidates
        .iter()
        .filter_map(|one| one.suggestion.clone())
        .collect();
    suggested.sort();
    assert_eq!(suggested, ["户头", "账号"], "两条都交给复审的看");
}
