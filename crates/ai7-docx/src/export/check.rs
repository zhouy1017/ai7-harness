//! 交出去以前自己读一遍：全部接受、全部拒绝各读出什么，图和注号有没有丢。
//!
//! 字用导入的读法读，和写的那一套各是各的。

use std::collections::BTreeMap;

use ai7_protocol::ops::manuscript::Part;

use super::{
    Failed,
    compose::{Composed, Expected},
    units::{anchors_of, inline_anchor, is_deletion},
    xml::El,
};
use crate::model::{Document, View};

/// 一种读法读出来的各段。空段不比。
fn read(document: &Document, view: View) -> Vec<Expected> {
    let all = document.lay_out(view).into_iter();
    all.filter(|one| !one.text.is_empty())
        .map(|one| Expected {
            part: one.part,
            text: one.text,
            level: one.level,
        })
        .collect()
}

fn normal(all: &[Expected]) -> Vec<Expected> {
    let mut all: Vec<Expected> = all
        .iter()
        .filter(|one| !one.text.is_empty())
        .map(|one| Expected {
            // 制表符读回来是空格。
            text: one.text.replace('\t', " "),
            ..one.clone()
        })
        .collect();
    all.sort_by_key(|one| match one.part {
        Part::Body => 0,
        Part::Footnote => 1,
        Part::Endnote => 2,
    });
    all
}

fn same(found: &[Expected], wanted: &[Expected], levels: bool, what: &str) -> Result<(), Failed> {
    let differs = |one: &(&Expected, &Expected)| {
        one.0.part != one.1.part || one.0.text != one.1.text || levels && one.0.level != one.1.level
    };
    let first = found.iter().zip(wanted).position(|one| differs(&one));
    match first.or_else(|| (found.len() != wanted.len()).then(|| found.len().min(wanted.len()))) {
        None => Ok(()),
        Some(at) => Err(Failed::broken(format!(
            "{what}和稿件对不上：第 {} 段起（应有 {} 段，读出 {} 段）",
            at + 1,
            wanted.len(),
            found.len()
        ))),
    }
}

pub(super) fn text(
    written: &Document,
    original: &Document,
    composed: &Composed,
    show_edits: bool,
) -> Result<(), Failed> {
    same(
        &read(written, View::Clean),
        &normal(&composed.accepted),
        true,
        "全部接受以后",
    )?;
    let rejected = match show_edits {
        true => read(original, View::Original),
        false => normal(&composed.unsuggested),
    };
    same(
        &read(written, View::Original),
        &rejected,
        false,
        "全部拒绝以后",
    )
}

/// 一棵树里的图和注号，分在删掉的外壳里和外面两份。
pub(super) fn anchors(element: &El, deleted: bool, out: &mut [BTreeMap<String, usize>; 2]) {
    for one in &element.kids {
        let mut keys = anchors_of(one);
        keys.extend(inline_anchor(one).map(str::to_string));
        if keys.is_empty() {
            anchors(one, deleted || is_deletion(&one.name), out);
        } else {
            for key in keys {
                *out[usize::from(deleted)].entry(key).or_default() += 1;
            }
        }
    }
}

/// 输出里留下的图和注号：现稿有的一样不少（原作者删掉的除外），也不凭空多出来。
pub(super) fn kept(
    found: &BTreeMap<String, usize>,
    current: &[String],
    deleted: &BTreeMap<String, usize>,
) -> Result<(), Failed> {
    let mut wanted: BTreeMap<&str, usize> = BTreeMap::new();
    for key in current {
        *wanted.entry(key).or_default() += 1;
    }
    let count = |key: &str| found.get(key).copied().unwrap_or_default();
    let lost = wanted
        .iter()
        .any(|(key, &all)| count(key) + deleted.get(*key).copied().unwrap_or_default() < all);
    let grown = found
        .iter()
        .any(|(key, &all)| wanted.get(&**key).copied().unwrap_or_default() < all);
    match lost || grown {
        false => Ok(()),
        true => Err(Failed::broken("图、注号这些东西的个数对不上")),
    }
}

/// 不该再有的痕迹。
pub(super) fn traces(root: &El, revisions: bool, comments: bool) -> Result<(), Failed> {
    let mut found = false;
    root.walk(&mut |one| {
        let name = one.name.as_str();
        found |= !revisions
            && (matches!(name, "w:ins" | "w:del" | "w:moveFrom" | "w:moveTo")
                || name.starts_with("w:") && name.ends_with("Change"));
        found |= !comments && name.starts_with("w:comment");
    });
    match found {
        false => Ok(()),
        true => Err(Failed::broken("净稿里还留着修订或批注")),
    }
}
