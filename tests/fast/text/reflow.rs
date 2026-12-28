//! 正文一个字没改，分隔符却连续增减。用原来的顺序和 UTF-16 落点验明真去向。
use ai7_text::{LinkKind, PositionError, TextRange, pair, utf16_len};

#[test]
fn missing_and_restored_breaks_also_cover_the_end_of_a_long_join() {
    let mut rows = vec!["同文也不能随便串号。"; 28];
    rows[1] = "";
    rows[14] = "一处有💡灯和e\u{301}组合字。";
    rows[27] = "全文的最后一个位置。";
    let whole = rows.concat();
    let packed = [whole.as_str()];
    let merged = pair(&rows, &packed);
    let split = pair(&packed, &rows);
    assert_eq!(merged.links()[0].kind, LinkKind::Merged);
    assert_eq!(split.links()[0].kind, LinkKind::Split);
    assert_eq!(merged.heir(0), Some(0));
    assert_eq!(merged.heir(27), None);
    assert_eq!(split.heir(0), Some(0));
    let mut at = 0;
    for (i, s) in rows.iter().enumerate() {
        if s.is_empty() {
            continue;
        }
        let end = at + utf16_len(s);
        let r = TextRange::new(0, end - at);
        let full = TextRange::new(at, end);
        assert_eq!(merged.locate(i, r).unwrap(), Some((0, full)));
        assert_eq!(split.locate(0, full).unwrap(), Some((i, r)));
        if i != 0 {
            assert_eq!(
                split.locate(0, TextRange::new(at - 1, at + 1)).unwrap(),
                None
            );
        }
        if i == 14 {
            for p in 0..=end - at + 1 {
                let a = TextRange::new(p, p);
                let b = TextRange::new(at + p, at + p);
                if p > 0 && p < end - at {
                    assert_eq!(split.locate(0, b).map(|x| x.unwrap().1), a.expand(s));
                }
            }
            assert_eq!(
                split.locate(0, TextRange::new(at + 4, at + 5)),
                Err(PositionError::SplitsSurrogate)
            );
            let r = TextRange::new(7, 8);
            let full = TextRange::new(at + 7, at + 9);
            assert_eq!(merged.locate(i, r).unwrap(), Some((0, full)));
            assert_eq!(
                split.locate(0, TextRange::new(at + 7, at + 8)).unwrap(),
                Some((i, TextRange::new(7, 9)))
            );
        }
        at = end;
    }
    assert_eq!(
        split.locate(0, TextRange::new(at + 1, at + 1)),
        Err(PositionError::OutOfBounds)
    );
    assert_eq!(
        split.locate(0, TextRange::new(9, 8)),
        Err(PositionError::Reversed)
    );
}

#[test]
fn edit_of_a_character_does_not_inherit_an_exact_join() {
    let rows = [
        "第一句在这里。",
        "第二句是这一行。",
        "第三段的字写下来。",
        "第四段的末尾。",
        "第五句还在。",
        "第六段正文。",
        "第七段还在。",
        "第八段还在。",
        "第九段最后一句。",
    ];
    let changed = rows.concat().replace("第一", "另有很长的一");
    let packed = [changed.as_str()];
    let p = pair(&rows, &packed);
    assert_ne!(
        p.locate(0, TextRange::new(0, 2)).unwrap(),
        Some((0, TextRange::new(0, 2)))
    );
}

#[test]
fn equal_counts_may_hide_both_a_join_and_a_split() {
    let a = [
        "甲",
        "乙",
        "丙",
        "丁",
        "戊",
        "己",
        "庚",
        "辛",
        "壬",
        "一二三四五六七八九",
    ];
    let b = [
        "甲乙丙丁戊己庚辛壬",
        "一",
        "二",
        "三",
        "四",
        "五",
        "六",
        "七",
        "八",
        "九",
    ];
    let p = pair(&a, &b);
    assert_eq!(p.links().len(), 2);
    assert_eq!(p.links()[0].kind, LinkKind::Merged);
    assert_eq!(p.links()[1].kind, LinkKind::Split);
    let r = TextRange::new(0, 1);
    let last = TextRange::new(8, 9);
    assert_eq!(p.locate(8, r).unwrap(), Some((0, last)));
    assert_eq!(p.locate(9, last).unwrap(), Some((9, r)));
    let blanks = [b[0], "", "", "", "", "", "", "", ""];
    assert_eq!(
        pair(&a[..9], &blanks).locate(8, r).unwrap(),
        Some((0, last))
    );
}

#[test]
fn a_shifted_paragraph_boundary_keeps_both_sources_in_the_candidate_set() {
    let a = ["不同章的开头", "甲乙", "丙丁", "另一章的结束"];
    let b = [a[0], "甲", "乙丙", "丁", a[3]];
    for rev in [false, true] {
        let p = if rev { pair(&b, &a) } else { pair(&a, &b) };
        assert_eq!(p.links().len(), 3, "{:?}", p.links());
        let l = &p.links()[1];
        assert_eq!(l.kind, LinkKind::Unclear);
        if rev {
            assert_eq!(l.old, [1, 2, 3]);
            assert_eq!(l.new, [1, 2])
        } else {
            assert_eq!(l.old, [1, 2]);
            assert_eq!(l.new, [1, 2, 3])
        }
        assert_eq!(p.heir(1), None);
        assert_eq!(p.locate(1, TextRange::new(0, 1)).unwrap(), None);
    }
}

#[test]
fn rewrapped_and_edited_text_keeps_the_shared_row_in_both_directions() {
    let a = [
        "卷首共同的文字",
        "船上还有几位老人尚未起身，坐在舱内静静地看着岸边。",
        "船夫把缆绳交给了等在岸上的人。",
        "末尾共同的文字",
    ];
    let b = [
        a[0],
        "船上还有几位客人尚未起身，坐在舱内静静地看着岸边。船夫把缆绳",
        "交给了等在河边的人。",
        a[3],
    ];
    for (before, after) in [(&a, &b), (&b, &a)] {
        let p = pair(before, after);
        let l = p.links().iter().find(|l| l.old.contains(&1)).unwrap();
        assert!(
            l.kind == LinkKind::Unclear && l.old == [1, 2] && l.new == [1, 2],
            "{:?}",
            p.links()
        );
        assert_eq!(p.heir(1), None);
        assert_eq!(p.heir(2), None);
        assert_eq!(p.heir(3), Some(3));
    }
}

#[test]
fn losing_breaks_and_changing_one_word_still_leaves_a_real_destination() {
    let paragraphs = (0..30)
        .map(|i| format!("第{i}日的记录，已经请王老师逐页核对过，请随时调阅。"))
        .collect::<Vec<_>>();
    let a: Vec<_> = paragraphs.iter().map(String::as_str).collect();
    let text = paragraphs.concat().replacen("王老师", "陈老师", 1);
    let b = ["补充的前言跟后面没有关系。", text.as_str()];
    for rev in [false, true] {
        let p = if rev { pair(&b, &a) } else { pair(&a, &b) };
        for i in 0..30 {
            let (from, to) = if rev { (1, i) } else { (i, 1) };
            let l = p.links().iter().find(|l| l.old.contains(&from)).unwrap();
            assert!(l.new.contains(&to), "{i} {rev} {l:?}");
            assert_eq!(l.kind, LinkKind::Unclear);
        }
        let intro = p
            .links()
            .iter()
            .find(|l| {
                if rev {
                    l.old.contains(&0)
                } else {
                    l.new.contains(&0)
                }
            })
            .unwrap();
        assert_eq!(
            intro.kind,
            if rev {
                LinkKind::Removed
            } else {
                LinkKind::Added
            }
        );
    }
}

#[test]
fn a_repeated_join_must_preserve_all_its_sources() {
    let a = [
        "云雀在小溪边的竹林上空盘旋了很久，直到傍晚才慢慢地回到老巢。",
        "到了第二天早上，队伍里的三位向导提出改走北边那条无人行走的小路。",
        "这时候山岗上的积雪已经融化大半，露出了淡黄色的岩石和稀疏的草木。",
        "他们将所有的东西妥善安放在车上，每人还随身携带了一小包路上的干粮。",
        "树林中间有一条很窄的石板小路，只有经常在这儿砍柴的老人知道。",
        "脚印向远处延伸，绕过几处黑色的泥潭，最后消失在山脚下的湖泊边缘。",
        "休息时有人在饭碗里盛了一点清水，准备留给走在后边的两个小孩。",
        "路旁的野花很快吸引了他们的注意，行进的速度也随之慢了下来。",
        "山的另一边有一片平坦的谷地，日落时分才能看见远处升起的炊烟。",
    ];
    let rows: Vec<_> = a
        .iter()
        .enumerate()
        .flat_map(|(n, s)| {
            [
                format!("第{n}篇第一节{s}"),
                format!("第{n}篇第二节{s}"),
                format!("第{n}篇第三节{s}"),
            ]
        })
        .collect();
    let a = rows.iter().map(String::as_str).collect::<Vec<_>>();
    let whole = a.concat();
    let edited = whole
        .replace("小溪", "河岸")
        .replace("很久", "许久")
        .replace("老巢", "巢穴");
    for (n, text) in [(21, &whole), (1, &edited)] {
        let b = vec![text.as_str(); n];
        for rev in [false, true] {
            let p = if rev { pair(&b, &a) } else { pair(&a, &b) };
            assert_eq!(p.links().len(), 1, "{n} {rev} {:?}", p.links());
            let l = &p.links()[0];
            assert_eq!(l.kind, LinkKind::Unclear);
            assert_eq!(l.old.len(), if rev { n } else { a.len() });
            assert_eq!(l.new.len(), if rev { a.len() } else { n });
        }
    }
}

/// 原件被拆散重排，又在正文多处插字。几段完整的原文仍然在，不能宣称全删。
#[test]
fn inserted_characters_and_reprinted_passages_do_not_hide_every_source() {
    let rows: Vec<_> = (0..36u32)
        .map(|i| {
            (0..64u32)
                .map(|k| char::from_u32(0x4e00 + 64 * i + k).unwrap())
                .collect::<String>()
        })
        .collect();
    let a = rows.iter().map(String::as_str).collect::<Vec<_>>();
    let joined = rows
        .iter()
        .map(|s| {
            let mut text = s.clone();
            for n in [54, 35, 13] {
                text.insert(3 * n, '某')
            }
            text
        })
        .collect::<String>();
    let b = vec![joined.as_str(); 12];
    for rev in [false, true] {
        let p = if rev { pair(&b, &a) } else { pair(&a, &b) };
        let l = &p.links()[0];
        assert_eq!(p.links().len(), 1, "{rev} {l:?}");
        assert_eq!(l.kind, LinkKind::Unclear);
        assert_eq!(l.old.len(), if rev { b.len() } else { a.len() });
        assert_eq!(l.new.len(), if rev { a.len() } else { b.len() });
    }
}

#[test]
fn long_join_with_a_new_period_keeps_the_short_final_row() {
    let parts = [
        "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉",
        "春暖花开",
        "夏日炎炎",
        "秋高气爽",
        "冬雪纷飞",
        "东风吹来",
        "西山日落",
        "北方大雁",
        "南边归鸟",
    ];
    let joined = parts.concat() + "。";
    for p in [pair(&parts, &[&joined]), pair(&[&joined], &parts)] {
        assert_eq!(p.links().len(), 1, "{:?}", p.links());
        let link = &p.links()[0];
        assert_eq!(link.kind, LinkKind::Unclear);
        assert_eq!(link.new.len().max(link.old.len()), parts.len());
    }
}

#[test]
fn a_local_edit_does_not_hide_a_real_crossing() {
    let old = ["甲乙丙丁戊己庚辛壬癸", "子丑寅卯辰巳午未申酉"];
    for (a, b) in [
        ("甲乙丙丁戊己庚辛", "壬癸子丑寅卯辰巳午未申酉戌"),
        ("甲乙丁戊己庚辛", "壬癸子丑寅卯辰巳午未申酉戌"),
        ("甲乙丙巳丁戊己庚辛", "壬癸子丑寅卯辰巳午未申酉"),
        ("甲乙丙丁戊己庚辛", "壬癸子丑寅卯辰巳午未酉"),
    ] {
        let new = [a, b];
        for p in [pair(&old, &new), pair(&new, &old)] {
            assert_eq!(p.links().len(), 1, "{:?}", p.links());
            assert_eq!(p.links()[0].kind, LinkKind::Unclear);
            assert_eq!(p.heir(0), None);
        }
    }
}

#[test]
fn an_insert_next_to_a_break_does_not_prove_the_next_row_moved() {
    let a = "春来江水已经转暖，两岸的桃花相继开放。";
    let b = "井边的老人提起水桶慢慢走入院子。";
    let add_one = format!("{a}井临");
    let add_two = format!("来了个{b}");
    let old = [a, b];
    let new = [add_one.as_str(), add_two.as_str()];
    for p in [pair(&old, &new), pair(&new, &old)] {
        assert_eq!(p.heir(0), Some(0), "{:?}", p.links());
        assert_eq!(p.heir(1), Some(1), "{:?}", p.links());
    }
    let other = [
        "春来江水已经转暖，两岸的桃花相继开放。井",
        "边的老人提起水桶慢慢走入院子里。",
    ];
    let p = pair(&old, &other);
    assert!(
        p.links()[0].kind == LinkKind::Unclear && p.links()[0].new == [0, 1],
        "{:?}",
        p.links()
    );
}

#[test]
fn padding_a_short_moved_row_does_not_claim_a_letter_from_its_neighbor() {
    // 两段同时并成一段，另一段挪走后多一个「又」。到第三段为止没有文字相借。
    let parts = [
        "远处天色阴沉云脚很低像要下雨了",
        "小孩子们走出院子四处张望",
        "小路尽头走来两个人",
        "老人提着灯穿过树林回来",
    ];
    let joined = parts[..2].concat();
    let changed = "小路的尽头走来三个人";
    let moved = format!("又{}", parts[3]);
    let new = [&moved, &joined, changed];
    for (p, i, j) in [(pair(&parts, &new), 2, 2), (pair(&new, &parts), 2, 2)] {
        assert_eq!(p.heir(i), Some(j), "{:?}", p.links());
    }
}

#[test]
fn the_same_letter_stream_can_also_result_from_moving_whole_paragraphs() {
    let a = "清晨码头上小船缓缓离开了渡口岸边的人还在挥手告别";
    let b = "西边墙头的藤蔓已经枯了松树依旧显得苍翠挺拔";
    let together = format!("{a}{b}");
    for wrapped in [false, true] {
        let mut left = vec![together.as_str(), a, b];
        let mut right = vec![a, b, together.as_str()];
        let offset = usize::from(wrapped);
        if wrapped {
            for side in [&mut left, &mut right] {
                side.insert(0, "第一章 清晨");
                side.push("最后大家回到了居住的小城。");
            }
        }
        for rev in [false, true] {
            let p = if rev {
                pair(&right, &left)
            } else {
                pair(&left, &right)
            };
            let l = p.links().iter().find(|l| l.old.contains(&offset)).unwrap();
            let every = [offset, offset + 1, offset + 2];
            assert!(
                l.kind == LinkKind::Unclear && l.old == every && l.new == every,
                "{:?}",
                p.links()
            );
            for i in every {
                assert!(p.heir(i).is_none());
                assert_eq!(p.locate(i, TextRange::new(0, 2)).unwrap(), None);
            }
            if wrapped {
                assert_eq!(p.heir(0), Some(0));
                assert_eq!(p.heir(4), Some(4));
            }
        }
    }
}

#[test]
fn punctuation_and_insertions_in_longer_prose_still_keep_the_seam() {
    let letters = (0..608)
        .map(|i| char::from_u32(0x4e00 + i).unwrap())
        .collect::<Vec<_>>();
    let txt = |a, b| letters[a..b].iter().collect::<String>();
    let a = txt(0, 300);
    let b = txt(300, 600);
    let c = txt(0, 292);
    let d = txt(292, 600) + "书";
    let old = [a.as_str(), b.as_str()];
    let new = [c.as_str(), d.as_str()];
    for p in [pair(&old, &new), pair(&new, &old)] {
        assert_eq!(p.links().len(), 1);
        assert_eq!(p.links()[0].kind, LinkKind::Unclear);
    }
    let slices = (0..8)
        .map(|i| txt(i * 75, i * 75 + 75))
        .chain([txt(600, 604)])
        .collect::<Vec<_>>();
    let nine = slices.iter().map(String::as_str).collect::<Vec<_>>();
    let joined = txt(0, 300) + "本" + &txt(300, 604);
    let row = [joined.as_str()];
    for p in [pair(&nine, &row), pair(&row, &nine)] {
        assert_eq!(p.links().len(), 1);
        assert_eq!(p.links()[0].kind, LinkKind::Unclear);
    }
}

#[test]
fn joining_a_reply_does_not_move_all_identical_replies_from_other_chapters() {
    let first = "好。";
    let more = "这一节结束了，我们明天再来讨论。";
    let joined = format!("{first}{more}");
    let later = (0..300)
        .flat_map(|i| [format!("第{i}次问话，前一步办完了吗？"), first.to_owned()])
        .collect::<Vec<_>>();
    let mut x = vec![first, more];
    let mut y = vec![joined.as_str()];
    x.extend(later.iter().map(String::as_str));
    y.extend(later.iter().map(String::as_str));
    for (result, a, b) in [(pair(&x, &y), 2, 1), (pair(&y, &x), 1, 2)] {
        for i in 0..later.len() {
            assert_eq!(result.heir(i + a), Some(i + b), "row {i}");
        }
    }
}

#[test]
fn a_split_next_to_two_deletions_and_a_merge_keeps_the_edited_fragment() {
    let old = [
        "早晨七点，学校门口停了一辆客车。",
        "船夫把手里的缆绳交给了等在岸上的人。",
        "太阳终于升起来了，街上慢慢热闹起来。",
        "山路向北拐了个弯，人们越走越快。",
        "从窗口往远处望，田野里的庄稼已经成熟。",
        "阁楼上落了一层灰。",
        "客厅靠墙放着一排椅子。",
    ];
    let joined = format!("{}{}", &old[1]["船夫".len()..], old[4]);
    let new = [
        "早晨快七点，学校门口停了一辆客车。",
        "船夫又",
        &joined,
        old[5],
        old[6],
    ];
    for rev in [false, true] {
        let p = if rev {
            pair(&new, &old)
        } else {
            pair(&old, &new)
        };
        let row = p.links().iter().find(|l| l.old.contains(&1)).unwrap();
        let (src, dst) = if rev {
            (&row.new, &row.old)
        } else {
            (&row.old, &row.new)
        };
        assert!(
            row.kind == LinkKind::Unclear && src == &[1, 4] && dst == &[1, 2],
            "{:?}",
            p.links()
        );
    }
}

#[test]
fn long_adjacent_paragraphs_can_share_an_edited_boundary() {
    for n in [999, 1000, 4096] {
        let a = "甲".repeat(n);
        let b = "乙".repeat(n);
        let before = format!("{a}壬癸");
        for after in [format!("壬癸{b}戌"), format!("壬癸{b}戌亥")] {
            for head in [a.clone(), format!("春{a}")] {
                let old = [before.as_str(), b.as_str()];
                let new = [head.as_str(), after.as_str()];
                for p in [pair(&old, &new), pair(&new, &old)] {
                    assert_eq!(p.links().len(), 1, "{n} {:?}", p.links());
                    let link = &p.links()[0];
                    assert_eq!(link.kind, LinkKind::Unclear);
                    assert_eq!(link.new, [0, 1]);
                    assert_eq!(link.old, [0, 1]);
                    assert_eq!(p.heir(0), None);
                }
            }
        }
    }
}

#[test]
fn an_isolated_letter_in_a_new_phrase_is_not_part_of_a_deleted_neighbor() {
    let a = "小王在火车站等了很久直到晚上十一点才回家";
    let b = "后来他还是决定先去镇上看看";
    let x = format!("{a}从来没");
    let y = format!("再看他{a}");
    for (after, which) in [(x, 0), (y, 1)] {
        let old = if which == 0 { [a, b] } else { [b, a] };
        let new = [after.as_str()];
        assert_eq!(pair(&old, &new).heir(which), Some(0));
        assert_eq!(pair(&new, &old).heir(0), Some(which));
    }
}

#[test]
fn a_crossing_can_include_additions_on_both_sides_of_the_seam() {
    let old = ["他走到河边准备解开那条船", "清早来送行的人现在都回去"];
    let new = [
        "他走到村外歇脚",
        "准备解开那条船过后清早来送行的人现在都回去岸上去",
    ];
    for p in [pair(&old, &new), pair(&new, &old)] {
        assert_eq!(p.links().len(), 1, "{:?}", p.links());
        let l = &p.links()[0];
        assert!(l.kind == LinkKind::Unclear && l.old == [0, 1] && l.new == [0, 1]);
    }
}

#[test]
fn resync_after_a_large_insertion_before_a_shared_seam() {
    let original: String = (0..2100)
        .map(|i| char::from_u32(0x4e00 + i).unwrap())
        .collect();
    let (a, b) = original.split_at(1050 * '中'.len_utf8());
    let (x, y) = original.split_at(1048 * '中'.len_utf8());
    for n in [300, 512, 600] {
        let head = format!("{}{x}", "新".repeat(n));
        let old = [a, b];
        let new = [head.as_str(), y];
        for p in [pair(&old, &new), pair(&new, &old)] {
            assert_eq!(p.links().len(), 1, "{n} {:?}", p.links());
            let l = &p.links()[0];
            assert!(l.kind == LinkKind::Unclear && l.old == [0, 1] && l.new == [0, 1]);
            assert_eq!(p.heir(0), None);
        }
    }
}
