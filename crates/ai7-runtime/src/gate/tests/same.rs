use std::collections::HashSet;

use ai7_protocol::{
    ids::ParagraphId,
    work::order::{Span, WorkKind},
};

use super::{all, draft, span, ten, text_digest};
use crate::gate::{Asked, Para, Place, only_in, paragraphs_in};

const CHECK: WorkKind = WorkKind::CloseCheck;

fn asked<'a>(paras: &'a [Para], spans: &'a [Span]) -> Asked<'a> {
    Asked { paras, spans }
}

fn reworded(before: &[Para], at: usize) -> Vec<Para> {
    let mut now = before.to_vec();
    now[at].text = text_digest("改过的这一段");
    now
}

fn inserted(before: &[Para], at: usize) -> Vec<Para> {
    let mut now = before.to_vec();
    now.insert(at, draft(&["中间新插的一段。"])[0]);
    now
}

/// `now` 是不是 `before` 那一处；是的话，中间有没有新插的段。那时候的稿件就是 `was`。
fn same_place(
    work: WorkKind,
    (now, asked): (&[Para], &[Span]),
    (was, before): (&[Para], &[Span]),
) -> Option<bool> {
    let place = |paras, spans| Place::of(Asked { paras, spans }).unwrap();
    let had = |id: &ParagraphId| was.iter().any(|one| one.id == *id);
    crate::gate::same_place(work, &place(now, asked), &place(was, before), had)
}

fn overlaps((now, asked): (&[Para], &[Span]), (was, before): (&[Para], &[Span])) -> bool {
    let place = |paras, spans| Place::of(Asked { paras, spans }).unwrap();
    crate::gate::overlaps(&place(now, asked), &place(was, before))
}

/// 改了几段，整章还是同一处；中间插的一段说得出来；只问改过的那几段的不是。
#[test]
fn the_same_chapter_is_known_after_an_edit() {
    let before = ten();
    let was = all(&before);
    let had = (&*before, &*was);
    let now = reworded(&before, 4);
    assert_eq!(same_place(CHECK, (&now, &all(&now)), had), Some(false));
    let only = [span(&now, (4, 0), (4, 10))];
    assert_eq!(same_place(CHECK, (&now, &only), had), None);

    let now = inserted(&before, 4);
    assert_eq!(same_place(CHECK, (&now, &all(&now)), had), Some(true));
    let only = [span(&now, (4, 0), (4, 8))];
    assert_eq!(same_place(CHECK, (&now, &only), had), None);
    // 删掉一段，剩下的还都问过。
    let fewer = &before[..9];
    assert_eq!(same_place(CHECK, (fewer, &all(fewer)), had), Some(false));
}

/// 同一章的两窗、同一段里先后选中的两句，各是各的。
#[test]
fn windows_and_selections_are_kept_apart() {
    let draft = ten();
    let place = |from, to| [span(&draft, from, to)];
    let (first, second) = (place((0, 0), (4, 10)), place((5, 0), (9, 10)));
    let whole = all(&draft);
    let same =
        |work, now: &[Span], before: &[Span]| same_place(work, (&draft, now), (&draft, before));
    assert_eq!(same(CHECK, &second, &first), None);
    assert_eq!(same(CHECK, &first, &whole), Some(false));
    // 那一次有五段没有问，不是后来插的。
    assert_eq!(same(CHECK, &whole, &first), None);
    assert_eq!(same(CHECK, &[], &[]), Some(false));
    assert_eq!(same(CHECK, &[], &first), None);
    assert_eq!(same(CHECK, &first, &[]), None);

    let (one, two) = (place((3, 0), (3, 4)), place((3, 5), (3, 9)));
    let more = place((3, 0), (3, 5));
    let paragraph = place((3, 0), (3, 10));
    let now = reworded(&draft, 3);
    for work in [WorkKind::RewriteSelection, WorkKind::Ask] {
        assert_eq!(same(work, &one, &one), Some(false));
        assert_eq!(same(work, &one, &two), None);
        // 多选几个字、少选几个字，都是另一处。
        assert_eq!(same(work, &one, &more), None);
        assert_eq!(same(work, &more, &one), None);
        // 选的那一段改过了，字的位置对不上，不敢说是同一处；整段都选了的可以。
        assert_eq!(same_place(work, (&now, &one), (&draft, &one)), None);
        let whole = same_place(work, (&now, &paragraph), (&draft, &paragraph));
        assert_eq!(whole, Some(false));
        // 选中的几段中间插了一段，选的就不是原来那几段了。
        let longer = inserted(&draft, 4);
        let over = [span(&longer, (3, 0), (5, 10))];
        let before = place((3, 0), (4, 10));
        assert_eq!(same_place(work, (&longer, &over), (&draft, &before)), None);
    }
}

/// 换了分窗、改了稿，沾着一点也算沾着；一点不沾的不算。
#[test]
fn touching_places_are_noticed() {
    let draft = ten();
    let place = |from, to| [span(&draft, from, to)];
    let touch = |now: &[Span], before: &[Span]| {
        let found = overlaps((&draft, now), (&draft, before));
        assert_eq!(overlaps((&draft, before), (&draft, now)), found);
        found
    };
    let first = place((0, 0), (4, 6));
    assert!(touch(&place((4, 5), (9, 10)), &first));
    assert!(!touch(&place((4, 6), (9, 10)), &first));
    assert!(!touch(&place((5, 0), (9, 10)), &first));
    assert!(touch(&[], &[]));
    assert!(!touch(&first, &[]));
    // 那一段改过了：字的位置对不上，整段都算。
    let now = reworded(&draft, 4);
    let rest = place((4, 8), (9, 10));
    assert!(!touch(&rest, &first));
    assert!(overlaps((&now, &rest), (&draft, &first)));
}

/// 不在这一稿里的，指不准。
#[test]
fn a_place_that_is_not_there_is_no_place() {
    let (draft, elsewhere) = (ten(), draft(&["不在这一稿里。"]));
    let spans = all(&elsewhere);
    assert!(Place::of(asked(&draft, &spans)).is_none());
}

/// 只留下几段的，问了半段的还是半段。
#[test]
fn picking_paragraphs_keeps_what_was_asked() {
    let draft = ten();
    let spans = [span(&draft, (1, 3), (6, 2))];
    let here = asked(&draft, &spans);
    let ids: HashSet<_> = [0, 1, 4, 5, 6].map(|at| draft[at].id).into();
    let left = [span(&draft, (1, 3), (1, 10)), span(&draft, (4, 0), (6, 2))];
    assert_eq!(only_in(here, &ids), left);
    assert_eq!(paragraphs_in(here), draft[1..7]);
}
