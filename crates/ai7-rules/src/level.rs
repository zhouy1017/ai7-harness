//! 一处文字按哪一份标准看。

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{Level, ReviewStandard, SetBy, Standard, StandardPart},
};

use crate::context::Context;

/// 一处文字实际用的标准。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Effective<'a> {
    pub level: Level,
    /// 本书容许的写法。
    pub allowed: Vec<&'a str>,
}

/// 同时归几份的，编辑定的优先；同一方定的几份里取最宽的一档。哪一份都不归的，照全书那份。
pub(crate) fn effective<'a>(
    standard: &'a ReviewStandard,
    chapter: Option<ChapterId>,
    context: Context,
    quotation: bool,
    verse: bool,
) -> Effective<'a> {
    let matching: Vec<&Standard> = standard
        .parts
        .iter()
        .filter(|one| match &one.part {
            StandardPart::Chapters { chapters } => {
                chapter.is_some_and(|chapter| chapters.contains(&chapter))
            }
            StandardPart::Quotations {} => quotation || context == Context::Quotation,
            StandardPart::Verse {} => verse || context == Context::Verse,
        })
        .map(|one| &one.standard)
        .collect();
    let by_editor = matching.iter().any(|one| one.set_by == SetBy::Editor);
    let chosen: Vec<&Standard> = matching
        .into_iter()
        .filter(|one| !by_editor || one.set_by == SetBy::Editor)
        .collect();
    let chosen = if chosen.is_empty() {
        vec![&standard.book]
    } else {
        chosen
    };
    Effective {
        level: chosen
            .iter()
            .map(|one| one.level)
            .min()
            .expect("至少有一份"),
        allowed: chosen
            .iter()
            .flat_map(|one| one.allowed.iter().map(String::as_str))
            .collect(),
    }
}

/// 这个写法是不是容许的写法。一条说明里用引号引出的写法、用顿号分开的几个写法，都算。
pub(crate) fn allows(allowed: &[&str], writing: &str) -> bool {
    allowed.iter().any(|one| {
        *one == writing
            || one
                .split(['“', '‘', '「', '『'])
                .skip(1)
                .filter_map(|rest| rest.split(['”', '’', '」', '』']).next())
                .flat_map(|quoted| quoted.split(['、', '，']))
                .any(|quoted| quoted == writing)
    })
}
