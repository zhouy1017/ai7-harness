//! 日常跑小段；开发集逐本跑完整稿件。答案只供断言，导出账和正文不给配对函数泄漏答案。
use super::super::support::*;
use super::{
    chapter, preview,
    versions::{grant, keys},
    with_book,
};
use crate::text::novels::each_book;
use ai7_archive::{Baselines, Chapter, Conclusion, ConclusionKind, Paragraph};
use ai7_protocol::work::order::{Target, Work};
use ai7_protocol::{
    ids::{BookId, ChapterId, ManuscriptId, MarkId},
    work::inputs::ResultRef,
};
use ai7_reading::returned::{
    Answer, At, Issue, Place, Preview, Span,
    versions::{Edition, Product, Proof, Scope, Status, VersionInput},
};
use ai7_runtime::gate::text_digest;
use ai7_text::{Lexicon, TextRange};

// 走真实工单的两把键计算，只构造输入，不连服务。
pub(super) fn work_keys(
    grant: &ai7_protocol::work::order::Grant,
    chapter: ChapterId,
    paragraph: Paragraph<'_>,
    basis: &Proof,
    work: Work,
) -> Proof {
    build_keys(
        grant,
        Target::Chapter { chapter },
        paragraph,
        &[basis.keys.read[1].clone(), basis.keys.read[3].clone()],
        work,
    )
}

pub(super) fn build_keys(
    grant: &ai7_protocol::work::order::Grant,
    target: Target,
    paragraph: Paragraph<'_>,
    extra: &[ai7_protocol::work::inputs::Input],
    work: Work,
) -> Proof {
    use ai7_protocol::{
        ids::TaskId,
        work::{
            keys::Vote,
            order::{OrderKey, Span as OrderSpan, Spot, WorkOrder},
            terms::Channel,
        },
    };
    use ai7_runtime::gate::{Para, Question, Via};
    let from = Spot {
        paragraph: paragraph.id,
        offset: 0,
    };
    let to = Spot {
        paragraph: paragraph.id,
        offset: ai7_text::utf16_len(paragraph.text),
    };
    let order = WorkOrder {
        format: Default::default(),
        task: TaskId::random(),
        key: OrderKey("check-1".into()),
        depends_on: vec![],
        why: "核对这段涉及的材料".into(),
        asked: work.standard().map(|_| "请核对本段用词".to_string()),
        work,
        channel: Channel::Internal,
        document: None,
        target,
        spans: vec![OrderSpan { from, to }],
        grant: grant.clone(),
        steps: vec![],
    };
    let para = Para {
        id: paragraph.id,
        text: text_digest(paragraph.text),
        len: to.offset,
    };
    let skills = [text_digest("skill 1")].into();
    let rules = [text_digest("r1")].into();
    let keys = Question {
        order: &order,
        draft: &[para],
        spans: &order.spans,
        // 规则、简报和正文之外的说明。工单有审阅标准时由 gate 补入标准与编辑原话。
        read: extra,
        update: None,
        versions: &skills,
        rules: &rules,
        vote: Vote::FIRST,
    }
    .keys(&Via {
        provider: "test",
        line: "test",
        model: "test",
    })
    .unwrap();
    Proof {
        window: order.spans.clone(),
        order,
        keys,
        inputs: extra.to_vec(),
        skills,
        rules,
        vote: Vote::FIRST,
        batch: false,
    }
}

/// 版本交接使用模拟的审阅记录，逐条对照已知的修改位置，不读或生成任何模型内容。
fn check_version(p: &Preview<'_>, case: &Case, sites: &[usize]) -> (usize, usize) {
    let book = BookId::random();
    let manuscript = ManuscriptId::random();
    let chapter = ChapterId::random();
    let a = grant(book);
    let b = grant(book);
    let old = [Chapter {
        id: chapter,
        level: 1,
        paragraphs: case
            .ids
            .iter()
            .zip(&case.old)
            .map(|(&id, s)| Paragraph { id, text: s })
            .collect(),
    }];
    let texts = p.draft_texts();
    let new = [Chapter {
        id: chapter,
        level: 1,
        paragraphs: case
            .ids
            .iter()
            .zip(&texts)
            .map(|(&id, &text)| Paragraph { id, text })
            .collect(),
    }];
    let before = Edition {
        book,
        manuscript,
        grant: &a,
        chapters: &old,
    };
    let after = Edition {
        book,
        manuscript,
        grant: &b,
        chapters: &new,
    };
    let evidence: Vec<_> = sites
        .iter()
        .map(|&i| {
            let basis = keys(&a, chapter, old[0].paragraphs[i]);
            (
                work_keys(
                    &a,
                    chapter,
                    old[0].paragraphs[i],
                    &basis,
                    Work::BuildArchive {},
                ),
                work_keys(
                    &b,
                    chapter,
                    new[0].paragraphs[i],
                    &basis,
                    Work::BuildArchive {},
                ),
            )
        })
        .collect();
    let items: Vec<_> = sites
        .iter()
        .enumerate()
        .map(|(k, &i)| {
            let mut c = Conclusion::new(k as u64, ConclusionKind::Finding);
            c.paragraphs.push(case.ids[i]);
            c
        })
        .collect();
    let products: Vec<_> = evidence
        .into_iter()
        .enumerate()
        .map(|(i, key)| Product {
            result: ResultRef::Artifact {
                artifact: format!("local-{i}"),
            },
            digest: text_digest(&format!("record-{i}")),
            conclusion: &items[i],
            previous: Some(key.0),
            current: Some(key.1),
        })
        .collect();
    let lexicon = Lexicon::new(Vec::<String>::new());
    let largest = Default::default();
    let transfer = p
        .prepare_version(VersionInput {
            previous: before,
            current: after,
            baselines: Baselines::all(&old),
            lexicon: &lexicon,
            harmless: &[],
            largest_returns: &largest,
            facts: (&[], &[]),
            products: &products,
        })
        .unwrap();
    let mut reused = 0;
    assert_eq!(transfer.review().len(), sites.len());
    for (entry, &i) in transfer.review().iter().zip(sites) {
        let neighbours = i.saturating_sub(1)..(i + 2).min(texts.len());
        let eligible = neighbours.into_iter().all(|k| texts[k] == case.old[k]);
        assert_eq!(
            entry.status == Status::Reusable,
            eligible,
            "第 {i} 段复用依据不符"
        );
        if eligible {
            reused += 1;
        }
    }
    let receipt = transfer.expected();
    let saved = transfer.recorded(receipt).unwrap();
    assert!(saved.request(receipt, &[]).is_err());
    if let Some(one) = saved.review().iter().find(|e| e.status != Status::Reusable) {
        let selected = [Scope::Result(one.result.clone())];
        let request = saved.request(receipt, &selected).unwrap();
        assert_eq!(request.scopes(), selected);
        assert_eq!(request.version(), b.version);
    }
    (reused, sites.len() - reused)
}

#[test]
fn ordinary_returns_measure_actual_questions_operations_and_unreviewed_work() {
    each_book(|label, original, variant, changes, daily| {
        // 普通返稿：按登记的改字、漏字、标点等位置逐一提建议。每三处两处照改，一处保留。
        let range = if daily {
            let i = changes[0].paragraph;
            i.saturating_sub(3)..(i + 4).min(variant.len())
        } else {
            0..variant.len()
        };
        let mut case = Case::new(&variant[range.clone()]);
        let mut text = variant[range.clone()].to_vec();
        case.old_chapters = vec![chapter(1, 0..text.len())];
        case.new_chapters = case.old_chapters.clone();
        let mut sites = vec![];
        let mut expected = vec![];
        for (n, c) in changes.iter().enumerate() {
            let at = c.paragraph;
            if !range.contains(&at) {
                continue;
            }
            let i = at - range.start;
            sites.push(i);
            let id = case.ids[i];
            let accepted = n % 3 != 0;
            if accepted {
                text[i] = original[at];
            }
            let (o, v) = c.stable(original[at], variant[at]);
            case.held.push(held(
                MarkId::random(),
                Span {
                    paragraph: id,
                    range: v,
                    quote: v.slice(variant[at]).unwrap().into(),
                },
            ));
            let from = TextRange::new(0, c.changed.start)
                .slice(variant[at])
                .unwrap()
                .chars()
                .count();
            let m = MarkId::random();
            case.ledger.push(suggested(
                m,
                id,
                variant[at],
                from,
                c.changed.slice(variant[at]).unwrap(),
                c.original.slice(original[at]).unwrap(),
            ));
            let (answer, position, quote) = if accepted {
                (Answer::Done, c.original, o)
            } else {
                (Answer::Kept, c.changed, v)
            };
            expected.push((
                m,
                answer,
                Some(At {
                    paragraph: i,
                    range: position,
                }),
                Place::Kept(At {
                    paragraph: i,
                    range: quote,
                }),
            ));
        }
        let file = document(&text.iter().map(|s| vec![t(s)]).collect::<Vec<_>>(), vec![]);
        with_book(&case, &file, |old, draft| {
            let mut p = preview(&case, old, draft);
            assert!(p.ready() && p.draft_texts() == text);
            let questions = p.questions().len();
            let recommended = p.recommend_version();
            while let Some(q) = p.questions().first().cloned() {
                let Issue::Origin { old, new } = q.issue() else {
                    break;
                };
                let i = old[0];
                assert!(new.contains(&i), "真实位置未列入候选");
                p.match_paragraphs(&q, &[i], &[i]).unwrap();
            }
            let report = p.report();
            assert_eq!(report.responses.len(), expected.len());
            assert_eq!(report.held.len(), expected.len());
            for ((m, answer, at, place), (r, h)) in expected
                .iter()
                .zip(report.responses.iter().zip(&report.held))
            {
                assert!(
                    r.mark == *m && r.answer == *answer && r.at == *at && h.place == *place,
                    "{label} 位置或回应不符"
                );
            }
            assert_eq!(p.questions().len(), 0);
            assert!(p.operations() <= 10 && !recommended && !p.recommend_version());
            let (reused, unchecked) = check_version(&p, &case, &sites);
            println!(
                "NOVEL ordinary {label} {} {questions} {} {} {reused} {unchecked} {} 0 0",
                expected.len(),
                p.operations(),
                p.questions().len(),
                u8::from(recommended)
            );
        });
        if !daily {
            mixed_book(label, case, &text, &sites, &expected);
        }
    });
}

/// 每本取等序的长段做“原处改写、异章保留同文”压力对照。章界由试验给出，
/// 不计入普通整本返稿的操作数。独立答案是原处，三枚标记分别圈首、中、末。
#[test]
fn copied_columns_are_measured_separately_from_ordinary_returns() {
    each_book(|label, _, book, _, daily| {
        let n = if daily { 3 } else { 12 };
        let mut seen = std::collections::HashSet::new();
        let mut source = Vec::new();
        let start = if label.ends_with("-v2") {
            book.len() / 2
        } else {
            0
        };
        for &s in book[start..].iter().chain(&book[..start]) {
            if s.chars().filter(|c| c.is_alphanumeric()).take(72).count() != 72 || !seen.insert(s) {
                continue;
            }
            source.push(s);
            if source.len() == n + 4 {
                break;
            }
        }
        assert_eq!(source.len(), n + 4);
        let mut case = Case::new(&source);
        case.old_chapters = vec![chapter(2, 0..n + 2), chapter(9, n + 2..n + 4)];
        case.new_chapters = vec![chapter(2, 0..n + 2), chapter(9, n + 2..2 * n + 4)];
        let mut text = case.old.clone();
        let mut wanted = Vec::new();
        for i in 1..=n {
            let chars: Vec<_> = source[i].chars().collect();
            let mut edited = chars.clone();
            for (k, c) in edited.iter_mut().enumerate() {
                if k % 4 == 0 && c.is_alphanumeric() && c.len_utf16() == 1 {
                    *c = if *c == '星' { '辰' } else { '星' };
                }
            }
            text[i] = edited.iter().collect();
            for j in [1, chars.len() / 8 * 4 + 1, (chars.len() / 4 - 1) * 4 + 1] {
                let start = chars[..j].iter().map(|c| c.len_utf16() as u32).sum::<u32>();
                let end = start
                    + chars[j..j + 3]
                        .iter()
                        .map(|c| c.len_utf16() as u32)
                        .sum::<u32>();
                let range = TextRange::new(start, end);
                let at = Span {
                    paragraph: case.ids[i],
                    range,
                    quote: range.slice(source[i]).unwrap().to_string(),
                };
                case.held.push(held(MarkId::random(), at));
                wanted.push(Place::Kept(At {
                    paragraph: i,
                    range,
                }));
            }
        }
        text.splice(n + 3..n + 3, case.old[1..=n].iter().cloned());
        let file = document(&text.iter().map(|s| vec![t(s)]).collect::<Vec<_>>(), vec![]);
        with_book(&case, &file, |old, draft| {
            let mut p = preview(&case, old, draft);
            let questions = p.questions().len();
            assert!(p.draft_texts().iter().zip(&text).all(|(&a, b)| a == b));
            assert_eq!(p.report().held.len(), wanted.len());
            for (h, expected) in p.report().held.iter().zip(&wanted) {
                assert!(
                    matches!(h.place, Place::Relocate { .. }) || h.place == *expected,
                    "{label} 标记错接抄本"
                );
            }
            while let Some(q) = p.questions().first().cloned() {
                match q.issue() {
                    Issue::Copies { old, alternatives } => {
                        let which = alternatives
                            .iter()
                            .position(|r| r == old)
                            .expect("改写列在候选中");
                        p.choose_copy(&q, which).unwrap();
                    }
                    Issue::Origin { old, new } => {
                        let i = old[0];
                        assert!(new.contains(&i), "{label} 真去向缺失");
                        p.match_paragraphs(&q, &[i], &[i]).unwrap();
                    }
                    Issue::Check(ai7_reading::returned::Impact::Held(i)) => {
                        let Place::Kept(at) = wanted[*i] else {
                            unreachable!()
                        };
                        p.locate(&q, at).unwrap();
                    }
                    _ => panic!("多出无关问题"),
                }
            }
            assert!(
                p.report()
                    .held
                    .iter()
                    .zip(&wanted)
                    .all(|(h, e)| h.place == *e)
            );
            assert!((1..=n).all(|i| p.pairing().heir(i) == Some(i)));
            assert_eq!(
                (questions, p.operations(), p.questions().len()),
                (1, 1, 0),
                "{label}"
            );
            println!(
                "NOVEL column {label} {n} {} {questions} {} {} 0 0",
                wanted.len(),
                p.operations(),
                p.questions().len()
            );
        })
    });
}

/// 每个独立的同号异文都要单独问。十处继续手动对回，十一处模拟选择另存，保留待核。
#[test]
fn changed_notes_count_separately_and_do_not_force_an_update() {
    each_book(|label, _, book, _, _| {
        let n = if label.ends_with("-v2") { 11 } else { 10 };
        let source: Vec<_> = book
            .iter()
            .copied()
            .skip(if n == 11 { book.len() / 2 } else { 0 })
            .filter(|s| s.chars().take(18).count() == 18)
            .take(n)
            .collect();
        assert_eq!(source.len(), n);
        let mut case = Case::new(&source);
        case.old_chapters = vec![chapter(1, 0..n)];
        case.new_chapters = case.old_chapters.clone();
        let mut notes = vec![];
        let mut content = vec![];
        let mut marks = vec![];
        for (i, &s) in source.iter().enumerate() {
            let k = (i + 1) as u32;
            let mark = MarkId::random();
            marks.push(mark);
            let initial = comment(k, EDITOR, &format!("核对这段的出处〔{k}〕"));
            case.ledger.push(noted(mark, case.ids[i], &initial));
            notes.push(comment(k, EDITOR, &format!("核对这段的出处及年代〔{k}〕")));
            content.push(vec![Piece::Start(i), t(s), Piece::End(i)]);
        }
        let file = document(&content, notes);
        with_book(&case, &file, |old, draft| {
            let mut p = preview(&case, old, draft);
            assert_eq!(p.questions().len(), n, "{label}");
            assert_eq!(p.recommend_version(), n > 10);
            for (i, q) in p.questions().iter().enumerate() {
                assert_eq!(q.issue(), &Issue::Comment(i));
                assert!(
                    matches!(&p.report().comments[i],ai7_reading::returned::CommentFate::Unsettled{candidates,..} if candidates==&[(marks[i],None)])
                );
            }
            if n == 10 {
                while let Some(q) = p.questions().first().cloned() {
                    let &Issue::Comment(i) = q.issue() else {
                        unreachable!()
                    };
                    assert!(p.confirm_comment(&q, marks[(i + 1) % n], None).is_err());
                    p.confirm_comment(&q, marks[i], None).unwrap();
                    assert!(
                        matches!(p.decisions().last(),Some(ai7_reading::returned::Decision::Comment{comment,mark,reply:None}) if *comment==i && *mark==marks[i])
                    );
                    assert!(p.confirm_comment(&q, marks[i], None).is_err());
                }
                assert_eq!(p.operations(), n);
                assert_eq!(p.questions().len(), 0);
                assert!(!p.recommend_version());
                assert!(p.unchecked().is_empty());
            } else {
                // 编辑另存后不选择任何重算项。未确认的批注保留原状。
                assert_eq!(check_version(&p, &case, &[]), (0, 0));
                assert_eq!((p.operations(), p.questions().len()), (0, n));
            }
            assert!(p.draft_texts() == source);
            println!(
                "NOVEL disputes {label} {n} {} {} {} 0 0",
                p.operations(),
                p.questions().len(),
                u8::from(p.recommend_version())
            );
        });
    });
}

/// 同一整本再做一轮。保留全部已登记的改动，把一段挪到另章，并在其他位置改写批注。
/// 段落位置只供编辑模拟与末尾逐项核销。配对不会拿到操作记录。
fn mixed_book(
    label: &str,
    mut case: Case,
    text: &[&str],
    sites: &[usize],
    expected: &[(MarkId, Answer, Option<At>, Place)],
) {
    let len = text.len();
    let cut = len / 2;
    let start = if label.ends_with("-v2") { cut / 2 } else { 2 };
    let stable = |i: usize| {
        !sites.contains(&i)
            && text[i]
                .chars()
                .filter(|c| c.is_alphanumeric())
                .take(20)
                .count()
                == 20
    };
    let moved = (start..cut - 2)
        .find(|&i| {
            (i - 1..=i + 1).all(stable) && text.iter().filter(|&&s| s == text[i]).count() == 1
        })
        .expect("有两侧旁证的独立段");
    let map = |i: usize| {
        if i == moved {
            len - 1
        } else {
            i - usize::from(i > moved)
        }
    };
    case.old_chapters = vec![chapter(2, 0..cut), chapter(9, cut..len)];
    case.new_chapters = vec![chapter(2, 0..cut - 1), chapter(9, cut - 1..len)];
    let mut content: Vec<_> = text.iter().map(|s| vec![t(s)]).collect();
    let n = 1 + sites.len() % 4;
    let mut comments = vec![];
    let mut targets = vec![];
    for (k, i) in (cut..len).filter(|&i| stable(i)).take(n).enumerate() {
        let code = k as u32 + 1;
        let m = MarkId::random();
        let note = comment(code, EDITOR, &format!("请核这里的称呼〔{code}〕"));
        case.ledger.push(noted(m, case.ids[i], &note));
        targets.push(m);
        comments.push(comment(
            code,
            EDITOR,
            &format!("请核这里及前文的称呼〔{code}〕"),
        ));
        content[i] = vec![Piece::Start(k), t(text[i]), Piece::End(k)];
    }
    assert_eq!(targets.len(), n);
    let whole = span(case.ids[moved], text[moved], text[moved]);
    for _ in 0..3 {
        case.held.push(held(MarkId::random(), whole.clone()));
    }
    let paragraph = content.remove(moved);
    content.push(paragraph);
    let file = document(&content, comments);
    with_book(&case, &file, |old, draft| {
        let mut p = preview(&case, old, draft);
        let questions = p.questions().len();
        assert!(p.ready() && !p.recommend_version());
        assert_eq!(questions, n + 1, "{label}");
        assert!(p.draft_texts().iter().enumerate().all(|(j, &s)| {
            let i = if j == len - 1 {
                moved
            } else {
                j + usize::from(j >= moved)
            };
            s == text[i]
        }));
        let q=p.questions().iter().find(|q|matches!(q.issue(),Issue::Origin{old,new} if old==&[moved]&&new.contains(&(len-1)))).expect("保留真挪动").clone();
        assert_eq!(q.affected().len(), 3);
        let note = p
            .questions()
            .iter()
            .find(|q| q.issue() == &Issue::Comment(0))
            .unwrap()
            .clone();
        assert!(p.confirm_comment(&note, targets[0], None).is_err());
        p.match_paragraphs(&q, &[moved], &[len - 1]).unwrap();
        assert_eq!(p.questions().len(), n);
        assert!(p.confirm_comment(&note, targets[0], None).is_err());
        for (k, m) in targets.iter().copied().enumerate() {
            let q = p.questions()[0].clone();
            assert_eq!(q.issue(), &Issue::Comment(k));
            p.confirm_comment(&q, m, None).unwrap();
        }
        let report = p.report();
        assert_eq!(report.responses.len(), expected.len());
        assert_eq!(report.held.len(), expected.len() + 3);
        let shift = |at: At| At {
            paragraph: map(at.paragraph),
            ..at
        };
        for (k, (m, answer, at, place)) in expected.iter().enumerate() {
            let r = &report.responses[k];
            let Place::Kept(location) = place else {
                unreachable!()
            };
            assert!(
                r.mark == *m
                    && r.answer == *answer
                    && r.at == at.map(shift)
                    && report.held[k].place == Place::Kept(shift(*location)),
                "{label} 第{k}项"
            );
        }
        assert!(report.held[expected.len()..].iter().all(|h| h.place
            == Place::Kept(At {
                paragraph: len - 1,
                range: whole.range
            })));
        assert!(p.questions().is_empty() && p.unchecked().is_empty() && !p.recommend_version());
        assert_eq!(p.operations(), n + 1);
        println!(
            "NOVEL mixed {label} {} {questions} {} {} {n} 0 0",
            expected.len(),
            p.operations(),
            p.questions().len()
        );
    });
}
