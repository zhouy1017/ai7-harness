use std::collections::BTreeSet;

use ai7_protocol::{
    ids::ParagraphId,
    work::{
        order::{GapWhy, Span, Work, WorkKind},
        standard::ReviewStandard,
    },
};

use super::{OTHER_THINGS, Para, Setup, VIA, all, draft, sample, span, text_digest};
use crate::gate::{Checked, Cut, Update};

impl Setup {
    /// 核过这几处以后，还要发哪些。
    fn cut_after(&self, before: &[Para], done: &[Span]) -> Cut {
        let mut checked = Checked::of(self.keys().purpose);
        checked.add(before, done).unwrap();
        let cut = checked.cut(&self.question(), &self.keys(), false);
        cut.unwrap()
    }
}

/// 一百个字里还剩几个没有核。一处不剩用旧的，不到两成只发新的，正好两成就照发。
#[test]
fn only_a_small_rest_is_sent_alone() {
    let setup = Setup::new();
    let cut = |new: u32| {
        let kept = 100 - new;
        let end = match kept % 10 {
            0 => ((kept / 10 - 1) as usize, 10),
            left => ((kept / 10) as usize, left),
        };
        setup.cut_after(&setup.draft, &[span(&setup.draft, (0, 0), end)])
    };
    assert_eq!(cut(0), Cut::Nothing);
    let last = |from: (usize, u32)| Cut::Only(vec![span(&setup.draft, from, (9, 10))]);
    assert_eq!(cut(1), last((9, 9)));
    assert_eq!(cut(10), last((9, 0)));
    assert_eq!(cut(19), last((8, 1)));
    assert_eq!(cut(20), Cut::Whole);
    assert_eq!(cut(21), Cut::Whole);
    assert_eq!(cut(99), Cut::Whole);
    // 什么都没有核过。
    assert_eq!(setup.cut_after(&setup.draft, &[]), Cut::Whole);
}

/// 剩下的几处不挨着，就分开发；挨着的连成一处。
#[test]
fn the_rest_is_sent_as_the_places_it_is_in() {
    let setup = Setup::new();
    let draft = &setup.draft;
    let done = [
        span(draft, (0, 0), (2, 6)),
        span(draft, (3, 3), (7, 0)),
        span(draft, (7, 2), (9, 10)),
    ];
    let rest = vec![span(draft, (2, 6), (3, 3)), span(draft, (7, 0), (7, 2))];
    assert_eq!(setup.cut_after(draft, &done), Cut::Only(rest.clone()));
    // 剩下的核完，合起来就是全部；先核哪里都一样。
    let mut checked = Checked::of(setup.keys().purpose);
    let mut other = checked.clone();
    for one in done.iter().chain(&rest) {
        checked.add(draft, &[*one]).unwrap();
    }
    for one in done.iter().chain(&rest).rev() {
        other.add(draft, &[*one]).unwrap();
    }
    assert_eq!(checked, other);
    let cut = checked.cut(&setup.question(), &setup.keys(), false);
    assert_eq!(cut, Ok(Cut::Nothing));
}

/// 只问核过的那一截后面的，不会把前面核过的又带回来。
#[test]
fn what_was_not_asked_is_not_brought_in() {
    let mut setup = Setup::new();
    let draft = setup.draft.clone();
    setup.spans = vec![span(&draft, (0, 5), (9, 10))];
    let done = [span(&draft, (0, 0), (0, 2)), span(&draft, (0, 8), (9, 10))];
    let rest = vec![span(&draft, (0, 5), (0, 8))];
    assert_eq!(setup.cut_after(&draft, &done), Cut::Only(rest));
}

/// 改过的那一段，以前核的不算：该更新而没有更新的混不成核过的。
#[test]
fn an_edited_paragraph_is_no_longer_checked() {
    let mut setup = Setup::new();
    let before = setup.draft.clone();
    let done = all(&before);
    setup.draft[4].text = text_digest("第4天，渡船来了呀。");
    let only = vec![span(&setup.draft, (4, 0), (4, 10))];
    assert_eq!(setup.cut_after(&before, &done), Cut::Only(only));
    // 撤回去，又和以前核的是同样的字。
    setup.draft[4].text = before[4].text;
    assert_eq!(setup.cut_after(&before, &done), Cut::Nothing);
    // 改了两段，正好两成，照发。
    setup.draft[4].text = text_digest("第4天，渡船来了呀。");
    setup.draft[7].text = text_digest("第7天，渡船来了呀。");
    assert_eq!(setup.cut_after(&before, &done), Cut::Whole);
}

/// 前面插了一段、段落挪了位置，没有动过的段照样算核过。
#[test]
fn unchanged_paragraphs_stay_checked_when_others_move() {
    let mut setup = Setup::new();
    let before = setup.draft.clone();
    let new = draft(&["雾很大。"]);
    setup.draft.insert(3, new[0]);
    setup.draft[4..].reverse();
    setup.spans = all(&setup.draft);
    let only = vec![span(&setup.draft, (3, 0), (3, 4))];
    assert_eq!(setup.cut_after(&before, &all(&before)), Cut::Only(only));
}

/// 新加的空段没有字可核：不单独发，只有它时算都核过了。
#[test]
fn a_new_empty_paragraph_is_not_sent() {
    let mut setup = Setup::new();
    let before = setup.draft.clone();
    setup.draft.insert(3, draft(&[""])[0]);
    assert_eq!(setup.cut_after(&before, &all(&before)), Cut::Nothing);
    setup.draft[8].text = text_digest("第7天，渡船来了呀。");
    let only = vec![span(&setup.draft, (8, 0), (8, 10))];
    assert_eq!(setup.cut_after(&before, &all(&before)), Cut::Only(only));
}

/// 抄来的一段同样的话，编号不同，不算核过。
#[test]
fn the_same_words_elsewhere_are_not_checked() {
    let mut setup = Setup::new();
    let before = setup.draft.clone();
    for one in &mut setup.draft {
        one.id = ParagraphId::random();
    }
    setup.spans = all(&setup.draft);
    assert_eq!(setup.cut_after(&before, &all(&before)), Cut::Whole);
}

/// 标准、技能、问的话、第几票不同，以前核的就不是这件事。
#[test]
fn what_was_checked_for_something_else_does_not_count() {
    let setup = Setup::new();
    let mut checked = Checked::of(setup.keys().purpose);
    checked.add(&setup.draft, &setup.spans).unwrap();
    let cut = |other: &Setup| checked.cut(&other.question(), &other.keys(), false);
    assert_eq!(cut(&setup), Ok(Cut::Nothing));
    for change in OTHER_THINGS {
        let mut other = setup.clone();
        change(&mut other);
        assert_eq!(cut(&other), Ok(Cut::Whole));
    }
    // 数进展的那一本不分目的，拿来裁也裁不动。
    let mut rough = Checked::default();
    rough.add(&setup.draft, &setup.spans).unwrap();
    let cut = rough.cut(&setup.question(), &setup.keys(), false);
    assert_eq!(cut, Ok(Cut::Whole));
}

/// 照改动更新，问的是旧结论还站不站得住：正文全核过了也要问，不裁。
#[test]
fn an_update_is_never_trimmed() {
    let setup = Setup::new();
    let mut checked = Checked::of(setup.keys().purpose);
    checked.add(&setup.draft, &setup.spans).unwrap();
    let mut question = setup.question();
    question.update = Some(Update {
        old: &[],
        changes: &[],
    });
    let keys = question.keys(&VIA).unwrap();
    assert_eq!(checked.cut(&question, &keys, false), Ok(Cut::Whole));
}

/// 连贯深读和报告不裁，全核过了也照发。能裁的只有逐段独立的三种。
#[test]
fn deep_reading_and_reports_are_never_trimmed() {
    let standard: ReviewStandard = sample("normal").order.work.standard().unwrap().clone();
    let with = |work: Work| {
        let mut setup = Setup::new();
        setup.order.work = work;
        setup.cut_after(&setup.draft, &setup.spans)
    };
    let mut trimmed = BTreeSet::new();
    for work in [
        Work::LocalCheck {
            standard: standard.clone(),
        },
        Work::Recheck {
            standard: standard.clone(),
        },
        Work::CloseCheck {
            standard: standard.clone(),
        },
        Work::Scan {
            standard: standard.clone(),
        },
        Work::DeepRead {
            standard: standard.clone(),
        },
        Work::Reconcile {
            standard: standard.clone(),
        },
        Work::Report {
            standard: standard.clone(),
        },
        Work::RewriteSelection {
            standard: standard.clone(),
        },
        Work::FactCheck {
            standard: standard.clone(),
        },
        Work::CompareDocument {
            standard: standard.clone(),
        },
        Work::CompareVolumes {
            standard: standard.clone(),
        },
        Work::SampleReview {
            standard: standard.clone(),
        },
        Work::Ask { standard },
        Work::SetStandard {},
        Work::BuildArchive {},
        Work::RewriteComments {},
        Work::DerivedDocument {},
        Work::Plan {},
        Work::SeriesArchive {},
        Work::Translate {},
        Work::ArrangeWords {},
        Work::DraftSkill {},
        Work::Learn {},
        Work::Converse {},
    ] {
        let kind = work.kind();
        match with(work) {
            Cut::Nothing => {
                trimmed.insert(kind);
            }
            cut => assert_eq!(cut, Cut::Whole, "{kind:?}"),
        }
    }
    let by_paragraph = [WorkKind::LocalCheck, WorkKind::CloseCheck, WorkKind::Scan];
    assert_eq!(trimmed, by_paragraph.into());
}

/// 新核了多少只数字：换个切法、重复核一遍，都是 0。
#[test]
fn checking_again_in_other_pieces_is_not_new() {
    let mut draft = super::ten();
    let mut checked = Checked::default();
    let add = |checked: &mut Checked, draft: &[Para], from, to| {
        checked.add(draft, &[span(draft, from, to)]).unwrap()
    };
    assert_eq!(add(&mut checked, &draft, (0, 0), (4, 10)), 50);
    assert_eq!(add(&mut checked, &draft, (1, 3), (2, 7)), 0);
    assert_eq!(add(&mut checked, &draft, (4, 5), (5, 3)), 3);
    // 一次给几处叠着的，也只数一遍。
    let twice = [span(&draft, (6, 0), (6, 6)), span(&draft, (6, 4), (6, 10))];
    assert_eq!(checked.add(&draft, &twice), Ok(10));
    // 先核过后半段，再核前半段：没有核的几个字不多算。
    assert_eq!(add(&mut checked, &draft, (8, 8), (8, 10)), 2);
    assert_eq!(add(&mut checked, &draft, (8, 0), (8, 5)), 5);
    // 改过的段要重新核，算新的。
    draft[0].text = text_digest("第0天，渡船来了呀。");
    assert_eq!(add(&mut checked, &draft, (0, 0), (1, 10)), 10);
}

/// 一处都没有读的，没有什么可裁，不能说成都核过了。
#[test]
fn reading_nothing_is_not_everything_checked() {
    let mut setup = Setup::new();
    let done = setup.spans.clone();
    setup.spans.clear();
    assert_eq!(setup.cut_after(&setup.draft, &done), Cut::Whole);
}

/// 指不准的地方记不进去，也裁不了，原来记的不动。
#[test]
fn a_place_that_is_not_there_is_not_recorded() {
    let setup = Setup::new();
    let elsewhere = super::ten();
    let mut checked = Checked::of(setup.keys().purpose);
    let before = checked.clone();
    let spans = [setup.spans[0], all(&elsewhere)[0]];
    assert_eq!(checked.add(&setup.draft, &spans), Err(GapWhy::Unplaced {}));
    assert_eq!(checked, before);
}

/// 只补缺的：剩得再多也只列没有核过的，核过的一个字也不带；改过的段落、没有问的地方分得清。
#[test]
fn what_is_left_is_only_what_was_not_checked() {
    let setup = Setup::new();
    let mut checked = Checked::of(setup.keys().purpose);
    let left = |checked: &Checked, draft: &[Para]| checked.left(draft, &setup.spans).unwrap();
    assert_eq!(left(&checked, &setup.draft), setup.spans);
    checked
        .add(&setup.draft, &[span(&setup.draft, (1, 0), (2, 5))])
        .unwrap();
    // 九成没有核，整份发就会把那一成再发一遍。
    assert_eq!(
        checked.cut(&setup.question(), &setup.keys(), false),
        Ok(Cut::Whole)
    );
    let rest = |draft: &[Para]| vec![span(draft, (0, 0), (0, 10)), span(draft, (2, 5), (9, 10))];
    assert_eq!(left(&checked, &setup.draft), rest(&setup.draft));

    let mut edited = setup.draft.clone();
    edited[1].text = text_digest("改过的这一段");
    assert_eq!(
        left(&checked, &edited),
        [
            span(&edited, (0, 0), (1, 10)),
            span(&edited, (2, 5), (9, 10))
        ]
    );
    checked.add(&setup.draft, &rest(&setup.draft)).unwrap();
    assert!(left(&checked, &setup.draft).is_empty());
    // 空段没有字可核，不列。
    let with_empty = draft(&["", "一段。"]);
    let rest = checked.left(&with_empty, &all(&with_empty)).unwrap();
    assert_eq!(rest, [span(&with_empty, (1, 0), (1, 3))]);
    let elsewhere = draft(&["不在这一稿里。"]);
    checked.left(&setup.draft, &all(&elsewhere)).unwrap_err();
}
