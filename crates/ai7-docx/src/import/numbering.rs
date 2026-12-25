//! 自动编号：按 `numbering.xml` 算出 Word 里看得见的那几个字。

use std::collections::{HashMap, HashSet};

use super::{ImportRefused, numerals, xml::Element};

#[derive(Debug, Clone, Default)]
struct Level {
    start: u32,
    format: String,
    text: String,
    /// 各级一律写成阿拉伯数字。
    legal: bool,
    /// `lvlRestart`：只在前几级又出现时重新数，0 是从不。没写的，上面任何一级出现都重新数。
    restart: Option<u32>,
}

/// 一个编号实例：用哪一套定义，哪几级另外起头、整级换掉。
struct Number {
    list: String,
    restarts: Vec<(usize, u32)>,
    levels: Vec<(usize, Level)>,
}

/// 编号写出来最长多少个字。Word 里打不出这么长的。
const MAX_LABEL: usize = 255;

#[derive(Default)]
pub(super) struct Numbering {
    lists: HashMap<String, [Level; 9]>,
    numbers: HashMap<String, Number>,
    /// 一套定义一串计数，几个实例接着数。
    counts: HashMap<String, [Option<u32>; 9]>,
    restarted: HashSet<(String, usize)>,
}

fn read_level(level: &Element) -> Result<(usize, Level), ImportRefused> {
    let val = |name: &str| level.find(name).and_then(Element::val);
    let at = level.attr("w:ilvl").and_then(|at| at.parse().ok());
    let read = Level {
        start: val("w:start").and_then(|one| one.parse().ok()).unwrap_or(0),
        format: val("w:numFmt").unwrap_or("decimal").to_string(),
        text: val("w:lvlText").unwrap_or_default().to_string(),
        legal: level.child("w:isLgl").is_some_and(Element::on),
        restart: val("w:lvlRestart").and_then(|one| one.parse().ok()),
    };
    if read.text.chars().count() > MAX_LABEL {
        return Err(ImportRefused::TooMuch);
    }
    Ok((at.unwrap_or(0), read))
}

impl Numbering {
    pub(super) fn read(root: Option<&Element>) -> Result<Self, ImportRefused> {
        let mut numbering = Self::default();
        let Some(root) = root else {
            return Ok(numbering);
        };
        let link = |list: &Element, name: &str| {
            let value = list.child(name).and_then(Element::val);
            value.map(str::to_string)
        };
        // 按样式名连过去的：这一套自己没有定义，用带着同名 styleLink 的那一套。
        let mut defined = HashMap::new();
        let mut linked = Vec::new();
        for list in root.elements().filter(|one| one.name == "w:abstractNum") {
            let Some(id) = list.attr("w:abstractNumId") else {
                continue;
            };
            let mut levels: [Level; 9] = Default::default();
            for level in list.elements().filter(|one| one.name == "w:lvl") {
                let (at, level) = read_level(level)?;
                if let Some(slot) = levels.get_mut(at) {
                    *slot = level;
                }
            }
            if let Some(name) = link(list, "w:styleLink") {
                defined.insert(name, id.to_string());
            }
            if let Some(name) = link(list, "w:numStyleLink") {
                linked.push((id.to_string(), name));
            }
            numbering.lists.insert(id.to_string(), levels);
        }
        let linked: HashMap<String, String> = linked
            .into_iter()
            .filter_map(|(id, name)| Some((id, defined.get(&name)?.clone())))
            .collect();
        for number in root.elements().filter(|one| one.name == "w:num") {
            let (Some(id), Some(list)) = (
                number.attr("w:numId"),
                number.child("w:abstractNumId").and_then(Element::val),
            ) else {
                continue;
            };
            let mut read = Number {
                list: linked.get(list).map_or(list, |one| one).to_string(),
                restarts: Vec::new(),
                levels: Vec::new(),
            };
            for one in number.elements().filter(|one| one.name == "w:lvlOverride") {
                let Some(at) = one.attr("w:ilvl").and_then(|at| at.parse().ok()) else {
                    continue;
                };
                let start = one.child("w:startOverride").and_then(Element::val);
                if let Some(start) = start.and_then(|start| start.parse().ok()) {
                    read.restarts.push((at, start));
                }
                if let Some(level) = one.child("w:lvl") {
                    read.levels.push((at, read_level(level)?.1));
                }
            }
            numbering.numbers.insert(id.to_string(), read);
        }
        Ok(numbering)
    }

    /// 这里本来显示什么，不往下数。
    pub(super) fn peek(&mut self, number: &str, level: u32) -> Option<String> {
        let list = self.numbers.get(number)?.list.clone();
        let restart = (number.to_string(), (level as usize).min(8));
        let counts = self.counts.get(&list).copied();
        let restarted = self.restarted.contains(&restart);
        let label = self.next(number, level);
        match counts {
            Some(counts) => self.counts.insert(list, counts),
            None => self.counts.remove(&list),
        };
        if !restarted {
            self.restarted.remove(&restart);
        }
        label
    }

    /// 下一个带编号的段落显示什么。
    pub(super) fn next(&mut self, number: &str, level: u32) -> Option<String> {
        let found = self.numbers.get(number)?;
        let (list, restarts) = (&found.list, &found.restarts);
        let defined = self.lists.get(list)?;
        let levels: [&Level; 9] = std::array::from_fn(|at| {
            let replaced = found.levels.iter().find(|one| one.0 == at);
            replaced.map_or(&defined[at], |one| &one.1)
        });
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
        for (lower, count) in counts.iter_mut().enumerate().skip(at + 1) {
            let again = levels[lower].restart;
            if again.is_none_or(|upto| (at as u32) < upto) {
                *count = None;
            }
        }
        let shown = levels[at];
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
