//! 同一份旧结论能留档，仍可能没有足够证据沿用于新稿。
use super::super::support::*;
use super::{chapter, preview, with_book};
use ai7_archive::{Baselines, Chapter, Conclusion, ConclusionKind, Fate, Level, Paragraph};
use ai7_protocol::{
    ids::{BookId, ChapterId, ManuscriptId, RoundId, RuleId, VersionId},
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        order::{AuthScope, Grant, Target, Work},
    },
};
use ai7_reading::returned::{Preview, ReviewError, versions::*};
use ai7_runtime::gate::text_digest;
use ai7_text::Lexicon;

pub(super) fn grant(book: BookId) -> Grant {
    Grant {
        scope: AuthScope([book].into()),
        epoch: 1,
        revocation: 0,
        round: RoundId::random(),
        version: VersionId::random(),
    }
}

// 用已登记的一次审阅做对照。正文和参考性上下文分开记。
pub(super) fn keys(grant: &Grant, chapter: ChapterId, para: Paragraph<'_>) -> Proof {
    super::novels::build_keys(
        grant,
        Target::Chapter { chapter },
        para,
        &[
            Input {
                read: Seen::Rule {
                    rule: RuleId::random(),
                    digest: text_digest("r1"),
                },
                weight: Weight::Decisive,
            },
            Input {
                read: Seen::Standard {
                    digest: text_digest("s1"),
                },
                weight: Weight::Decisive,
            },
            Input {
                read: Seen::Brief {
                    digest: text_digest("b1"),
                },
                weight: Weight::Reference,
            },
        ],
        Work::BuildArchive {},
    )
}

fn rebuilt(b: &Book<'_>, key: &Proof) -> Proof {
    let ch = &b.before.chapters[0];
    super::novels::build_keys(
        b.before.grant,
        key.order.target,
        ch.paragraphs[5],
        &key.keys.read[1..],
        Work::BuildArchive {},
    )
}

struct Book<'a> {
    before: Edition<'a>,
    after: Edition<'a>,
    evidence: Proof,
    conclusion: Conclusion,
    lexicon: Lexicon,
    largest: std::collections::BTreeMap<ChapterId, usize>,
}
impl Book<'_> {
    fn product<'a>(&'a self, now: &Proof) -> Product<'a> {
        let mut current = now.clone();
        current.order.grant = self.after.grant.clone();
        Product {
            result: ResultRef::Artifact {
                artifact: "entry".into(),
            },
            digest: text_digest("旧产物"),
            conclusion: &self.conclusion,
            previous: Some(self.evidence.clone()),
            current: Some(current),
        }
    }
    fn inputs<'a>(&'a self, products: &'a [Product<'a>]) -> VersionInput<'a> {
        VersionInput {
            previous: self.before,
            current: self.after,
            baselines: Baselines::all(self.before.chapters),
            lexicon: &self.lexicon,
            harmless: &[],
            largest_returns: &self.largest,
            facts: (&[], &[]),
            products,
        }
    }
}

fn edition(change: Option<usize>, test: impl FnOnce(&Preview<'_>, &mut Book<'_>)) {
    with_ledger(change, |_, _| {}, |p, b| test(p, b));
}
fn with_ledger(
    change: Option<usize>,
    configure: impl FnOnce(&mut Case, &mut ai7_docx::model::Document),
    test: impl FnOnce(&mut Preview<'_>, &mut Book<'_>),
) {
    let text: Vec<String> = (0..12)
        .map(|i| {
            (0..116)
                .map(|j| char::from_u32(0x4e00 + i * 116 + j).unwrap())
                .collect()
        })
        .collect();
    let old: Vec<_> = text.iter().map(String::as_str).collect();
    let mut case = Case::new(&old);
    case.old_chapters = vec![chapter(1, 0..12)];
    case.new_chapters = case.old_chapters.clone();
    let mut new = text.clone();
    if let Some(i) = change {
        new[i].replace_range(3..6, "阅");
    }
    let mut file = document(&new.iter().map(|s| vec![t(s)]).collect::<Vec<_>>(), vec![]);
    configure(&mut case, &mut file);
    let book = BookId::random();
    let manuscript = ManuscriptId::random();
    let chapter = ChapterId::random();
    let old_grant = grant(book);
    let new_grant = grant(book);
    with_book(&case, &file, |was, draft| {
        let mut p = preview(&case, was, draft);
        let previous = [Chapter {
            id: chapter,
            level: 1,
            paragraphs: was
                .iter()
                .map(|o| Paragraph {
                    id: o.id,
                    text: o.text,
                })
                .collect(),
        }];
        let current = [Chapter {
            id: chapter,
            level: 1,
            paragraphs: new
                .iter()
                .zip(&case.ids)
                .map(|(s, &id)| Paragraph { id, text: s })
                .collect(),
        }];
        let before = Edition {
            book,
            manuscript,
            grant: &old_grant,
            chapters: &previous,
        };
        let after = Edition {
            book,
            manuscript,
            grant: &new_grant,
            chapters: &current,
        };
        let evidence = keys(&old_grant, chapter, previous[0].paragraphs[5]);
        let mut conclusion = Conclusion::new(41, ConclusionKind::Finding);
        conclusion.paragraphs.push(case.ids[5]);
        let mut b = Book {
            before,
            after,
            evidence,
            conclusion,
            lexicon: Lexicon::new(Vec::<String>::new()),
            largest: Default::default(),
        };
        test(&mut p, &mut b);
    });
}

#[test]
fn only_a_complete_comparison_reuses_a_result() {
    edition(None, |p, b| {
        let mut now = b.evidence.clone();
        for failure in 0..12 {
            now.clone_from(&b.evidence);
            let mut grant = b.after.grant.clone();
            match failure {
                0 | 1 => {}
                2 => {
                    now.keys.read.pop();
                }
                3 => {
                    now.keys.read[3].read = Seen::Brief {
                        digest: text_digest("其他"),
                    };
                }
                4 => {
                    now.keys.read[2].read = Seen::Standard {
                        digest: text_digest("另一种标准"),
                    };
                }
                5 => {
                    now.keys.read[1].read = Seen::Rule {
                        rule: RuleId::random(),
                        digest: text_digest("其他规则"),
                    };
                }
                6 => {
                    now.keys.result.versions.clear();
                    now.keys.send.versions.clear();
                }
                7 => {
                    now.keys.read.clear();
                }
                8 => {
                    grant.revocation += 1;
                }
                9 => {
                    grant.epoch += 1;
                }
                10 => {
                    now.keys.send.spans[0].to.offset -= 1;
                }
                _ => {
                    now.keys.result.versions.insert(text_digest("新技能"));
                }
            }
            let mut one = b.product(&now);
            if failure == 1 {
                one.current = None;
            } else {
                one.current.as_mut().unwrap().order.grant = grant;
            }
            let products = [one];
            let plan = p.prepare_version(b.inputs(&products)).unwrap();
            assert_eq!(plan.archive().verdict, ai7_archive::BookVerdict::Keep);
            assert_eq!(
                plan.review()[0].status == Status::Reusable,
                failure == 0,
                "{failure}"
            );
        }
        let mut lacking = b.evidence.clone();
        lacking.keys.read.clear();
        let mut one = b.product(&lacking);
        one.previous = Some(lacking.clone());
        assert_ne!(
            p.prepare_version(b.inputs(&[one])).unwrap().review()[0].status,
            Status::Reusable
        );
    });
}

#[test]
fn a_minor_change_or_a_changed_neighbour_is_not_proof_of_review() {
    for at in [4, 5, 6, 10] {
        edition(Some(at), |p, b| {
            // 让档案仅依据章节给出“可保留”，仍须逐项核验实际输入与上下文。
            b.conclusion.paragraphs.clear();
            b.conclusion.chapters.push(b.before.chapters[0].id);
            let products = [b.product(&b.evidence)];
            let plan = p.prepare_version(b.inputs(&products)).unwrap();
            assert_eq!(plan.archive().chapters[0].level, Level::Minor);
            assert_eq!(plan.archive().conclusions[0].fate, Fate::Keep);
            assert_eq!(plan.review()[0].status, Status::Unchecked(Reason::Context));
            b.conclusion.chapters.clear();
            b.conclusion
                .paragraphs
                .push(b.before.chapters[0].paragraphs[5].id);
            let products = [b.product(&b.evidence)];
            assert_eq!(
                p.prepare_version(b.inputs(&products)).unwrap().review()[0].status
                    == Status::Reusable,
                at == 10
            );
        });
    }
}

#[test]
fn saving_does_not_select_anything_and_requests_belong_to_the_saved_version() {
    edition(Some(4), |p, b| {
        let products = [b.product(&b.evidence)];
        let prepare = || p.prepare_version(b.inputs(&products)).unwrap();
        let handoff = prepare();
        assert_eq!(handoff.source().paragraphs.len(), 12);
        assert_eq!(handoff.preview().draft_texts().len(), 12);
        assert_eq!(handoff.products().len(), 1);
        let receipt = handoff.expected();
        let mut stale = receipt;
        stale.snapshot = text_digest("另一份稿");
        assert!(matches!(
            prepare().recorded(stale),
            Err(ReviewError::WrongVersion)
        ));
        let mut wrong = receipt;
        wrong.saved = wrong.previous;
        assert!(prepare().recorded(wrong).is_err());
        let saved = handoff.recorded(receipt).unwrap();
        let chapter = Scope::Chapter(b.after.chapters[0].id);
        let item = Scope::Result(products[0].result.clone());
        for bad in [
            vec![],
            vec![chapter.clone(), chapter.clone()],
            vec![Scope::Chapter(ChapterId::random())],
            vec![Scope::All, item.clone()],
            vec![chapter.clone(), item.clone()],
            vec![Scope::Result(ResultRef::Artifact {
                artifact: "缺失项".into(),
            })],
        ] {
            assert!(matches!(
                saved.request(receipt, &bad),
                Err(ReviewError::InvalidScope)
            ));
        }
        assert!(matches!(
            saved.request(stale, &[Scope::All]),
            Err(ReviewError::Stale)
        ));
        let update = saved.request(receipt, std::slice::from_ref(&item)).unwrap();
        assert_eq!(update.scopes(), [item]);
        assert_eq!(update.version(), b.after.grant.version);
        assert_eq!(
            saved
                .request(receipt, std::slice::from_ref(&chapter))
                .unwrap()
                .scopes(),
            [chapter]
        );
        assert_ne!(saved.review()[0].status, Status::Reusable);
        let mut wrong = b.inputs(&products);
        wrong.current.grant = wrong.previous.grant;
        assert!(p.prepare_version(wrong).is_err());
    })
}

#[test]
fn missing_or_invalid_upstream_results_are_unchecked_even_as_references() {
    edition(None, |p, b| {
        let upstream = b.product(&b.evidence);
        let mut key = b.evidence.clone();
        let mut conclusion = b.conclusion.clone();
        conclusion.key = 42;
        for cycle in [false, true] {
            let result = ResultRef::Artifact {
                artifact: "next".into(),
            };
            key.keys.read[3].read = Seen::Result {
                result: if cycle {
                    result.clone()
                } else {
                    upstream.result.clone()
                },
                digest: upstream.digest,
            };
            key = rebuilt(b, &key);
            let second = || {
                let mut row = b.product(&key);
                row.previous = Some(key.clone());
                row.result = result.clone();
                row.conclusion = &conclusion;
                row
            };
            let dependent = [second()];
            assert_eq!(
                p.prepare_version(b.inputs(&dependent)).unwrap().review()[0].status,
                Status::Unchecked(Reason::Dependency)
            );
            let mut both = [second(), b.product(&b.evidence)];
            let verdict = p.prepare_version(b.inputs(&both)).unwrap().review()[0].status;
            assert_eq!(verdict == Status::Reusable, !cycle);
            both[1].previous = None;
            assert_eq!(
                p.prepare_version(b.inputs(&both)).unwrap().review()[0].status,
                Status::Unchecked(Reason::Dependency)
            );
        }
    })
}

#[test]
fn a_previously_absent_word_is_looked_up_in_the_new_book() {
    edition(Some(10), |p, b| {
        let mut keys = b.evidence.clone();
        keys.keys.read[3].read = Seen::NotFound {
            word: "阅".to_owned(),
        };
        let keys = rebuilt(b, &keys);
        let mut row = b.product(&keys);
        row.previous = Some(keys.clone());
        let products = [row];
        let plan = p.prepare_version(b.inputs(&products)).unwrap();
        assert_ne!(plan.review()[0].status, Status::Reusable);
        assert!(
            plan.archive().conclusions[0]
                .reasons
                .contains(&ai7_archive::Reason::NowFound)
        );
    })
}

#[test]
fn a_changed_chapter_is_not_reviewed_by_one_unchanged_citation() {
    edition(Some(10), |p, b| {
        b.conclusion.kind = ConclusionKind::ChapterEntry;
        let products = [b.product(&b.evidence)];
        let plan = p.prepare_version(b.inputs(&products)).unwrap();
        assert_eq!(plan.archive().conclusions[0].fate, Fate::Keep);
        assert_eq!(plan.review()[0].status, Status::Unchecked(Reason::Context));
    })
}

#[test]
fn a_saved_word_or_person_digest_cannot_prove_a_new_search() {
    edition(Some(10), |p, b| {
        for reference in [
            Seen::Word {
                word: "阅".into(),
                digest: text_digest("词表"),
            },
            Seen::Person {
                name: "阅".into(),
                digest: text_digest("旧记录"),
            },
            Seen::Fact {
                fact: "1".into(),
                digest: text_digest("旧事实"),
            },
        ] {
            let mut basis = b.evidence.clone();
            basis.keys.read[3].read = reference;
            let basis = rebuilt(b, &basis);
            let mut item = b.product(&basis);
            item.previous = Some(basis.clone());
            let plan = p
                .prepare_version(b.inputs(std::slice::from_ref(&item)))
                .unwrap();
            assert_ne!(plan.review()[0].status, Status::Reusable);
        }
    });
}

#[test]
fn use_the_actual_review_baseline_even_when_the_return_is_identical() {
    edition(None, |p, b| {
        let mut baseline = b.before.chapters.to_vec();
        baseline[0].paragraphs[9].text = "更早的一版";
        let mut key = b.evidence.clone();
        key.keys.read[3].read = Seen::ChapterList {
            digest: text_digest("目录"),
        };
        let key = rebuilt(b, &key);
        let mut item = b.product(&key);
        item.previous = Some(key.clone());
        let mut input = b.inputs(std::slice::from_ref(&item));
        input.baselines.updated = &baseline;
        let plan = p.prepare_version(input).unwrap();
        assert_ne!(plan.review()[0].status, Status::Reusable);
    })
}

#[test]
fn a_save_belongs_to_one_manuscript_and_the_selected_result_survives_renumbering() {
    edition(None, |p, b| {
        let mut wrong = b.inputs(&[]);
        wrong.current.manuscript = ManuscriptId::random();
        assert!(matches!(
            p.prepare_version(wrong),
            Err(ReviewError::WrongVersion)
        ));
        let mut denied = b.after.grant.clone();
        denied.scope.0.clear();
        let mut wrong = b.inputs(&[]);
        wrong.current.grant = &denied;
        assert!(matches!(
            p.prepare_version(wrong),
            Err(ReviewError::WrongVersion)
        ));
        let mut chapter = b.after.chapters.to_vec();
        chapter[0].paragraphs[5].id = ai7_protocol::ids::ParagraphId::random();
        let mut product = b.product(&b.evidence);
        product.current = None;
        let products = [product];
        let mut input = b.inputs(&products);
        input.current.chapters = &chapter;
        let handoff = p.prepare_version(input).unwrap();
        let receipt = handoff.expected();
        let saved = handoff.recorded(receipt).unwrap();
        assert_eq!(saved.review()[0].status, Status::Unchecked(Reason::Missing));
        let item = Scope::Result(products[0].result.clone());
        assert!(saved.request(receipt, std::slice::from_ref(&item)).is_ok());
        assert!(
            saved
                .request(receipt, &[Scope::Chapter(chapter[0].id), item])
                .is_err()
        );
    });
}

#[test]
fn changing_the_review_basis_invalidates_the_receipt_even_with_the_same_version_numbers() {
    edition(None, |p, b| {
        let previous = [b.product(&b.evidence)];
        let receipt = p.prepare_version(b.inputs(&previous)).unwrap().expected();
        let mut now = b.evidence.clone();
        now.keys.read[3].read = Seen::Brief {
            digest: text_digest("补交的新简报"),
        };
        let updated = [b.product(&now)];
        let plan = p.prepare_version(b.inputs(&updated)).unwrap();
        assert_ne!(plan.review()[0].status, Status::Reusable);
        assert!(plan.recorded(receipt).is_err());
    });
}

#[test]
fn a_pending_note_cannot_certify_its_mark_or_an_exemption() {
    use ai7_reading::returned::{Issue, Place};
    for changed in [false, true] {
        let mark = ai7_protocol::ids::MarkId::random();
        with_ledger(
            None,
            |case, file| {
                let note = comment(1, EDITOR, "请核对日期〔1〕");
                let quote = span(case.ids[5], &case.old[5], &case.old[5][..9]);
                let mut row = noted(mark, case.ids[5], &note);
                row.quote = quote.quote.clone();
                case.held.push(held(mark, quote));
                case.ledger.push(row);
                file.comments.push(if changed {
                    comment(1, EDITOR, "请核对年代和日期〔1〕")
                } else {
                    note
                });
            },
            |p, b| {
                assert!(matches!(p.report().held[0].place, Place::Kept(_)));
                assert_eq!(p.questions().len(), usize::from(changed));
                if changed {
                    let q = p.questions()[0].clone();
                    assert_eq!(q.issue(), &Issue::Comment(0));
                    p.leave_unchecked(&q).unwrap();
                    assert_eq!(p.unchecked().len(), 1);
                }
                for target in [
                    Target::Mark { mark },
                    Target::Chapter {
                        chapter: b.before.chapters[0].id,
                    },
                ] {
                    b.evidence.order.target = target;
                    if matches!(target, Target::Chapter { .. }) {
                        b.evidence.keys.read[3].read = Seen::Exemption {
                            mark,
                            digest: text_digest("约定"),
                        };
                    }
                    b.evidence = rebuilt(b, &b.evidence);
                    let products = [b.product(&b.evidence)];
                    let result = p.prepare_version(b.inputs(&products)).unwrap().review()[0].status;
                    assert_eq!(result == Status::Reusable, !changed);
                }
            },
        );
    }
}

pub(super) fn assert_blocked(p: &Preview<'_>) {
    edition(None, |_, b| {
        assert!(matches!(
            p.prepare_version(b.inputs(&[])),
            Err(ReviewError::BodyPending)
        ));
    });
}

#[test]
fn the_actual_review_order_binds_the_standard_and_the_reference_brief() {
    use super::novels::work_keys;
    use ai7_protocol::work::{
        order::Work,
        standard::{Level as Degree, ReviewStandard, SetBy, Standard},
    };
    edition(None, |p, b| {
        let chapter = b.before.chapters[0].id;
        let para = b.before.chapters[0].paragraphs[5];
        let check = |level| Work::CloseCheck {
            standard: ReviewStandard {
                book: Standard {
                    allowed: vec!["保留人物口语".into()],
                    strict: vec!["核对专名".into()],
                    level,
                    set_by: SetBy::Editor,
                    basis: vec![],
                },
                parts: vec![],
            },
        };
        let mut basis = b.evidence.clone();
        b.evidence = work_keys(b.before.grant, chapter, para, &basis, check(Degree::Light));
        assert!(
            b.evidence
                .keys
                .read
                .iter()
                .any(|r| matches!(r.read, Seen::Standard { .. }))
        );
        assert!(
            b.evidence
                .keys
                .read
                .iter()
                .any(|r| matches!(r.read, Seen::Request { .. }))
        );
        for k in 0..3 {
            if k == 2 {
                basis.keys.read[3].read = Seen::Brief {
                    digest: text_digest("简报已修改"),
                };
            }
            let now = work_keys(
                b.after.grant,
                chapter,
                para,
                &basis,
                check(if k == 1 {
                    Degree::Contemporary
                } else {
                    Degree::Light
                }),
            );
            let products = [b.product(&now)];
            let plan = p.prepare_version(b.inputs(&products)).unwrap();
            assert_eq!(plan.review()[0].status == Status::Reusable, k == 0);
        }
    })
}

#[test]
fn body_choice_still_counts_after_relayout_and_invalidates_a_different_save() {
    use ai7_reading::returned::{Issue, RevisionOrigin};
    for n in [8, 9, 10] {
        let mut words = vec!["小船靠岸。".to_owned()];
        for i in 0..n {
            words.push(format!("在第{i}个路口转弯时，一位熟识的人迎了上来。"));
        }
        let text = words.iter().map(String::as_str).collect::<Vec<_>>();
        let mut case = Case::new(&text);
        case.old_chapters = vec![chapter(1, 0..text.len())];
        case.new_chapters = case.old_chapters.clone();
        case.ledger.push(suggested(
            ai7_protocol::ids::MarkId::random(),
            case.ids[0],
            text[0],
            1,
            "船",
            "艇",
        ));
        let mut content = vec![vec![t("小"), del("匿名", "船"), t("靠岸。")]];
        let mut notes = vec![];
        for (i, s) in text.iter().enumerate().skip(1) {
            let old = comment(i as u32, EDITOR, &format!("请核对顺序〔{i}〕"));
            case.ledger.push(noted(
                ai7_protocol::ids::MarkId::random(),
                case.ids[i],
                &old,
            ));
            content.push(vec![Piece::Start(i - 1), t(s), Piece::End(i - 1)]);
            notes.push(comment(i as u32, EDITOR, &format!("顺序已核对〔{i}〕")));
        }
        let mut file = document(&content, notes);
        // 批注仍署编辑名，单独这一处修订的作者字段为空。
        file.revisions[0].author = None;
        with_book(&case, &file, |old, draft| {
            let mut receipt = None;
            let id = BookId::random();
            let manuscript = ManuscriptId::random();
            let ch = ChapterId::random();
            let a = grant(id);
            let b = grant(id);
            let largest = Default::default();
            let previous = [Chapter {
                id: ch,
                level: 1,
                paragraphs: old
                    .iter()
                    .map(|o| Paragraph {
                        id: o.id,
                        text: o.text,
                    })
                    .collect(),
            }];
            let lexicon = Lexicon::new(Vec::<String>::new());
            for origin in [RevisionOrigin::Suggestion, RevisionOrigin::Author] {
                let mut pending = preview(&case, old, draft);
                assert_blocked(&pending);
                let q = pending
                    .questions()
                    .iter()
                    .find(|q| matches!(q.issue(), Issue::Body(_)))
                    .unwrap()
                    .clone();
                let next = pending.decide_body(&[(&q, origin)]).unwrap();
                assert!(pending.decide_body(&[(&q, origin)]).is_err());
                let mut other = old.to_vec();
                other[0].text = "同一段号的另一份导出正文";
                assert!(super::try_preview(&case, &other, &next).is_err());
                let mut p = preview(&case, old, &next);
                assert_eq!(p.operations(), 1);
                // 认出只处理一半的编辑修订，不代表作者已经答复了原建议。
                let half = origin == RevisionOrigin::Suggestion;
                let left = n + usize::from(half);
                assert_eq!(
                    p.questions()
                        .iter()
                        .filter(|q| matches!(q.issue(), Issue::Comment(_)))
                        .count(),
                    n
                );
                assert_eq!(
                    p.questions()
                        .iter()
                        .filter(|q| matches!(
                            q.issue(),
                            Issue::Check(ai7_reading::returned::Impact::Response(0))
                        ))
                        .count(),
                    usize::from(half)
                );
                assert_eq!(p.questions().len(), left, "{origin:?} {:?}", p.questions());
                assert_eq!(p.recommend_version(), 1 + left > 10);
                let texts = next.texts();
                assert_eq!(
                    texts[0],
                    if half {
                        "小船靠岸。"
                    } else {
                        "小靠岸。"
                    }
                );
                let current = [Chapter {
                    id: ch,
                    level: 1,
                    paragraphs: old
                        .iter()
                        .zip(&texts)
                        .map(|(o, &text)| Paragraph { id: o.id, text })
                        .collect(),
                }];
                let versions = || VersionInput {
                    previous: Edition {
                        book: id,
                        manuscript,
                        grant: &a,
                        chapters: &previous,
                    },
                    current: Edition {
                        book: id,
                        manuscript,
                        grant: &b,
                        chapters: &current,
                    },
                    baselines: Baselines::all(&previous),
                    lexicon: &lexicon,
                    harmless: &[],
                    largest_returns: &largest,
                    facts: (&[], &[]),
                    products: &[],
                };
                let handoff = p.prepare_version(versions()).unwrap();
                if let Some(obsolete) = receipt {
                    assert!(
                        p.prepare_version(versions())
                            .unwrap()
                            .recorded(obsolete)
                            .is_err()
                    );
                }
                let now = handoff.expected();
                receipt = Some(now);
                let saved = handoff.recorded(now).unwrap();
                assert!(saved.request(now, &[]).is_err());
                assert_eq!(
                    saved.request(now, &[Scope::Chapter(ch)]).unwrap().version(),
                    b.version
                );
                assert_eq!(p.questions().len(), left);
                if half {
                    use ai7_reading::returned::{Answer, Decision, Impact, ManualAnswer};
                    let response = p
                        .questions()
                        .iter()
                        .find(|q| matches!(q.issue(), Issue::Check(Impact::Response(0))))
                        .unwrap()
                        .clone();
                    let note = p
                        .questions()
                        .iter()
                        .find(|q| matches!(q.issue(), Issue::Comment(_)))
                        .unwrap()
                        .clone();
                    assert!(p.confirm_response(&note, ManualAnswer::Kept).is_err());
                    assert!(
                        p.confirm_response(
                            &response,
                            ManualAnswer::Other(ai7_reading::returned::At {
                                paragraph: 0,
                                range: ai7_text::TextRange::new(1, 2)
                            })
                        )
                        .is_err()
                    );
                    p.confirm_response(&response, ManualAnswer::Kept).unwrap();
                    assert!(
                        matches!(p.decisions().last(),Some(Decision::Response{mark,answer:ManualAnswer::Kept}) if Some(*mark)==case.ledger[0].mark)
                    );
                    assert_eq!(p.report().responses[0].answer, Answer::Unsure);
                    assert_eq!(p.questions().len(), n);
                    assert_eq!(p.operations(), 2);
                    assert_eq!(p.recommend_version(), 1 + left > 10);
                    assert!(p.confirm_response(&response, ManualAnswer::Done).is_err());
                    assert_eq!(p.draft_texts()[0], "小船靠岸。");
                    assert!(
                        p.prepare_version(versions())
                            .unwrap()
                            .recorded(now)
                            .is_err()
                    );
                }
                assert_eq!(draft.texts()[0], "小船靠岸。");
            }
        });
    }
}

#[test]
fn a_missing_decisive_result_is_not_proved_by_the_unchanged_digest() {
    edition(None, |p, b| {
        let ch = &b.before.chapters[0];
        let mut basis = b.evidence.clone();
        basis.keys.read[1].read = Seen::Result {
            result: ResultRef::Artifact {
                artifact: "parent".into(),
            },
            digest: text_digest("上游"),
        };
        let mut key = super::novels::work_keys(
            b.before.grant,
            ch.id,
            ch.paragraphs[5],
            &basis,
            ai7_protocol::work::order::Work::BuildArchive {},
        );
        let count = key.keys.read.len();
        key.keys
            .read
            .retain(|v| !matches!(v.read, Seen::Result { .. }));
        assert_eq!(key.keys.read.len() + 1, count);
        b.evidence = key;
        let products = [b.product(&b.evidence)];
        assert_ne!(
            p.prepare_version(b.inputs(&products)).unwrap().review()[0].status,
            Status::Reusable
        );
    });
}

#[test]
fn two_equally_incomplete_input_tables_are_not_evidence() {
    edition(None, |p, b| {
        for fault in 0..7 {
            let mut key = b.evidence.clone();
            match fault {
                0 => {
                    key.keys.read.remove(1);
                }
                1 => {
                    key.keys.read[2] = key.keys.read[1].clone();
                }
                2 => {
                    key.keys.read[3].read = key.keys.read[1].read.clone();
                }
                3 => {
                    // 不得把漏交的决定性材料藏到本应记录文档用途的位置。
                    key.keys.result.decisive[2] = key.keys.result.decisive[3];
                    key.keys.send.inputs[2] = key.keys.result.decisive[2];
                }
                4 => {
                    key.keys.send.spans[0].to.offset -= 1;
                }
                5 => {
                    key.keys.read[3].read = Seen::Brief {
                        digest: text_digest("误用另一份简报"),
                    };
                }
                _ => {
                    let tail = key.keys.result.decisive.len();
                    key.keys.result.decisive.push(text_digest("缺失的增量依据"));
                    key.keys
                        .send
                        .inputs
                        .insert(tail, key.keys.result.decisive[tail]);
                }
            }
            let mut product = b.product(&key);
            product.previous = Some(key.clone());
            assert_eq!(
                p.prepare_version(b.inputs(&[product])).unwrap().review()[0].status,
                Status::Unchecked(Reason::Basis),
                "{fault}"
            );
        }
    });
}

#[test]
fn a_rules_digest_does_not_replace_missing_skill_versions() {
    edition(None, |p, b| {
        let mut key = b.evidence.clone();
        let skill = text_digest("skill 1");
        assert!(key.keys.result.versions.remove(&skill));
        assert!(key.keys.send.versions.remove(&skill));
        assert!(!key.keys.result.versions.is_empty());
        let mut row = b.product(&key);
        row.previous = Some(key.clone());
        assert_eq!(
            p.prepare_version(b.inputs(&[row])).unwrap().review()[0].status,
            Status::Unchecked(Reason::Basis)
        );
    });
}

#[test]
fn each_edition_must_reproduce_the_real_order_including_its_skill_list_and_batch_mode() {
    use ai7_runtime::gate::{Para, Question, Via};
    edition(None, |p, b| {
        let para = b.before.chapters[0].paragraphs[5];
        let draft = [Para {
            id: para.id,
            text: text_digest(para.text),
            len: ai7_text::utf16_len(para.text),
        }];
        let via = Via {
            provider: "test",
            line: "test",
            model: "test",
        };
        let build = |proof: &Proof| {
            let request = Question {
                order: &proof.order,
                draft: &draft,
                spans: &proof.window,
                read: &proof.inputs,
                update: None,
                versions: &proof.skills,
                rules: &proof.rules,
                vote: proof.vote,
            };
            if proof.batch {
                request.batch_keys(&via)
            } else {
                request.keys(&via)
            }
            .unwrap()
        };
        let good = [b.product(&b.evidence)];
        let receipt = p.prepare_version(b.inputs(&good)).unwrap().expected();
        for i in 0..10 {
            let mut basis = b.evidence.clone();
            match i {
                0 => {
                    basis.batch = true;
                    basis.keys = build(&basis);
                }
                1 => {
                    basis.skills.clear();
                    basis.keys = build(&basis);
                }
                2 => {
                    basis.rules.clear();
                }
                3 => {
                    basis.skills.insert(text_digest("另有技能"));
                }
                4 => {
                    basis.batch = true;
                }
                5 => {
                    basis.inputs.pop();
                }
                6 => {
                    basis.order.asked = Some("再问一处".into());
                }
                7 => {
                    basis.keys.purpose.push_str("-old");
                }
                8 => {
                    basis.keys.series.push_str("-old");
                }
                _ => {
                    basis.window.clear();
                }
            }
            let mut product = b.product(&basis);
            product.previous = Some(basis);
            let both = [product];
            let plan = p.prepare_version(b.inputs(&both)).unwrap();
            assert_eq!(plan.review()[0].status == Status::Reusable, i == 0, "{i}");
            assert!(plan.recorded(receipt).is_err());
        }
        // 换了发送通道不改变这件事本身。
        let mut other = b.evidence.clone();
        other.keys.send.provider = "另一家".into();
        other.keys.send.model = "新模型".into();
        other.keys.send.line = "备用".into();
        let products = [b.product(&other)];
        assert_eq!(
            p.prepare_version(b.inputs(&products)).unwrap().review()[0].status,
            Status::Reusable
        );
    })
}

#[test]
fn a_key_does_not_authorize_text_outside_the_original_order() {
    use ai7_protocol::work::order::{Span, Spot};
    use ai7_runtime::gate::{Para, Question, Via};
    edition(None, |p, b| {
        let ch = &b.before.chapters[0];
        let para = ch.paragraphs[5];
        let span = |i: usize, start, end| Span {
            from: Spot {
                paragraph: ch.paragraphs[i].id,
                offset: start,
            },
            to: Spot {
                paragraph: ch.paragraphs[i].id,
                offset: end,
            },
        };
        let original = b.product(&b.evidence);
        let receipt = p.prepare_version(b.inputs(&[original])).unwrap().expected();
        for old in [false, true] {
            for permitted in [
                vec![],
                vec![span(4, 0, 116)],
                vec![span(5, 1, 116)],
                vec![span(5, 0, 115)],
                vec![span(5, 0, 70), span(5, 71, 116)],
                vec![span(5, 116, 0)],
                vec![span(5, 0, 117)],
            ] {
                let mut product = b.product(&b.evidence);
                let proof = if old {
                    product.previous.as_mut()
                } else {
                    product.current.as_mut()
                }
                .unwrap();
                proof.order.spans = permitted;
                let items = [product];
                let plan = p.prepare_version(b.inputs(&items)).unwrap();
                assert_eq!(plan.review()[0].status, Status::Unchecked(Reason::Basis));
                assert!(plan.recorded(receipt).is_err());
            }
        }
        // 工单只读第六段。以相邻两段的空白边界表示时，实际所读文字和工单键相同。
        let mut across = b.evidence.clone();
        across.window = vec![Span {
            from: span(4, 116, 116).from,
            to: span(6, 0, 0).to,
        }];
        let products = [b.product(&across)];
        assert_eq!(
            p.prepare_version(b.inputs(&products)).unwrap().review()[0].status,
            Status::Reusable
        );

        let mut proof = b.evidence.clone();
        proof.window = vec![span(5, 21, 95)];
        let draft = [Para {
            id: para.id,
            text: text_digest(para.text),
            len: 116,
        }];
        proof.keys = Question {
            order: &proof.order,
            draft: &draft,
            spans: &proof.window,
            read: &proof.inputs,
            update: None,
            versions: &proof.skills,
            rules: &proof.rules,
            vote: proof.vote,
        }
        .keys(&Via {
            provider: "test",
            line: "test",
            model: "test",
        })
        .unwrap();
        for permitted in [
            vec![span(5, 0, 116)],
            vec![span(5, 40, 100), span(5, 0, 40)],
            vec![span(5, 0, 55), span(5, 20, 95)],
            vec![Span {
                from: span(4, 22, 40).from,
                to: span(6, 0, 12).to,
            }],
        ] {
            proof.order.spans = permitted;
            let mut product = b.product(&proof);
            product.previous = Some(proof.clone());
            let items = [product];
            let plan = p.prepare_version(b.inputs(&items)).unwrap();
            assert_eq!(plan.review()[0].status, Status::Reusable);
        }
    });
}

#[test]
fn a_receipt_is_bound_to_the_actual_source_and_export_signers() {
    edition(None, |p, b| {
        let old = &b.before.chapters[0].paragraphs;
        let words = old.iter().map(|s| s.text).collect::<Vec<_>>();
        let mut case = Case::new(&words);
        case.ids = old.iter().map(|s| s.id).collect();
        case.old_chapters = vec![chapter(1, 0..old.len())];
        case.new_chapters = case.old_chapters.clone();
        let products = [b.product(&b.evidence)];
        let receipt = p.prepare_version(b.inputs(&products)).unwrap().expected();
        for variant in 0..3 {
            let mut content = words.iter().map(|s| vec![t(s)]).collect::<Vec<_>>();
            if variant == 1 {
                let (left, right) = words[5].split_at(12);
                content[5] = vec![t(left), t(right)];
            }
            if variant == 2 {
                case.signers.push("另一位编辑".into());
            }
            let file = document(&content, vec![]);
            with_book(&case, &file, |was, draft| {
                let second = preview(&case, was, draft);
                assert_eq!(p.draft_texts(), second.draft_texts());
                let plan = second.prepare_version(b.inputs(&products)).unwrap();
                assert_eq!(plan.recorded(receipt).is_ok(), variant == 0, "{variant}");
            });
        }
    });
}

#[test]
fn an_unanchored_manuscript_finding_cannot_use_just_its_unchanged_window() {
    for change in [None, Some(10)] {
        edition(change, |p, b| {
            b.evidence.order.target = Target::Manuscript {
                manuscript: b.before.manuscript,
            };
            b.evidence = rebuilt(b, &b.evidence);
            b.conclusion.paragraphs.clear();
            let products = [b.product(&b.evidence)];
            let plan = p.prepare_version(b.inputs(&products)).unwrap();
            assert_eq!(
                plan.review()[0].status == Status::Reusable,
                change.is_none()
            );
        });
    }
}

#[test]
fn an_unchecked_result_must_not_duplicate_its_chapter_when_reads_are_missing() {
    edition(None, |p, b| {
        b.conclusion.paragraphs.clear();
        let ch = b.before.chapters[0].id;
        let mut key = b.evidence.clone();
        key.keys.read.clear();
        key.keys.result.target = Target::Manuscript {
            manuscript: b.before.manuscript,
        };
        key.keys.send.target = key.keys.result.target;
        for target in [Target::Chapter { chapter: ch }, key.keys.result.target] {
            key.order.target = target;
            let mut row = b.product(&key);
            row.previous = Some(key.clone());
            let choice = Scope::Result(row.result.clone());
            let items = [row];
            let plan = p.prepare_version(b.inputs(&items)).unwrap();
            assert_ne!(plan.review()[0].status, Status::Reusable);
            let receipt = plan.expected();
            let saved = plan.recorded(receipt).unwrap();
            assert!(
                saved
                    .request(receipt, std::slice::from_ref(&choice))
                    .is_ok()
            );
            assert!(matches!(
                saved.request(receipt, &[Scope::Chapter(ch), choice]),
                Err(ReviewError::InvalidScope)
            ));
        }
    });
}

/// 旧窗首尾两段在新稿里都没了，中间还在的段照样算这项结果读过的地方。
#[test]
fn a_result_still_overlaps_what_survives_inside_its_deleted_endpoints() {
    let text: Vec<String> = (0..12)
        .map(|i| {
            (0..116)
                .map(|j| char::from_u32(0x4e00 + i * 116 + j).unwrap())
                .collect()
        })
        .collect();
    // 旧稿三章各四段，每段 116 字。依次是窗口首尾、删去的段、应当冲突的章。
    let all = |a: usize, b: usize| ((a, 0), (b, 116));
    for (window, removed, overlaps) in [
        (all(4, 6), vec![4, 6], vec![1]),
        (all(2, 5), vec![2, 5], vec![0, 1]),
        (all(2, 9), vec![2, 9], vec![0, 1, 2]),
        (all(3, 5), vec![3, 5], vec![1]),
        (all(4, 6), vec![4, 5, 6], vec![]),
        (all(5, 5), vec![5], vec![]),
        // 段尾起、段首止都没读到那一段的字，不牵连它所在的章。
        (((3, 116), (4, 116)), vec![], vec![1]),
        (((4, 0), (8, 0)), vec![], vec![1]),
        (((3, 116), (8, 0)), vec![5], vec![1]),
        (((3, 115), (4, 1)), vec![], vec![0, 1]),
        (((3, 116), (8, 1)), vec![4, 7], vec![1, 2]),
        (((3, 116), (4, 0)), vec![], vec![]),
    ] {
        let old: Vec<_> = text.iter().map(String::as_str).collect();
        let mut case = Case::new(&old);
        case.old_chapters = (0..3)
            .map(|c| chapter(c + 1, c as usize * 4..(c as usize + 1) * 4))
            .collect();
        let kept: Vec<_> = (0..12).filter(|i| !removed.contains(i)).collect();
        let mut at = 0;
        case.new_chapters = (0..3)
            .map(|c| {
                let n = kept.iter().filter(|&&i| i / 4 == c as usize).count();
                at += n;
                chapter(c + 1, at - n..at)
            })
            .collect();
        let file = document(
            &kept.iter().map(|&i| vec![t(&text[i])]).collect::<Vec<_>>(),
            vec![],
        );
        let ids: Vec<_> = (0..3).map(|_| ChapterId::random()).collect();
        let (book, manuscript) = (BookId::random(), ManuscriptId::random());
        let (old_grant, new_grant) = (grant(book), grant(book));
        with_book(&case, &file, |was, draft| {
            let p = preview(&case, was, draft);
            assert!(p.questions().is_empty(), "{window:?} {removed:?}");
            let layout = |which: &[usize]| -> Vec<Chapter<'_>> {
                (0..3)
                    .map(|c| Chapter {
                        id: ids[c],
                        level: 1,
                        paragraphs: which
                            .iter()
                            .filter(|&&i| i / 4 == c)
                            .map(|&i| Paragraph {
                                id: was[i].id,
                                text: was[i].text,
                            })
                            .collect(),
                    })
                    .collect()
            };
            let previous = layout(&(0..12).collect::<Vec<_>>());
            let current = layout(&kept);
            let side = |grant, chapters| Edition {
                book,
                manuscript,
                grant,
                chapters,
            };
            let mut key = keys(&old_grant, ids[1], previous[1].paragraphs[1]);
            let whole = Target::Manuscript { manuscript };
            key.order.target = whole;
            key.keys.result.target = whole;
            key.keys.send.target = whole;
            // 旧记录缺输入表，结论也没写段和章，只剩当时的窗口可查。
            key.keys.read.clear();
            key.inputs.clear();
            let mut span = key.window[0];
            let (from, to) = window;
            (span.from.paragraph, span.from.offset) = (was[from.0].id, from.1);
            (span.to.paragraph, span.to.offset) = (was[to.0].id, to.1);
            key.window = vec![span];
            key.order.spans = vec![span];
            key.keys.send.spans = vec![span];
            let result = ResultRef::Artifact {
                artifact: "whole".into(),
            };
            let conclusion = Conclusion::new(7, ConclusionKind::Finding);
            let products = [Product {
                result: result.clone(),
                digest: text_digest("旧产物"),
                conclusion: &conclusion,
                previous: Some(key),
                current: None,
            }];
            let lexicon = Lexicon::new(Vec::<String>::new());
            let largest = Default::default();
            let plan = p
                .prepare_version(VersionInput {
                    previous: side(&old_grant, &previous),
                    current: side(&new_grant, &current),
                    baselines: Baselines::all(&previous),
                    lexicon: &lexicon,
                    harmless: &[],
                    largest_returns: &largest,
                    facts: (&[], &[]),
                    products: &products,
                })
                .unwrap();
            let receipt = plan.expected();
            let saved = plan.recorded(receipt).unwrap();
            let one = Scope::Result(result);
            assert!(saved.request(receipt, std::slice::from_ref(&one)).is_ok());
            for (c, &id) in ids.iter().enumerate() {
                let both = saved.request(receipt, &[Scope::Chapter(id), one.clone()]);
                assert_eq!(
                    matches!(both, Err(ReviewError::InvalidScope)),
                    overlaps.contains(&c),
                    "{window:?} {removed:?} 第 {c} 章"
                );
            }
        });
    }
}
