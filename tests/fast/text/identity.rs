//! 旧段相同的字可能是另一处改出来的。歧义不能沿用段号和标记。

use ai7_text::{LinkKind, TextRange, pair};

#[test]
fn contested_months_stay_open_in_both_directions() {
    let march = "城东的闸门应于三月初开放";
    let april = "城东的闸门应于四月初开放";
    let may = "城东的闸门应于五月初开放";
    let old = [march, april];
    let new = [may, march];
    for (before, after) in [(&old, &new), (&new, &old)] {
        let paired = pair(before, after);
        assert_eq!(paired.links().len(), 1, "{:?}", paired.links());
        let link = &paired.links()[0];
        assert_eq!(link.kind, LinkKind::Unclear);
        assert_eq!(link.old, [0, 1]);
        assert_eq!(link.new, [0, 1]);
        for i in 0..2 {
            assert_eq!(paired.heir(i), None);
            assert_eq!(paired.locate(i, TextRange::new(7, 9)).unwrap(), None);
        }
    }
}

#[test]
fn headings_still_separate_two_plausible_rewrites_after_a_preface() {
    let old = [
        "第一处安排",
        "城东的闸门应于三月初开放",
        "第二处安排",
        "城东的闸门应于四月初开放",
        "这里是结束的地方",
    ];
    let new = [
        "另附说明",
        old[0],
        "城东的闸门应于五月初开放",
        old[2],
        old[1],
        old[4],
    ];
    for (a, b, offset) in [(&old[..], &new[..], 0), (&new[..], &old[..], 1)] {
        let result = pair(a, b);
        for i in [0, 2, 4] {
            assert_eq!(result.heir(i + offset), Some(i + 1 - offset));
        }
        for i in [1, 3] {
            let l = result
                .links()
                .iter()
                .find(|l| l.old.contains(&(i + offset)))
                .unwrap();
            assert_eq!(l.kind, LinkKind::Unclear, "{l:?}");
            assert_eq!(l.old, [1 + offset, 3 + offset]);
            assert_eq!(l.new, [2 - offset, 4 - offset]);
        }
    }
}

#[test]
fn title_cannot_disappear_or_be_swallowed_by_prose() {
    for (a, b) in [
        (
            "春雨淅淅沥沥地下了一天，到了傍晚才渐渐停下来。",
            "春雨淅淅沥沥地下了一夜，到了傍晚才渐渐停下来。",
        ),
        ("春雨连绵一直下到夜里。", "春雨连绵一直下到晚间。"),
        ("春雨连绵一直下到夜里。", "春雨连绵一直下到夜里。"),
    ] {
        let old = ["这是诗集的上卷", "春雨", a, "本节到此结束"];
        let new = [old[0], "秋雨", b, old[3]];
        for (before, after) in [(&old, &new), (&new, &old)] {
            let result = pair(before, after);
            let link = result.links().iter().find(|l| l.old.contains(&1)).unwrap();
            assert_eq!(link.kind, LinkKind::Unclear, "{link:?}");
            assert!(link.new.contains(&1));
            assert_eq!(result.heir(1), None);
            assert_eq!(result.heir(2), Some(2));
        }
    }
}

#[test]
fn unmatched_short_text_between_stable_neighbors_has_a_candidate() {
    for (old, new) in [
        ("春", "秋"),
        ("💡甲", "💡乙"),
        ("旧标题", "新小节"),
        ("天南第一集", "海北第二回"),
    ] {
        let before = ["北岸最后一场演出", old, "压轴之后全场鼓掌"];
        let after = [before[0], new, before[2]];
        let m = pair(&before, &after);
        let l = &m.links()[1];
        assert_eq!(
            (l.kind, l.old.as_slice(), l.new.as_slice()),
            (LinkKind::Unclear, &[1][..], &[1][..])
        );
    }
}

#[test]
fn genuine_motion_and_real_paragraph_breaks_are_not_demoted() {
    let old = [
        "序言",
        "山前的松树还是和去年一样高。",
        "城东的闸门应于三月初开放",
        "说明",
        "河岸上有两只晒太阳的青蛙。",
        "尾声",
    ];
    let new = [old[0], old[3], old[4], old[1], old[2], old[5]];
    let p = pair(&old, &new);
    assert_eq!((p.heir(1), p.heir(2)), (Some(3), Some(4)));
    let long = ["清晨码头上，小船缓缓离开了渡口。", "岸边的人还在挥手。"];
    let short = ["清晨码头上，", "小船已经缓缓离开了渡口。", long[1]];
    let p = pair(&long, &short);
    assert_eq!(p.links()[0].kind, LinkKind::Split);
    assert_eq!(p.links()[0].new, [0, 1]);
    let p = pair(&short, &long);
    assert_eq!(p.links()[0].kind, LinkKind::Merged);
    assert_eq!(p.links()[0].old, [0, 1]);
}

#[test]
fn independent_witness_travels_with_the_changed_block() {
    let gate = "城东闸门应于三月初开放";
    let east = "东岸刚修好的木桥已经通车";
    let west = "两只木船从西岸先后离开了";
    let old = [
        "序言",
        gate,
        east,
        "中间单独一章",
        "城东闸门应于四月初开放",
        west,
        "结束",
    ];
    let new = [
        old[0],
        old[4],
        west,
        old[3],
        "城东闸门应于五月初开放",
        east,
        old[6],
    ];
    for (before, after) in [(&old, &new), (&new, &old)] {
        let p = pair(before, after);
        for (i, j) in [(1, 4), (2, 5), (4, 1), (5, 2)] {
            assert_eq!(p.heir(i), Some(j), "{:?}", p.links());
            let r = TextRange::new(0, 3);
            assert_eq!(p.locate(i, r).unwrap(), Some((j, r)));
        }
    }
}

#[test]
fn a_short_heading_really_removed_or_merged_can_still_be_accounted_for() {
    let old = [
        "卷首的说明文字",
        "小雨",
        "西边的山坡渐渐看不清了。",
        "山坡底下有几户人家。",
    ];
    let shorter = [old[0], old[2], old[3]];
    assert_eq!(pair(&old, &shorter).links()[1].kind, LinkKind::Removed);
    let rev = pair(&shorter, &old);
    assert!(
        rev.links()
            .iter()
            .any(|l| l.kind == LinkKind::Added && l.new == [1])
    );
    let joined = [old[0], "小雨西边的山坡渐渐看不清了。", old[3]];
    let forward = pair(&old, &joined);
    assert_eq!(forward.links()[1].kind, LinkKind::Merged);
    assert_eq!(forward.links()[1].old, [1, 2]);
    assert_eq!(pair(&joined, &old).links()[1].new, [1, 2]);
}

#[test]
fn consecutive_months_do_not_prove_each_other_moved() {
    let march = "城东的闸门应于三月初开放";
    let april = "城东的闸门应于四月初开放";
    let may = "城东的闸门应于五月初开放";
    let june = "城东的闸门应于六月初开放";
    let december = "城东的闸门应于十二月初开放";
    for (old, new) in [
        (vec![march, april, may], vec![april, may, june]),
        (vec![march, april], vec![december, march]),
    ] {
        for (left, right) in [(&old, &new), (&new, &old)] {
            let p = pair(left, right);
            let group = &p.links()[0];
            assert_eq!(group.kind, LinkKind::Unclear);
            let all = (0..left.len()).collect::<Vec<_>>();
            assert_eq!(group.old, all);
            assert_eq!(group.new, all);
            for i in 0..left.len() {
                assert_eq!(p.heir(i), None);
            }
        }
    }
    let old = [
        "第一处闸门的安排",
        march,
        "第二处闸门的安排",
        april,
        "这里是结束的地方",
    ];
    let new = [old[0], december, "中途补充这些说明", old[2], march, old[4]];
    for (left, right, a, b) in [
        (&old[..], &new[..], [1, 3], [1, 4]),
        (&new[..], &old[..], [1, 4], [1, 3]),
    ] {
        let p = pair(left, right);
        let contested = p.links().iter().find(|l| l.old.contains(&1)).unwrap();
        assert_eq!(contested.kind, LinkKind::Unclear);
        assert_eq!(contested.old, a);
        assert_eq!(contested.new, b);
        assert_eq!(p.heir(0), Some(0));
        assert_eq!(p.heir(a[1] - 1), Some(b[1] - 1));
        assert_eq!(p.heir(a[1] + 1), Some(b[1] + 1));
    }
}

#[test]
fn a_whole_page_of_unrelated_short_lines_is_not_one_unclear_group() {
    let p = pair(&["甲"; 100], &["乙"; 100]);
    assert_eq!(
        p.links()
            .iter()
            .filter(|l| l.kind == LinkKind::Removed)
            .count(),
        100
    );
    assert_eq!(
        p.links()
            .iter()
            .filter(|l| l.kind == LinkKind::Added)
            .count(),
        100
    );
}

#[test]
fn rare_text_must_travel_with_two_verified_neighbors() {
    // 前后都改过，同一底句每段各异一字。去向来自写入的操作，不按比对结果推断。
    let mut seed = 31_u64;
    let mut roll = |n: u64| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        (seed >> 32) % n
    };
    let mut change = |text: &str| {
        let mut chars = text.chars().collect::<Vec<_>>();
        let at = roll(chars.len() as u64) as usize;
        chars[at] = char::from_u32(0x4e00 + roll(5000) as u32).unwrap();
        chars.into_iter().collect::<String>()
    };
    let base = "山路北边的这座小村庄今年又有几户人家在秋天的时候开始修建新房";
    let old = (0..900).map(|_| change(base)).collect::<Vec<_>>();
    let revised = old.iter().map(|s| change(s)).collect::<Vec<_>>();
    let before = old.iter().map(String::as_str).collect::<Vec<_>>();
    for motion in 0..3 {
        let mut ids = (0..old.len()).collect::<Vec<_>>();
        match motion {
            1 => {
                for n in 0..60 {
                    ids.swap(80 + n, 650 + n)
                }
            }
            2 => ids[80..710].rotate_right(60),
            _ => {}
        }
        let after = ids.iter().map(|&i| revised[i].as_str()).collect::<Vec<_>>();
        let mut dest = vec![0; ids.len()];
        for (j, &i) in ids.iter().enumerate() {
            dest[i] = j;
        }
        for (a, b, truth) in [(&before, &after, &dest), (&after, &before, &ids)] {
            let p = pair(a, b);
            let mut right = 0;
            let mut moved = 0;
            for l in p.links() {
                assert!(!l.old.is_empty());
                for &i in &l.old {
                    let j = truth[i];
                    assert!(
                        l.new.contains(&j),
                        "移动 {motion} 旧 {i} 新 {j} 真实去向不在组里"
                    );
                    if l.kind != LinkKind::Unclear {
                        assert_eq!(l.old, [i]);
                        assert_eq!(l.new, [j]);
                        right += 1;
                        moved += usize::from(i != j);
                    }
                }
            }
            assert!(right >= a.len() * 3 / 4, "{motion} 配到 {right}");
            assert!(moved >= truth.iter().enumerate().filter(|&(i, &j)| i != j).count() * 3 / 4);
        }
    }
}

#[test]
fn preface_and_six_character_months_do_not_hide_a_collision() {
    for (m, a, z) in [
        ("东门三月开放", "东门四月开放", "东门五月开放"),
        ("三月初", "四月初", "五月初"),
        (
            "城东闸门应于三月初开放",
            "城东闸门应于四月初开放",
            "城东闸门应于五月初开放",
        ),
    ] {
        for prefix in [true, false] {
            let mut new = vec![z, m];
            if prefix {
                new.insert(0, "前言");
            }
            let old = [m, a];
            for (left, right) in [(&old[..], &new[..]), (&new[..], &old[..])] {
                let p = pair(left, right);
                let i = left.len() - 2;
                let j = right.len() - 2;
                let g = p.links().iter().find(|g| g.old.contains(&i)).unwrap();
                assert_eq!(g.old, [i, i + 1]);
                assert_eq!(g.new, [j, j + 1]);
                assert_eq!(g.kind, LinkKind::Unclear);
                assert_eq!(p.heir(i), None);
                assert_eq!(p.heir(i + 1), None);
                if prefix {
                    assert!(p.links().iter().any(|l| if i == 0 {
                        l.new == [0] && l.kind == LinkKind::Added
                    } else {
                        l.old == [0] && l.kind == LinkKind::Removed
                    }));
                }
            }
        }
    }
}

#[test]
fn changing_two_fields_in_each_row_does_not_prove_the_rows_moved() {
    for (numbers, month) in [
        ("二三四五六七八九", "四"),
        ("二三四五六七八九", "十二"),
        ("三四一二七八五六", "四"),
    ] {
        let old = "一二三四五六七八"
            .chars()
            .map(|c| format!("第{c}组全体成员照例于每年三月到城东报到"))
            .collect::<Vec<_>>();
        let new = numbers
            .chars()
            .map(|c| format!("第{c}组全体成员照例于每年{month}月到城东报到"))
            .collect::<Vec<_>>();
        let a = old.iter().map(String::as_str).collect::<Vec<_>>();
        let b = new.iter().map(String::as_str).collect::<Vec<_>>();
        for (before, after) in [(&a, &b), (&b, &a)] {
            let result = pair(before, after);
            for i in 0..before.len() {
                let l = result.links().iter().find(|l| l.old.contains(&i)).unwrap();
                assert_eq!(l.kind, LinkKind::Unclear, "{l:?}");
                assert!(l.new.contains(&i));
                assert_eq!(result.heir(i), None);
                assert_eq!(result.locate(i, TextRange::new(3, 6)).unwrap(), None);
            }
        }
    }
}

#[test]
fn parallel_local_edits_need_an_independent_witness_for_motion() {
    let east = "城东闸门应于三月初开放";
    let (first, second) = ("东门安排三月开闸", "西岸三月开始放水");
    for (a, b) in [
        (
            vec![east, "城东闸门应于四月初开放"],
            vec!["城东新闸门应于五月初开放", east],
        ),
        (
            vec![east, "城东闸门应于四月初开放"],
            vec!["城西闸门应于五月初开放", east],
        ),
        (
            vec![first, second, "东门安排四月开闸", "西岸四月开始放水"],
            vec!["东门安排五月开闸", "西岸五月开始放水", first, second],
        ),
    ] {
        for (before, after) in [(&a, &b), (&b, &a)] {
            let result = pair(before, after);
            for i in 0..a.len() {
                let l = result.links().iter().find(|l| l.old.contains(&i)).unwrap();
                assert_eq!(l.kind, LinkKind::Unclear, "{l:?}");
                assert!(l.new.contains(&i));
                assert!(l.new.contains(&((i + a.len() / 2) % a.len())));
                assert_eq!(result.heir(i), None);
                assert_eq!(result.locate(i, TextRange::new(0, 2)).unwrap(), None);
            }
        }
    }
}

#[test]
fn stable_page_length_does_not_erase_a_local_shift() {
    let old = [
        "旧前言",
        "闸门安排说明",
        "城东闸门应于三月初开放",
        "城东闸门应于四月初开放",
        "本章结束",
    ];
    let new = [old[1], "城东闸门应于五月初开放", old[2], old[4], "新后记"];
    for (a, b, i, j) in [(&old, &new, 2, 1), (&new, &old, 1, 2)] {
        let p = pair(a, b);
        let l = p.links().iter().find(|l| l.old.contains(&i)).unwrap();
        assert_eq!(l.kind, LinkKind::Unclear);
        assert_eq!(l.old, [i, i + 1]);
        assert_eq!(l.new, [j, j + 1]);
    }
}

#[test]
fn insertion_inside_a_long_paragraph_does_not_absorb_its_title() {
    for n in [1, 40] {
        let end = "到了傍晚才渐渐停下来。".repeat(n);
        let a = format!("春雨淅淅沥沥地下了一天，{end}");
        let b = format!("春雨淅淅沥沥地下了一夜，终于{end}");
        let old = ["这是诗集的上卷", "春雨", a.as_str(), "本节到此结束"];
        let new = [old[0], "秋雨", b.as_str(), old[3]];
        for (before, after) in [(&old, &new), (&new, &old)] {
            let p = pair(before, after);
            assert_eq!(p.heir(1), None, "{n} {:?}", p.links());
            assert_eq!(p.heir(2), Some(2));
            assert_eq!(p.links()[1].kind, LinkKind::Unclear);
            assert_eq!(p.links()[1].new, [1]);
            let r = TextRange::new(0, 2);
            assert_eq!(p.locate(2, r).unwrap(), Some((2, r)));
        }
    }
}

#[test]
fn a_near_copy_cannot_inherit_the_absent_original_by_itself() {
    let old = [
        "初冬的清晨下起雨来，他还是准时离开了校园。",
        "落在渡口的几件行李，最后都由船夫送到了旅馆。",
        "西边墙头的藤蔓已经枯了，松树依旧显得苍翠。",
        "梁先生看完手里的旧报纸，把它放回了箱底。",
        "这一带过去只有两户人家，现在多了一条大街。",
        "茶楼门前几张椅子空着，偶尔有熟客过来闲谈。",
    ];
    let copies = [
        format!("另见{}", old[0]),
        format!("补记{}", old[1]),
        format!("旁证{}", old[2]),
    ];
    let mut new = vec![old[0], old[2], old[3], old[4], old[5]];
    new.extend(copies.iter().map(String::as_str));
    let p = pair(&old, &new);
    assert_eq!(p.heir(0), Some(0));
    assert_eq!(p.heir(2), Some(1));
    let l = p.links().iter().find(|l| l.old.contains(&1)).unwrap();
    assert_eq!(l.kind, LinkKind::Unclear, "{l:?}");
    assert!(l.new.contains(&6));
    assert_eq!(p.locate(1, TextRange::new(2, 6)).unwrap(), None);
    // 连续摘录夹在正文里时，也不能把相邻仍在原位的一段拉进来。
    for at in 0..=5 {
        let mut other = new[..5].to_vec();
        other.splice(at..at, copies.iter().map(String::as_str));
        let j = 1 + usize::from(at <= 1) * copies.len();
        assert_eq!(pair(&old, &other).heir(2), Some(j));
        assert_eq!(pair(&other, &old).heir(j), Some(2));
    }
    let mut new = old.to_vec();
    new.extend(copies.iter().map(String::as_str));
    let p = pair(&old, &new);
    for i in 0..old.len() {
        assert_eq!(p.heir(i), Some(i));
    }
    // 整块带着独立内容搬走，别处没有副本。
    let p = pair(&old, &new[3..]);
    for i in 0..3 {
        assert_eq!(p.heir(i), Some(i + 3));
    }
}

#[test]
fn two_nearby_copies_need_to_belong_to_this_passage() {
    let old = [
        "初冬的清晨下起雨来，他还是准时离开了校园。",
        "落在渡口的几件行李，最后都由船夫送到了旅馆。",
        "西边墙头的藤蔓已经枯了，松树依旧显得苍翠。",
        "梁先生看完手里的旧报纸，把它放回了箱底。",
        "这一带过去只有两户人家，现在多了一条大街。",
        "茶楼门前几张椅子空着，偶尔有熟客过来闲谈。",
    ];
    let first = format!("另见{}", old[0]);
    let second = format!("参考{}", old[1]);
    let edit = format!("修订{}", old[3]);
    let new = [
        old[0], old[1], &first, &second, old[2], &edit, old[4], old[5],
    ];
    let span = TextRange::new(0, 3);
    let p = pair(&old, &new);
    assert_eq!(p.heir(3), Some(5), "{:?}", p.links());
    assert_eq!(p.locate(3, span).unwrap(), Some((5, TextRange::new(2, 5))));
    assert_eq!(pair(&new, &old).heir(5), Some(3));
}

#[test]
fn neither_verbatim_nor_slightly_rewritten_extracts_prove_identity() {
    let old = [
        "初冬的清晨下起雨来，他还是准时离开了校园。",
        "落在渡口的几件行李，最后都由船夫送到了旅馆。",
        "西边墙头的藤蔓已经枯了，松树依旧显得苍翠。",
        "梁先生看完手里的旧报纸，把它放回了箱底。",
        "这一带过去只有两户人家，现在多了一条大街。",
        "茶楼门前几张椅子空着，偶尔有熟客过来闲谈。",
    ];
    let first = format!("另见{}", old[0]);
    let last = format!("附记{}", old[2]);
    for changed in [
        old[1].to_string(),
        format!("补记{}", old[1].replace("旅馆", "旅店")),
    ] {
        let new = [
            old[0], old[2], old[3], old[4], old[5], &first, &changed, &last,
        ];
        for rev in [false, true] {
            let (p, i, j) = if rev {
                (pair(&new, &old), 6, 1)
            } else {
                (pair(&old, &new), 1, 6)
            };
            let l = p.links().iter().find(|l| l.old.contains(&i)).unwrap();
            assert!(l.kind == LinkKind::Unclear && l.new.contains(&j), "{l:?}");
            assert_eq!(p.locate(i, TextRange::new(2, 6)).unwrap(), None);
        }
    }
}
#[test]
fn renumbered_templates_may_also_have_alternating_fields() {
    for month in ["四", "十二"] {
        for (east, west) in [("东", "西"), ("东北", "西南"), ("东", "西南")] {
            let rows = |numbers: &str, month: &str| {
                numbers
                    .chars()
                    .enumerate()
                    .map(|(k, c)| {
                        let place = if k % 2 == 0 { east } else { west };
                        format!("第{c}组全体成员照例于每年{month}月到城{place}报到")
                    })
                    .collect::<Vec<_>>()
            };
            let old = rows("一二三四五六七八", "三");
            let new = rows("二三四五六七八九", month);
            let a = old.iter().map(String::as_str).collect::<Vec<_>>();
            let b = new.iter().map(String::as_str).collect::<Vec<_>>();
            for (before, after) in [(&a, &b), (&b, &a)] {
                let p = pair(before, after);
                for i in 0..8 {
                    let l = p.links().iter().find(|l| l.old.contains(&i)).unwrap();
                    assert!(l.kind == LinkKind::Unclear && l.new.contains(&i), "{l:?}");
                    assert!(p.heir(i).is_none());
                }
            }
        }
    }
}

#[test]
fn two_character_labels_and_very_long_lines_can_both_conflict() {
    for extra in [String::new(), "上下游联合通告".repeat(40)] {
        let row = |month: &str, insert: &str| {
            if extra.is_empty() {
                format!("{month}月")
            } else {
                format!("城东{insert}闸门{extra}应于{month}月初开放")
            }
        };
        let mar = row("三", "");
        let apr = row("四", "");
        let may = row("五", "新");
        let a = ["卷首", &mar, &apr, "卷尾"];
        let b = [a[0], &may, &mar, a[3]];
        for (before, after) in [(&a, &b), (&b, &a)] {
            let p = pair(before, after);
            let l = p.links().iter().find(|l| l.old.contains(&1)).unwrap();
            assert!(l.kind == LinkKind::Unclear && l.new == [1, 2], "{l:?}");
            assert_eq!(p.heir(1), None);
            assert_eq!(p.heir(2), None);
        }
    }
}

#[test]
fn a_gap_must_not_hide_a_separately_attested_destination() {
    let base = (0..30)
        .map(|k| char::from_u32(0x7000 + k).unwrap())
        .collect::<String>();
    let numbered = "天地玄黄宇龙洪荒日月"
        .chars()
        .map(|label| {
            let mut s = base.clone();
            s.replace_range(30..33, &label.to_string());
            s
        })
        .collect::<Vec<_>>();
    let mut revised = numbered.clone();
    for (pos, g) in revised.iter_mut().enumerate() {
        let n = if pos % 2 == 1 { 3 } else { 25 };
        g.replace_range(3 * n..3 * n + 3, "试");
    }
    revised[5] = base;
    for (start, cut, end, heading) in [
        (84, 87, "乙", false),
        (84, 90, "乙丙", false),
        (81, 90, "乙丙丁", false),
        (84, 84, "乙", false),
        (84, 87, "", false),
        (84, 90, "乙丙", true),
    ] {
        let mut revised = revised.clone();
        let mut moved = numbered[5].clone();
        moved.replace_range(start..cut, end);
        if heading {
            revised.push("附录".to_owned());
        }
        let last = revised.len();
        revised.push(moved);
        let a: Vec<_> = numbered.iter().map(String::as_str).collect();
        let b: Vec<_> = revised.iter().map(String::as_str).collect();
        for (p, i, j) in [(pair(&a, &b), 5, last), (pair(&b, &a), last, 5)] {
            let l = p.links().iter().find(|l| l.old.contains(&i)).unwrap();
            assert!(l.kind == LinkKind::Unclear && l.new.contains(&j), "{l:?}");
            assert_eq!(p.heir(i), None);
        }
    }
}

#[test]
fn short_titles_can_neighbor_a_split_or_a_document_edge() {
    let a = "送信人踏着晨露离开小镇，沿河走了三里。";
    let b = "午后云散，远处出现一座小桥。";
    let joined = format!("{a}{b}");
    for (x, y, i, j) in [
        (
            vec!["卷首", "春雨", a, b],
            vec!["卷首", "秋雨", &joined],
            1,
            1,
        ),
        (
            vec![a, b, "春雨", "卷末"],
            vec![&joined, "秋雨", "卷末"],
            2,
            1,
        ),
        (vec!["春雨", a], vec!["秋雨", a], 0, 0),
        (vec![a, "春雨"], vec![a, "秋雨"], 1, 1),
    ] {
        for (p, i, j) in [(pair(&x, &y), i, j), (pair(&y, &x), j, i)] {
            let l = p.links().iter().find(|l| l.old.contains(&i)).unwrap();
            assert!(
                l.kind == LinkKind::Unclear && l.new == [j] && l.old == [i],
                "{:?}",
                p.links()
            );
            assert_eq!(p.heir(i), None);
        }
    }
}

#[test]
fn when_two_editions_of_the_same_block_survive_neither_is_proof_of_identity() {
    // 把一段摘到附录，正文、附录各自修改。两处都有原件的独有文字，
    // 即使有一处只改一个字，也不允许批注跟着改字少的那一处走。
    let old = [
        "初冬的清晨下起雨来，他还是准时离开了校园，走到河边的书店去买那本画册。",
        "落在渡口的几件行李，最后都由船夫送到了旅馆，店主逐一登记交给了失主。",
        "西边墙头的藤蔓已经枯了，松树依旧显得苍翠，树下放着一张新修好的木椅。",
        "梁先生看完手里的旧报纸，把它放回了箱底。",
        "这一带过去只有两户人家，现在多了一条大街。",
        "茶楼门前几张椅子空着，偶尔有熟客过来闲谈。",
    ];
    let mut revised = Vec::new();
    for (i, text) in old.iter().enumerate() {
        if i < 3 {
            revised.push(
                text.chars()
                    .enumerate()
                    .map(|(j, c)| if j % 6 == 0 { '星' } else { c })
                    .collect::<String>(),
            )
        } else {
            revised.push(text.to_string());
        }
    }
    for line in &old[..3] {
        let mut s = line.to_string();
        s.insert(3, '旁');
        revised.push(s);
    }
    let new: Vec<_> = revised.iter().map(String::as_str).collect();
    for reverse in [false, true] {
        let p = if reverse {
            pair(&new, &old)
        } else {
            pair(&old, &new)
        };
        for i in 0..3 {
            let l = p
                .links()
                .iter()
                .find(|l| {
                    if reverse {
                        l.new.contains(&i)
                    } else {
                        l.old.contains(&i)
                    }
                })
                .unwrap();
            let both = if reverse { &l.old } else { &l.new };
            assert!(
                l.kind == LinkKind::Unclear && both.contains(&i) && both.contains(&(i + 6)),
                "{i} {reverse} {l:?}"
            );
            for &pos in &l.old {
                assert_eq!(p.heir(pos), None);
                assert_eq!(p.locate(pos, TextRange::new(8, 12)).unwrap(), None);
            }
        }
        for i in 3..6 {
            assert_eq!(p.heir(i), Some(i));
        }
    }
}

#[test]
fn two_short_quotes_in_an_appendix_do_not_contest_a_local_edit() {
    let row = "落在渡口的几件行李最后都由船夫送到了旅馆店主逐一登记交给了失主大家才松了一口气";
    let old = [
        "先把船停稳，等雨停了再走。",
        row,
        "天色还早，顺便去拜访一位住在街角的朋友。",
    ];
    let edit = row.replace("旅馆", "旅店");
    let quote = format!(
        "{}落在渡口{}{}{}",
        "山".repeat(32),
        "雨".repeat(21),
        row.chars().skip(25).take(4).collect::<String>(),
        "竹".repeat(59)
    );
    let other = format!(
        "落在渡口{}{}{}",
        "雨".repeat(21),
        row.chars().skip(25).take(4).collect::<String>(),
        "竹".repeat(10)
    );
    for appendix in [quote.as_str(), other.as_str()] {
        let new = [old[0], &edit, old[2], appendix];
        for p in [pair(&old, &new), pair(&new, &old)] {
            assert_eq!(p.heir(1), Some(1), "{:?}", p.links());
            let span = TextRange::new(5, 7);
            assert_eq!(p.locate(1, span).unwrap(), Some((1, span)));
        }
    }
}

#[test]
fn the_gap_between_two_rewritten_duplicates_has_individual_short_lines() {
    let old = [
        "初冬的清晨下起雨来他还是准时离开了校园走到河边的书店去买那本画册",
        "渡口的行李都在",
        "明日随船去北京",
        "松树依旧显得苍翠树下放着一张新修好的木椅墙上还挂着一只老旧的铜钟",
        "梁先生看完手里的旧报纸把它放回了箱底",
        "这一带过去只有两户人家现在多了一条大街",
        "茶楼门前几张椅子空着偶尔有熟客过来闲谈",
    ];
    let edit = |text: &str| {
        text.chars()
            .enumerate()
            .map(|(at, c)| if at % 6 == 0 { '星' } else { c })
            .collect::<String>()
    };
    let first = edit(old[0]);
    let last = edit(old[3]);
    let near = old[..4]
        .iter()
        .map(|s| format!("补{s}"))
        .collect::<Vec<_>>();
    let mut new = vec![
        first.as_str(),
        "渡口的行李仍在",
        "明早随船去北京",
        last.as_str(),
        old[4],
        old[5],
        old[6],
    ];
    new.extend(near.iter().map(String::as_str));
    for reverse in [false, true] {
        let p = if reverse {
            pair(&new, &old)
        } else {
            pair(&old, &new)
        };
        for i in 0..4 {
            let link = p
                .links()
                .iter()
                .find(|l| {
                    if reverse {
                        l.new.contains(&i)
                    } else {
                        l.old.contains(&i)
                    }
                })
                .unwrap();
            let variants = if reverse { &link.old } else { &link.new };
            assert!(
                link.kind == LinkKind::Unclear
                    && variants.contains(&i)
                    && variants.contains(&(7 + i)),
                "{reverse} {i} {link:?}"
            );
        }
        for i in 4..7 {
            assert_eq!(p.heir(i), Some(i));
        }
    }
}

#[test]
fn an_edited_paragraph_inside_a_join_competes_with_an_excerpt() {
    let a = "接着马车在下一个拐角停了下来大家没有听见楼上有任何声音窗外的光线也逐渐暗了下去";
    let intro = "后院种了一排杏树花开时节门前卖花的人就会特地绕道来这里再往南走是一座旧书楼";
    let old = [
        a,
        "清晨的雾还没有散开村口的孩子跑了出来",
        "客人敲了敲木门把雨伞搁在台阶下",
        "西面的两间厢房里都放着书架",
    ];
    let appendix = format!("旁{a}");
    let join = format!(
        "{intro}{}{intro}",
        a.replace("楼上", "楼顶").replace("光线", "光亮")
    );
    let new = [join.as_str(), old[1], old[2], old[3], appendix.as_str()];
    for reverse in [false, true] {
        let p = if reverse {
            pair(&new, &old)
        } else {
            pair(&old, &new)
        };
        let link = p
            .links()
            .iter()
            .find(|l| {
                if reverse {
                    l.new.contains(&0)
                } else {
                    l.old.contains(&0)
                }
            })
            .unwrap();
        let choices = if reverse { &link.old } else { &link.new };
        assert!(
            link.kind == LinkKind::Unclear && choices.contains(&0) && choices.contains(&4),
            "{reverse} {link:?}"
        );
        for i in 1..4 {
            assert_eq!(p.heir(i), Some(i))
        }
    }
}

/// 相邻改写时，两条精确命中可能全在重抄本里。不能让其中的一条
/// 替另一条证明原处没有改稿，更不能带走原处的引文。
#[test]
fn a_sequence_of_rewrites_keeps_its_own_candidates() {
    for n in [2, 3, 7, 12, 35] {
        let original: Vec<String> = (0..n + 2)
            .map(|i| {
                (0..42)
                    .map(|j| char::from_u32(0x4e00 + (i * 42 + j) as u32).unwrap())
                    .collect()
            })
            .collect();
        let old: Vec<_> = original.iter().map(String::as_str).collect();
        let rewritten: Vec<String> = old[1..=n]
            .iter()
            .map(|s| {
                s.chars()
                    .enumerate()
                    .map(|(j, c)| if j % 3 == 0 { '改' } else { c })
                    .collect()
            })
            .collect();
        for at in [0, 1, n + 1, n + 2] {
            let mut new = old.clone();
            new.splice(1..=n, rewritten.iter().map(String::as_str));
            new.splice(at..at, old[1..=n].iter().copied());
            for (p, back) in [(pair(&old, &new), false), (pair(&new, &old), true)] {
                for i in 1..=n {
                    let home = if i < at { i } else { i + n };
                    let copy = at + i - 1;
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
                    let (single, both) = if back {
                        (&l.new, &l.old)
                    } else {
                        (&l.old, &l.new)
                    };
                    assert!(
                        l.kind == LinkKind::Unclear
                            && single == &[i]
                            && both == &[home.min(copy), home.max(copy)],
                        "{n} {at} {i} {back} {l:?}"
                    );
                    for &k in &l.old {
                        assert_eq!(p.heir(k), None);
                        assert_eq!(p.locate(k, TextRange::new(1, 3)).unwrap(), None);
                    }
                }
            }
        }
    }
}

/// 两处改写之间另起段。只给 A、B 各留两种去向，夹在中间的新段仍是新增。
#[test]
fn new_paragraphs_between_rewrites_have_no_claim_on_the_originals() {
    let row = |i: u32| {
        (0..42)
            .map(|j| char::from_u32(0x4e00 + i * 42 + j).unwrap())
            .collect::<String>()
    };
    let text = [row(0), row(1), row(2), row(3)];
    let old = text.each_ref().map(String::as_str);
    let change = |s: &str| {
        s.chars()
            .enumerate()
            .map(|(j, c)| if j % 3 == 0 { '改' } else { c })
            .collect::<String>()
    };
    let (a, b) = (change(old[1]), change(old[2]));
    for count in [1, 3, 12] {
        let insert: Vec<_> = (0..count).map(|i| row(i as u32 + 4)).collect();
        let mut new = vec![old[0], &a];
        new.extend(insert.iter().map(String::as_str));
        new.extend([b.as_str(), old[3], old[1], old[2]]);
        for (p, back) in [(pair(&old, &new), false), (pair(&new, &old), true)] {
            for (i, home, copy) in [(1, 1, 4 + count), (2, 2 + count, 5 + count)] {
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
                assert!(
                    l.kind == LinkKind::Unclear && one == &[i] && many == &[home, copy],
                    "{count} {i} {back} {l:?}"
                );
                assert_eq!(p.heir(if back { copy } else { i }), None);
            }
            for j in 2..2 + count {
                assert!(p.links().iter().any(|l| if back {
                    l.kind == LinkKind::Removed && l.old == [j]
                } else {
                    l.kind == LinkKind::Added && l.new == [j]
                }));
            }
        }
    }
}

/// 书头和书尾都有可能收一组提要。仅加引语、原文仍整份连续，
/// 不能跨过书中已有去向的其他段，把附加摘录也当成改写本。
#[test]
fn extracts_outside_an_intact_book_leave_the_body_alone() {
    let text = (0..10u32)
        .map(|i| {
            (0..42)
                .map(|j| char::from_u32(0x4e00 + i * 42 + j).unwrap())
                .collect::<String>()
        })
        .collect::<Vec<_>>();
    let old = text.iter().map(String::as_str).collect::<Vec<_>>();
    for start in [0, 3, 7] {
        let excerpts: Vec<_> = old[start..start + 3]
            .iter()
            .zip(["另见", "附录", "旁证"])
            .map(|(s, title)| format!("{title}{s}"))
            .collect();
        for at in [0, old.len()] {
            let mut new = old.clone();
            new.splice(at..at, excerpts.iter().map(String::as_str));
            let p = pair(&old, &new);
            let reverse = pair(&new, &old);
            for i in 0..old.len() {
                let j = if at == 0 { i + 3 } else { i };
                assert_eq!(p.heir(i), Some(j), "{at} {start} {i}");
                assert_eq!(reverse.heir(j), Some(i), "{at} {start} {j}");
            }
        }
    }
}

/// 两处一起搬，另一份改过字。短对白本身未必留得下证据，
/// 不能因为它太短，就把旁边长段的批注交给异处同文。
#[test]
fn a_short_line_cannot_vouch_for_its_long_neighbour() {
    for width in [1, 2, 3, 4, 6, 7, 9, 11] {
        for short in [1, 2] {
            let original: Vec<String> = (0..4)
                .map(|i| {
                    (0..if i == short { width } else { 42 })
                        .map(|j| char::from_u32(0x4e00 + (i * 42 + j) as u32).unwrap())
                        .collect()
                })
                .collect();
            let old = original.iter().map(String::as_str).collect::<Vec<_>>();
            let edits = old[1..3]
                .iter()
                .map(|s| {
                    s.chars()
                        .enumerate()
                        .map(|(j, c)| if j % 3 == 0 { '改' } else { c })
                        .collect::<String>()
                })
                .collect::<Vec<_>>();
            for at in [4, 0, 1, 3] {
                let mut new = vec![old[0], &edits[0], &edits[1], old[3]];
                new.splice(at..at, old[1..3].iter().copied());
                for (p, back) in [(pair(&old, &new), false), (pair(&new, &old), true)] {
                    for i in [3 - short, short] {
                        let home = if i < at { i } else { i + 2 };
                        let copy = at + i - 1;
                        let link = p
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
                            (&link.new, &link.old)
                        } else {
                            (&link.old, &link.new)
                        };
                        assert!(
                            link.kind == LinkKind::Unclear && one == &[i] && many.contains(&copy),
                            "{width} {short} {at} {i} {back} {link:?}"
                        );
                        if i == short && matches!(width, 1 | 2 | 4 | 7) {
                            // 同文不足六成，保留疑问，不强指另一处。
                            assert_eq!(many, &[copy]);
                        } else {
                            assert_eq!(many, &[copy.min(home), copy.max(home)]);
                        }
                        assert_eq!(p.heir(if back { copy } else { i }), None);
                    }
                }
            }
        }
    }
}

/// 另一列只剩一段有迹可循，其他段已经全删或重写。
/// 即使完整抄本紧贴正文、或幸存段超过了近邻范围，也不能静默继承。
#[test]
fn an_abridged_passage_may_still_have_a_second_copy() {
    for (n, keep, width) in [(2, 2, 9), (2, 1, 42), (12, 11, 42), (12, 2, 42)] {
        let source = (0..n + 2)
            .map(|i| {
                let length = if i == keep || i == 0 || i == n + 1 {
                    42
                } else {
                    width
                };
                (0..length)
                    .map(|j| char::from_u32(0x4e00 + (i * 42 + j) as u32).unwrap())
                    .collect::<String>()
            })
            .collect::<Vec<_>>();
        let old = source.iter().map(String::as_str).collect::<Vec<_>>();
        let edit = old[keep]
            .chars()
            .enumerate()
            .map(|(j, c)| if j % 3 == 0 { '改' } else { c })
            .collect::<String>();
        for delete in [true, false] {
            for at in [0, 1, n + 1, n + 2] {
                let mut new = Vec::<&str>::new();
                let mut home = 0;
                let mut copy = 0;
                for i in 0..=old.len() {
                    if i == at {
                        copy = new.len() + keep - 1;
                        new.extend_from_slice(&old[1..=n]);
                    }
                    if i == keep {
                        home = new.len();
                        new.push(&edit);
                    } else if i == 0 || i == n + 1 {
                        new.push(old[i]);
                    } else if i <= n && !delete {
                        new.push("渡口斜阳残雪");
                    }
                }
                for (p, back) in [(pair(&old, &new), false), (pair(&new, &old), true)] {
                    let (a, b) = (&[keep][..], &[copy.min(home), copy.max(home)][..]);
                    let (from, to) = if back { (b, a) } else { (a, b) };
                    assert!(
                        p.links()
                            .iter()
                            .any(|l| l.kind == LinkKind::Unclear && l.old == from && l.new == to),
                        "{n} {keep} {at} {delete} {back}"
                    );
                    assert_eq!(p.heir(if back { copy } else { keep }), None);
                }
            }
        }
    }
}

/// 一列是原样重抄，另一列有改写。删节后插入多少新段都不能
/// 让抄本自动继承旧批注，连续添了引语也不能掩盖中间的删节。
#[test]
fn edits_and_insertions_do_not_prove_the_copy_is_the_original() {
    // 0 为无关新段，其余编号指向旧段；首尾各有一段稳定正文。
    let mut cases = vec![
        (3, vec![1, 0, 3], 0),
        (3, vec![1, 0, 0, 3], 0),
        (4, vec![1, 2, 4], 2),
        (5, vec![1, 2, 4, 5], 5),
        (37, (1..=37).step_by(2).collect(), 0),
        (35, (10..=26).collect(), 0),
        (2, vec![1], 0),
        (4, vec![3, 2], 0),
    ]
    .into_iter()
    .map(|(n, rows, prefix)| (n, rows, prefix, None, 42))
    .collect::<Vec<_>>();
    // 仅靠连续的旧段逐行找会在被删段前停住。长段在任一侧，
    // 或两侧都是短句，只要改写有独立证据就须保留两处去向。
    for width in [3, 5, 6, 8, 9, 10, 11, 12, 15] {
        for short in [1, 3, 0] {
            cases.push((3, vec![1, 3], 0, Some(short), width));
        }
    }
    for (n, rows, prefix, short, width) in cases {
        let line = |i: usize| {
            let len = if (1..=n).contains(&i) && (short == Some(i) || short == Some(0)) {
                width
            } else {
                42
            };
            (0..len)
                .map(|j| char::from_u32(0x4e00 + (i * 42 + j) as u32).unwrap())
                .collect::<String>()
        };
        let text = (0..=n + 1).map(line).collect::<Vec<_>>();
        let old = text.iter().map(String::as_str).collect::<Vec<_>>();
        let edited = rows
            .iter()
            .enumerate()
            .map(|(h, &i)| {
                if i == 0 {
                    line(n + 2 + h)
                } else if i <= prefix {
                    format!("{}{}", if i == 1 { "他想起" } else { "听说" }, old[i])
                } else {
                    old[i]
                        .chars()
                        .enumerate()
                        .map(|(j, c)| if j % 3 == 0 { '改' } else { c })
                        .collect()
                }
            })
            .collect::<Vec<_>>();
        let mut new = vec![old[0]];
        new.extend(edited.iter().map(String::as_str));
        new.push(old[n + 1]);
        new.extend_from_slice(&old[1..=n]);
        for (p, back) in [(pair(&old, &new), false), (pair(&new, &old), true)] {
            for i in 1..=n {
                let copy = rows.len() + 1 + i;
                let home = rows.iter().position(|&x| x == i).map(|j| j + 1);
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
                let actual = if back { &l.old } else { &l.new };
                assert_eq!(
                    p.heir(if back { copy } else { i }),
                    None,
                    "{n} {i} {back} {l:?}"
                );
                assert_eq!(l.kind, LinkKind::Unclear);
                let want = home.into_iter().chain([copy]).collect::<Vec<_>>();
                assert_eq!(actual, &want, "{n} {i} {back}");
            }
            for (h, &i) in rows.iter().enumerate() {
                if i == 0 {
                    assert!(p.links().iter().any(|l| if back {
                        l.kind == LinkKind::Removed && l.old == [h + 1]
                    } else {
                        l.kind == LinkKind::Added && l.new == [h + 1]
                    }));
                }
            }
        }
    }
}

/// 摘录标题与正文无关。扣除另插的一列后，原列和两边的正文
/// 都逐段相同且仍连在一起。标题不应改变原件的段号或标记。
#[test]
fn an_excerpt_title_does_not_displace_a_surrounded_original() {
    for n in [3, 35] {
        let text = (0..n + 3)
            .map(|i| {
                (0..42)
                    .map(|j| char::from_u32(0x4e00 + (i * 42 + j) as u32).unwrap())
                    .collect::<String>()
            })
            .collect::<Vec<_>>();
        let old = text.iter().map(String::as_str).collect::<Vec<_>>();
        let excerpt = old[1..=n]
            .iter()
            .map(|s| {
                s.chars()
                    .enumerate()
                    .map(|(i, c)| if i % 3 == 0 { '改' } else { c })
                    .collect::<String>()
            })
            .collect::<Vec<_>>();
        for at in [0, n + 2, n + 3] {
            for (before, after) in [(false, false), (true, false), (false, true), (true, true)] {
                let mut part = Vec::new();
                if before {
                    part.push("独立新标题");
                }
                part.extend(excerpt.iter().map(String::as_str));
                if after {
                    part.push("摘录结束");
                }
                let mut new = old.clone();
                new.splice(at..at, part.iter().copied());
                let p = pair(&old, &new);
                let r = pair(&new, &old);
                for i in 0..old.len() {
                    let j = i + usize::from(i >= at) * part.len();
                    assert_eq!(p.heir(i), Some(j), "{n} {at} {i} {before} {after}");
                    assert_eq!(r.heir(j), Some(i));
                    let q = TextRange::new(4, 7);
                    assert_eq!(p.locate(i, q).unwrap(), Some((j, q)));
                }
            }
        }
    }
}

#[test]
fn choices_cannot_borrow_a_candidate_from_another_group_or_change_a_settled_link() {
    let old = [
        "起头这一段没有任何变化",
        "城东的闸门应于三月初开放",
        "城东的闸门应于四月初开放",
        "他们随后过了桥去江南",
        "院子里的桂花在九月开放",
        "院子里的桂花在八月开放",
    ];
    let new = [
        old[0],
        "城东的闸门应于五月初开放",
        old[1],
        old[3],
        "院子里的桂花在十月开放",
        old[4],
    ];
    let p = pair(&old, &new);
    assert_eq!(
        p.links()
            .iter()
            .filter(|l| l.kind == LinkKind::Unclear)
            .count(),
        2,
        "{:?}",
        p.links()
    );
    let before = p.links().to_vec();
    assert!(p.confirm(&[]).is_none());
    assert!(p.confirm(&[(&[], &[1])]).is_none());
    assert!(p.confirm(&[(&[0], &[0])]).is_none());
    assert!(p.confirm(&[(&[1], &[5])]).is_none());
    assert!(p.confirm(&[(&[1], &[1]), (&[4], &[9])]).is_none());
    assert!(p.confirm(&[(&[7], &[5])]).is_none());
    assert!(p.confirm(&[(&[1], &[2]), (&[1], &[1])]).is_none());
    assert!(p.confirm(&[(&[1], &[2]), (&[2], &[2])]).is_none());
    assert!(p.confirm(&[(&[1], &[1, 1])]).is_none());
    assert!(p.confirm(&[(&[1, 2], &[1, 2])]).is_none());
    let q = p.confirm(&[(&[1], &[1])]).unwrap();
    assert_eq!(q.heir(1), Some(1));
    assert_eq!(q.heir(2), None);
    assert_eq!(q.heir(4), None);
    assert_eq!(q.heir(3), Some(3));
    assert!(q.confirm(&[(&[1], &[2])]).is_none());
    assert_eq!(p.links(), before);
}
