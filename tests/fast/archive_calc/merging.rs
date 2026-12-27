use ai7_archive::{
    AgeBasis, Attribute, BookTime, Candidate, DecidedBy, Fact, FactContent, Layer, Link, Mention,
    MentionKey, MergeDecision, Resolution, Structured, Verdict, Why, resolve,
};

use super::chapter_id;

fn key(chapter: u32) -> MentionKey {
    MentionKey {
        chapter: chapter_id(chapter),
        number: 1,
    }
}

fn mention(chapter: u32, name: &str) -> Mention {
    called(chapter, &[name])
}

/// 一章里用过几个称呼的一个人。
fn called(chapter: u32, names: &[&str]) -> Mention {
    Mention {
        key: key(chapter),
        names: names.iter().map(|&one| one.to_owned()).collect(),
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

/// 第 `a`、`b` 两章的这两位在不在同一组里等着问：说过不是的不算。
fn asked(found: &Resolution, a: u32, b: u32) -> bool {
    let person = |n| {
        let mut people = found.people.iter();
        people.position(|one| one.mentions.contains(&key(n)))
    };
    let (a, b) = (person(a).unwrap(), person(b).unwrap());
    let (a, b) = (a.min(b), a.max(b));
    a != b
        && found.candidates.iter().any(|one| {
            [a, b].iter().all(|at| one.people.contains(at)) && !one.ruled_out.contains(&(a, b))
        })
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
    let candidate = |a: u32, b: u32| asked(&resolution, a, b);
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
    let born =
        [(1, "1890"), (2, "1923")].map(|(n, year)| of(n, "沈知远", "出生", year, Layer::Narration));
    assert_eq!(groups(&mentions, &born, &[]), [vec![1], vec![2]]);
}

/// “文卿”的头一个字也是姓。书里有“鲍文卿”，它就是去了姓的名：同名不同姓的两个人不能凭它合。
#[test]
fn a_given_name_that_starts_like_a_surname_never_merges_two_people() {
    for (one, other, given) in [
        ("李文卿", "鲍文卿", "文卿"),
        ("赵文秀", "王文秀", "文秀"),
        ("钱国强", "孙国强", "国强"),
        ("欧阳云仙", "萧云仙", "云仙"),
    ] {
        let mentions = [called(1, &[one, given]), called(2, &[other, given])];
        let found = resolve(&mentions, &[], &[], &[]);
        let names: Vec<&str> = found.people.iter().map(|one| one.name.as_str()).collect();
        assert_eq!(names, [one, other]);
        assert!(asked(&found, 1, 2) && found.decisions.is_empty(), "{given}");

        let mentions = [
            called(1, &[one]),
            called(2, &[given, one]),
            called(3, &[given, other]),
            called(4, &[other]),
            called(5, &[given]),
            called(6, &[given]),
        ];
        let found = resolve(&mentions, &[], &[], &[]);
        let expected = [vec![1, 2], vec![3, 4], vec![5], vec![6]];
        assert_eq!(groups(&mentions, &[], &[]), expected, "{given}");
        assert_eq!(found.people[0].name, one, "去了姓的名不当标准名");
        assert!(asked(&found, 1, 3) && asked(&found, 1, 5) && asked(&found, 3, 6));
    }

    // 早先只见过“文卿”，合了，也记了账；后来才见着“鲍文卿”，旧账不能再算。
    let mut book = Ledger {
        mentions: vec![mention(1, "文卿"), mention(2, "文卿")],
        ..Ledger::default()
    };
    settles(&mut book, &[vec![1, 2]], "只见过文卿");
    book.mentions.push(mention(3, "鲍文卿"));
    settles(&mut book, &[vec![1], vec![2], vec![3]], "见着了鲍文卿");
    assert!(asked(&book.resolve(), 1, 3) && asked(&book.resolve(), 2, 3));
}

/// 全名对去姓的名都要问，不管名的头一个字是不是姓、末一个字像不像职务，也不管哪个称呼排在前面。
#[test]
fn a_full_name_and_its_given_name_are_always_asked_about() {
    let full = "沈知远 杜慎卿 鲍文卿 虞华轩 邹吉甫 萧云仙 萧金铉 牛玉圃 萧柏泉 陈和甫 牛浦郎 迟衡山 景兰江 欧阳文忠 孙文台";
    let silent: Vec<&str> = full
        .split_whitespace()
        .filter(|full| {
            let surname = if full.starts_with("欧阳") { 2 } else { 1 };
            let given: String = full.chars().skip(surname).collect();
            [[*full, &given], [&given, *full]].iter().any(|names| {
                let mentions = [mention(1, names[0]), mention(2, names[1])];
                let found = resolve(&mentions, &[], &[], &[]);
                let links = found.candidates.iter().flat_map(|one| &one.links);
                !links.map(|one| one.why).eq([Why::FullAndGiven])
            })
        })
        .collect();
    assert!(silent.is_empty(), "没列候选：{silent:?}");
    // “大家”是代词，书里有“曹大家”也不作键。
    let mentions = [mention(1, "曹大家"), mention(2, "大家")];
    assert!(resolve(&mentions, &[], &[], &[]).candidates.is_empty());
}

/// 无姓称谓不跨章认，同一章里的要问。
#[test]
fn the_same_bare_title_is_asked_about_only_within_a_chapter() {
    let mut mentions = [mention(1, "三叔"), mention(1, "三叔"), mention(2, "三叔")];
    mentions[1].key.number = 2;
    let found = resolve(&mentions, &[], &[], &[]);
    assert_eq!(found.people.len(), 3);
    let [group] = &found.candidates[..] else {
        panic!("该是一组：{}", found.candidates.len());
    };
    assert_eq!(group.people, [0, 1]);
    assert_eq!(group.links[0].why, Why::SameName);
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
    // 拿不准不是“说过不是”：该问的还要问。
    let named = [mention(1, "沈知远"), mention(2, "知远")];
    let found = resolve(&named, &[], &[], &unsure);
    assert!(asked(&found, 1, 2) && found.candidates[0].ruled_out.is_empty());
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
    // 程序自己的看法照记账，可是不合，存了以后也不合，也不再问。
    for _ in 0..2 {
        let found = resolve(&mentions, &[], &[], &said);
        assert_eq!(found.people.len(), 2);
        assert!(found.candidates.is_empty());
        said.extend(found.decisions);
    }
    assert_eq!(said.len(), 2);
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
        assert!(
            asked(&found, 1, 3) && asked(&found, 2, 3),
            "第三处归谁要有人看"
        );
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

/// 一组一条，组里的人不两两列：同一个称呼只列连得起来的几对，说过不是的单列。
#[test]
fn candidates_come_as_one_group_per_name() {
    // “建国”是词典里的词，程序不自己合：一百二十章是一百二十个人。
    let mut mentions: Vec<Mention> = (1..=120).map(|n| mention(n, "王建国")).collect();
    mentions.push(mention(121, "王老爷"));
    mentions.push(mention(122, "沈知远"));
    mentions.push(mention(123, "沈知元"));
    mentions.push(mention(124, "三叔"));
    let said = [decision(1, 1, 2, Verdict::Different, DecidedBy::Model)];
    let found = resolve(&mentions, &[], &[], &said);
    assert_eq!(found.people.len(), 124);
    let [named, spelled] = &found.candidates[..] else {
        panic!("该是两组：{}", found.candidates.len());
    };
    assert_eq!(named.people, (0..=120).collect::<Vec<_>>());
    assert_eq!(named.links.len(), 120);
    assert_eq!(named.ruled_out, [(0, 1)]);
    let whys = |group: &Candidate| group.links.iter().map(|one| one.why).collect::<Vec<_>>();
    assert_eq!(whys(named)[118..], [Why::SameName, Why::SurnameTitle]);
    assert_eq!(spelled.people, [121, 122]);
    assert_eq!(whys(spelled), [Why::Spelling]);
}

/// 已经因为别的连在一组的两个名字，差一个字也要列出来：写错字要单独查。
#[test]
fn a_possible_misspelling_is_listed_even_inside_a_group() {
    let mentions = [
        mention(1, "沈知远"),
        mention(2, "沈先生"),
        mention(3, "沈知元"),
    ];
    let found = resolve(&mentions, &[], &[], &[]);
    let [group] = &found.candidates[..] else {
        panic!("该是一组：{}", found.candidates.len());
    };
    let spelled = Link {
        first: 0,
        second: 2,
        why: Why::Spelling,
    };
    assert!(group.links.contains(&spelled), "{:?}", group.links);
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
    let titled = "虞秀才 张教授 王警官 陈法官 张记者 李导演 孙会计 刘秘书 赵护士 李律师 张博士 张知县 王知府 王县令 王太守 王员外 李举人 李进士 李监生 李贡生 李御史 王翰林 王侍郎 王尚书 张市长 王省长 李团长 赵连长 孙主席 刘会长 张总督 王巡抚 李状元 赵师兄 王学道 王学台 李典史 李主簿 王道台 李抚台 王藩台 李臬台 王制台 李镇台 张押司 王厨师 陈营长 赵司令员 孙少校 李科员 张局 李处 王队 刘导 李科 赵所 李老四 张老大";
    // 名单里没有，但去掉姓是一个现成的词。
    let worded = "张法医 李镖头";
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

/// 一本在变的书，和它的归并账。
#[derive(Default)]
struct Ledger {
    mentions: Vec<Mention>,
    facts: Vec<Fact>,
    together: Vec<Vec<MentionKey>>,
    decisions: Vec<MergeDecision>,
}

impl Ledger {
    fn resolve(&self) -> Resolution {
        resolve(&self.mentions, &self.facts, &self.together, &self.decisions)
    }

    /// 程序新合的给上号，接在账后面。编辑和模型的号从一万起，不会撞上。
    fn store(&mut self) {
        let mut fresh = self.resolve().decisions;
        for one in &mut fresh {
            one.id = self.decisions.len() as u64 + 1;
            self.decisions.push(one.clone());
        }
    }

    fn take_back(&mut self, which: impl Fn(&MergeDecision) -> bool) {
        let found = self.decisions.iter_mut().filter(|one| which(one));
        found.for_each(|one| one.revoked = true);
    }
}

/// 归并、存账、加一条决定、归并、存账、撤掉：人、候选、事实归谁，和从没加过一字不差。
#[test]
fn a_decision_taken_back_after_storing_leaves_no_trace() {
    // 第一章是门卫，第二章是教授，后面六章只说了年龄：八个人都说不清。
    let mut facts = vec![
        of(1, "沈知远", "身份职务", "门卫", Layer::Narration),
        of(2, "沈知远", "身份职务", "教授", Layer::Narration),
    ];
    facts.extend((3..=8).map(|n| of(n, "沈知远", "年龄", "十七岁", Layer::Narration)));
    let conflicting = || Ledger {
        mentions: (1..=8).map(|n| mention(n, "沈知远")).collect(),
        facts: facts.clone(),
        ..Ledger::default()
    };
    // 七章都叫张伟，头两章同场出现过。
    let sharing = || Ledger {
        mentions: (1..=7).map(|n| mention(n, "张伟")).collect(),
        together: vec![vec![key(1), key(2)]],
        ..Ledger::default()
    };
    let plain = || Ledger {
        mentions: (1..=7).map(|n| mention(n, "张伟")).collect(),
        ..Ledger::default()
    };
    let cases: [(&dyn Fn() -> Ledger, usize); 3] = [(&conflicting, 8), (&sharing, 7), (&plain, 1)];
    for (book, people) in cases {
        for by in [DecidedBy::Editor, DecidedBy::Model] {
            for verdict in [Verdict::Same, Verdict::Different, Verdict::Unsure] {
                let mut never = book();
                never.store();
                assert_eq!(never.resolve().people.len(), people);
                let mut book = book();
                book.store();
                book.decisions.push(decision(10_000, 1, 2, verdict, by));
                if (by, verdict) == (DecidedBy::Editor, Verdict::Same) {
                    // 说不清的理由没有了，其余同名的跟着合。
                    assert_eq!(book.resolve().people.len(), 1);
                }
                book.store();
                book.take_back(|one| one.id == 10_000);
                assert_eq!(book.resolve(), never.resolve(), "{by:?} {verdict:?}");
            }
        }
    }
}

/// 编辑早先认过一个别名、改正过模型一回，都不耽误后来记的账算数：纠正一处还是只拆那一处。
/// 再撤掉早先那句话，也只散掉那句话合的。
#[test]
fn an_early_word_does_not_loosen_what_was_merged_after_it() {
    let mut book = Ledger {
        mentions: (1..=30).map(|n| mention(n, "沈知远")).collect(),
        ..Ledger::default()
    };
    book.mentions.push(mention(31, "墨生"));
    book.decisions = vec![
        decision(10_000, 1, 31, Verdict::Same, DecidedBy::Editor),
        decision(10_001, 1, 2, Verdict::Different, DecidedBy::Model),
        decision(10_002, 1, 2, Verdict::Same, DecidedBy::Editor),
    ];
    let people = |book: &Ledger| groups(&book.mentions, &[], &book.decisions);
    assert_eq!(people(&book), [(1..=31).collect::<Vec<_>>()]);
    book.store();
    let wrong = decision(10_003, 1, 17, Verdict::Different, DecidedBy::Editor);
    book.decisions.push(wrong);
    let rest = |last: u32| (1..=last).filter(|&n| n != 17).collect::<Vec<_>>();
    assert_eq!(people(&book), [rest(31), vec![17]]);
    book.take_back(|one| one.id == 10_000);
    assert_eq!(people(&book), [rest(30), vec![17], vec![31]]);
}

fn role(chapter: u32, value: &str) -> Fact {
    of(chapter, "沈知远", "身份职务", value, Layer::Narration)
}

fn origin(chapter: u32, value: &str) -> Fact {
    of(chapter, "沈知远", "籍贯出身", value, Layer::Narration)
}

/// 归并、存账、再归并，两次都要合成 `expected`。
fn settles(book: &mut Ledger, expected: &[Vec<u32>], why: &str) {
    for time in ["存账前", "存账后"] {
        let found = groups(&book.mentions, &book.facts, &book.decisions);
        assert_eq!(found, expected, "{why}，{time}");
        book.store();
        assert!(
            book.resolve().decisions.is_empty(),
            "{why}，{time}：账没记全"
        );
    }
}

/// 说不清以后才来的同名者，程序照自己的看法记了账，也不能当成早就合上的。
#[test]
fn namesakes_who_turn_up_after_a_doubt_stay_unclear() {
    let namesakes = |all: std::ops::RangeInclusive<u32>| Ledger {
        mentions: all.map(|n| mention(n, "沈知远")).collect(),
        ..Ledger::default()
    };
    let mut book = namesakes(1..=5);
    book.store();
    let no = |id| decision(id, 1, 2, Verdict::Different, DecidedBy::Editor);
    book.decisions.push(no(10_000));
    book.mentions.push(mention(6, "沈知远"));
    let expected = [vec![1, 3, 4, 5], vec![2], vec![6]];
    settles(&mut book, &expected, "合过一半才说不是");
    let found = book.resolve();
    assert!(asked(&found, 1, 6) && asked(&found, 2, 6));

    let mut book = namesakes(1..=3);
    book.decisions.push(no(10_000));
    let apart = [vec![1], vec![2], vec![3]];
    settles(&mut book, &apart, "一开始就说不是");
    book.take_back(|one| one.by == DecidedBy::Program && one.second == key(2));
    settles(&mut book, &apart, "程序的看法也撤了");

    // 编辑说第二章的就是墨生，墨生是教授，和第一章的门卫合不到一起。
    let mut book = namesakes(1..=2);
    book.mentions.push(mention(3, "墨生"));
    book.facts = vec![role(1, "门卫"), role(3, "教授")];
    let alias = decision(10_000, 2, 3, Verdict::Same, DecidedBy::Editor);
    book.decisions.push(alias);
    book.mentions.push(mention(4, "沈知远"));
    let expected = [vec![1], vec![2, 3], vec![4]];
    settles(&mut book, &expected, "编辑认的别名带进来一处冲突");
}

/// 存了账再算，结果不变：合上一处以后，别的同名者才对得上的，一次合到底。
#[test]
fn storing_the_merges_does_not_change_the_answer() {
    // 第三章两个名字都用过，凭“沈知远”和第四章合上以后，才看得出和第一章同乡。
    let mut book = Ledger {
        mentions: ["沈怀山", "沈怀山", "沈怀山", "沈知远"]
            .iter()
            .zip(1..)
            .map(|(name, n)| mention(n, name))
            .collect(),
        facts: vec![
            role(1, "门卫"),
            origin(1, "绍兴"),
            role(2, "教授"),
            origin(4, "绍兴"),
        ],
        ..Ledger::default()
    };
    book.mentions[2].names.push("沈知远".to_owned());
    settles(&mut book, &[vec![1, 3, 4], vec![2]], "两个名字接起来");

    // 教授有个绍兴的别名，和门卫同乡；门卫自己那两章照合。
    let mut book = Ledger {
        mentions: (1..=3).map(|n| mention(n, "沈知远")).collect(),
        facts: vec![
            role(1, "门卫"),
            origin(1, "绍兴"),
            role(2, "教授"),
            role(3, "门卫"),
            origin(4, "绍兴"),
        ],
        ..Ledger::default()
    };
    book.mentions.push(mention(4, "墨生"));
    let alias = decision(10_000, 2, 4, Verdict::Same, DecidedBy::Editor);
    book.decisions.push(alias);
    settles(&mut book, &[vec![1, 3], vec![2, 4]], "别名牵来的同乡");
}

/// 加了一条“不是”，没撤以前又来了一章、又说了别的“不是”。撤掉它，那一章仍归它该归的人。
#[test]
fn a_chapter_that_came_while_a_decision_stood_is_placed_as_if_it_never_did() {
    for by in [DecidedBy::Editor, DecidedBy::Model] {
        let walked = |stood: bool| {
            let mut book = Ledger {
                mentions: (1..=3).map(|n| mention(n, "沈知远")).collect(),
                ..Ledger::default()
            };
            book.store();
            let no = |id, other| decision(id, 1, other, Verdict::Different, by);
            book.decisions.extend(stood.then(|| no(10_000, 3)));
            book.mentions.push(mention(4, "沈知远"));
            book.store();
            book.decisions.push(no(10_001, 2));
            book.store();
            book.take_back(|one| one.id == 10_000);
            book
        };
        let book = walked(true);
        assert_eq!(book.resolve(), walked(false).resolve(), "{by:?}");
        let found = groups(&book.mentions, &[], &book.decisions);
        assert_eq!(found, [vec![1, 3, 4], vec![2]], "{by:?}");
    }
}

/// 一步怎么变。
#[derive(Debug, Clone, Copy)]
enum Step {
    /// 这一章没有就加进来，有就删掉。
    Chapter(u32),
    Say(u64, u32, u32, Verdict, DecidedBy),
    TakeBack(u64),
    /// 撤掉程序合的这一处。
    TakeBackProgram(u32, u32),
    /// 这一章重读过，身份换了说法。
    Reread(u32, usize),
}

/// 一本八章的书怎么变，和其中加了又撤的那一条决定。
fn steps(next: &mut impl FnMut(usize) -> usize) -> (Vec<Step>, u64) {
    let first = 4 + next(4) as u32;
    let mut steps: Vec<Step> = (1..=first).map(Step::Chapter).collect();
    let mut said = Vec::new();
    for id in 10_000..10_003 + next(5) as u64 {
        // 多说头几章：程序合的多半连着它们。
        let last = [3, 8][next(2)];
        let (a, b) = (1 + next(3) as u32, 1 + next(last) as u32);
        steps.push(match next(8) {
            0 => Step::Chapter(4 + next(5) as u32),
            1 => Step::TakeBackProgram(a, b),
            2 => Step::Reread(b, next(6)),
            3 if !said.is_empty() => Step::TakeBack(said[next(said.len())]),
            _ if a == b => continue,
            _ => {
                said.push(id);
                let verdict = [Verdict::Same, Verdict::Different, Verdict::Unsure][next(3)];
                let by = [DecidedBy::Editor, DecidedBy::Model][next(2)];
                Step::Say(id, a, b, verdict, by)
            }
        });
    }
    let one = said.get(next(3)).copied().unwrap_or(10_000);
    steps.push(Step::TakeBack(one));
    (steps, one)
}

/// 照着走一遍，每一步都归并、存账。`without` 是当它从没有过的那一条。
fn walk(cast: &Ledger, steps: &[Step], without: Option<u64>) -> Ledger {
    let mut book = Ledger {
        facts: cast.facts.clone(),
        together: cast.together.clone(),
        ..Ledger::default()
    };
    for &step in steps {
        match step {
            Step::Chapter(n) => {
                let count = book.mentions.len();
                book.mentions.retain(|one| one.key != key(n));
                if book.mentions.len() == count {
                    book.mentions.push(cast.mentions[n as usize - 1].clone());
                    book.mentions.sort_by_key(|one| one.key);
                }
            }
            Step::Say(id, ..) | Step::TakeBack(id) if Some(id) == without => {}
            Step::Say(id, a, b, verdict, by) => {
                book.decisions.push(decision(id, a, b, verdict, by));
            }
            Step::TakeBack(id) => book.take_back(|one| one.id == id),
            Step::TakeBackProgram(a, b) => {
                let pair = [key(a.min(b)), key(a.max(b))];
                book.take_back(|one| {
                    one.by == DecidedBy::Program && [one.first, one.second] == pair
                });
            }
            Step::Reread(chapter, role) => {
                book.facts.retain(|one| one.mention != key(chapter));
                book.facts.extend(told(chapter, role));
            }
        }
        let before = book.resolve();
        book.store();
        let after = book.resolve();
        assert_eq!(
            (&after.people, &after.candidates),
            (&before.people, &before.candidates),
            "存了账再算，结果变了：{step:?} {:?} {steps:?}",
            book.decisions
        );
        assert!(after.decisions.is_empty());
    }
    book
}

fn told(chapter: u32, which: usize) -> Vec<Fact> {
    let said = [
        ("身份职务", "门卫"),
        ("身份职务", "教授"),
        ("籍贯出身", "绍兴"),
        ("籍贯出身", "扬州"),
    ];
    let one = said.get(which).into_iter();
    one.map(|(attribute, value)| of(chapter, "沈知远", attribute, value, Layer::Narration))
        .collect()
}

/// 走 `rounds` 本随机的书：加过又撤掉的那一条，中间隔着新来的章、别的决定和撤销，也要像从没有过。
fn walk_random_books(seed: u64, rounds: usize) {
    let mut state = seed;
    let mut next = move |below: usize| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        (state >> 33) as usize % below
    };
    for round in 0..rounds {
        let mut cast = Ledger::default();
        for chapter in 1..=8 {
            let other: &[&str] = match next(16) {
                0 => &["沈知远", "墨生"],
                1 => &["沈知远", "沈怀山"],
                2 => &["沈怀山"],
                3 => &["知远"],
                4 => &["沈老爷"],
                _ => &["沈知远"],
            };
            let names = if chapter > 3 { other } else { &["沈知远"] };
            cast.mentions.push(Mention {
                key: key(chapter),
                names: names.iter().map(|&one| one.to_owned()).collect(),
            });
            cast.facts.extend(told(chapter, next(24)));
        }
        // 一半的书里，头两章看得出不是同一个人。
        match next(4) {
            0 => cast.facts.extend([role(1, "门卫"), role(2, "教授")]),
            1 => cast.together.push(vec![key(1), key(2)]),
            _ => {}
        }
        let (steps, one) = steps(&mut next);
        let with = walk(&cast, &steps, None);
        let without = walk(&cast, &steps, Some(one));
        assert_eq!(
            with.resolve(),
            without.resolve(),
            "第 {round} 本：{one} {steps:?}"
        );
    }
}

/// 种子挑过：把程序的账改成听编辑的、听模型的，或者连靠编辑才合上的也记进去，这几个都看得出来。
#[test]
fn whatever_happens_in_between_a_withdrawn_decision_was_never_there() {
    for seed in [22, 30, 38] {
        walk_random_books(seed, 60);
    }
}
