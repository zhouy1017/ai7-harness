//! 用实书段落复现原件和重抄本的竞争，只输出段号。
use super::{LinkKind, each_book, pair};

/// 每组在公版改稿上选互不相同的长段。改动保留在内存里，断言只报序号。
fn excerpts(mut check: impl FnMut(&str, usize, &[&str])) {
    each_book(|label, _, book, _, daily| {
        let mut seen = std::collections::HashSet::new();
        let rows: Vec<_> = book
            .iter()
            .copied()
            .filter(|line| {
                line.chars()
                    .filter(|c| c.is_alphanumeric())
                    .take(40)
                    .count()
                    == 40
                    && seen.insert(*line)
            })
            .collect();
        assert!(rows.len() >= 110, "{label}");
        for n in 0..if daily { 1 } else { 10 } {
            let start = (rows.len() - 110) * n / 9;
            check(label, n, &rows[start..start + 110]);
        }
    });
}

#[test]
fn excerpts_changed_original_competes_with_a_verbatim_copy() {
    excerpts(|book, part, excerpt| {
        let old = &excerpt[..24];
        let line = old[6];
        let width = line.chars().count() * 3 / 10;
        let continuous: String = line
            .chars()
            .take(6)
            .chain("替代内容".chars())
            .chain(line.chars().skip(6 + width))
            .collect();
        let spread: String = line
            .chars()
            .enumerate()
            .map(|(i, c)| if i % 3 == 1 { '勘' } else { c })
            .collect();
        for rewritten in [continuous.as_str(), spread.as_str()] {
            for at in [1, 6, 7, 21] {
                let mut new = old.to_vec();
                new[6] = rewritten;
                new.insert(at, line);
                let here = 6 + usize::from(at <= 6);
                for back in [false, true] {
                    let p = if back {
                        pair(&new, old)
                    } else {
                        pair(old, &new)
                    };
                    let l = p
                        .links()
                        .iter()
                        .find(|l| {
                            if back {
                                l.new.contains(&6)
                            } else {
                                l.old.contains(&6)
                            }
                        })
                        .unwrap();
                    let (one, many) = if back {
                        (&l.new, &l.old)
                    } else {
                        (&l.old, &l.new)
                    };
                    assert!(
                        l.kind == LinkKind::Unclear
                            && one == &[6]
                            && many.len() == 2
                            && many.contains(&here)
                            && many.contains(&at),
                        "{book} {part} {at} {back} {l:?}"
                    );
                    assert_eq!(p.heir(if back { at } else { 6 }), None);
                }
            }
        }
        // 原处换成无关的文字，不能仅凭两侧相邻就留下本无竞争的搬段。
        let mut other = old.to_vec();
        other[6] = excerpt[50];
        other.insert(21, line);
        assert_eq!(pair(old, &other).heir(6), Some(21), "{book} {part}");
    });
}

#[test]
fn excerpts_gaps_in_both_copies_do_not_grant_identity() {
    excerpts(|book, part, excerpt| {
        let old = &excerpt[..24];
        let mut order: Vec<_> = (0..24).map(|i| (i, false)).collect();
        order.splice(21..21, (4..14).map(|i| (i, true)));
        for (body, copy) in [
            (&[8][..], &[][..]),
            (&[6, 8, 10, 12], &[7, 11]),
            (&[6, 9, 10], &[7, 11]),
        ] {
            let kept: Vec<_> = order
                .iter()
                .copied()
                .filter(|&(i, c)| !(if c { copy } else { body }).contains(&i))
                .collect();
            let new: Vec<_> = kept.iter().map(|&(i, _)| old[i]).collect();
            for back in [false, true] {
                let p = if back {
                    pair(&new, old)
                } else {
                    pair(old, &new)
                };
                for i in 0..24 {
                    let l = p
                        .links()
                        .iter()
                        .find(|l| {
                            if back {
                                l.new.contains(&i)
                            } else {
                                l.old.contains(&i)
                            }
                        })
                        .unwrap();
                    let (one, many) = if back {
                        (&l.new, &l.old)
                    } else {
                        (&l.old, &l.new)
                    };
                    let home = kept.iter().position(|&v| v == (i, false));
                    assert!(
                        one == &[i]
                            && many.iter().all(|&j| kept[j].0 == i)
                            && home.is_none_or(|j| many.contains(&j)),
                        "{book} {part} {back} {i} {l:?}"
                    );
                    if l.kind != LinkKind::Unclear {
                        assert!(
                            home.is_some_and(|j| many == &[j]),
                            "{book} {part} {back} {i} {l:?}"
                        );
                    }
                    if !(4..14).contains(&i) {
                        assert_eq!(l.kind, LinkKind::Same);
                    }
                }
            }
        }
        let intact: Vec<_> = order.iter().map(|&(i, _)| old[i]).collect();
        let p = pair(old, &intact);
        for i in 0..24 {
            assert_eq!(
                p.heir(i),
                Some(i + usize::from(i >= 21) * 10),
                "{book} {part}"
            );
        }
    });
}

#[test]
fn excerpts_distinguish_scattered_moves_and_a_digest() {
    excerpts(|book, part, old| {
        let from: Vec<_> = (4..66).step_by(7).collect();
        let tagged: Vec<_> = from.iter().map(|&i| format!("另录{}", old[i])).collect();
        // 真搬走的段落散在原文里，原稿其余段落全在。
        let mut moved: Vec<_> = (0..old.len())
            .filter(|i| !from.contains(i))
            .map(|i| old[i])
            .collect();
        let start = moved.len();
        moved.extend(tagged.iter().map(String::as_str));
        let p = pair(old, &moved);
        for (j, &i) in from.iter().enumerate() {
            assert_eq!(p.heir(i), Some(start + j), "{book} {part} {i}");
        }
        // 大幅删节中只剩两组摘录，无法证明保留下来的那一组是原件。
        let mut sparse: Vec<_> = (1..old.len()).step_by(7).map(|i| old[i]).collect();
        sparse.splice(11..11, tagged.iter().map(String::as_str));
        let p = pair(old, &sparse);
        for (j, &i) in from.iter().enumerate() {
            let l = p.links().iter().find(|l| l.old.contains(&i)).unwrap();
            assert!(
                l.kind == LinkKind::Unclear && l.old.contains(&i) && l.new == [11 + j],
                "{book} {part} {i} {l:?}"
            );
            // 原书同一段话可能又在邻段被整段引用，仍须逐一证明每个候选确有重文。
            assert_eq!(p.heir(i), None);
            assert!(l.old.len() <= 2);
            for &k in l.old.iter().filter(|&&k| k != i) {
                let letters = |s: &str| {
                    s.chars()
                        .filter(|c| c.is_alphanumeric())
                        .collect::<String>()
                };
                let (a, b) = (letters(old[i]), letters(old[k]));
                let retained = ai7_text::retained_chars(&a, &[&b])[0];
                assert!(
                    retained * 100 >= 80 * a.chars().count().min(b.chars().count()),
                    "{book} {part} {i} {k}"
                );
            }
        }
    });
}

/// 大量删节中真的搬走两段，各补了不同的过渡词。单凭删节和段首加字
/// 不能把没有重复的两处段落也当成一列摘录。
#[test]
fn excerpts_two_edited_moves_are_not_a_list() {
    excerpts(|book, part, old| {
        let first = format!("一、{}", old[4]);
        let second = format!("后来又说，{}", old[11]);
        let mut new: Vec<_> = (1..old.len()).step_by(7).map(|i| old[i]).collect();
        new.splice(11..11, [first.as_str(), second.as_str()]);
        let p = pair(old, &new);
        let q = pair(&new, old);
        for (i, j) in [(4, 11), (11, 12)] {
            assert_eq!(p.heir(i), Some(j), "{book} {part} {i}");
            assert_eq!(q.heir(j), Some(i), "{book} {part} {i}");
        }
    });
}

/// 即使改写处拆成了两段，也不能把原件交给书后整段的复制件。
#[test]
fn excerpts_original_split_and_copied() {
    excerpts(|book, part, excerpt| {
        let old = &excerpt[..24];
        let line = old[6];
        let mut letters = 0;
        let rewritten: String = line
            .chars()
            .map(|ch| {
                if ch.is_alphanumeric() {
                    letters += 1;
                    if letters % 4 == 1 {
                        return '改';
                    }
                }
                ch
            })
            .collect();
        let split = rewritten
            .char_indices()
            .filter(|(_, c)| c.is_alphanumeric())
            .nth(letters / 2)
            .unwrap()
            .0;
        let mut new = old.to_vec();
        new.splice(6..7, [&rewritten[..split], &rewritten[split..]]);
        new.insert(21, line);
        for back in [false, true] {
            let p = if back {
                pair(&new, old)
            } else {
                pair(old, &new)
            };
            let l = p
                .links()
                .iter()
                .find(|l| {
                    if back {
                        l.new.contains(&6)
                    } else {
                        l.old.contains(&6)
                    }
                })
                .unwrap();
            let (one, many) = if back {
                (&l.new, &l.old)
            } else {
                (&l.old, &l.new)
            };
            assert!(
                l.kind == LinkKind::Unclear && one == &[6] && many == &[6, 7, 21],
                "{book} {part} {back} {l:?}"
            );
        }
    });
}

/// 重抄本恰好紧贴正文的另一端，不能拿这一边的邻居替它证明身份。
#[test]
fn excerpts_copy_beside_the_original_has_no_extra_authority() {
    excerpts(|book, part, ex| {
        let old = &ex[..36];
        for at in [10, 21] {
            let mut order: Vec<_> = (0..old.len()).map(|i| (i, false)).collect();
            order.splice(at..at, (10..21).map(|i| (i, true)));
            order.retain(|&r| r != (14, false));
            let new: Vec<_> = order.iter().map(|&(i, _)| old[i]).collect();
            let p = pair(old, &new);
            let l = p.links().iter().find(|l| l.old.contains(&14)).unwrap();
            assert!(
                l.kind == LinkKind::Unclear && l.new.iter().any(|&j| order[j] == (14, true)),
                "{book} {part} {at} {l:?}"
            );
            assert_eq!(p.heir(14), None);
        }
    });
}

/// 几处真搬段加字数量相同，但引语不同，且没有另一份原件。
#[test]
fn excerpts_different_introductions_are_not_a_digest() {
    excerpts(|book, part, old| {
        let tags = ["甲说", "乙问", "丙答", "丁叹"];
        for count in [3, 4] {
            let lines: Vec<_> = tags
                .iter()
                .take(count)
                .zip([4, 11, 18, 25])
                .map(|(tag, i)| format!("{tag}{}", old[i]))
                .collect();
            let mut new: Vec<_> = (1..old.len()).step_by(7).map(|i| old[i]).collect();
            new.splice(11..11, lines.iter().map(String::as_str));
            let p = pair(old, &new);
            let q = pair(&new, old);
            for (i, j) in [(4, 11), (11, 12), (18, 13), (25, 14)]
                .into_iter()
                .take(count)
            {
                assert_eq!(p.heir(i), Some(j), "{book} {part} {i}");
                assert_eq!(q.heir(j), Some(i), "{book} {part} {i}");
            }
        }
    });
}

/// 整块重抄后贴回原段之间，或删去原件的第一行。
#[test]
fn excerpts_copy_pasted_inside_the_source() {
    excerpts(|book, part, text| {
        let old = &text[..24];
        for (start, at, missing) in [(4, 9, 9), (4, 9, 10), (6, 10, 6), (6, 21, 6), (6, 0, 6)] {
            let mut order: Vec<_> = (0..old.len()).map(|i| (i, false)).collect();
            order.splice(at..at, (start..14).map(|i| (i, true)));
            order.retain(|&row| row != (missing, false));
            let new: Vec<_> = order.iter().map(|&(i, _)| old[i]).collect();
            for back in [false, true] {
                let p = if back {
                    pair(&new, old)
                } else {
                    pair(old, &new)
                };
                for l in p.links() {
                    let (one, more) = if back {
                        (&l.new, &l.old)
                    } else {
                        (&l.old, &l.new)
                    };
                    let [i] = one.as_slice() else {
                        assert!(one.is_empty());
                        continue;
                    };
                    if *i == missing {
                        assert!(
                            l.kind == LinkKind::Unclear
                                && more.iter().all(|&j| order[j].0 == missing),
                            "{book} {part} {at} {missing} {back} {l:?}"
                        );
                    } else {
                        let home = order.iter().position(|&r| r == (*i, false)).unwrap();
                        assert!(
                            more.contains(&home)
                                && (l.kind == LinkKind::Unclear || more == &[home]),
                            "{book} {part} {at} {missing} {back} {l:?}"
                        );
                    }
                    if !(start..14).contains(i) {
                        assert_eq!(l.kind, LinkKind::Same);
                    }
                }
            }
        }
    });
}

/// 两份紧挨着，删掉首尾的原段后，可能与仅复制了中间几行的稿子逐字相同。
/// 纯文本不可猜哪份才是原件；未参与的远段则仍可自动认回。
#[test]
fn adjacent_copies_do_not_transfer_the_originals_marks() {
    excerpts(|book, part, text| {
        let old = &text[..24];
        for (at, gone) in [
            (4, 5),
            (4, 9),
            (4, 13),
            (5, 4),
            (5, 12),
            (6, 4),
            (12, 13),
            (13, 13),
            (14, 4),
            (14, 9),
        ] {
            let mut order: Vec<_> = (0..old.len()).map(|i| (i, false)).collect();
            order.splice(at..at, (4..14).map(|i| (i, true)));
            order.retain(|&r| r != (gone, false));
            let new: Vec<_> = order.iter().map(|&(i, _)| old[i]).collect();
            for (p, back) in [(pair(old, &new), false), (pair(&new, old), true)] {
                for i in 0..old.len() {
                    let l = p
                        .links()
                        .iter()
                        .find(|l| {
                            if back {
                                l.new.contains(&i)
                            } else {
                                l.old.contains(&i)
                            }
                        })
                        .unwrap();
                    let (one, many) = if back {
                        (&l.new, &l.old)
                    } else {
                        (&l.old, &l.new)
                    };
                    let home = order.iter().position(|&r| r == (i, false));
                    assert!(
                        one == &[i]
                            && !many.is_empty()
                            && many.iter().all(|&j| order[j].0 == i)
                            && home.is_none_or(|j| many.contains(&j))
                            && (l.kind == LinkKind::Unclear || home.is_some_and(|j| many == &[j])),
                        "{book} {part} {at} {gone} {back} {i} {l:?}"
                    );
                    if !(3..15).contains(&i) {
                        assert_eq!(l.kind, LinkKind::Same);
                    }
                }
            }
        }
    });
}

/// 删节稿首或稿尾后，重抄本恰好排回原来的段号，不能据此认回。
#[test]
fn shortening_one_end_does_not_grant_authority_to_a_copy() {
    excerpts(|book, part, text| {
        let mut old = text[..30].to_vec();
        let mut new = text[10..30].to_vec();
        new.splice(10..10, text[10..20].iter().copied());
        new[4] = text[50];
        for i in [14, 15] {
            for (p, back) in [(pair(&old, &new), false), (pair(&new, &old), true)] {
                let l = p
                    .links()
                    .iter()
                    .find(|l| {
                        if back {
                            l.new.contains(&i)
                        } else {
                            l.old.contains(&i)
                        }
                    })
                    .unwrap();
                assert!(
                    l.kind == LinkKind::Unclear && l.old == [i] && l.new == [i],
                    "{book} {part} {i} {back} {l:?}"
                );
                assert_eq!(p.heir(i), None);
            }
            old.reverse();
            new.reverse();
        }
    });
}

/// 两段一起改写，重抄本在书末，两个位置都要保留，且问题按段分开。
#[test]
fn consecutive_edits_do_not_confirm_the_copy() {
    excerpts(|book, part, text| {
        let old = &text[..24];
        let restated: Vec<String> = old[6..8]
            .iter()
            .map(|s| {
                s.chars()
                    .enumerate()
                    .map(|(i, c)| {
                        if i % 3 == 1 && c.is_alphanumeric() {
                            '改'
                        } else {
                            c
                        }
                    })
                    .collect()
            })
            .collect();
        let mut new = old.to_vec();
        new.splice(6..8, restated.iter().map(String::as_str));
        new.extend_from_slice(&old[6..8]);
        let p = pair(old, &new);
        for i in [6, 7] {
            let l = p.links().iter().find(|l| l.old.contains(&i)).unwrap();
            assert!(
                l.kind == LinkKind::Unclear && l.old == [i] && l.new == [i, i + 18],
                "{book} {part} {i} {l:?}"
            );
        }
    });
}

/// 一整块抄到书末，正文两段改写，中间一段删除。改过的各有两处候选，
/// 删掉的一段只剩副本，三处都不能凭同文继承原标记。
#[test]
fn a_deletion_between_rewrites_does_not_confirm_the_copy() {
    excerpts(|book, part, text| {
        let old = &text[..24];
        let edit = |s: &str| {
            s.chars()
                .enumerate()
                .map(|(i, c)| {
                    if i % 3 == 1 && c.is_alphanumeric() {
                        '改'
                    } else {
                        c
                    }
                })
                .collect::<String>()
        };
        let a = edit(old[6]);
        let b = edit(old[8]);
        let mut new = old.to_vec();
        new.splice(6..9, [a.as_str(), b.as_str()]);
        new.extend_from_slice(&old[6..9]);
        for (p, back) in [(pair(old, &new), false), (pair(&new, old), true)] {
            for (i, choices) in [(6, &[6, 23][..]), (7, &[24][..]), (8, &[7, 25][..])] {
                let one = &[i][..];
                let (from, to) = if back { (choices, one) } else { (one, choices) };
                assert!(
                    p.links()
                        .iter()
                        .any(|l| l.kind == LinkKind::Unclear && l.old == from && l.new == to),
                    "{book} {part} {back} {i}"
                );
                for &k in from {
                    assert_eq!(p.heir(k), None);
                }
            }
        }

        // 删后另插一段，不能因两稿段数一样把旧段交给书末重抄本。
        new.insert(7, "新增的交接说明，仅供本次核对使用。");
        for (p, back) in [(pair(old, &new), false), (pair(&new, old), true)] {
            for (i, choices) in [(6, &[6, 24][..]), (7, &[25][..]), (8, &[8, 26][..])] {
                let one = &[i][..];
                let (from, to) = if back { (choices, one) } else { (one, choices) };
                assert!(
                    p.links()
                        .iter()
                        .any(|l| l.kind == LinkKind::Unclear && l.old == from && l.new == to),
                    "{book} {part} {back} {i}"
                );
                for &k in from {
                    assert_eq!(p.heir(k), None);
                }
            }
            assert!(
                p.links().iter().any(|l| if back {
                    l.kind == LinkKind::Removed && l.old == [7]
                } else {
                    l.kind == LinkKind::Added && l.new == [7]
                }),
                "{book} {part} {back}"
            );
        }

        // 公版正文的首九个字另起为短对白。夹删一段后，两边的
        // 改写仍可相互印证，不能因一侧不足十二字就改认书末抄本。
        for short in [6, 8] {
            let words = old[short]
                .chars()
                .filter(|c| c.is_alphanumeric())
                .take(9)
                .collect::<String>();
            let mut source = old.to_vec();
            source[short] = &words;
            let (left, right) = (edit(source[6]), edit(source[8]));
            let mut changed = source.clone();
            changed.splice(6..9, [left.as_str(), right.as_str()]);
            changed.extend_from_slice(&source[6..9]);
            for (p, back) in [
                (pair(&source, &changed), false),
                (pair(&changed, &source), true),
            ] {
                for (i, choices) in [(6, &[6, 23][..]), (7, &[24][..]), (8, &[7, 25][..])] {
                    let one = &[i][..];
                    let (from, to) = if back { (choices, one) } else { (one, choices) };
                    assert!(
                        p.links()
                            .iter()
                            .any(|l| l.kind == LinkKind::Unclear && l.old == from && l.new == to),
                        "{book} {part} {short} {i} {back}"
                    );
                    for &k in from {
                        assert_eq!(p.heir(k), None);
                    }
                }
            }
        }
    });
}
