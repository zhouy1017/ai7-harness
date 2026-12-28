//! 百万字、两千条旧结论要算多久。时间打印出来记进交回；这里只拦住成倍变慢的写法。

use std::{collections::BTreeMap, time::Instant};

use ai7_archive::{Baselines, Chapter, Conclusion, ConclusionKind, assess, lexicon};

use super::{chapter_id, paragraph_id};

#[test]
fn a_million_characters_and_two_thousand_conclusions() {
    // 固定种子的伪随机汉字：段段不同，和真书一样。
    let mut seed: u64 = 7;
    let mut next = move || {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        char::from_u32(0x4E00 + (seed >> 40) as u32 % 3000).unwrap()
    };
    let texts: Vec<Vec<String>> = (0..100)
        .map(|_| {
            (0..100)
                .map(|_| (0..100).map(|_| next()).collect())
                .collect()
        })
        .collect();
    let old: Vec<Chapter> = texts
        .iter()
        .enumerate()
        .map(|(c, part)| {
            let refs = super::refs(part);
            super::chapter(c as u32 + 1, &refs)
        })
        .collect();
    // 每一章改一段里的几个字，返稿常见的样子。
    let edited: Vec<String> = texts
        .iter()
        .map(|part| format!("{}{}", "甲乙丙", &part[5][3..]))
        .collect::<Vec<_>>();
    let mut new = old.clone();
    for (chapter, text) in new.iter_mut().zip(&edited) {
        chapter.paragraphs[5].text = text;
    }
    let conclusions: Vec<Conclusion> = (0..2000)
        .map(|n| {
            let mut one = Conclusion::new(n, ConclusionKind::Finding);
            let c = (n % 100) as u32 + 1;
            one.chapters = vec![chapter_id(c)];
            one.paragraphs = vec![paragraph_id(c * 1000 + (n % 90) as u32)];
            one.not_found = vec![format!("找不到的东西{n}")];
            one
        })
        .collect();
    let lexicon = lexicon(&["沈知远"]);
    let start = Instant::now();
    let report = assess(
        &Baselines::all(&old),
        &new,
        &lexicon,
        &[],
        &BTreeMap::new(),
        (&[], &[]),
        &conclusions,
        false,
    );
    let took = start.elapsed();
    println!("百万字、两千条旧结论：{took:?}");
    assert_eq!(report.conclusions.len(), 2000);
    assert!(took.as_secs() < 30, "{took:?}");
}
