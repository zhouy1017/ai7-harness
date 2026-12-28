//! 新旧两稿配对：挪章、重复句、合拆再撤销。

use ai7_text::{LinkKind, Pairing, QuoteMatch, find_quote, pair};
use serde_json::Value;

use super::{json, list, string};

fn show(pairing: &Pairing) -> Vec<String> {
    let numbers = |all: &[usize]| {
        all.iter()
            .map(usize::to_string)
            .collect::<Vec<_>>()
            .join(",")
    };
    pairing
        .links()
        .iter()
        .map(|link| {
            let kind = match link.kind {
                LinkKind::Same => "same",
                LinkKind::Edited => "edited",
                LinkKind::Split => "split",
                LinkKind::Merged => "merged",
                LinkKind::Unclear => "unclear",
                LinkKind::Removed => "removed",
                LinkKind::Added => "added",
            };
            let moved = if link.moved { " moved" } else { "" };
            format!(
                "{kind} {}>{}{moved}",
                numbers(&link.old),
                numbers(&link.new)
            )
        })
        .collect()
}

#[test]
fn samples_pair_as_written() {
    let mut wrong = Vec::new();
    for case in list(&json("pairing.json")) {
        let texts = |key: &str| list(&case[key]).iter().map(string).collect::<Vec<_>>();
        let (old, new) = (texts("old"), texts("new"));
        let pairing = pair(&old, &new);
        let expected: Vec<_> = list(&case["links"]).iter().map(string).collect();
        let found = show(&pairing);
        if found != expected {
            wrong.push(format!(
                "{}\n  期望 {expected:?}\n  得到 {found:?}",
                case["name"]
            ));
        }
        for mark in case["marks"].as_array().into_iter().flatten() {
            let (at, quote) = (
                mark["old"].as_u64().unwrap() as usize,
                string(&mark["quote"]),
            );
            let QuoteMatch::Once(range) = find_quote(old[at], quote) else {
                panic!("{}：{quote} 要恰好出现一次", case["name"]);
            };
            let found = pairing
                .locate(at, range)
                .unwrap()
                .map(|(number, range)| format!("{number} {}", range.slice(new[number]).unwrap()));
            let expected = match &mark["to"] {
                Value::Null => None,
                to => Some(string(to).to_owned()),
            };
            if found != expected {
                wrong.push(format!(
                    "{} {quote}：期望 {expected:?}，得到 {found:?}",
                    case["name"]
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// 固定的伪随机数，每次、每台机器都一样。
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as usize % sides
    }
}

/// 随意增删改挪拆并之后：每段恰好出现一次，一个新段最多接一个号，两次算的一样，给出的新位置文字一字不差。
#[test]
fn random_changes_never_misplace_text() {
    let words = [
        "渡口", "周伯", "𠮷田", "雨", "不", "走了", "缆绳", "天亮", "e\u{301}", "说",
    ];
    let mut dice = Dice(20_261_224);
    let mut located = 0;
    for _ in 0..400 {
        let line = |dice: &mut Dice| -> String {
            let count = dice.roll(12);
            let mut text: String = (0..count).map(|_| words[dice.roll(words.len())]).collect();
            if count > 0 {
                text += "。";
            }
            text
        };
        let old: Vec<String> = (0..dice.roll(12)).map(|_| line(&mut dice)).collect();
        let mut new = old.clone();
        for _ in 0..dice.roll(5) {
            let at = dice.roll(new.len() + 1);
            match dice.roll(5) {
                0 => new.insert(at, line(&mut dice)),
                1 if at < new.len() => {
                    new.remove(at);
                }
                2 if at < new.len() => {
                    let moved = new.remove(at);
                    let to = dice.roll(new.len() + 1);
                    new.insert(to, moved);
                }
                3 if at + 1 < new.len() => {
                    let rear = new.remove(at + 1);
                    new[at] += &rear;
                }
                4 if at < new.len() => new[at].insert(0, '他'),
                _ => {}
            }
        }
        let old: Vec<&str> = old.iter().map(String::as_str).collect();
        let new: Vec<&str> = new.iter().map(String::as_str).collect();
        let pairing = pair(&old, &new);
        assert_eq!(show(&pairing), show(&pair(&old, &new)));
        let mut olds: Vec<_> = pairing.links().iter().flat_map(|link| &link.old).collect();
        let mut news: Vec<_> = pairing.links().iter().flat_map(|link| &link.new).collect();
        olds.sort_unstable();
        news.sort_unstable();
        assert!(
            olds.into_iter().copied().eq(0..old.len()),
            "{old:?} {new:?}"
        );
        assert!(
            news.into_iter().copied().eq(0..new.len()),
            "{old:?} {new:?}"
        );
        let mut heirs: Vec<_> = (0..old.len()).filter_map(|at| pairing.heir(at)).collect();
        let count = heirs.len();
        heirs.sort_unstable();
        heirs.dedup();
        assert_eq!(heirs.len(), count, "一个新段接了两个号");
        for (at, text) in old.iter().enumerate() {
            for range in ai7_text::clusters(text) {
                if let Some((number, found)) = pairing.locate(at, range).unwrap() {
                    assert_eq!(found.slice(new[number]), range.slice(text));
                    located += 1;
                }
            }
        }
    }
    assert!(located > 1000, "只搬成了 {located} 处");
}

/// 整本书每段都改过，也要在可接受的时间里配完；超长段同样。
#[test]
fn a_whole_book_and_a_huge_paragraph_finish() {
    let old: Vec<String> = (0..300)
        .map(|n| {
            format!(
                "第{n}天他沿着第{}条河走到了{}号渡口，等船的人都认得他。",
                n * 7,
                n * 13
            )
        })
        .collect();
    let new: Vec<String> = old.iter().map(|text| text.replace('，', ",又")).collect();
    let old: Vec<&str> = old.iter().map(String::as_str).collect();
    let new: Vec<&str> = new.iter().map(String::as_str).collect();
    let pairing = pair(&old, &new);
    let straight = (0..old.len())
        .filter(|&at| pairing.heir(at) == Some(at))
        .count();
    let wrong = (0..old.len())
        .filter(|&at| pairing.heir(at).is_some_and(|new| new != at))
        .count();
    assert_eq!((straight, wrong), (old.len(), 0));

    let long = "天色𠮷暗下来，他没有说话。".repeat(8000);
    let changed = long.replacen("他没有", "他始终没有", 3000);
    let (old, new) = ([long.as_str()], [changed.as_str()]);
    assert_eq!(show(&pair(&old, &new)), ["edited 0>0"]);
}

/// 自拟的一批段落，每段的词随机挑，互不相像，长短不一。
fn paragraphs(dice: &mut Dice, count: usize) -> Vec<String> {
    let words = [
        "渡口",
        "船家",
        "缆绳",
        "雨夜",
        "桥头",
        "铺子",
        "灯笼",
        "老周",
        "信封",
        "抽屉",
        "天亮",
        "岸上",
        "风声",
        "石阶",
        "茶馆",
        "掌柜",
        "算盘",
        "柴门",
        "雪地",
        "脚印",
        "马车",
        "包袱",
        "铜钱",
        "学堂",
        "先生",
        "窗纸",
        "炉火",
        "米缸",
        "集市",
        "钟楼",
        "河水",
        "竹篮",
        "祠堂",
        "麦田",
        "山路",
        "药铺",
        "戏台",
        "锣鼓",
        "棉袄",
        "油纸伞",
        "说起",
        "看见",
        "忽然",
        "慢慢",
        "回头",
        "走进",
        "放下",
        "想到",
        "听着",
        "等到",
        "搬来",
        "收拾",
        "已经",
        "还在",
        "只剩",
    ];
    let mut all = Vec::new();
    for _ in 0..count {
        let mut text = String::new();
        for at in 0..8 + dice.roll(14) {
            if at > 0 && at % 5 == 0 {
                text += "，";
            }
            text += words[dice.roll(words.len())];
        }
        all.push(text + "。");
    }
    all
}

/// 改一个字，不挑位置。
fn change_one(dice: &mut Dice, text: &str) -> String {
    let mut chars: Vec<char> = text.chars().collect();
    let at = dice.roll(chars.len());
    chars[at] = '某';
    chars.into_iter().collect()
}

/// `home[i]` 是旧稿第 i 段在新稿里的真正位置。返回认出几段，认错一段就不过。
fn count_right(old: &[String], new: &[String], home: &[usize]) -> usize {
    let old: Vec<&str> = old.iter().map(String::as_str).collect();
    let new: Vec<&str> = new.iter().map(String::as_str).collect();
    let pairing = pair(&old, &new);
    let mut right = 0;
    for (at, &home) in home.iter().enumerate() {
        match pairing.heir(at) {
            Some(new) if new == home => right += 1,
            Some(new) => panic!("第 {at} 段本来在 {home}，认成了 {new}"),
            None => {}
        }
    }
    right
}

#[test]
fn a_whole_book_without_indents_keeps_every_paragraph() {
    let mut dice = Dice(7);
    let mut old = Vec::new();
    for (at, text) in paragraphs(&mut dice, 600).into_iter().enumerate() {
        old.push(format!("　　“{text}”"));
        // 到处重复的短句，和隔几十段又出现的长句。
        old.push("　　“知道了。”他说。".to_owned());
        if at % 40 == 0 {
            old.push("　　“船到底什么时候才开？”那人又问了一遍。".to_owned());
        }
    }
    let plain = |text: &String| {
        text.replace("　　", "")
            .replace('“', "「")
            .replace('”', "」")
    };
    let new: Vec<String> = old.iter().map(plain).collect();
    let home: Vec<_> = (0..old.len()).collect();
    assert_eq!(count_right(&old, &new, &home), old.len());
}

#[test]
fn far_moves_with_a_changed_character_are_found() {
    let mut dice = Dice(11);
    let old = paragraphs(&mut dice, 400);

    // 20 段各自挪到很远的地方，各改一个字。
    let mut order: Vec<usize> = (0..old.len()).collect();
    for number in 0..20 {
        let at = order.iter().position(|&one| one == number * 9).unwrap();
        let one = order.remove(at);
        order.insert(210 + number * 9, one);
    }
    let picked = |old_at: usize| old_at < 180 && old_at.is_multiple_of(9);
    check_moved(&mut dice, &old, &order, picked);

    // 一整章 100 段挪到后面，每段改一个字。
    let mut order: Vec<usize> = (0..old.len()).collect();
    let chapter: Vec<_> = order.drain(50..150).collect();
    order.splice(250..250, chapter);
    check_moved(&mut dice, &old, &order, |old_at| {
        (50..150).contains(&old_at)
    });
}

fn check_moved(dice: &mut Dice, old: &[String], order: &[usize], changed: impl Fn(usize) -> bool) {
    let mut new = Vec::new();
    let mut home = vec![0; old.len()];
    for (at, &from) in order.iter().enumerate() {
        home[from] = at;
        new.push(if changed(from) {
            change_one(dice, &old[from])
        } else {
            old[from].clone()
        });
    }
    assert_eq!(count_right(old, &new, &home), old.len());
}

/// 几百段长得差不多的流水账挪了位置又改了字：可以认不出，不能认错。
#[test]
fn look_alikes_moved_together_are_never_guessed() {
    let mut dice = Dice(13);
    let old: Vec<String> = (0..300)
        .map(|n| {
            format!(
                "本月第{}天，铺子收进铜钱{}串，付给船家{}串，余下的都锁进了柜子里。",
                n % 30,
                100 + dice.roll(800),
                10 + dice.roll(80)
            )
        })
        .collect();
    // 中间隔着没动的段，流水账从它们前面挪到后面。
    let others = paragraphs(&mut dice, 50);
    let before = [&old[..], &others].concat();
    let ledger = old.iter().map(|text| text.replace("都锁进", "全锁进"));
    let after: Vec<String> = others.iter().cloned().chain(ledger).collect();
    let home: Vec<usize> = (50..350).chain(0..50).collect();
    assert!(count_right(&before, &after, &home) >= others.len());
}

/// 换掉百分之几的字，至少一个。标点不动。
fn garble(dice: &mut Dice, text: &str, percent: usize) -> String {
    let mut chars: Vec<char> = text.chars().collect();
    let mut places: Vec<usize> = (0..chars.len())
        .filter(|&at| chars[at].is_alphanumeric())
        .collect();
    for _ in 0..(places.len() * percent).div_ceil(100).max(1) {
        let at = places.swap_remove(dice.roll(places.len()));
        // 换进来的字各不相同，也不会和原来的撞上。
        chars[at] = char::from_u32(0x8000 + dice.roll(3000) as u32).unwrap();
    }
    chars.into_iter().collect()
}

/// 长得像的几段换了位置，又都改了字：可以说不清，不能配到别人头上。
/// 差得够多的要认得出，差得太少的要列为待重定位，都不能当成删了。
#[test]
fn look_alikes_that_trade_places_never_take_the_wrong_number() {
    let orders: [&[usize]; 5] = [&[0, 1], &[1, 0], &[1, 2, 0], &[2, 0, 1], &[2, 1, 0]];
    let mut dice = Dice(306);
    for (apart, changed) in [(5, 3), (5, 10), (10, 3), (20, 3), (20, 10), (30, 3)] {
        for order in orders {
            // 挨着的，和中间隔着几段没改的。
            for between in [0, 1, 4] {
                let plain = paragraphs(&mut dice, 200);
                let (mut old, mut new, mut home) = (Vec::new(), Vec::new(), Vec::new());
                let mut family = Vec::new();
                for block in plain.chunks_exact(order.len() * between + 8) {
                    let mut kin = vec![block[0].clone()];
                    while kin.len() < order.len() {
                        kin.push(garble(&mut dice, &block[0], apart));
                    }
                    let start = old.len();
                    for (at, &from) in order.iter().enumerate() {
                        let shown = order.iter().position(|&one| one == at).unwrap();
                        family.push(old.len());
                        old.push(kin[at].clone());
                        home.push(start + shown * (between + 1));
                        new.push(garble(&mut dice, &kin[from], changed));
                        for text in &block[1 + at * between..][..between] {
                            home.push(new.len());
                            old.push(text.clone());
                            new.push(text.clone());
                        }
                    }
                    for text in &block[block.len() - 7..] {
                        home.push(new.len());
                        old.push(text.clone());
                        new.push(text.clone());
                    }
                }
                let right = count_right(&old, &new, &home);
                let case = format!("差 {apart}% 改 {changed}% {order:?} 隔 {between}");
                if apart >= 20 {
                    assert_eq!(right, old.len(), "{case}");
                    continue;
                }
                let olds: Vec<&str> = old.iter().map(String::as_str).collect();
                let news: Vec<&str> = new.iter().map(String::as_str).collect();
                let pairing = pair(&olds, &news);
                let unclear = |link: &&ai7_text::Link| link.kind == LinkKind::Unclear;
                let waiting = pairing.links().iter().filter(unclear);
                let waiting: Vec<usize> = waiting.flat_map(|link| link.old.clone()).collect();
                assert_eq!(right + waiting.len(), old.len(), "{case}");
                assert!(waiting.iter().all(|at| family.contains(at)), "{case}");
            }
        }
    }
}

/// 整本每段都改几个字，没有换位置的：不能因为多核了一遍就列出一堆待重定位。
#[test]
fn ordinary_edits_stay_paired() {
    let mut dice = Dice(17);
    let old = paragraphs(&mut dice, 600);
    let home: Vec<usize> = (0..old.len()).collect();
    for percent in [1, 10, 25] {
        let new: Vec<String> = old
            .iter()
            .map(|text| garble(&mut dice, text, percent))
            .collect();
        let right = count_right(&old, &new, &home);
        assert!(right * 100 >= old.len() * 99, "{percent}%：{right}");
    }
}

/// T-425 以前两两细比要几分钟，另开线程，超时立即报错。比较次数的增长另由单元测试逐次计数。
fn timed_pair(old: Vec<String>, new: Vec<String>) -> (Vec<ai7_text::Link>, std::time::Duration) {
    let (done, wait) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let old: Vec<&str> = old.iter().map(String::as_str).collect();
        let new: Vec<&str> = new.iter().map(String::as_str).collect();
        let started = std::time::Instant::now();
        let pairing = pair(&old, &new);
        let elapsed = started.elapsed();
        let _ = done.send((pairing.links().to_vec(), elapsed));
    });
    wait.recv_timeout(std::time::Duration::from_secs(100))
        .expect("成片相似的段落没有封住，一百秒还没配完")
}

/// `home[i]` 是旧稿第 i 段在新稿里的真正位置，删掉了的是 `None`。返回认出几段、说不清几段；
/// 认错一段、把还在的说成删了，都不过。
fn pair_look_alikes(
    old: Vec<String>,
    new: Vec<String>,
    home: Vec<Option<usize>>,
) -> (usize, usize) {
    let new_count = new.len();
    let (links, _) = timed_pair(old, new);
    let mut accounted = vec![false; new_count];
    let (mut right, mut waiting) = (0, 0);
    for link in &links {
        assert_ne!(link.kind, LinkKind::Added, "新段都有来处：{link:?}");
        for &at in &link.new {
            assert!(!std::mem::replace(&mut accounted[at], true));
        }
        for &at in &link.old {
            match (link.kind, home[at]) {
                (LinkKind::Unclear, Some(_)) => waiting += 1,
                (LinkKind::Unclear, None) => {}
                (LinkKind::Removed, None) => {}
                (LinkKind::Removed, Some(_)) => panic!("第 {at} 段还在，说成了删掉"),
                (_, home) => {
                    assert_eq!(link.new.as_slice(), home.as_slice(), "第 {at} 段认错了");
                    right += 1;
                }
            }
        }
    }
    assert!(accounted.into_iter().all(|seen| seen));
    assert_eq!(right + waiting, home.iter().flatten().count());
    (right, waiting)
}

/// 短段不能单独认挪动，连着两字的线索又多得查不完。两类不能混在一起，也不能漏掉两头。
#[test]
fn crowded_short_blocks_are_unclear_on_both_sides() {
    let blocks = |a, b| [vec![a; 1_100], vec![b; 1_100]].concat();
    let old = blocks("甲乙丙", "天地人");
    let new = blocks("天地和", "甲乙丁");
    let paired = pair(&old, &new);
    let links = paired.links();
    assert_eq!(links.len(), 2);
    for (at, link) in links.iter().enumerate() {
        let block = |i: usize| i * 1_100..(i + 1) * 1_100;
        assert_eq!(link.kind, LinkKind::Unclear);
        assert!(link.old.iter().copied().eq(block(at)));
        assert!(link.new.iter().copied().eq(block(1 - at)));
    }
}

/// 过了不动的标题，在全书找挪动时才遇到 300 个对手。没挤进前 256 的也有来处，真正新增的另算。
#[test]
fn crowded_moves_include_both_ends_and_leave_real_additions_alone() {
    let old = [
        "本月铺子照常开门收进铜钱若干都锁进柜子里",
        "附录各地气象记录",
    ];
    let mut new = vec![old[1]];
    new.extend(std::iter::repeat_n(
        "本月铺子照常开门收进铜钱若干都锁进柜子中",
        300,
    ));
    new.push("山谷的风越刮越大");
    let forward = pair(&old, &new);
    let backward = pair(&new, &old);
    for (paired, reverse) in [(&forward, false), (&backward, true)] {
        let links = paired.links();
        assert_eq!(links.len(), 3);
        let copies = links
            .iter()
            .find(|link| link.kind == LinkKind::Unclear)
            .unwrap();
        let (one, many) = if reverse {
            (&copies.new, &copies.old)
        } else {
            (&copies.old, &copies.new)
        };
        assert_eq!(one, &[0]);
        assert!(many.iter().copied().eq(1..=300));
        let extra = links.last().unwrap();
        if reverse {
            assert_eq!(extra.kind, LinkKind::Removed);
            assert_eq!(extra.old, [301]);
        } else {
            assert_eq!(extra.kind, LinkKind::Added);
            assert_eq!(extra.new, [301]);
        }
    }
}

/// 同一个字不能算给两段。前一段取走三万字后，后一段只剩一万，不能断言拆并。
#[test]
fn very_long_overlapping_copies_are_ambiguous() {
    let whole = "甲".repeat(40_000);
    let part = "甲".repeat(30_000);
    let (one, two) = ([whole.as_str()], [part.as_str(); 2]);
    assert_eq!(show(&pair(&one, &two)), ["unclear 0>0,1"]);
    assert_eq!(show(&pair(&two, &one)), ["unclear 0,1>0"]);
}

/// 逐字不变时，每个段的开头、末尾和段号全要对。只给合并段多加一个句号时，
/// 补查也必须找回十段。八段模糊候选的计分边界由文字包同名回归测试直接核对。
#[test]
fn long_partial_merges_use_the_same_score_as_the_character_diff() {
    let mut seed = 12_345_u32;
    let text: Vec<char> = (0..2_600)
        .map(|_| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            char::from_u32(0x4E00 + (seed >> 16) % 128).unwrap()
        })
        .collect();
    let joined: String = text.iter().collect();
    let whole = [joined.as_str()];
    let check = |sizes: [usize; 10]| {
        let mut from = 0;
        let lines = sizes.map(|n| {
            let start = from;
            from += n;
            text[start..from].iter().collect::<String>()
        });
        assert_eq!(from, text.len());
        let parts = lines.each_ref().map(String::as_str);
        use ai7_text::TextRange;
        let both = pair(&parts, &whole);
        let rev = pair(&whole, &parts);
        assert_eq!(show(&both), ["merged 0,1,2,3,4,5,6,7,8,9>0"]);
        assert_eq!(show(&rev), ["split 0>0,1,2,3,4,5,6,7,8,9"]);
        assert_eq!(rev.heir(0), Some(0));
        let mut offset = 0;
        for (i, n) in sizes.into_iter().enumerate() {
            let n = n as u32;
            let first = TextRange::new(0, 1);
            let start = TextRange::new(offset, offset + 1);
            assert_eq!(both.locate(i, first).unwrap(), Some((0, start)));
            assert_eq!(rev.locate(0, start).unwrap(), Some((i, first)));
            let tail = TextRange::new(n - 1, n);
            offset += n;
            let pos = TextRange::new(offset - 1, offset);
            assert_eq!(both.heir(i), (i == 0).then_some(0));
            assert_eq!(both.locate(i, tail).unwrap(), Some((0, pos)));
            assert_eq!(rev.locate(0, pos).unwrap(), Some((i, tail)));
            if i < 9 {
                assert_eq!(
                    rev.locate(0, TextRange::new(offset - 1, offset + 1))
                        .unwrap(),
                    None
                );
            }
        }
        let marked = format!("{joined}。");
        let whole = [marked.as_str()];
        let merged = pair(&parts, &whole);
        let split = pair(&whole, &parts);
        assert_eq!(show(&merged), ["unclear 0,1,2,3,4,5,6,7,8,9>0"]);
        assert_eq!(show(&split), ["unclear 0>0,1,2,3,4,5,6,7,8,9"]);
    };
    check([440, 760, 50, 50, 50, 50, 50, 60, 590, 500]);
    check([440, 900, 25, 25, 25, 25, 25, 45, 590, 500]);
}

/// 每段都只差一个数、每段都改过：分不清谁是谁的可以说不清，不能认错，也不能说成删了又新加。
#[test]
fn numbered_clauses_finish_without_a_wrong_guess() {
    let mut dice = Dice(425);
    let old: Vec<String> = (1..=1_500)
        .map(|n| format!("第{n}条，本条所称的事项由主管部门按规定的程序办理登记和备案。"))
        .collect();
    let new: Vec<String> = old.iter().map(|text| garble(&mut dice, text, 1)).collect();
    let home = (0..old.len()).map(Some).collect();
    let (right, waiting) = pair_look_alikes(old, new, home);
    assert_eq!(right + waiting, 1_500);
}

fn clauses(count: usize) -> Vec<String> {
    (0..count)
        .map(|n| format!("第{n:04}条，本条所称事项由主管部门按规定程序办理登记备案。"))
        .collect()
}

/// 一大截整块删掉，留下的每条又改一个字。删掉的条文也很像，不能拿它顶替还在的。
#[test]
fn a_large_cut_does_not_shift_the_remaining_numbers() {
    let old = clauses(3_000);
    let mut dice = Dice(4251);
    let mut home = vec![None; old.len()];
    let mut new = Vec::new();
    for at in (0..700).chain(2_300..old.len()) {
        home[at] = Some(new.len());
        new.push(garble(&mut dice, &old[at], 1));
    }
    let (right, waiting) = pair_look_alikes(old, new, home);
    assert_eq!(right + waiting, 1_400);
}

/// 每条都改了三成，仍超过配对的六成线。两半对调后不能只按认挪动的八成线找回漏比的条文。
#[test]
fn changing_thirty_percent_does_not_erase_whole_clauses() {
    let mut old = clauses(2_000);
    let mut dice = Dice(4252);
    let mut new: Vec<_> = old.iter().map(|s| garble(&mut dice, s, 30)).collect();
    new.rotate_left(1_000);
    // 这一条挪过未改的附录标题，局部一定没比过，只有全书找回时用六成线才不会算删。
    let note = "甲乙丙丁戊己庚辛壬癸春夏秋冬东西南北上下";
    old.push(note.to_owned());
    old.push("附录材料清单".to_owned());
    new.push("附录材料清单".to_owned());
    new.push(garble(&mut dice, note, 30));
    let home = (1_000..2_000).chain(0..1_000).chain([2_001, 2_000]);
    let (right, waiting) = pair_look_alikes(old, new, home.map(Some).collect());
    assert_eq!(right + waiting, 2_002);
}

/// 删去一大块，余下每四条并排印成一段。找不到单独的一条时，也得查它是不是并进了长段。
#[test]
fn merged_survivors_of_a_large_cut_are_not_removed() {
    let old = clauses(3_200);
    let mut dice = Dice(4253);
    let mut home = vec![None; old.len()];
    let mut new = Vec::new();
    for at in (0..1_200).chain(2_000..old.len()).step_by(4) {
        home[at..at + 4].fill(Some(new.len()));
        new.push(garble(&mut dice, &old[at..at + 4].concat(), 1));
    }
    let (right, waiting) = pair_look_alikes(old, new, home);
    assert_eq!(right + waiting, 2_400);
}

/// 一万条只差编号的条文，每条改字，另有拆并和整块挪动。只计配对，造稿和核对都不算。
#[test]
fn mixed_edits_to_three_hundred_thousand_characters_stay_bounded() {
    let old = clauses(10_000);
    assert_eq!(
        old.iter().map(|s| s.chars().count()).sum::<usize>(),
        300_000
    );
    let mut dice = Dice(4254);
    let mut new = Vec::new();
    let mut home = vec![0..0; old.len()];
    let mut order: Vec<_> = (0..old.len()).step_by(10).collect();
    order[200..800].rotate_left(100);
    for start in order {
        for at in start..start + 10 {
            let mut text = garble(&mut dice, &old[at], 1);
            let first = new.len();
            match at % 10 {
                0 => {
                    let rest = text.split_off(text.char_indices().nth(15).unwrap().0);
                    new.extend([text, rest]);
                }
                5 => {
                    new.last_mut().unwrap().push_str(&text);
                    home[at] = first - 1..first;
                    continue;
                }
                _ => new.push(text),
            }
            home[at] = first..new.len();
        }
    }
    let (links, elapsed) = timed_pair(old, new);
    eprintln!("30 万字成片相似，改字、拆并和挪动：{elapsed:?}");
    if !cfg!(debug_assertions) {
        assert!(elapsed <= std::time::Duration::from_secs(5), "{elapsed:?}");
    }
    for link in &links {
        assert!(
            !matches!(link.kind, LinkKind::Removed | LinkKind::Added),
            "{link:?}"
        );
        if link.kind != LinkKind::Unclear {
            for &at in &link.old {
                assert!(
                    home[at].clone().eq(link.new.iter().copied()),
                    "第 {at} 条认错了：{link:?}"
                );
            }
        }
    }
}

/// 名录：句子的骨架都一样，靠姓名、籍贯认得出。删掉一截、每段又改了字，收窄以后也还要认得出。
#[test]
fn a_directory_with_every_entry_changed_is_still_recognised() {
    let mut dice = Dice(4_250);
    let mut name = |letters: usize| -> String {
        let letter = |_| char::from_u32(0x4E00 + dice.roll(3_000) as u32).unwrap();
        (0..letters).map(letter).collect()
    };
    let old: Vec<String> = (0..2_500)
        .map(|n| {
            format!(
                "{}，男，汉族，{}年{}月生，{}人，曾任{}县县长、省政府参事。",
                name(3),
                1880 + n % 80,
                1 + n % 12,
                name(2),
                name(2)
            )
        })
        .collect();
    let gone = 700..760;
    let kept = (0..old.len()).filter(|at| !gone.contains(at));
    let new: Vec<String> = kept.map(|at| garble(&mut dice, &old[at], 1)).collect();
    let home = (0..old.len()).map(|at| match at {
        0..700 => Some(at),
        760.. => Some(at - 60),
        _ => None,
    });
    let (right, _) = pair_look_alikes(old, new, home.collect());
    assert!(right >= 2_400, "{right}");
}

/// 普通稿子每几段并成一段、并好的又各改一个字：一段都不能丢，也不能因为比的次数不够就说不清。
#[test]
fn ordinary_paragraphs_run_together_are_all_found() {
    let mut dice = Dice(42_500);
    let old = paragraphs(&mut dice, 6_000);
    for size in [4, 8] {
        let joined = old.chunks(size).map(|some| some.concat());
        let new = joined.map(|text| change_one(&mut dice, &text)).collect();
        let home = (0..old.len()).map(|at| Some(at / size)).collect();
        let (right, waiting) = pair_look_alikes(old.clone(), new, home);
        assert_eq!((right, waiting), (old.len(), 0), "{size} 段并一段");
    }
}
