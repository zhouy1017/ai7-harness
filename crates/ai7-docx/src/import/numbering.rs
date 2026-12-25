//! 自动编号：按 `numbering.xml` 算出 Word 里看得见的那几个字。

use std::collections::{HashMap, HashSet};

use super::{numerals, xml::Element};

#[derive(Debug, Clone, Default)]
struct Level {
    start: u32,
    format: String,
    text: String,
    /// 各级一律写成阿拉伯数字。
    legal: bool,
}

#[derive(Default)]
pub(super) struct Numbering {
    lists: HashMap<String, [Level; 9]>,
    /// 编号实例：用哪一套定义，哪几级另外起头。
    numbers: HashMap<String, (String, Vec<(usize, u32)>)>,
    /// 一套定义一串计数，几个实例接着数。
    counts: HashMap<String, [Option<u32>; 9]>,
    restarted: HashSet<(String, usize)>,
}

fn read_level(level: &Element) -> (usize, Level) {
    let val = |name: &str| level.find(name).and_then(Element::val);
    let at = level.attr("w:ilvl").and_then(|at| at.parse().ok());
    let read = Level {
        start: val("w:start").and_then(|one| one.parse().ok()).unwrap_or(0),
        format: val("w:numFmt").unwrap_or("decimal").to_string(),
        text: val("w:lvlText").unwrap_or_default().to_string(),
        legal: level.child("w:isLgl").is_some_and(Element::on),
    };
    (at.unwrap_or(0), read)
}

impl Numbering {
    pub(super) fn read(root: Option<&Element>) -> Self {
        let mut numbering = Self::default();
        let Some(root) = root else {
            return numbering;
        };
        for list in root.elements().filter(|one| one.name == "w:abstractNum") {
            let Some(id) = list.attr("w:abstractNumId") else {
                continue;
            };
            let mut levels: [Level; 9] = Default::default();
            for level in list.elements().filter(|one| one.name == "w:lvl") {
                let (at, level) = read_level(level);
                if let Some(slot) = levels.get_mut(at) {
                    *slot = level;
                }
            }
            numbering.lists.insert(id.to_string(), levels);
        }
        for number in root.elements().filter(|one| one.name == "w:num") {
            let (Some(id), Some(list)) = (
                number.attr("w:numId"),
                number.child("w:abstractNumId").and_then(Element::val),
            ) else {
                continue;
            };
            let restarts = number
                .elements()
                .filter(|one| one.name == "w:lvlOverride")
                .filter_map(|one| {
                    let at = one.attr("w:ilvl")?.parse().ok()?;
                    let start = one.child("w:startOverride")?.val()?.parse().ok()?;
                    Some((at, start))
                })
                .collect();
            numbering
                .numbers
                .insert(id.to_string(), (list.to_string(), restarts));
        }
        numbering
    }

    /// 下一个带编号的段落显示什么。
    pub(super) fn next(&mut self, number: &str, level: u32) -> Option<String> {
        let (list, restarts) = self.numbers.get(number)?;
        let levels = self.lists.get(list)?;
        let at = (level as usize).min(8);
        let counts = self.counts.entry(list.clone()).or_default();
        for &(which, start) in restarts {
            if which == at && self.restarted.insert((number.to_string(), which)) {
                counts[at] = start.checked_sub(1);
            }
        }
        counts[at] = Some(match counts[at] {
            Some(last) => last.saturating_add(1),
            None => match restarts.iter().find(|(which, _)| *which == at) {
                Some(&(_, start)) => start,
                None => levels[at].start,
            },
        });
        counts[at + 1..].fill(None);
        let shown = &levels[at];
        if shown.format == "bullet" {
            return Some("•".to_string());
        }
        let mut label = shown.text.clone();
        for (which, one) in levels.iter().enumerate().take(at + 1) {
            let place = format!("%{}", which + 1);
            if label.contains(&place) {
                let count = counts[which].unwrap_or(one.start);
                let format = if shown.legal { "decimal" } else { &one.format };
                label = label.replace(&place, &numerals::format(count, format));
            }
        }
        (!label.is_empty()).then_some(label)
    }
}
