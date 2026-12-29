//! 只给被测函数两份正文。出题位置、来源、旧字、新字与标记去向都从独立的答案读。
use std::{
    fs,
    io::{Cursor, Read},
    path::Path,
};

use ai7_archive::{Baselines, Chapter, Level, Paragraph, assess_chapters};
use ai7_protocol::ids::{ChapterId, ParagraphId};
use ai7_text::{KeywordKind, Lexicon, LinkKind, TextRange, pair, utf16_len};
use serde_json::Value;
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::word_export::reader::{View, paragraphs, parse};

pub(crate) struct Change {
    pub paragraph: usize,
    pub original: TextRange,
    pub changed: TextRange,
}

/// 远离植入点的一段原文。取能逐字核实的前后缀，位置不靠搜索引文猜测。
impl Change {
    pub fn stable(&self, original: &str, variant: &str) -> (TextRange, TextRange) {
        let end = utf16_len(original);
        let (a, b) = if self.original.start >= end - self.original.end {
            let last = original
                .chars()
                .take(8)
                .map(|c| c.len_utf16() as u32)
                .sum::<u32>()
                .min(self.original.start);
            (TextRange::new(0, last), TextRange::new(0, last))
        } else {
            let n = original
                .chars()
                .rev()
                .take(8)
                .map(|c| c.len_utf16() as u32)
                .sum::<u32>()
                .min(end - self.original.end);
            let actual = utf16_len(variant);
            (
                TextRange::new(end - n, end),
                TextRange::new(actual - n, actual),
            )
        };
        assert!(a.end > a.start && a.slice(original).unwrap() == b.slice(variant).unwrap());
        (a, b)
    }
}

fn checked_path(path: &Path) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let mut current = root.to_path_buf();
    for step in path.strip_prefix(root).unwrap().components() {
        assert!(matches!(step, std::path::Component::Normal(_)));
        current.push(step);
        let meta = fs::symlink_metadata(&current).unwrap();
        assert!(!meta.is_symlink(), "不允许通过链接读取测试资料");
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            assert_eq!(meta.file_attributes() & 0x400, 0, "测试目录含重解析点");
        }
    }
}

fn read(path: &Path, digest: &str) -> Vec<u8> {
    checked_path(path);
    let content = fs::read(path).unwrap();
    use std::fmt::Write;
    let mut actual = String::with_capacity(64);
    for b in Sha256::digest(&content) {
        write!(actual, "{b:02x}").unwrap();
    }
    assert!(actual == digest, "样本指纹不一致");
    content
}

#[test]
fn changing_sentence_stops_in_public_books_does_not_upgrade_paragraphs() {
    // 四本 T-425 样书，摘要来自 tools/admission/check.py 的 SAMPLES。
    let samples = [
        (
            "wujingzi-rulin-waishi.docx",
            "2d59edf22ecdb3dbcb7a62c0d7b56daadd066c3349dbeee78bf92f7d59074581",
        ),
        (
            "liue-laocan-youji.docx",
            "db25d1a9afe8d3672a789ae8d37a84bc1f8464b014d8621f2403795814cacb8f",
        ),
        (
            "luxun-nahan.docx",
            "13afe4783cd2c82f77c99582c62df0fcf13e3aa72ef562fe1d023bf11f1182d3",
        ),
        (
            "luxun-zhaohua-xishi.docx",
            "9d515a2245a158bbbcbdb8139e3877d5ee36437ce25a0924b92516c90f973cc7",
        ),
    ];
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("SampleBooks");
    let lexicon = Lexicon::new([""; 0]);
    let chapter = ChapterId::random();
    let paragraph = ParagraphId::random();
    let mut checked = 0;
    let mut false_touches = [0, 0];
    let mut false_upgrades = [0, 0];
    for (file, digest) in samples {
        let bytes = read(&dir.join(file), digest);
        let mut zip = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut xml = Vec::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_end(&mut xml)
            .unwrap();
        for old in paragraphs(&parse(&xml), View::Accept) {
            if !old.contains('。') {
                continue;
            }
            checked += 1;
            for (style, new_stop) in [".", "．"].into_iter().enumerate() {
                let new = old.replace('。', new_stop);
                let hits = lexicon
                    .touched(&old, &new)
                    .iter()
                    .any(|touch| touch.kind == KeywordKind::Number);
                false_touches[style] += usize::from(hits);

                // 每段单独判档，逐段数清误升次数。
                let [before, after] = [old.as_str(), new.as_str()].map(|text| {
                    [Chapter {
                        id: chapter,
                        level: 1,
                        paragraphs: vec![Paragraph {
                            id: paragraph,
                            text,
                        }],
                    }]
                });
                let report = assess_chapters(
                    &Baselines::all(&before),
                    &after,
                    &lexicon,
                    &[],
                    &Default::default(),
                );
                false_upgrades[style] += usize::from(report.chapters[0].level != Level::Untouched);
            }
        }
    }
    assert_eq!(checked, 2451);
    assert_eq!(false_touches, [0, 0], "误碰数字的段数");
    assert_eq!(false_upgrades, [0, 0], "误升的段数");
}

fn range(pair: &Value) -> TextRange {
    let n = |p: &Value| p.as_u64().unwrap().try_into().unwrap();
    TextRange::new(n(&pair[0]), n(&pair[1]))
}

pub(crate) fn each_book(mut test: impl FnMut(&str, &[&str], &[&str], &[Change], bool)) {
    let level = std::env::var("AI7_NOVEL_SUITE").unwrap_or_default();
    let mut registration = None;
    let (set, daily) = match level.as_str() {
        "" | "daily" => ("dev", true),
        "dev" => ("dev", false),
        "holdout" => {
            assert_eq!(std::env::var("AI7_TASK_ID").as_deref(), Ok("T-446"));
            let view = std::env::var("AI7_NOVEL_VIEW")
                .expect("留出集应经过 run.py algorithm --holdout 登记");
            let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join(".runtime/T-446");
            let log = dir.join("holdout.jsonl");
            let active = dir.join("tmp/active-view.json");
            checked_path(&log);
            checked_path(&active);
            let registered = fs::read_to_string(log).unwrap();
            let row = fs::read_to_string(active).unwrap();
            assert!(registered.lines().next_back() == Some(&row));
            let entry: Value = serde_json::from_str(&row).unwrap();
            assert_eq!(entry["at"], view);
            let revision = std::env::var("AI7_NOVEL_COMMIT").expect("留出集须登记冻结的版本");
            assert!(revision.len() == 40 && revision.bytes().all(|c| c.is_ascii_hexdigit()));
            assert_eq!(entry["commit"], revision);
            registration = Some(entry);
            ("holdout", false)
        }
        _ => panic!("未知的小说测试集合"),
    };
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("SampleBooks/novels");
    let variants = ai7_tests::fixture("novels");
    // 直接执行 Cargo 时也要从可信的清单开始，和 edition.py 的两个固定值一致。
    let catalog: Value = serde_json::from_slice(&read(
        &dir.join("catalog.json"),
        "640770c7f49826f11e8ebcf878a62b2f8e80b5b9b1a78c94c19e7b7a1c4a62b9",
    ))
    .unwrap();
    let checks: Value = serde_json::from_slice(&read(
        &variants.join("sources.json"),
        "4caf3accd3491c072fb1e7beb9c3a4fa5ff437207ef66bde698ff3c17cc60e41",
    ))
    .unwrap();
    if let Some(entry) = registration {
        let mut expected = Vec::new();
        for (id, info) in catalog["books"].as_object().unwrap() {
            if info["set"] == "holdout" {
                expected.extend([format!("{id}-v1"), format!("{id}-v2")]);
            }
        }
        expected.sort();
        assert_eq!(expected.len(), 8);
        assert_eq!(entry["versions"], serde_json::json!(expected));
    }
    let mut count = 0;
    let mut questions = 0;
    for (id, info) in catalog["books"].as_object().unwrap() {
        if info["set"] != set {
            continue;
        }
        let original = String::from_utf8(read(
            &dir.join(format!("{id}.txt")),
            info["sha256"].as_str().unwrap(),
        ))
        .unwrap();
        let original: Vec<_> = original.lines().collect();
        for version in ["v1", "v2"] {
            let get = |extension: &str| {
                let name = format!("{id}/{version}.{extension}");
                let file = checks["files"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|f| f["path"] == name)
                    .unwrap();
                read(&variants.join(name), file["sha256"].as_str().unwrap())
            };
            let mut z = ZipArchive::new(Cursor::new(get("zip"))).unwrap();
            assert_eq!(z.len(), 1);
            let mut variant = String::new();
            z.by_name("text.txt")
                .unwrap()
                .read_to_string(&mut variant)
                .unwrap();
            let variant: Vec<_> = variant.lines().collect();
            assert_eq!(original.len(), variant.len());
            let mut changes = Vec::new();
            for line in String::from_utf8(get("jsonl")).unwrap().lines() {
                let row: Value = serde_json::from_str(line).unwrap();
                let c = Change {
                    paragraph: usize::try_from(row["para"].as_u64().unwrap()).unwrap(),
                    original: range(&row["range"]),
                    changed: range(&row["variant_range"]),
                };
                let i = c.paragraph;
                assert!(row["base"] == *id && row["version"] == version && row["set"] == set);
                assert!(c.original.slice(original[i]).unwrap() == row["old"].as_str().unwrap());
                assert!(c.changed.slice(variant[i]).unwrap() == row["new"].as_str().unwrap());
                changes.push(c);
            }
            assert!(!changes.is_empty());
            questions += changes.len();
            count += 1;
            test(
                &format!("{id}-{version}"),
                &original,
                &variant,
                &changes,
                daily,
            );
        }
    }
    assert_eq!(
        (count, questions),
        if set == "dev" { (12, 766) } else { (8, 600) }
    );
}

#[test]
fn novels_keep_the_number_and_the_quote() {
    each_book(|label, before, after, changes, daily| {
        // 日常只跑每个版本三处的邻段。算法验收对全书双向逐段核实。
        let mut checked = 0;
        let mut marks = 0;
        let mut verify = |start: usize, end: usize, edits: &[Change]| {
            for reverse in [false, true] {
                let (a, b) = if reverse {
                    (after, before)
                } else {
                    (before, after)
                };
                let pairing = pair(&a[start..end], &b[start..end]);
                assert_eq!(pairing.links().len(), end - start, "{label} 起点 {start}");
                for (i, l) in pairing.links().iter().enumerate() {
                    let kind = if a[start + i] == b[start + i] {
                        LinkKind::Same
                    } else {
                        LinkKind::Edited
                    };
                    assert!(
                        l.old == [i] && l.new == [i] && l.kind == kind && !l.moved,
                        "{label} 第 {} 段 {reverse} {l:?}",
                        start + i
                    );
                    assert_eq!(pairing.heir(i), Some(i));
                    checked += 1;
                }
                for c in edits {
                    let i = c.paragraph;
                    let (s, t) = c.stable(before[i], after[i]);
                    let (from, to) = if reverse { (t, s) } else { (s, t) };
                    assert_eq!(
                        pairing.locate(i - start, from).unwrap(),
                        Some((i - start, to)),
                        "{label} 第 {i} 段 {reverse}"
                    );
                    marks += 1;
                }
            }
        };
        if daily {
            for i in [0, changes.len() / 2, changes.len() - 1] {
                let at = changes[i].paragraph;
                verify(
                    at.saturating_sub(3),
                    (at + 4).min(before.len()),
                    &changes[i..=i],
                );
            }
        } else {
            verify(0, before.len(), changes);
        }
        println!("NOVEL paragraphs {label} {checked} {marks}");
    });
}

/// 每个十分位从该段起，取首对都能拆开的正文。按改稿动作写下去向，
/// 正反两向验全体段序号和未改引文，避免拿被测程序的输出当答案。
#[test]
fn novels_keep_text_through_structural_edits() {
    each_book(|label, _, book, _, daily| {
        let mut checked = 0;
        let mut groups = 0;
        let mut across = 0;
        let parts = if daily { 1 } else { 10 };
        let usable = |p: &&str| p.chars().filter(|c| c.is_alphanumeric()).take(48).count() == 48;
        for part in 0..parts {
            let start = part * book.len() / parts;
            let stop = (part + 1) * book.len() / parts;
            let i = (start + 2..stop - 9)
                .find(|&k| book[k..k + 2].iter().all(usable))
                .expect("该区间应有两段正文");
            let old = &book[i - 2..i + 9];
            let cut = old[2]
                .char_indices()
                .nth(old[2].chars().count() / 2)
                .unwrap()
                .0;
            // 对照表只随指定操作改变，不随识别结果改变。
            let mut verify = |text: Vec<String>, src: Vec<Vec<usize>>, op: &str| {
                let next: Vec<_> = text.iter().map(String::as_str).collect();
                let mut dest = vec![Vec::new(); old.len()];
                for (j, ids) in src.iter().enumerate() {
                    for &id in ids {
                        dest[id].push(j);
                    }
                }
                for (a, b, mapping, reverse) in
                    [(old, &next[..], &dest, &src), (&next[..], old, &src, &dest)]
                {
                    let p = pair(a, b);
                    let mut seen_old = vec![false; a.len()];
                    let mut seen_new = vec![false; b.len()];
                    for link in p.links() {
                        groups += 1;
                        let expected = match (link.old.len(), link.new.len()) {
                            (0, 1) => LinkKind::Added,
                            (1, 0) => LinkKind::Removed,
                            (1, 1) if a[link.old[0]] == b[link.new[0]] => LinkKind::Same,
                            (1, 1) => LinkKind::Edited,
                            (1, _) => LinkKind::Split,
                            (_, 1) => LinkKind::Merged,
                            _ => panic!("意外的对应组"),
                        };
                        assert_eq!(link.kind, expected);
                        assert!(
                            link.kind != LinkKind::Unclear,
                            "{label} 区间 {part} {op} {link:?}"
                        );
                        for &k in &link.old {
                            assert!(!std::mem::replace(&mut seen_old[k], true));
                            let heir = if link.old[0] == k {
                                mapping[k].first().copied()
                            } else {
                                None
                            };
                            assert_eq!(p.heir(k), heir);
                            assert_eq!(link.new, mapping[k], "{label} 区间 {part} {op} 旧段 {k}");
                        }
                        for &k in &link.new {
                            assert!(!std::mem::replace(&mut seen_new[k], true));
                            assert_eq!(link.old, reverse[k], "{label} 区间 {part} {op} 新段 {k}");
                        }
                    }
                    assert!(seen_old.iter().chain(&seen_new).all(|&x| x));
                    checked += 1;
                }
                let quote =
                    TextRange::new(0, utf16_len(&old[2].chars().take(6).collect::<String>()));
                let target = dest[2][0];
                assert_eq!(
                    pair(old, &next).locate(2, quote).unwrap(),
                    Some((target, quote)),
                    "{label} 区间 {part} {op}"
                );
                let rev = pair(&next, old);
                assert_eq!(rev.locate(target, quote).unwrap(), Some((2, quote)));
                let forward = pair(old, &next);
                let offset = utf16_len(&old[2][..cut]);
                let a = TextRange::new(
                    offset,
                    offset + utf16_len(&old[2][cut..].chars().take(6).collect::<String>()),
                );
                let b = TextRange::new(0, utf16_len(&old[3].chars().take(6).collect::<String>()));
                match op {
                    "split" => {
                        across += 1;
                        assert_eq!(
                            forward
                                .locate(2, TextRange::new(0, utf16_len(old[2])))
                                .unwrap(),
                            None
                        );
                        let to = TextRange::new(0, a.end - a.start);
                        assert_eq!(forward.locate(2, a).unwrap(), Some((3, to)));
                        assert_eq!(rev.locate(3, to).unwrap(), Some((2, a)));
                    }
                    "join" => {
                        across += 1;
                        let n = utf16_len(old[2]);
                        assert_eq!(rev.locate(2, TextRange::new(0, n + b.end)).unwrap(), None);
                        let to = TextRange::new(n, n + b.end);
                        assert_eq!(forward.locate(3, b).unwrap(), Some((2, to)));
                        assert_eq!(rev.locate(2, to).unwrap(), Some((3, b)));
                    }
                    "move" => {
                        assert_eq!(forward.locate(3, b).unwrap(), Some((9, b)));
                        assert_eq!(rev.locate(9, b).unwrap(), Some((3, b)));
                    }
                    "delete+add" => {
                        assert_eq!(forward.locate(3, b).unwrap(), None);
                        assert_eq!(rev.locate(8, quote).unwrap(), None);
                    }
                    _ => unreachable!(),
                }
            };
            let base: Vec<_> = old.iter().map(|p| p.to_string()).collect();
            let ids: Vec<_> = (0..old.len()).map(|n| vec![n]).collect();
            let (mut text, mut src) = (base.clone(), ids.clone());
            let tail = text[2].split_off(cut);
            text.insert(3, tail);
            src.insert(3, vec![2]);
            verify(text, src, "split");

            let (mut text, mut src) = (base.clone(), ids.clone());
            let tail = text.remove(3);
            text[2].push_str(&tail);
            src.remove(3);
            src[2].push(3);
            verify(text, src, "join");

            let (mut text, mut src) = (base.clone(), ids.clone());
            text[2].insert(cut, '又');
            text[2..10].rotate_left(2);
            src[2..10].rotate_left(2);
            verify(text, src, "move");

            let (mut text, mut src) = (base, ids);
            text.remove(3);
            src.remove(3);
            let extra = book[start..stop]
                .iter()
                .find(|p| usable(p) && !old.contains(p))
                .unwrap();
            text.insert(8, extra.to_string());
            src.insert(8, vec![]);
            verify(text, src, "delete+add");
        }
        println!("NOVEL structure {label} {checked} {groups} {across}");
    });
}

/// 逐段核对整卷换行丢失和恢复时的段内坐标。千条标记共用同一次配对。
#[test]
fn novels_restore_missing_breaks_without_losing_the_last_mark() {
    each_book(|label, _, book, _, daily| {
        let rows = if daily { &book[..32] } else { book };
        let joined = rows.concat();
        let flat = [joined.as_str()];
        let merged = pair(rows, &flat);
        let split = pair(&flat, rows);
        assert_eq!(merged.links().len(), 1);
        assert_eq!(split.links().len(), 1);
        assert_eq!(merged.links()[0].kind, LinkKind::Merged);
        assert_eq!(split.links()[0].kind, LinkKind::Split);
        let start = std::time::Instant::now();
        let mut left = 0;
        for (i, text) in rows.iter().enumerate() {
            let n = utf16_len(text);
            let local = TextRange::new(0, n);
            let moved = TextRange::new(left, left + n);
            assert_eq!(
                merged.locate(i, local).unwrap(),
                Some((0, moved)),
                "{label} 第 {i} 段"
            );
            assert_eq!(
                split.locate(0, moved).unwrap(),
                Some((i, local)),
                "{label} 反向第 {i} 段"
            );
            if i > 0 {
                let across = TextRange::new(left - utf16_len(rows[i - 1]), left + n);
                assert_eq!(
                    split.locate(0, across).unwrap(),
                    None,
                    "{label} 第 {i} 条段界"
                );
            }
            left += n;
        }
        assert_eq!(left, utf16_len(&joined));
        println!(
            "NOVEL breaks {label} {} {} {} {}",
            rows.len() * 2,
            start.elapsed().as_millis(),
            rows.len() - 1,
            merged.links().len() + split.links().len()
        );
    });
}

/// 附录摘录连续三段，第二段的原件可能已删。副本有前缀而原件没有。
/// 对照原件齐全、原件缺一条、整块确实搬走三种情况，检查两个方向。
#[test]
fn novels_distinguish_copies_from_a_moved_passage() {
    each_book(|label, _, book, _, daily| {
        let parts = if daily { 1 } else { 10 };
        let mut checked = 0;
        let mut confirmed = 0;
        let mut pending = 0;
        let mut rival_groups = 0;
        let mut rival_rows = 0;
        for part in 0..parts {
            let start = part * book.len() / parts;
            let stop = (part + 1) * book.len() / parts;
            // 对话密集的区间未必有连续六个长段，顺序摘取六段组成这次的底稿。
            let usable = |p: &str| p.chars().filter(|c| c.is_alphanumeric()).take(48).count() == 48;
            let mut selected = Vec::new();
            let old = book[start..stop]
                .windows(6)
                .find(|v| {
                    v.iter()
                        .enumerate()
                        .all(|(i, line)| usable(line) && !v[..i].contains(line))
                })
                .unwrap_or_else(|| {
                    for &line in &book[start..stop] {
                        if usable(line) && !selected.contains(&line) {
                            selected.push(line);
                            if selected.len() == 6 {
                                break;
                            }
                        }
                    }
                    assert_eq!(selected.len(), 6, "{label} 区间 {part}");
                    &selected
                });
            let copies: Vec<_> = ["另见", "参考", "附记"]
                .iter()
                .zip(old)
                .map(|(note, line)| format!("{note}{line}"))
                .collect();
            let mut all = old.to_vec();
            all.extend(copies.iter().map(String::as_str));
            // 原文和摘录后来又分别改了字。前者每六个文字换一个，后者加两个字。
            // 这里只验归属，不把刻意制造的改写当作语病。
            let edited: Vec<String> = old[..3]
                .iter()
                .map(|s| {
                    let mut at = 0;
                    s.chars()
                        .map(|ch| {
                            if !ch.is_alphanumeric() {
                                return ch;
                            }
                            at += 1;
                            if at % 6 == 1 {
                                if ch == '星' { '辰' } else { '星' }
                            } else {
                                ch
                            }
                        })
                        .collect()
                })
                .collect();
            let mut rival = all.clone();
            for (slot, line) in rival.iter_mut().zip(&edited) {
                *slot = line;
            }
            let mut missing = all.clone();
            missing.remove(1);
            let span = TextRange::new(
                0,
                old[1].chars().take(4).map(|c| c.len_utf16() as u32).sum(),
            );
            for reverse in [false, true] {
                let (from, to) = if reverse { (6, 1) } else { (1, 6) };
                let absent = if reverse {
                    pair(&missing, old)
                } else {
                    pair(old, &missing)
                };
                let candidate = absent
                    .links()
                    .iter()
                    .find(|l| l.old.contains(&from))
                    .unwrap();
                assert!(
                    candidate.kind == LinkKind::Unclear && candidate.new.contains(&to),
                    "{label} 区间 {part} 缺原件 {reverse} {candidate:?}"
                );
                assert_eq!(absent.heir(from), None);
                assert_eq!(absent.locate(from, span).unwrap(), None);
                pending += 1;
                for (text, shift) in [(&all[..], 0), (&all[3..], 3)] {
                    let p = if reverse {
                        pair(text, old)
                    } else {
                        pair(old, text)
                    };
                    for i in 0..6 {
                        let j = (i + shift) % 6;
                        let (a, b) = if reverse { (j, i) } else { (i, j) };
                        let link = p.links().iter().find(|l| l.old.contains(&a)).unwrap();
                        assert!(
                            link.old == [a]
                                && link.new == [b]
                                && matches!(link.kind, LinkKind::Same | LinkKind::Edited),
                            "{label} 区间 {part} {shift} {reverse} {i} {link:?}"
                        );
                        confirmed += 1;
                        assert_eq!(
                            p.heir(a),
                            Some(b),
                            "{label} 区间 {part} {shift} {reverse} {i}"
                        );
                    }
                    let (i, j) = if reverse {
                        (1 + shift, 1)
                    } else {
                        (1, 1 + shift)
                    };
                    let placed = if shift == 0 {
                        span
                    } else {
                        TextRange::new(2, span.end + 2)
                    };
                    let (a, b) = if reverse {
                        (placed, span)
                    } else {
                        (span, placed)
                    };
                    assert_eq!(
                        p.locate(i, a).unwrap(),
                        Some((j, b)),
                        "{label} 区间 {part} {shift} {reverse}"
                    );
                }
                let rivals = if reverse {
                    pair(&rival, old)
                } else {
                    pair(old, &rival)
                };
                for l in rivals.links() {
                    let (one, two) = if reverse {
                        (&l.new, &l.old)
                    } else {
                        (&l.old, &l.new)
                    };
                    if !one.iter().any(|&i| i < 3) {
                        continue;
                    }
                    assert_eq!(
                        l.kind,
                        LinkKind::Unclear,
                        "{label} 区间 {part} 两份改稿 {reverse} {l:?}"
                    );
                    for &i in one {
                        assert!(
                            i < 3 && two.contains(&i) && two.contains(&(i + 6)),
                            "{label} 区间 {part} 两份改稿 {reverse} {l:?}"
                        );
                        rival_rows += 1;
                    }
                    for &n in &l.old {
                        assert_eq!(rivals.heir(n), None);
                        assert_eq!(rivals.locate(n, span).unwrap(), None);
                    }
                    rival_groups += 1;
                }
                checked += 3;
            }
        }
        assert_eq!(rival_rows, parts * 6);
        println!(
            "NOVEL rivals {label} {} {rival_rows} {rival_groups}",
            parts * 2
        );
        println!("NOVEL copies {label} {checked} {confirmed} {pending}");
    });
}

mod excerpts;
