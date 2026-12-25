//! 不重写的地方里的修订标记：整行的增删、表格和节的格式记录、页眉页脚，和整个照抄的一样东西里面的
//! （公式、文本框、段落属性）。
//!
//! 段落里的字归 [`write`](super::write) 管；这里跳过它重写的段落。

use std::{collections::HashSet, ops::Range};

use super::{
    Failed,
    leaves::{is_deletion, is_insertion},
    xml::{El, Part, Patches},
};

#[derive(Debug, Clone, Copy)]
pub(super) struct How<'a> {
    /// 收拾修订：真是全部采纳，假是全部不采纳；没有就不动。
    pub revisions: Option<bool>,
    /// 格式的修订记录留不留。
    pub records: bool,
    /// 移动的范围记号留不留。两头已经各写成一处删、一处插的，不留。
    pub moves: bool,
    /// 这几条批注的起止和引用拿掉。
    pub dropped: &'a HashSet<String>,
}

impl How<'_> {
    pub(super) fn idle(&self) -> bool {
        self.revisions.is_none() && self.records && self.moves && self.dropped.is_empty()
    }
}

/// 只记着格式怎么变过，拿掉不影响字。
fn format_record(name: &str) -> bool {
    name.starts_with("w:") && name.ends_with("Change") || name == "w:numberingChange"
}

/// 移动的两头各从哪里到哪里。
pub(super) fn move_range(name: &str) -> bool {
    name.starts_with("w:moveFromRange") || name.starts_with("w:moveToRange")
}

fn record(name: &str) -> bool {
    name.starts_with("w:customXmlIns")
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

/// `element` 下面要改的。`owned` 是整个重写了的段落（按开头记）。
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
        // 自动编号是后加的：只是格式，不是字。
        let numbering = element.name == "w:numPr" && is_insertion(name);
        if !how.records && (format_record(name) || numbering) {
            patches.replace(one.range(), "");
            continue;
        }
        if !how.moves && move_range(name) {
            patches.replace(one.range(), "");
            continue;
        }
        if let Some(accept) = how.revisions {
            let insertion = is_insertion(name);
            let revision = insertion || is_deletion(name);
            if record(name) || revision && one.empty() {
                patches.replace(one.range(), "");
                continue;
            }
            // 整张表的行都拿掉了，表也不留。
            let mut rows = one.kids.iter().filter(|row| row.name == "w:tr").peekable();
            let emptied =
                name == "w:tbl" && rows.peek().is_some() && rows.all(|row| row_goes(row, accept));
            if emptied || row_goes(one, accept) || revision && insertion != accept {
                patches.replace(one.range(), "");
                removed.push(one.range());
                continue;
            }
            if revision {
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

/// 一样整个照抄的东西，收拾好以后是什么样。
pub(super) fn whole(part: &Part, element: &El, how: How<'_>) -> Result<String, Failed> {
    if how.idle() || element.kids.is_empty() {
        return Ok(part.slice(element.range()).to_string());
    }
    let mut patches = Patches::default();
    let none = HashSet::new();
    flatten(part, element, how, &none, &mut patches, &mut Vec::new());
    patches.apply(&part.source, element.range())
}
