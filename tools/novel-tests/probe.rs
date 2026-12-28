//! 主指挥离线回放。真去向只读改稿动作保存的来源，绝不根据配对结果生成。
mod edits;
mod stress;

use ai7_text::{LinkKind, Pairing, pair};
use edits::{OPS, P, R};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

fn measure(label: &str, old: &[String], new: &[P]) {
    let before = old.iter().map(String::as_str).collect::<Vec<_>>();
    let after = new.iter().map(|p| p.text.as_str()).collect::<Vec<_>>();
    let now = Instant::now();
    let result = pair(&before, &after);
    let ms = now.elapsed().as_millis();
    let legacy = new.iter().map(|p| p.src.clone()).collect::<Vec<_>>();
    let replay = label.parse::<usize>().is_ok();
    let sources = if replay {
        new.iter().map(|p| p.owners(false)).collect()
    } else {
        legacy.clone()
    };
    let (mut scores, dest) = score(old, new, &result, &sources);
    let old_scores = if replay {
        score(old, new, &result, &legacy).0
    } else {
        scores
    };
    scores[16] = old_scores[16];
    let copied = new.iter().map(|p| p.owners(true)).collect::<Vec<_>>();
    ledger(label, old, &result, &dest, &copied);
    // 额外列出把标记发给复制品的风险。它是严格错配的子集。
    let inherited = result
        .links()
        .iter()
        .filter(|l| {
            !matches!(
                l.kind,
                LinkKind::Unclear | LinkKind::Added | LinkKind::Removed
            )
        })
        .flat_map(|l| l.new.iter().map(move |&j| (l, j)))
        .filter(|(l, j)| {
            l.old
                .iter()
                .any(|i| copied[*j].contains(i) && !sources[*j].contains(i))
        })
        .count();
    let more = [
        old_scores[0],
        old_scores[5],
        old_scores[6],
        old_scores[7],
        copied.iter().filter(|v| !v.is_empty()).count(),
        inherited,
    ];
    println!(
        "{label} {ms} {} {} {}",
        old.len(),
        new.len(),
        scores
            .iter()
            .chain(&more)
            .map(usize::to_string)
            .collect::<Vec<_>>()
            .join(" ")
    );
}

// 旧段只计一类。另记候选缺漏、自动配对中只配到部分来源、漏掉的新增端及最大候选组。
// 相同内容也须分清出现处。多对多逐边核实，不能只命中一边就记满分。
fn score(
    old: &[String],
    new: &[P],
    result: &Pairing,
    sources: &[Vec<usize>],
) -> ([usize; 19], Vec<Vec<usize>>) {
    let mut dest = vec![vec![]; old.len()];
    for (j, owners) in sources.iter().enumerate() {
        for &i in owners {
            if dest[i].last() != Some(&j) {
                dest[i].push(j);
            }
        }
    }
    let mut a = [0; 19];
    let mut counted = vec![false; old.len()];
    let mut seen = vec![false; new.len()];
    for l in result.links() {
        if l.kind == LinkKind::Unclear {
            a[15] += 1;
        } else {
            let right = l.old.iter().all(|&i| dest[i] == l.new)
                && l.new.iter().all(|&j| {
                    let mut ids = sources[j].clone();
                    ids.sort_unstable();
                    ids.dedup();
                    ids == l.old
                });
            a[if right { 17 } else { 18 }] += 1;
        }
        for &j in &l.new {
            assert!(!std::mem::replace(&mut seen[j], true));
            if !matches!(l.kind, LinkKind::Added | LinkKind::Unclear) {
                let mut actual = sources[j].clone();
                actual.sort_unstable();
                actual.dedup();
                if l.old != actual {
                    a[14] += 1;
                }
            }
            if l.kind == LinkKind::Added {
                a[if sources[j].is_empty() { 9 } else { 10 }] += 1;
            }
        }
        for &i in &l.old {
            assert!(!std::mem::replace(&mut counted[i], true));
            if old[i].trim().is_empty() {
                a[11] += 1;
                continue;
            }
            let places = &dest[i];
            let class = match l.kind {
                LinkKind::Unclear => {
                    a[12] = a[12].max(l.new.len());
                    a[13] = a[13].max(l.old.len());
                    if !places.is_empty() && !places.iter().any(|k| l.new.binary_search(k).is_ok())
                    {
                        a[7] += 1;
                    }
                    if !places.iter().all(|k| l.new.binary_search(k).is_ok()) {
                        a[8] += 1;
                    }
                    3
                }
                LinkKind::Removed => {
                    if places.is_empty() {
                        4
                    } else {
                        5
                    }
                }
                _ => {
                    if places.is_empty() {
                        6
                    } else if !l.new.iter().all(|j| places.binary_search(j).is_ok()) {
                        // 单列与旧报告可比的「配到完全无关的位置」。
                        // 旧口径豁免同文与同源副本。这个豁免不影响上方的逐组严格判定。
                        let letters = |s: &str| {
                            s.chars()
                                .filter(|c| c.is_alphanumeric())
                                .collect::<String>()
                        };
                        if l.new.iter().all(|j| places.binary_search(j).is_err()) {
                            let key = letters(&old[i]);
                            if !l.new.iter().any(|&j| {
                                letters(&new[j].text) == key
                                    || sources[j].iter().any(|&k| letters(&old[k]) == key)
                            }) {
                                a[16] += 1;
                            }
                        }
                        2
                    } else if places == &l.new {
                        0
                    } else {
                        1
                    }
                }
            };
            a[class] += 1;
        }
    }
    assert!(counted.iter().all(|&v| v) && seen.iter().all(|&v| v));
    (a, dest)
}

fn replay(index: usize) {
    let name = ["儒林", "老残", "呐喊", "朝花"][index / 300];
    let seed = (index % 300) as u64;
    let mut draw = R(seed ^ 0xABCDEF);
    let ops = (0..1 + draw.to(4)).map(|_| OPS[draw.to(OPS.len())]);
    let old = edits::book(name);
    let mut r = R(seed * 7919);
    let new = ops.fold(edits::start(&old), |items, action| {
        edits::op(action, &mut r, items)
    });
    measure(&index.to_string(), &old, &new);
}

fn main() {
    let args: Vec<_> = std::env::args().collect();
    if args[1] == "four" {
        let workers: usize = args[2].parse().unwrap();
        let next = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| {
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= 1200 {
                            break;
                        }
                        replay(i);
                    }
                });
            }
        });
        return;
    }
    if args[1] == "rotation" {
        // 一百万字，任意两段都是不同的字。不存在按原地改写的解释。
        let mut old: Vec<_> = (0..3906)
            .map(|k| char::from_u32(0x4e00 + k).unwrap().to_string().repeat(256))
            .collect();
        old[3905].push_str(&"终".repeat(64));
        let mut new = edits::start(&old);
        new.rotate_left(old.len() / 2);
        measure("rotation", &old, &new);
        return;
    }
    let (kind, chars, how) = match &*args[1] {
        "ordinary" => ("普通", 1_000_000, "换1"),
        "crowded" | "swap" | "slide" => ("似30/4", 300_000, "换1"),
        "clauses" => ("条文数", 300_000, "换1+少拆2+少并3+挪10"),
        _ => panic!("unknown replay"),
    };
    let mut rng = stress::Rng::new(args[2].parse().unwrap());
    let old = stress::base(kind, chars, &mut rng);
    let mut new = stress::edit(&old, how, &mut rng);
    match &*args[1] {
        "swap" => {
            for i in 0..100 {
                new.swap(1000 + i, 6000 + i);
            }
        }
        "slide" => {
            let block = new.drain(6000..6100).collect::<Vec<_>>();
            new.splice(1000..1000, block);
        }
        _ => {}
    }
    let new = new
        .into_iter()
        .map(|(text, src)| P::stress(text, src))
        .collect::<Vec<_>>();
    measure(&args[1], &old, &new);
}

// 逐条复核用，记录段序号、关系和移动位，不写书稿。每轮一份，保留空段。
// 准备和对照分别调用本程序，两个版本使用完全相同的动作。
fn ledger(
    label: &str,
    old: &[String],
    results: &Pairing,
    dest: &[Vec<usize>],
    copies: &[Vec<usize>],
) {
    let Some(dir) = std::env::var_os("PAIR_LEDGER") else {
        return;
    };
    let mut bytes = Vec::new();
    for (i, places) in dest.iter().enumerate() {
        bytes.extend_from_slice(&[0, if old[i].trim().is_empty() { 2 } else { 0 }]);
        for index in [1, i, places.len()]
            .into_iter()
            .chain(places.iter().copied())
        {
            bytes.extend_from_slice(&u32::try_from(index).unwrap().to_le_bytes());
        }
    }
    for (j, indices) in copies.iter().enumerate() {
        if !indices.is_empty() {
            bytes.extend_from_slice(&[0, 1]);
            for index in std::iter::once(indices.len())
                .chain(indices.iter().copied())
                .chain([1, j])
            {
                bytes.extend_from_slice(&u32::try_from(index).unwrap().to_le_bytes());
            }
        }
    }
    for l in results.links() {
        bytes.push(match l.kind {
            LinkKind::Same => 1,
            LinkKind::Edited => 2,
            LinkKind::Split => 3,
            LinkKind::Merged => 4,
            LinkKind::Unclear => 5,
            LinkKind::Removed => 6,
            LinkKind::Added => 7,
        });
        bytes.push(u8::from(l.moved));
        for indices in [&l.old, &l.new] {
            for index in std::iter::once(indices.len()).chain(indices.iter().copied()) {
                bytes.extend_from_slice(&u32::try_from(index).unwrap().to_le_bytes());
            }
        }
    }
    std::fs::write(
        std::path::PathBuf::from(dir).join(format!("{label}.bin")),
        bytes,
    )
    .unwrap();
}
