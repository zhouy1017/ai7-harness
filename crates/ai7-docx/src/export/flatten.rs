//! 不重写的地方里的修订标记：整行的增删、表格和节的格式记录、页眉页脚，和整个照抄的一样东西里面的
//! （公式、文本框、段落属性）。
//!
//! 段落里的字归 [`write`](super::write) 管；这里跳过它重写的段落。

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use super::{
    Failed,
    leaves::{comment_mark, is_deletion, is_insertion},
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
    /// 外面套没套着删除：套着的，照抄的字和域代码要写成删掉的写法（ISO/IEC 29500-1 §17.3.3.7）。
    /// 不清楚的不动。
    pub deleted: Option<bool>,
    /// 这几条批注的起止和引用拿掉。
    pub dropped: &'a HashSet<String>,
    /// 文本框里的批注，编辑新加的回复各是几号：紧跟着原批注的起、止、引用放。
    pub replies: &'a HashMap<String, Vec<u32>>,
}

impl How<'_> {
    pub(super) fn idle(&self) -> bool {
        self.revisions.is_none()
            && self.records
            && self.moves
            && self.dropped.is_empty()
            && self.replies.is_empty()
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

/// 装字的 run：正文的，或者公式自己的。
pub(super) fn is_run(name: &str) -> bool {
    matches!(name, "w:r" | "m:r")
}

/// 文本框、公式里的这一个批注记号，后面该跟着的回复的。引用占着一个 `run` 的，回复的各占一个
/// 一样的：公式里的是公式的 run，不能写成正文的。
fn answers(part: &Part, mark: &El, run: Option<&El>, how: How<'_>) -> String {
    let replies = mark.attr("w:id").and_then(|id| how.replies.get(id));
    let name = part.raw_name(mark);
    let prefix = &name[..name.find(':').map_or(0, |at| at + 1)];
    let one = |id: &u32| alone(part, run, &format!("<{name} {prefix}id=\"{id}\"/>"));
    replies.into_iter().flatten().map(one).collect()
}

/// 套上和 `run` 一样的一层，只装这一个记号。
fn alone(part: &Part, run: Option<&El>, mark: &str) -> String {
    match run {
        Some(run) => format!("{}{mark}</{}>", part.open_tag(run), part.raw_name(run)),
        None => mark.to_string(),
    }
}

/// 框里的一处修订整个不要了，套在里面的批注记号留下：不然起止还在、引用没了，批注就打不开了。
fn left(part: &Part, gone: &El, how: How<'_>) -> String {
    fn walk(part: &Part, element: &El, run: Option<&El>, how: How<'_>, out: &mut String) {
        for one in &element.kids {
            let run = run.or(is_run(&one.name).then_some(one));
            let dropped = |id| how.dropped.contains(id);
            if comment_mark(&one.name) && !one.attr("w:id").is_some_and(dropped) {
                let run = run.filter(|_| one.name == "w:commentReference");
                *out += &alone(part, run, part.slice(one.range()));
                *out += &answers(part, one, run, how);
            }
            walk(part, one, run, how, out);
        }
    }
    let mut out = String::new();
    // 套着整段的，段落以外没有地方放。
    if !gone.has("w:p") {
        walk(part, gone, None, how, &mut out);
    }
    out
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
        let mut how = how;
        if name == "w:txbxContent" {
            // 文本框里是另外的段落。
            how.deleted = None;
        }
        if name == "w:p" && owned.contains(&one.start) {
            continue;
        }
        if comment_mark(name) {
            if one.attr("w:id").is_some_and(|id| how.dropped.contains(id)) {
                patches.replace(one.range(), "");
                continue;
            }
            let run = name == "w:commentReference" && is_run(&element.name);
            let run = run.then_some(element);
            let answers = answers(part, one, run, how);
            if !answers.is_empty() {
                // run 里不能再套 run：回复的排在引用占着的那个 run 后面。
                patches.insert(run.unwrap_or(one).end, answers);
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
                let left = match revision {
                    true => left(part, one, how),
                    false => String::new(),
                };
                patches.replace(one.range(), left);
                removed.push(one.range());
                continue;
            }
            if revision {
                patches.replace(one.start..one.open_end, "");
                patches.replace(one.close_start..one.end, "");
                if !insertion && how.deleted.is_none() {
                    // 删掉的字改回普通的写法。
                    how.deleted = Some(false);
                }
            }
        } else if is_insertion(name) || is_deletion(name) {
            // 自己带着修订的，写法已经是对的。
            how.deleted = None;
        }
        if let Some(deleted) = how.deleted {
            rename(part, one, deleted, patches);
        }
        flatten(part, one, how, owned, patches, removed);
    }
}

/// 装字的元素改成删掉的写法，或者改回普通的写法。
fn rename(part: &Part, element: &El, deleted: bool, patches: &mut Patches) {
    let name = match (element.name.as_str(), deleted) {
        ("w:t", true) => "delText",
        ("w:delText", false) => "t",
        ("w:instrText", true) => "delInstrText",
        ("w:delInstrText", false) => "instrText",
        _ => return,
    };
    let raw = part.raw_name(element);
    let name = match raw.split_once(':') {
        Some((prefix, _)) => format!("{prefix}:{name}"),
        None => name.to_string(),
    };
    patches.replace(
        element.start + 1..element.start + 1 + raw.len(),
        name.clone(),
    );
    if !element.empty() {
        let close = element.close_start + 2;
        patches.replace(close..close + raw.len(), name);
    }
}

/// 一样整个照抄的东西，收拾好以后是什么样。
pub(super) fn whole(part: &Part, element: &El, how: How<'_>) -> Result<String, Failed> {
    if how.idle() && how.deleted.is_none() {
        return Ok(part.slice(element.range()).to_string());
    }
    let mut patches = Patches::default();
    if let Some(deleted) = how.deleted {
        rename(part, element, deleted, &mut patches);
    }
    let none = HashSet::new();
    flatten(part, element, how, &none, &mut patches, &mut Vec::new());
    patches.apply(&part.source, element.range())
}
