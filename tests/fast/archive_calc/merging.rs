use ai7_archive::{
    AgeBasis, Attribute, BookTime, DecidedBy, Fact, FactContent, Layer, Mention, MentionKey,
    MergeDecision, Resolution, Structured, Verdict, resolve,
};

use super::chapter_id;

fn key(chapter: u32) -> MentionKey {
    MentionKey {
        chapter: chapter_id(chapter),
        number: 1,
    }
}

fn mention(chapter: u32, name: &str) -> Mention {
    Mention {
        key: key(chapter),
        names: vec![name.to_owned()],
    }
}

/// 一条事实。`value` 同时当原话值和规范值。
pub(crate) fn fact(name: &str, attribute: &str, value: &str, layer: Layer) -> Fact {
    Fact {
        mention: key(1),
        subject: name.to_owned(),
        attribute: Attribute::from_name(attribute),
        value: value.to_owned(),
        normalized: Some(value.trim_end_matches('岁').to_owned()),
        time: BookTime::default(),
        said_by: None,
        layer,
        age_basis: AgeBasis::Unknown,
        at: None,
    }
}

fn of(chapter: u32, name: &str, attribute: &str, value: &str, layer: Layer) -> Fact {
    Fact {
        mention: key(chapter),
        ..fact(name, attribute, value, layer)
    }
}

fn groups(mentions: &[Mention], facts: &[Fact], decisions: &[MergeDecision]) -> Vec<Vec<u32>> {
    let resolution = resolve(mentions, facts, &[], decisions);
    let number = |one: &MentionKey| (1..100).find(|&n| chapter_id(n) == one.chapter).unwrap();
    resolution
        .people
        .iter()
        .map(|person| person.mentions.iter().map(number).collect())
        .collect()
}

fn decision(id: u64, a: u32, b: u32, verdict: Verdict, by: DecidedBy) -> MergeDecision {
    MergeDecision {
        id,
        first: key(a),
        second: key(b),
        verdict,
        by,
        basis: "第二章里两个称呼指同一个人".to_owned(),
        revoked: false,
    }
}

#[test]
fn only_the_same_full_name_merges_by_itself() {
    let mentions = [
        mention(1, "沈知远"),
        mention(2, "沈知远"),
        mention(3, "知远"),
        mention(4, "沈老爷"),
        mention(5, "三叔"),
        mention(6, "三叔"),
        mention(7, "他"),
        mention(8, "沈知元"),
    ];
    assert_eq!(
        groups(&mentions, &[], &[]),
        [
            vec![1, 2],
            vec![3],
            vec![4],
            vec![5],
            vec![6],
            vec![7],
            vec![8]
        ]
    );
    let resolution = resolve(&mentions, &[], &[], &[]);
    let candidate = |a: u32, b: u32| {
        resolution
            .candidates
            .iter()
            .any(|one| (one.first, one.second) == (key(a), key(b)))
    };
    assert!(candidate(1, 3), "全名和去姓的名");
    assert!(candidate(1, 4), "带姓称谓只作候选");
    assert!(candidate(1, 8), "差一个字可能是写错了");
    assert!(!candidate(5, 6), "无姓称谓不跨章");
    assert!(!candidate(1, 7), "代词永不作键");
}

#[test]
fn conflicting_identity_and_shared_scenes_block_merging() {
    let mentions = [mention(1, "沈知远"), mention(2, "沈知远")];
    let told = [
        of(1, "沈知远", "籍贯出身", "绍兴", Layer::Narration),
        of(2, "沈知远", "籍贯出身", "扬州", Layer::Narration),
    ];
    assert_eq!(groups(&mentions, &told, &[]), [vec![1], vec![2]]);
    // 对白里说的不算叙述事实。
    let said = [
        told[0].clone(),
        of(2, "沈知远", "籍贯出身", "扬州", Layer::Dialogue),
    ];
    assert_eq!(groups(&mentions, &said, &[]), [vec![1, 2]]);
    let together = [vec![key(1), key(2)]];
    assert_eq!(resolve(&mentions, &[], &together, &[]).people.len(), 2);
}

#[test]
fn decisions_can_be_withdrawn_and_leave_no_trace() {
    let mentions = [
        mention(1, "沈知远"),
        mention(2, "墨生"),
        mention(3, "沈知远"),
    ];
    let facts = [
        of(1, "沈知远", "年龄", "十七", Layer::Narration),
        of(2, "墨生", "所在地", "镇上", Layer::Narration),
    ];
    let plain = resolve(&mentions, &facts, &[], &[]);
    let mut same = decision(1, 1, 2, Verdict::Same, DecidedBy::Model);
    let merged = resolve(&mentions, &facts, &[], std::slice::from_ref(&same));
    assert_eq!(merged.people.len(), 1);
    assert_eq!(merged.people[0].facts, [0, 1]);
    same.revoked = true;
    assert_eq!(resolve(&mentions, &facts, &[], &[same]), plain);
}

#[test]
fn unsure_stays_apart_and_the_editor_wins() {
    let mentions = [
        mention(1, "沈知远"),
        mention(2, "墨生"),
        mention(3, "沈知远"),
    ];
    let unsure = [decision(1, 1, 2, Verdict::Unsure, DecidedBy::Model)];
    assert_eq!(groups(&mentions, &[], &unsure), [vec![1, 3], vec![2]]);
    // 编辑说不是同一个人，程序和模型都不能再合，也不能绕道第三个合上。
    let no = [
        decision(1, 1, 3, Verdict::Different, DecidedBy::Editor),
        decision(2, 1, 2, Verdict::Same, DecidedBy::Model),
        decision(3, 2, 3, Verdict::Same, DecidedBy::Model),
    ];
    assert_eq!(groups(&mentions, &[], &no), [vec![1, 2], vec![3]]);
    let yes = [decision(1, 1, 2, Verdict::Same, DecidedBy::Editor)];
    assert_eq!(groups(&mentions, &[], &yes), [vec![1, 2, 3]]);
    // 程序合的也能撤。
    let mut program = resolve(&mentions, &[], &[], &[]).decisions;
    assert_eq!(program.len(), 1);
    program[0].revoked = true;
    assert_eq!(
        groups(&mentions, &[], &program),
        [vec![1], vec![2], vec![3]]
    );
}

#[test]
fn renaming_is_a_new_full_name() {
    let mentions = [mention(1, "沈知远"), mention(2, "沈怀山")];
    assert_eq!(groups(&mentions, &[], &[]), [vec![1], vec![2]]);
}

#[test]
fn what_gets_stored_survives_serde() {
    let mentions = [mention(1, "沈知远"), mention(2, "沈知远")];
    let facts = [of(1, "沈知远", "年龄", "十七", Layer::Narration)];
    let resolution = resolve(&mentions, &facts, &[], &[]);
    let text = serde_json::to_string(&(&resolution, &facts[0].content())).unwrap();
    let (back, content): (Resolution, FactContent) = serde_json::from_str(&text).unwrap();
    assert_eq!((back, content), (resolution, facts[0].content()));
}
