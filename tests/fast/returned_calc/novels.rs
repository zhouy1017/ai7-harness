//! 已知换字、漏字和标点的实书返稿。每条建议的定位、处置和正文分别验。
use super::support::*;
use crate::text::novels::each_book;
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{Answer, At, HeldId, Place, Span};
use ai7_text::TextRange;

#[test]
fn novels_keep_marked_quotes_and_recognize_restored_text() {
    each_book(|label, original, variant, changes, daily| {
        let mut checked = 0;
        for c in changes.iter().take(if daily { 2 } else { changes.len() }) {
            let i = c.paragraph;
            let (start, end) = (i.saturating_sub(2), (i + 3).min(original.len()));
            let paragraph = i - start;
            let before = variant[i];
            let after = original[i];
            let mut case = Case::new(&variant[start..end]);
            let id = case.ids[paragraph];
            let (expected, source) = c.stable(after, before);
            let held_id = MarkId::random();
            case.held.push(held(
                held_id,
                Span {
                    paragraph: id,
                    range: source,
                    quote: source.slice(before).unwrap().to_owned(),
                },
            ));
            let mark = MarkId::random();
            let from = TextRange::new(0, c.changed.start)
                .slice(before)
                .unwrap()
                .chars()
                .count();
            case.ledger.push(suggested(
                mark,
                id,
                before,
                from,
                c.changed.slice(before).unwrap(),
                c.original.slice(after).unwrap(),
            ));
            // 两个交回版本。一个真的照建议恢复，另一个原封未动。
            for (paragraphs, answer, range, quote) in [
                (original, Answer::Done, c.original, expected),
                (variant, Answer::Kept, c.changed, source),
            ] {
                let draft = paragraphs[start..end]
                    .iter()
                    .map(|s| vec![t(s)])
                    .collect::<Vec<_>>();
                let (report, text) = case.run(&document(&draft, vec![]));
                assert!(
                    text == paragraphs[start..end],
                    "{label} 第 {i} 段返稿正文被改写"
                );
                assert_eq!(report.held.len(), 1);
                assert_eq!(report.held[0].id, HeldId::Mark(held_id));
                assert!(
                    report.held[0].place
                        == Place::Kept(At {
                            paragraph,
                            range: quote
                        }),
                    "{label} 第 {i} 段旧标记位置"
                );
                assert_eq!(report.responses.len(), 1);
                let actual = &report.responses[0];
                assert!(
                    actual.mark == mark && actual.answer == answer,
                    "{label} 第 {i} 段应为 {answer:?}"
                );
                assert_eq!(
                    actual.at,
                    Some(At { paragraph, range }),
                    "{label} 第 {i} 段"
                );
                checked += 1;
            }
        }
        println!("NOVEL returned {label} {checked}");
    });
}

fn draft(case: &Case, text: &[&str]) -> ai7_reading::returned::Report {
    let pieces = text.iter().map(|s| vec![t(s)]).collect::<Vec<_>>();
    let (report, body) = case.run(&document(&pieces, vec![]));
    assert!(body == text, "运行返稿不能改变任何一段正文");
    report
}

fn chapter_ranges(book: &[&str]) -> (Vec<std::ops::Range<usize>>, bool) {
    // 只取有显式章回标题的连续区间，避开目录。没有三个可用章回的作品
    // 另以测试调用方给出的分界验证，不把人为分段记成识别出了目录。
    let heading = |s: &str| {
        let Some(label) = s.trim_start().strip_prefix('第') else {
            return false;
        };
        let mut count = 0;
        for c in label.chars() {
            if c.is_ascii_digit() || "一二三四五六七八九十百千〇零廿".contains(c) {
                count += 1;
            } else {
                return count > 0 && "回章节卷節".contains(c);
            }
        }
        false
    };
    let mut starts: Vec<_> = book
        .iter()
        .enumerate()
        .filter_map(|(i, s)| heading(s).then_some(i))
        .collect();
    starts.push(book.len());
    let spans: Vec<_> = starts
        .windows(2)
        .map(|r| r[0]..r[1])
        .filter(|r| {
            (6..=300).contains(&r.len())
                && book[r.clone()]
                    .iter()
                    .any(|s| s.chars().filter(|x| x.is_alphanumeric()).take(48).count() == 48)
        })
        .take(3)
        .collect();
    if spans.len() == 3 {
        return (spans, true);
    }
    let n = book.len() / 3;
    (
        (0..3)
            .map(|i| {
                let start = (i * n..(i + 1) * n - 8)
                    .find(|&x| {
                        book[x]
                            .chars()
                            .filter(|v| v.is_alphanumeric())
                            .take(48)
                            .count()
                            == 48
                    })
                    .unwrap();
                start..start + 8
            })
            .collect(),
        false,
    )
}

#[test]
fn changed_chapters_travel_with_their_marks() {
    use ai7_reading::returned::{Chapter, ChapterKind};
    each_book(|label, _, book, _, _| {
        let (windows, real) = chapter_ranges(book);
        let old: Vec<_> = windows
            .iter()
            .flat_map(|v| book[v.clone()].iter().copied())
            .collect();
        let mut case = Case::new(&old);
        let mut at = 0;
        for index in [0, 1, 2] {
            let end = at + windows[index].len();
            case.old_chapters.push(Chapter {
                number: Some(index as u32 + 1),
                volume: 0,
                paragraphs: at..end,
            });
            at = end;
        }
        let offset = windows[0].len();
        let mut new = old.clone();
        new.rotate_left(offset);
        at = 0;
        for &idx in &[1, 2, 0] {
            let end = at + windows[idx].len();
            case.new_chapters.push(Chapter {
                number: Some(idx as u32 + 1),
                volume: 0,
                paragraphs: at..end,
            });
            at = end;
        }
        let p = (0..offset)
            .find(|&n| {
                old[n]
                    .chars()
                    .filter(|v| v.is_alphanumeric())
                    .take(48)
                    .count()
                    == 48
            })
            .unwrap();
        let target = old.len() - offset + p;
        let revised = old[p].to_owned() + "补记。";
        new[target] = &revised;
        let mark = MarkId::random();
        let quote = old[p].chars().take(12).collect::<String>();
        let source = span(case.ids[p], old[p], &quote);
        let range = source.range;
        case.held.push(held(mark, source));
        let report = draft(&case, &new);
        let actual: Vec<_> = report
            .chapters
            .iter()
            .map(|c| (c.old, c.new, c.kind, c.moved))
            .collect();
        assert_eq!(
            actual,
            [
                (Some(0), Some(2), ChapterKind::Changed, true),
                (Some(1), Some(0), ChapterKind::Same, false),
                (Some(2), Some(1), ChapterKind::Same, false)
            ],
            "{label}"
        );
        assert_eq!(
            report.held[0].place,
            Place::Kept(At {
                paragraph: target,
                range
            }),
            "{label}"
        );
        println!("NOVEL chapters {label} 3 {}", if real { 3 } else { 0 });
    });
}

#[test]
fn real_paragraphs_keep_one_mark_through_edits_or_ask_for_its_place() {
    use ai7_text::utf16_len;
    each_book(|label, _, book, _, daily| {
        let parts = if daily { 1 } else { 10 };
        let mut counts = [0; 3];
        for part in 0..parts {
            let mut lines = vec![];
            for &s in &book[part * book.len() / parts..(part + 1) * book.len() / parts] {
                if s.chars().filter(|c| c.is_alphanumeric()).take(48).count() == 48
                    && !lines.contains(&s)
                {
                    lines.push(s);
                    if lines.len() == 6 {
                        break;
                    }
                }
            }
            assert_eq!(lines.len(), 6);
            let text = lines[1];
            let cut = text.char_indices().nth(text.chars().count() / 2).unwrap().0;
            let (front, back) = text.split_at(cut);
            let n = utf16_len(front);
            let first = front.chars().take(8).collect::<String>();
            let range = TextRange::new(0, utf16_len(&first));
            let run = |next: &[&str], from: TextRange| {
                let mut case = Case::new(&lines);
                let mark = MarkId::random();
                case.held.push(held(
                    mark,
                    Span {
                        paragraph: case.ids[1],
                        range: from,
                        quote: from.slice(text).unwrap().to_owned(),
                    },
                ));
                let report = draft(&case, next);
                assert_eq!(report.held[0].id, HeldId::Mark(mark));
                report.held[0].place
            };
            let mut split = lines.clone();
            split.splice(1..2, [front, back]);
            let after = TextRange::new(n, n + utf16_len(&back.chars().take(8).collect::<String>()));
            assert_eq!(
                run(&split, after),
                Place::Kept(At {
                    paragraph: 2,
                    range: TextRange::new(0, after.end - n)
                }),
                "{label} 拆段 {part}"
            );
            let through = TextRange::new(0, utf16_len(text));
            assert!(
                matches!(run(&split, through), Place::Relocate { .. }),
                "{label} 跨段 {part}"
            );
            let mut join = lines.clone();
            let together = format!("{}{text}", lines[0]);
            join.splice(0..2, [together.as_str()]);
            let prior = utf16_len(lines[0]);
            assert_eq!(
                run(&join, range),
                Place::Kept(At {
                    paragraph: 0,
                    range: TextRange::new(prior, prior + range.end)
                }),
                "{label} 合段 {part}"
            );
            let mut gone = lines.clone();
            gone.remove(1);
            assert_eq!(run(&gone, range), Place::Gone, "{label} 删段 {part}");
            let copies = [
                format!("另见{}", lines[0]),
                format!("参考{text}"),
                format!("附记{}", lines[2]),
            ];
            gone.extend(copies.iter().map(String::as_str));
            assert!(
                matches!(run(&gone, range), Place::Relocate { .. }),
                "{label} 副本 {part}"
            );
            // 同一条替换建议，作者可能另改、删原件或只留下有前缀的摘录。
            let mut case = Case::new(&lines);
            let mark = MarkId::random();
            let quote = back.chars().next().unwrap().to_string();
            let mut distinct = ["甲", "乙", "丙", "丁", "戊"].into_iter().filter(|&x| {
                !front.ends_with(x)
                    && !back[..quote.len()].contains(x)
                    && !back[quote.len()..].starts_with(x)
            });
            let proposal = distinct.next().unwrap();
            let typed = distinct.next().unwrap();
            case.ledger.push(suggested(
                mark,
                case.ids[1],
                text,
                front.chars().count(),
                &quote,
                proposal,
            ));
            let mut changed = lines.clone();
            let altered = format!("{front}{typed}{}", &back[quote.len()..]);
            changed[1] = &altered;
            let answer = draft(&case, &changed);
            assert_eq!(answer.responses.len(), 1);
            let response = &answer.responses[0];
            assert!(
                response.mark == mark
                    && matches!(&response.answer,Answer::Other{was,suggested,now} if was==&quote && suggested==proposal && now==typed),
                "{label} 另改 {part}"
            );
            assert_eq!(
                response.at,
                Some(At {
                    paragraph: 1,
                    range: TextRange::new(n, n + utf16_len(typed))
                })
            );
            let missing = draft(&case, &gone[..5]);
            assert!(
                matches!(missing.responses.as_slice(),[r] if r.mark==mark && r.answer==Answer::Gone),
                "{label} 删原段 {part}"
            );
            let duplicate = draft(&case, &gone);
            assert!(
                matches!(duplicate.responses.as_slice(),[r] if r.mark==mark && r.answer==Answer::Unsure && r.at.is_none()),
                "{label} 原件与摘录 {part}"
            );
            counts[0] += 2;
            counts[1] += 2;
            counts[2] += 1;
        }
        println!(
            "NOVEL handling {label} {} {} {} {} {parts}",
            counts.iter().sum::<usize>(),
            counts[0],
            counts[1],
            counts[2]
        );
    });
}

// 只计答案中明确植入的漏字。每处同一本导出账，分别交回四种正文。
// INSERTIONS 版本 分母 正确 待核 误认 正文差异 照补正确 未补正确 平写正确 修订正确
#[test]
fn missing_words_have_four_distinct_returns() {
    use ai7_text::utf16_len;
    each_book(|label, original, variant, changes, daily| {
        let mut right = [0usize; 4];
        let (mut total, mut unsure, mut wrong, mut different) = (0, 0, 0, 0);
        for c in changes
            .iter()
            .filter(|c| c.changed.start == c.changed.end && c.original.start < c.original.end)
            .take(if daily { 2 } else { changes.len() })
        {
            let i = c.paragraph;
            let old = variant[i];
            let proposal = c.original.slice(original[i]).unwrap();
            let left = TextRange::new(0, c.changed.start).slice(old).unwrap();
            let right_side = TextRange::new(c.changed.end, utf16_len(old))
                .slice(old)
                .unwrap();
            let start = i.saturating_sub(2);
            let end = (i + 3).min(variant.len());
            let paragraph = i - start;
            let mut case = Case::new(&variant[start..end]);
            let mark = MarkId::random();
            let id = case.ids[paragraph];
            let sent = comment(531, EDITOR, "补漏字〔93〕");
            let mut row = suggested(mark, id, old, left.chars().count(), "", proposal);
            row.comment = noted(mark, id, &sent).comment;
            case.ledger.push(row);
            let typed = ["另补", "增写", "新填"]
                .into_iter()
                .find(|s| !s.contains(proposal) && !proposal.contains(s))
                .unwrap();
            for (kind, word) in [proposal, "", typed, typed].into_iter().enumerate() {
                let mut pieces: Vec<_> = variant[start..end].iter().map(|s| vec![t(s)]).collect();
                let middle = if kind == 3 {
                    ins("作者", word)
                } else {
                    t(word)
                };
                pieces[paragraph] = vec![
                    t(left),
                    Piece::Start(0),
                    middle,
                    Piece::End(0),
                    t(right_side),
                ];
                let (report, body) = case.run(&document(&pieces, vec![sent.clone()]));
                let expected = format!("{left}{word}{right_side}");
                let mut all = variant[start..end].to_vec();
                all[paragraph] = &expected;
                different += usize::from(body != all);
                let answer = match kind {
                    0 => Answer::Done,
                    1 => Answer::Kept,
                    _ => Answer::Other {
                        was: String::new(),
                        suggested: proposal.into(),
                        now: word.into(),
                    },
                };
                let at = At {
                    paragraph,
                    range: TextRange::new(c.changed.start, c.changed.start + utf16_len(word)),
                };
                total += 1;
                match report.responses.as_slice() {
                    [r] if r.mark == mark && r.answer == answer && r.at == Some(at) => {
                        right[kind] += 1
                    }
                    [r] if r.mark == mark && r.answer == Answer::Unsure && r.at.is_none() => {
                        unsure += 1
                    }
                    _ => wrong += 1,
                }
            }
        }
        println!(
            "INSERTIONS {label} {total} {} {unsure} {wrong} {different} {} {} {} {}",
            right.iter().sum::<usize>(),
            right[0],
            right[1],
            right[2],
            right[3]
        );
        assert_eq!((wrong, different, unsure), (0, 0, 0), "{label}");
    });
}
