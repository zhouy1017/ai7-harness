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

/// 泛称在两章里多半不是同一个人，程序不能自己合。
#[test]
fn generic_callings_never_merge_across_chapters() {
    let words = "祖父 祖母 外祖父 岳父 岳母 公公 婆婆 堂兄 表哥 表妹 干爹 师兄 师弟 师姐 师妹 徒弟 管家 车夫 马夫 轿夫 船夫 樵夫 渔夫 农夫 屠夫 伙夫 马车夫 司机 房东 房客 门卫 门房 门子 和尚 师太 尼姑 道士 道人 居士 施主 方丈 公主 国王 王子 王后 皇帝 皇后 太后 太子 王爷 童生 秀才 举人 进士 监生 公差 差人 皂隶 衙役 皮匠 石匠 花匠 木匠 铁匠 瓦匠 裁缝 强盗 土匪 乡绅 员外 掌柜的 连长 排长 营长 团长 师长 军长 司令 参谋 士兵 蒙面人 黑衣人 陌生人 中年人 高个子 单身汉 老汉 杭州人 南京人 乡下人 客人 主人 仆人 丫头 丫鬟 书童 船家 店家 车主 房主 东家 牛贩子 方士 严父 慈母";
    let merged: Vec<&str> = words
        .split_whitespace()
        .filter(|word| {
            let mentions = [mention(1, word), mention(2, word)];
            resolve(&mentions, &[], &[], &[]).people.len() != 2
        })
        .collect();
    assert!(merged.is_empty(), "被自动合了：{merged:?}");
    for name in ["沈知远", "张伟", "王冕", "范进", "杜少卿", "赵敏"] {
        let mentions = [mention(1, name), mention(2, name)];
        assert_eq!(groups(&mentions, &[], &[]), [vec![1, 2]], "{name}");
    }
}

#[test]
fn a_model_saying_different_stops_the_program_but_not_the_editor() {
    let mentions = [mention(1, "张伟"), mention(2, "张伟")];
    let mut said = vec![decision(1, 1, 2, Verdict::Different, DecidedBy::Model)];
    assert_eq!(groups(&mentions, &[], &said), [vec![1], vec![2]]);
    assert!(resolve(&mentions, &[], &[], &said).decisions.is_empty());
    said.push(decision(2, 1, 2, Verdict::Same, DecidedBy::Editor));
    assert_eq!(groups(&mentions, &[], &said), [vec![1, 2]]);
}

/// 归并的三样输入。
type Case<'a> = (&'a [Fact], &'a [Vec<MentionKey>], &'a [MergeDecision]);

/// 已经知道有两个张伟时，第三处说不清是哪一个，不能按记录先后归给谁。
#[test]
fn an_unclear_third_namesake_is_only_a_candidate() {
    let mentions = [mention(1, "张伟"), mention(2, "张伟"), mention(3, "张伟")];
    let apart = [[1], [2], [3]].map(Vec::from);
    let together = [vec![key(1), key(2)]];
    let editor = [decision(1, 1, 2, Verdict::Different, DecidedBy::Editor)];
    let model = [decision(1, 1, 2, Verdict::Different, DecidedBy::Model)];
    let mut withdrawn = resolve(&mentions[..2], &[], &[], &[]).decisions;
    withdrawn[0].revoked = true;
    let conflicting = [
        of(1, "张伟", "身份职务", "门卫", Layer::Narration),
        of(2, "张伟", "身份职务", "教授", Layer::Narration),
    ];
    let cases: [Case; 5] = [
        (&[], &together, &[]),
        (&[], &[], &editor),
        (&[], &[], &model),
        (&[], &[], &withdrawn),
        (&conflicting, &[], &[]),
    ];
    for (facts, together, decisions) in cases {
        let found = resolve(&mentions, facts, together, decisions);
        let people: Vec<Vec<MentionKey>> = found
            .people
            .iter()
            .map(|one| one.mentions.clone())
            .collect();
        assert_eq!(people, apart.clone().map(|one| vec![key(one[0])]));
        let asked = |a, b| {
            found
                .candidates
                .iter()
                .any(|one| (one.first, one.second) == (key(a), key(b)))
        };
        assert!(asked(1, 3) && asked(2, 3), "第三处归谁要有人看");
    }
}

/// 身份对得上的照合；记录倒过来排，分法不变。
#[test]
fn how_namesakes_split_does_not_depend_on_record_order() {
    let mut mentions: Vec<Mention> = (1..=4).map(|n| mention(n, "张伟")).collect();
    let facts = [1, 2, 3].map(|n| of(n, "张伟", "身份职务", "门卫", Layer::Narration));
    let split = |mentions: &[Mention], together: &[Vec<MentionKey>]| {
        let mut people: Vec<Vec<MentionKey>> = resolve(mentions, &facts, together, &[])
            .people
            .into_iter()
            .map(|mut one| {
                one.mentions.sort();
                one.mentions
            })
            .collect();
        people.sort();
        people
    };
    let apart = [1, 2, 3, 4].map(|n| vec![key(n)]);
    // 三处都是门卫，可其中两处同场出现过：第三处归谁说不清。
    let together = [vec![key(1), key(3)]];
    let free = [vec![key(1), key(4)]];
    assert_eq!(split(&mentions, &together), apart);
    let kept = vec![vec![key(1), key(2), key(3)], vec![key(4)]];
    assert_eq!(split(&mentions, &free), kept);
    mentions.reverse();
    assert_eq!(split(&mentions, &together), apart);
    assert_eq!(split(&mentions, &free), kept);
}

#[test]
fn only_narrated_facts_tell_namesakes_apart() {
    let mentions = [mention(1, "沈知远"), mention(2, "沈知远")];
    for layer in [Layer::Memory, Layer::Dream, Layer::Unknown] {
        let told = [
            of(1, "沈知远", "籍贯出身", "绍兴", Layer::Narration),
            of(2, "沈知远", "籍贯出身", "扬州", layer),
        ];
        assert_eq!(groups(&mentions, &told, &[]), [vec![1, 2]], "{layer:?}");
    }
}

/// 名单之外的泛称也不能合：整个称呼是词典里的一个词，或末字像在叫人。
#[test]
fn callings_outside_any_list_never_merge() {
    // 管事、门斗、屠户在公开样书里各指不同的人。诸葛亮在词典里，宁可列候选。
    let words = "管事 门斗 都督 屠户 郎中 班头 支书 干部 干事 文书 武官 宫女 向导 卫士 农妇 富商 童养媳 商贩 马贼 高僧 明星 管营 司务 富户 马弁 都头 边将 那女孩 那老头 那厮 那汉 白衣女 云游僧 诸葛亮";
    let merged: Vec<&str> = words
        .split_whitespace()
        .filter(|word| {
            let mentions = [mention(1, word), mention(2, word)];
            resolve(&mentions, &[], &[], &[]).people.len() != 2
        })
        .collect();
    assert!(merged.is_empty(), "被自动合了：{merged:?}");
}

/// 记过账的程序决定继续算数：撤一处、或编辑纠正一处，只拆出那一处。
#[test]
fn taking_back_one_program_merge_splits_only_that_one() {
    let mentions: Vec<Mention> = (1..=60).map(|n| mention(n, "沈知远")).collect();
    let recorded = resolve(&mentions, &[], &[], &[]).decisions;
    assert_eq!(recorded.len(), 59);
    let apart = [(1..=60).filter(|&n| n != 17).collect(), vec![17]];
    let mut revoked = recorded.clone();
    let at = revoked
        .iter()
        .position(|one| one.second == key(17))
        .unwrap();
    revoked[at].revoked = true;
    assert_eq!(groups(&mentions, &[], &revoked), apart);
    let mut corrected = recorded.clone();
    corrected.push(decision(60, 1, 17, Verdict::Different, DecidedBy::Editor));
    assert_eq!(groups(&mentions, &[], &corrected), apart);
    let found = resolve(&mentions, &[], &[], &corrected);
    assert!(found.candidates.is_empty() && found.decisions.is_empty());
    // 记过账的两处现在不叫同一个名字了（章条目重做过），旧账不能把他们合起来。
    let renamed = [mention(1, "沈知远"), mention(2, "沈怀山")];
    let old = [decision(1, 1, 2, Verdict::Same, DecidedBy::Program)];
    assert_eq!(groups(&renamed, &[], &old), [vec![1], vec![2]]);
}

#[test]
fn the_last_word_of_the_editor_counts_and_unsure_blocks_namesakes() {
    let mentions = [mention(1, "张伟"), mention(2, "张伟")];
    let unsure = [decision(1, 1, 2, Verdict::Unsure, DecidedBy::Model)];
    assert_eq!(groups(&mentions, &[], &unsure), [vec![1], vec![2]]);
    let changed_mind = [
        decision(1, 1, 2, Verdict::Same, DecidedBy::Editor),
        decision(2, 1, 2, Verdict::Different, DecidedBy::Editor),
    ];
    let found = resolve(&mentions, &[], &[], &changed_mind);
    assert_eq!(found.people.len(), 2);
    assert!(found.candidates.is_empty(), "编辑说过不是，不再问");
}

/// 姓加职务、功名、排行不是全名：程序不自己合，和同姓的全名列候选。
#[test]
fn a_surname_with_a_title_is_not_a_full_name() {
    let titled = "虞秀才 张教授 王警官 陈法官 张记者 李导演 孙会计 刘秘书 赵护士 李律师 张博士 张知县 王知府 王县令 王太守 王员外 李举人 李进士 李监生 李贡生 李御史 王翰林 王侍郎 王尚书 张局 李处 王队 刘导 李科 赵所 李老四 张老大";
    // 名单里没有，但去掉姓是一个现成的词。
    let worded = "张法医 王厨师 李镖师";
    let merged: Vec<&str> = titled
        .split_whitespace()
        .chain(worded.split_whitespace())
        .filter(|word| {
            let mentions = [mention(1, word), mention(5, word)];
            resolve(&mentions, &[], &[], &[]).people.len() != 2
        })
        .collect();
    assert!(merged.is_empty(), "被自动合了：{merged:?}");
    let silent: Vec<&str> = titled
        .split_whitespace()
        .filter(|word| {
            let surname: String = word.chars().take(1).collect();
            let full = format!("{surname}建国");
            let mentions = [mention(1, word), mention(5, &full)];
            resolve(&mentions, &[], &[], &[]).candidates.is_empty()
        })
        .collect();
    assert!(silent.is_empty(), "没列候选：{silent:?}");
}

#[test]
fn a_withdrawn_editor_decision_leaves_no_trace() {
    let mentions = [
        mention(1, "沈知远"),
        mention(2, "墨生"),
        mention(3, "沈知远"),
    ];
    let plain = resolve(&mentions, &[], &[], &[]);
    let cases = [(1, 2, Verdict::Same), (1, 3, Verdict::Different)];
    for (a, b, verdict) in cases {
        let mut said = decision(1, a, b, verdict, DecidedBy::Editor);
        assert_ne!(
            resolve(&mentions, &[], &[], std::slice::from_ref(&said)),
            plain
        );
        said.revoked = true;
        assert_eq!(resolve(&mentions, &[], &[], &[said]), plain, "{verdict:?}");
    }
}

#[test]
fn editor_decisions_that_fight_each_other_never_chain_two_apart_people_together() {
    let mentions = [mention(1, "知远"), mention(2, "墨生"), mention(3, "阿远")];
    let said = [
        decision(1, 1, 2, Verdict::Same, DecidedBy::Editor),
        decision(2, 2, 3, Verdict::Same, DecidedBy::Editor),
        decision(3, 1, 3, Verdict::Different, DecidedBy::Editor),
    ];
    assert_eq!(groups(&mentions, &[], &said).len(), 2);
}
