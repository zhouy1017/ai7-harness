//! 段落以外的修订标记：整行的增删、表格和节的格式记录、页眉页脚和文本框里的修订。
//!
//! 段落里的归 [`write`](super::write) 管；这里跳过它管的段落。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use super::{
    Failed,
    units::{is_deletion, is_insertion},
    xml::{El, Part, Patches},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct How<'a> {
    /// 收拾修订：真是全部采纳，假是全部不采纳；没有就不动修订。
    pub revisions: Option<bool>,
    pub dropped: &'a HashSet<String>,
}

fn record(name: &str) -> bool {
    name.ends_with("Change") && name.starts_with("w:")
        || name.starts_with("w:moveFromRange")
        || name.starts_with("w:moveToRange")
        || name.starts_with("w:customXmlIns")
        || name.starts_with("w:customXmlDel")
        || name.starts_with("w:customXmlMove")
        || matches!(name, "w:cellIns" | "w:cellDel" | "w:cellMerge")
}

/// 这一行是不是整行要拿掉。
fn row_goes(row: &El, accept: bool) -> bool {
    let tag = if accept { "w:del" } else { "w:ins" };
    row.name == "w:tr"
        && row
            .child("w:trPr")
            .is_some_and(|one| one.child(tag).is_some())
}

/// `element` 下面要改的。`owned` 是改写段落那一步管着的段落（按开头记）。
pub(super) fn flatten(
    part: &Part,
    element: &El,
    how: How<'_>,
    owned: &HashSet<usize>,
    patches: &mut Patches,
    removed: &mut Vec<Range<usize>>,
) {
    for one in &element.kids {
        let name = one.name.as_str();
        if name == "w:p" && owned.contains(&one.start) {
            continue;
        }
        if matches!(
            name,
            "w:commentRangeStart" | "w:commentRangeEnd" | "w:commentReference"
        ) {
            if one.attr("w:id").is_some_and(|id| how.dropped.contains(id)) {
                patches.replace(one.range(), "");
            }
            continue;
        }
        if let Some(accept) = how.revisions {
            let insertion = is_insertion(name);
            if record(name) || (insertion || is_deletion(name)) && one.empty() {
                patches.replace(one.range(), "");
                continue;
            }
            // 整张表的行都拿掉了，表也不留。
            let rows = one.kids.iter().filter(|row| row.name == "w:tr");
            let emptied = name == "w:tbl"
                && rows.clone().next().is_some()
                && rows.clone().all(|row| row_goes(row, accept));
            if emptied || row_goes(one, accept) {
                patches.replace(one.range(), "");
                removed.push(one.range());
                continue;
            }
            if insertion || is_deletion(name) {
                if insertion != accept {
                    patches.replace(one.range(), "");
                    continue;
                }
                patches.replace(one.start..one.open_end, "");
                patches.replace(one.close_start..one.end, "");
                if !insertion {
                    restore(part, one, patches);
                }
            }
        }
        flatten(part, one, how, owned, patches, removed);
    }
}

/// 删掉的字改回普通的写法。
fn restore(part: &Part, element: &El, patches: &mut Patches) {
    for one in &element.kids {
        let plain = match one.name.as_str() {
            "w:delText" => Some("t"),
            "w:delInstrText" => Some("instrText"),
            _ => None,
        };
        if let Some(plain) = plain {
            let raw = part.raw_name(one);
            let name = match raw.split_once(':') {
                Some((prefix, _)) => format!("{prefix}:{plain}"),
                None => plain.to_string(),
            };
            patches.replace(one.start + 1..one.start + 1 + raw.len(), name.clone());
            if !one.empty() {
                patches.replace(one.close_start + 2..one.close_start + 2 + raw.len(), name);
            }
        } else {
            restore(part, one, patches);
        }
    }
}

/// 带文本框的图形，修订收拾好以后整个是什么样。按元素开头记，值是（元素结尾，新的样子）。
pub(super) fn boxes(
    part: &Part,
    number: usize,
    element: &El,
    how: How<'_>,
    out: &mut HashMap<(usize, usize), (usize, String)>,
) -> Result<(), Failed> {
    for one in &element.kids {
        // run 里的图形、对象和兼容写法。
        if element.name == "w:r" && one.has("w:txbxContent") {
            let mut patches = Patches::default();
            flatten(
                part,
                one,
                how,
                &HashSet::new(),
                &mut patches,
                &mut Vec::new(),
            );
            if !patches.is_empty() {
                let cleaned = patches.apply(&part.source, one.range())?;
                out.insert((number, one.start), (one.end, cleaned));
            }
            continue;
        }
        boxes(part, number, one, how, out)?;
    }
    Ok(())
}
