//! 认章节、查章号。都是本机规则，不调模型；拿不准的列给编辑。

use std::collections::{BTreeMap, HashMap, HashSet};

use super::{ImportIssueKind, numerals};

/// 标题最长多少个字。
const MAX_HEADING: usize = 35;

/// 认章节时看的一段。
pub(super) struct Row {
    /// 带上自动编号的文字。
    pub text: String,
    pub level: u32,
    pub toc: bool,
    /// 书名样式。
    pub title: bool,
    /// 有图、表格这类东西。
    pub anchored: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Family {
    /// 章、回。
    Chapter,
    /// 卷、部、篇。
    Volume,
    Section,
    /// “一、”。
    Listed,
    /// 单独一个数。
    Number,
    /// 序、后记、番外这些。
    Special,
}

#[derive(Debug, Clone, Copy)]
struct Heading {
    family: Family,
    number: Option<u32>,
    /// “章”“回”“节”。
    unit: char,
    chinese: bool,
    /// 后面跟的像不像标题：没套样式的只认像的。
    titled: bool,
}

const SPECIAL: [&str; 17] = [
    "序章", "序幕", "序言", "自序", "代序", "序", "楔子", "引子", "前言", "引言", "后记", "尾声",
    "终章", "跋", "结语", "番外", "附录",
];

fn separator(one: char) -> bool {
    one.is_whitespace() || "：:、.．·—-（(".contains(one)
}

fn heading(text: &str) -> Option<Heading> {
    let text = text.trim();
    let found = |family, number, unit, chinese, titled| {
        Some(Heading {
            family,
            number,
            unit,
            chinese,
            titled,
        })
    };
    let titled = |tail: &str| match tail.chars().next() {
        None => true,
        Some(first) if separator(first) => true,
        Some(first) => {
            !"的里中是就在了着和与也都".contains(first)
                && tail.chars().count() <= 20
                && !tail.contains(['，', '。', '！', '；'])
        }
    };
    let chinese = |number: &str| {
        !number.starts_with(|c: char| c.is_ascii_digit() || ('０'..='９').contains(&c))
    };
    if let Some(rest) = text.strip_prefix('第') {
        let rest = rest.trim_start();
        let (number, used) = numerals::leading(rest)?;
        let after = rest[used..].trim_start();
        let unit = after.chars().next()?;
        let family = match unit {
            '章' | '回' => Family::Chapter,
            '卷' | '部' | '篇' => Family::Volume,
            '节' => Family::Section,
            _ => return None,
        };
        let tail = &after[unit.len_utf8()..];
        // “第三部分”是一个部分的名字，不是第三部。
        let tail = match family {
            Family::Volume => tail.strip_prefix('分').unwrap_or(tail),
            _ => tail,
        };
        return found(family, Some(number), unit, chinese(rest), titled(tail));
    }
    if let Some(rest) = text.strip_prefix('卷')
        && let Some((number, used)) = numerals::leading(rest)
    {
        let tail = &rest[used..];
        let apart = tail.chars().next().is_none_or(separator);
        return found(Family::Volume, Some(number), '卷', chinese(rest), apart);
    }
    for word in SPECIAL {
        if let Some(tail) = text.strip_prefix(word) {
            let numbered = matches!(word, "番外" | "附录");
            let apart = tail.chars().next().is_none_or(|one| {
                separator(one)
                    || (numbered && (numerals::leading(tail).is_some() || one.is_ascii()))
            });
            return apart
                .then_some(())
                .and_then(|()| found(Family::Special, None, '章', true, true));
        }
    }
    let (number, used) = numerals::leading(text)?;
    match text[used..].chars().next() {
        None if text.chars().count() <= 4 => {
            found(Family::Number, Some(number), '章', chinese(text), true)
        }
        Some('、') if chinese(text) => found(Family::Listed, Some(number), '章', true, true),
        _ => None,
    }
}

/// 手打的目录行：点线或者省略号带页码。
fn leader(text: &str) -> bool {
    let text = text.trim_end();
    let page = text.trim_end_matches(|one: char| one.is_numeric() && one > '/');
    page.len() < text.len()
        && ["……", "...", "···", "．．", "…"]
            .iter()
            .any(|dots| page.trim_end().ends_with(dots))
}

/// 目录里的行：带页码的；或者后面又原样出现一次、紧跟着的还是标题的。
fn contents(rows: &[Row]) -> Vec<bool> {
    let mut toc: Vec<bool> = rows
        .iter()
        .map(|row| row.toc || leader(&row.text))
        .collect();
    let key = |text: &str| {
        let kept = text.chars().filter(|one| !one.is_whitespace());
        kept.collect::<String>()
    };
    let mut last = HashMap::new();
    for (at, row) in rows.iter().enumerate() {
        if heading(&row.text).is_some() {
            last.insert(key(&row.text), at);
        }
    }
    for (at, row) in rows.iter().enumerate() {
        let repeats = heading(&row.text).is_some() && last[&key(&row.text)] > at;
        let next = rows[at + 1..]
            .iter()
            .find(|one| !one.text.trim().is_empty());
        if repeats && next.is_some_and(|one| heading(&one.text).is_some()) {
            toc[at] = true;
        }
    }
    toc
}

/// 序号大体递增：每一对相邻的，多数比前一个大，或者从一重新起。
fn increasing(numbers: &[u32]) -> bool {
    let pairs = numbers.windows(2);
    let rising = pairs.filter(|two| two[1] > two[0] || two[1] == 1).count();
    rising * 3 >= (numbers.len() - 1) * 2
}

/// 哪几段开一章，值是“原件里就是标题样式”。
pub(super) fn detect(rows: &[Row]) -> BTreeMap<usize, bool> {
    let toc = contents(rows);
    let mut styled = Vec::new();
    let mut plain = Vec::new();
    for (at, row) in rows.iter().enumerate() {
        let text = row.text.trim();
        if toc[at] || row.title || text.is_empty() {
            continue;
        }
        let parsed = heading(text);
        if row.level > 0 {
            styled.push((at, row.level, parsed));
        } else if let Some(parsed) = parsed
            && parsed.titled
            && text.chars().count() <= MAX_HEADING
            && !text.ends_with(['。', '.', '，', ',', '；', ';'])
        {
            plain.push((at, parsed));
        }
    }

    let of = |family: Family| {
        let all = plain.iter().filter(move |one| one.1.family == family);
        all.map(|one| one.0).collect::<Vec<_>>()
    };
    let adopted = |family: Family, least: usize| {
        let numbers: Vec<u32> = plain
            .iter()
            .filter(|one| one.1.family == family)
            .filter_map(|one| one.1.number)
            .collect();
        let styled = styled
            .iter()
            .any(|one| one.2.is_some_and(|heading| heading.family == family));
        (styled && !numbers.is_empty()) || (numbers.len() >= least && increasing(&numbers))
    };

    let mut openers = BTreeMap::new();
    let mut open = |all: Vec<usize>, styled: bool| {
        openers.extend(all.into_iter().map(|at| (at, styled)));
    };
    let chapters = adopted(Family::Chapter, 2);
    let volumes = adopted(Family::Volume, 2);
    if chapters {
        open(of(Family::Chapter), false);
    }
    if volumes {
        open(of(Family::Volume), false);
    }
    if !styled.is_empty() {
        let numbered = styled
            .iter()
            .filter(|one| one.2.is_some_and(|h| h.family == Family::Chapter))
            .map(|one| one.1);
        // 章在哪一层：有“第几章”的照它；不然取至少出现两次的最高一层。
        let level = numbered.min().or(chapters.then_some(1)).unwrap_or_else(|| {
            let mut seen = BTreeMap::new();
            for one in &styled {
                *seen.entry(one.1).or_insert(0) += 1;
            }
            let repeated = seen.iter().find(|(_, count)| **count >= 2);
            repeated
                .or(seen.iter().next())
                .map_or(1, |(level, _)| *level)
        });
        let these = styled.iter().filter(|one| one.1 <= level);
        open(these.map(|one| one.0).collect(), true);
    } else if !chapters && !volumes {
        for (family, least) in [
            (Family::Section, 2),
            (Family::Listed, 3),
            (Family::Number, 3),
        ] {
            if adopted(family, least) {
                open(of(family), false);
                break;
            }
        }
    }
    if !openers.is_empty() {
        for at in of(Family::Special) {
            openers.entry(at).or_insert(false);
        }
    }
    openers
}

fn label(like: Heading, number: u32) -> String {
    let written = match like.chinese {
        true => numerals::chinese(number),
        false => number.to_string(),
    };
    match like.family {
        Family::Listed => format!("{written}、"),
        Family::Number => written,
        _ => format!("第{written}{}", like.unit),
    }
}

/// 重号、缺章、空章。`openers` 是各章开头的段和章名，按先后。
pub(super) fn problems(rows: &[Row], openers: &[(usize, String)]) -> Vec<(usize, ImportIssueKind)> {
    let headings: Vec<_> = openers.iter().map(|(_, title)| heading(title)).collect();
    // 查哪一种章号。
    let counted = [
        Family::Chapter,
        Family::Section,
        Family::Listed,
        Family::Number,
    ]
    .into_iter()
    .find(|family| headings.iter().flatten().any(|one| one.family == *family));

    // 卷与卷之间各数各的。
    let mut volume = 0;
    let volumes: Vec<usize> = headings
        .iter()
        .map(|one| {
            volume += usize::from(one.is_some_and(|one| one.family == Family::Volume));
            volume
        })
        .collect();
    let present: HashSet<(usize, u32)> = headings
        .iter()
        .zip(&volumes)
        .filter_map(|(one, &volume)| {
            let one = one.filter(|one| Some(one.family) == counted)?;
            Some((volume, one.number?))
        })
        .collect();

    let mut found = Vec::new();
    let mut seen: HashMap<(usize, u32), usize> = HashMap::new();
    let mut highest: HashMap<usize, u32> = HashMap::new();
    for (nth, ((at, _), parsed)) in openers.iter().zip(&headings).enumerate() {
        let volume = volumes[nth];
        if let Some(one) = parsed
            && Some(one.family) == counted
            && let Some(number) = one.number
        {
            if let Some(&first) = seen.get(&(volume, number)) {
                let first = first as u32;
                found.push((*at, ImportIssueKind::RepeatedChapter { first }));
            } else {
                seen.insert((volume, number), *at);
                let last = highest.entry(volume).or_insert(0);
                // 只说哪里都没有的那几号；挪了先后的不算缺。新卷接着上一卷数的也不算。
                let from = match *last {
                    0 if volume > 1 => number,
                    last => last + 1,
                };
                let missing: Vec<u32> = (from..number.min(from.saturating_add(10_000)))
                    .filter(|one| !present.contains(&(volume, *one)))
                    .collect();
                if let (Some(&first), Some(&end)) = (missing.first(), missing.last()) {
                    let missing = match first == end {
                        true => label(*one, first),
                        false => format!("{}至{}", label(*one, first), label(*one, end)),
                    };
                    found.push((*at, ImportIssueKind::MissingChapter { missing }));
                }
                *last = (*last).max(number);
            }
        }
        // 只有标题、没有正文的。卷名下面直接是章，不算。
        let is_heading = parsed.is_some() || rows[*at].level > 0;
        let is_volume = parsed.is_some_and(|one| one.family == Family::Volume);
        let next = openers.get(nth + 1).map(|one| one.0);
        let higher = next.is_some_and(|next| rows[next].level > rows[*at].level);
        let empty = rows[at + 1..next.unwrap_or(rows.len())]
            .iter()
            .all(|row| row.text.trim().is_empty() && !row.anchored);
        if is_heading && !is_volume && !higher && empty {
            found.push((*at, ImportIssueKind::EmptyChapter));
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(texts: &[&str]) -> Vec<Row> {
        let all = texts.iter().map(|text| Row {
            text: text.to_string(),
            level: 0,
            toc: false,
            title: false,
            anchored: false,
        });
        all.collect()
    }

    fn found(texts: &[&str]) -> Vec<usize> {
        detect(&rows(texts)).into_keys().collect()
    }

    #[test]
    fn text_rules() {
        assert_eq!(
            found(&["第一回 甲", "话说。", "第二回 乙", "话说。"]),
            [0, 2]
        );
        assert_eq!(
            found(&["一", "文。", "二", "文。", "三", "文。"]),
            [0, 2, 4]
        );
        assert_eq!(
            found(&["楔子", "文。", "第1章", "文。", "第2章", "文。", "后记"]),
            [0, 2, 4, 6]
        );
        // 正文里提到章号的句子、只出现一次的，都不认。
        assert!(found(&["第三章里写过。", "第一章", "别的。"]).is_empty());
        assert!(found(&["第一章的事", "第二章里说过", "别的。"]).is_empty());
    }

    #[test]
    fn numbers_restart_in_each_volume_without_false_alarms() {
        let texts = [
            "第一卷",
            "第一章",
            "甲。",
            "第二章",
            "乙。",
            "第二卷",
            "第一章",
            "丙。",
            "第二章",
            "丁。",
        ];
        let all = rows(&texts);
        let openers: Vec<_> = detect(&all)
            .into_keys()
            .map(|at| (at, texts[at].to_string()))
            .collect();
        assert_eq!(openers.len(), 6);
        assert_eq!(problems(&all, &openers), []);
    }

    #[test]
    fn gaps_and_repeats() {
        let texts = [
            "第1章", "甲。", "第5章", "乙。", "第4章", "丙。", "第5章", "丁。",
        ];
        let all = rows(&texts);
        let openers: Vec<_> = detect(&all)
            .into_keys()
            .map(|at| (at, texts[at].to_string()))
            .collect();
        let missing = "第2章至第3章".to_string();
        assert_eq!(
            problems(&all, &openers),
            [
                (2, ImportIssueKind::MissingChapter { missing }),
                (6, ImportIssueKind::RepeatedChapter { first: 2 }),
            ]
        );
    }
}
