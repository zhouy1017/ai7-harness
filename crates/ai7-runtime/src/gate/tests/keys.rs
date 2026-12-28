use ai7_protocol::{
    ids::{BookId, ChapterId, DocumentId, MarkId, RoundId, RuleId, TaskId, VersionId},
    work::{
        inputs::{Input, InputKind, ResultRef, Seen, Weight},
        keys::{Digest, ResultKey, SendKey, Vote},
        order::{AuthScope, GapWhy, OrderKey, Target, Work, WorkKind},
        terms::{Channel, DocumentKind},
    },
};

use super::*;
use crate::gate::{Change, Items, Update, result_text, send_text};

fn reference(read: Seen) -> Input {
    Input {
        read,
        weight: Weight::Reference,
    }
}

fn rule(text: &str) -> Seen {
    Seen::Rule {
        rule: RuleId::random(),
        digest: text_digest(text),
    }
}

/// 改一样，两把键、目的各变不变。
fn changed(change: impl FnOnce(&mut Setup)) -> (bool, bool, bool) {
    let mut setup = Setup::new();
    let before = setup.keys();
    change(&mut setup);
    let after = setup.keys();
    let differ = (
        result_text(&before.result) != result_text(&after.result),
        send_text(&before.send) != send_text(&after.send),
        before.purpose != after.purpose,
    );
    // 写法和键本身说的是一回事。
    assert_eq!(before.result != after.result, differ.0);
    assert_eq!(before.send != after.send, differ.1);
    differ
}

const NOTHING: (bool, bool, bool) = (false, false, false);
/// 是另一件事。
const ANOTHER: (bool, bool, bool) = (true, true, true);
/// 还是那件事，问的是别的几段。
const ELSEWHERE: (bool, bool, bool) = (true, true, false);

/// 决定结果的每一样，变了两把键都不同。
#[test]
fn everything_that_decides_the_answer_changes_both_keys() {
    let scope = |setup: &mut Setup| {
        setup.order.grant.scope = AuthScope([BookId::random()].into());
    };
    assert_eq!(changed(scope), ANOTHER, "授权域");
    let work = |setup: &mut Setup| {
        let standard = setup.order.work.standard().unwrap().clone();
        setup.order.work = Work::Scan { standard };
    };
    assert_eq!(changed(work), ANOTHER, "工作类别");
    for target in [
        Target::Chapter {
            chapter: ChapterId::random(),
        },
        Target::Mark {
            mark: MarkId::random(),
        },
        Target::Document {
            document: DocumentId::random(),
        },
    ] {
        let to = |setup: &mut Setup| setup.order.target = target;
        assert_eq!(changed(to), ANOTHER, "目标 {target:?}");
    }
    let standard = |setup: &mut Setup| {
        let mut standard = setup.order.work.standard().unwrap().clone();
        standard.book.allowed.push("旧译名".into());
        setup.order.work = Work::CloseCheck { standard };
    };
    assert_eq!(changed(standard), ANOTHER, "审阅标准");
    let versions = |setup: &mut Setup| {
        setup.versions = [text_digest("分段细查，第二版")].into();
    };
    assert_eq!(changed(versions), ANOTHER, "技能的版本");
    let rules = |setup: &mut Setup| setup.rules = [text_digest("年份用数字")].into();
    assert_eq!(changed(rules), ANOTHER, "分到哪几条规则");
    let vote = |setup: &mut Setup| setup.vote = setup.vote.next().unwrap();
    assert_eq!(changed(vote), ANOTHER, "第几票");
    let channel = |setup: &mut Setup| setup.order.channel = Channel::Author;
    assert_eq!(changed(channel), ANOTHER, "给谁看");
    let document = |setup: &mut Setup| {
        setup.order.document = Some(DocumentKind::AuthorReport);
    };
    assert_eq!(changed(document), ANOTHER, "写哪种文档");

    let edited = |setup: &mut Setup| setup.draft[4].text = text_digest("第4天，渡船来了。啊");
    assert_eq!(changed(edited), ELSEWHERE, "正文");
    let narrower = |setup: &mut Setup| setup.spans = vec![span(&setup.draft, (0, 0), (8, 10))];
    assert_eq!(changed(narrower), ELSEWHERE, "读哪几段");
    // 段落一样，只是同一段里的另外几句：不能拿到上一次选中的那几句的结果。
    let mut one = Setup::new();
    one.spans = vec![span(&one.draft, (0, 0), (0, 5))];
    let mut two = one.clone();
    two.spans = vec![span(&two.draft, (0, 5), (0, 10))];
    assert_ne!(
        result_text(&one.keys().result),
        result_text(&two.keys().result)
    );
    // 换了先后，读起来就不一样。
    let moved = |setup: &mut Setup| setup.draft[1..9].reverse();
    assert_eq!(changed(moved), ELSEWHERE, "段落先后");
}

/// 编辑这次问的话是决定性的：第二问拿不到第一问的答案，没有问和问了一句空话也不同。
#[test]
fn the_second_question_does_not_get_the_first_answer() {
    let asked = |words: Option<&str>| {
        let mut setup = Setup::new();
        let words = words.map(str::to_owned);
        // 只比问的话，别的都一样。
        let bare = setup.keys().purpose;
        setup.order.asked = words;
        (setup.keys().purpose, bare)
    };
    let mut seen = BTreeSet::new();
    for words in [
        Some("这里的“他”是谁？"),
        Some("这里的“他”是谁"),
        Some("怀表后来在哪里？"),
        Some(""),
    ] {
        let (with, bare) = asked(words);
        assert_ne!(with, bare, "{words:?}");
        assert!(seen.insert(with), "{words:?}");
    }
    let words = |setup: &mut Setup| setup.order.asked = Some("怀表后来在哪里？".into());
    assert_eq!(changed(words), ANOTHER);
}

/// 换任务、换单、换说法、换授权代，都还是那件事。
#[test]
fn a_new_task_or_new_wording_is_not_a_new_thing() {
    let same = |change: fn(&mut Setup), what: &str| assert_eq!(changed(change), NOTHING, "{what}");
    same(|it| it.order.task = TaskId::random(), "任务号");
    same(|it| it.order.key = OrderKey("check-99".into()), "工单号");
    same(|it| it.order.depends_on.clear(), "先后");
    same(
        |it| it.order.why = "换个说法：再仔细看看".into(),
        "为什么做",
    );
    same(|it| it.order.grant.epoch += 1, "授权代");
    same(|it| it.order.grant.revocation += 1, "撤销代");
    same(|it| it.order.grant.round = RoundId::random(), "稿次");
    same(
        |it| it.order.grant.version = VersionId::random(),
        "稿件哪一版",
    );
    same(|it| it.order.spans.clear(), "整张单读哪里");
    same(|it| it.order.steps.clear(), "别的步骤");
}

/// 换服务商、站点、模型是另一次外发，还是同一件事。
#[test]
fn who_does_it_is_only_in_the_send_key() {
    let setup = Setup::new();
    let keys = |via: Via<'_>| setup.question().keys(&via).unwrap();
    let first = keys(VIA);
    for via in [
        Via {
            provider: "deepseek",
            ..VIA
        },
        Via {
            line: "global",
            ..VIA
        },
        Via {
            model: "glm-5-air",
            ..VIA
        },
    ] {
        let other = keys(via);
        assert_eq!(result_text(&other.result), result_text(&first.result));
        assert_eq!(other.purpose, first.purpose);
        assert_ne!(send_text(&other.send), send_text(&first.send), "{via:?}");
    }
    // 两项里的字挪一挪、对调一下，不会撞到一起。
    let mut seen = BTreeSet::new();
    for (provider, line, model) in [
        ("a", "b", "c"),
        ("b", "a", "c"),
        ("a", "c", "b"),
        ("ab", "", "c"),
        ("a", "", "bc"),
        ("", "ab", "c"),
        ("a\",\"line\":\"b", "", "c"),
        ("a:b", "", "c"),
        ("a", ":b", "c"),
        ("a\u{0}b", "", "c"),
        ("a|b|c", "", ""),
        ("a", "b|c", ""),
        ("", "", "a|b|c"),
        ("", "", ""),
    ] {
        let via = Via {
            provider,
            line,
            model,
        };
        assert!(seen.insert(send_text(&keys(via).send)), "{via:?}");
    }
}

/// 正文以外的决定性输入，每一种变了结果键都不同；底账、邻句这些变了，还是那把键，只记一笔。
///
/// 是不是另一件事、凭的东西变没变，分开看：编辑定的变了是另一件事；从稿件别处来的变了，还是那件事，
/// 凭的不同了；分到的规则命中没命中，跟着这几段的文字走，两样都不算。
#[test]
fn what_is_asked_and_what_it_rests_on_are_kept_apart() {
    let (one, two) = (text_digest("一"), text_digest("二"));
    let mark = MarkId::random();
    let result = |name: &str| ResultRef::Artifact {
        artifact: name.into(),
    };
    let every = |digest| {
        [
            rule("年份用数字"),
            Seen::Exemption { mark, digest },
            Seen::Standard { digest },
            Seen::Brief { digest },
            Seen::Fact {
                fact: "3/12".into(),
                digest,
            },
            Seen::Result {
                result: result("候选"),
                digest,
            },
            Seen::Request { digest },
            Seen::ChapterList { digest },
            Seen::Person {
                name: "周家二姐".into(),
                digest,
            },
            Seen::Word {
                word: "怀表".into(),
                digest,
            },
            Seen::Paragraph {
                paragraph: ParagraphId::random(),
                digest,
            },
            Seen::Claim {
                claim: "生年".into(),
                digest,
            },
            Seen::Excerpt {
                excerpt: "e-1".into(),
                digest,
            },
            Seen::Material {
                material: "m-1".into(),
                digest,
            },
            Seen::Habit {
                habit: "少用被字句".into(),
                digest,
            },
            Seen::Feedback {
                event: "f-1".into(),
                digest,
            },
        ]
    };
    let (mut seen, mut purposes, mut rests) = (BTreeSet::new(), BTreeSet::new(), BTreeSet::new());
    let mut setup = Setup::new();
    setup.rules = [text_digest("年份用数字")].into();
    let bare = setup.keys();
    let not_found = ["怀表", "旧怀表", ""].map(|word| Seen::NotFound { word: word.into() });
    for read in every(one).into_iter().chain(every(two)).chain(not_found) {
        setup.read = vec![decisive(read.clone())];
        let keys = setup.keys();
        let (asked, grounds) = match read.kind() {
            InputKind::Exemption
            | InputKind::Standard
            | InputKind::Brief
            | InputKind::Request
            | InputKind::Habit => (true, false),
            InputKind::Rule => (false, false),
            InputKind::Paragraph
            | InputKind::Fact
            | InputKind::Result
            | InputKind::ChapterList
            | InputKind::Person
            | InputKind::Word
            | InputKind::NotFound
            | InputKind::Claim
            | InputKind::Excerpt
            | InputKind::Material
            | InputKind::Feedback => (false, true),
        };
        assert_eq!(keys.purpose != bare.purpose, asked, "{read:?}");
        assert_eq!(keys.grounds != bare.grounds, grounds, "{read:?}");
        if asked {
            assert!(purposes.insert(keys.purpose), "{read:?}");
        }
        if grounds {
            assert!(rests.insert(keys.grounds), "{read:?}");
        }
        assert!(seen.insert(result_text(&keys.result)), "{read:?}");
        assert!(keys.read.contains(&decisive(read.clone())));

        setup.read = vec![reference(read.clone())];
        let keys = setup.keys();
        assert_eq!(result_text(&keys.result), result_text(&bare.result));
        assert_eq!(keys.purpose, bare.purpose);
        assert_eq!(keys.grounds, bare.grounds);
        // 只记录，不丢。
        assert_eq!(keys.read.last(), Some(&reference(read)));
    }
}

/// 核查问的是哪一条断言：换一条是另一件事；多搜到一段摘录、多取回一段资料，还是那一条，凭的不同了。
/// 译资料、整理字表问的是哪一段：换一段是另一件事，那一段改了还是它。
#[test]
fn checking_asks_about_a_claim_and_translating_about_a_piece() {
    let standard = Setup::new().order.work.standard().unwrap().clone();
    let (old, new) = (text_digest("旧"), text_digest("新"));
    let claim = |claim: &str, digest| Seen::Claim {
        claim: claim.into(),
        digest,
    };
    let excerpt = |digest| Seen::Excerpt {
        excerpt: "e-1".into(),
        digest,
    };
    let material = |material: &str, digest| Seen::Material {
        material: material.into(),
        digest,
    };
    let mut setup = Setup::new();
    let mut ask = |work: &Work, read: &[Seen]| {
        setup.order.work = work.clone();
        setup.read = read.iter().cloned().map(decisive).collect();
        let keys = setup.keys();
        (keys.purpose, keys.grounds)
    };

    let check = Work::FactCheck { standard };
    let first = ask(&check, &[claim("生年", old)]);
    assert_ne!(ask(&check, &[claim("卒年", old)]).0, first.0);
    for more in [excerpt(old), excerpt(new), material("m-1", old)] {
        let (purpose, grounds) = ask(&check, &[claim("生年", old), more.clone()]);
        assert_eq!(purpose, first.0, "{more:?}");
        assert_ne!(grounds, first.1, "{more:?}");
    }

    for work in [Work::Translate {}, Work::ArrangeWords {}] {
        let first = ask(&work, &[material("m-1", old)]);
        assert_ne!(ask(&work, &[material("m-2", old)]).0, first.0, "{work:?}");
        let edited = ask(&work, &[material("m-1", new)]);
        assert_eq!(edited.0, first.0, "{work:?}");
        assert_ne!(edited.1, first.1, "{work:?}");
    }
}

/// 命中了却没有说分到这一次的规则，不当作早就核过：多一条、换一条，都是另一件事。
#[test]
fn a_rule_nobody_said_was_asked_is_part_of_the_question() {
    let mut setup = Setup::new();
    let mut purpose = |allotted: &[&str], hit: &[Seen]| {
        setup.rules = allotted.iter().map(|text| text_digest(text)).collect();
        setup.read = hit.iter().cloned().map(decisive).collect();
        setup.keys().purpose
    };
    let (years, titles) = (rule("年份用数字"), rule("书名号不漏"));
    let hits = [years.clone(), titles.clone()];
    let mut seen = BTreeSet::new();
    for hit in [&hits[..0], &hits[..1], &hits[1..], &hits] {
        assert!(seen.insert(purpose(&[], hit)), "{hit:?}");
    }
    // 只说分到了一条，另一条照样算。
    let one = purpose(&["年份用数字"], &[]);
    assert_eq!(purpose(&["年份用数字"], &[years]), one);
    assert_ne!(purpose(&["年份用数字"], &[titles]), one);
    assert_ne!(purpose(&["年份用数字"], &hits), one);
}

/// 一条条问的（复审、核对、专项），问的是哪几条也算“问的是什么”，那几条现在的内容不算；
/// 别的工作不看是哪几条。
#[test]
fn for_work_done_item_by_item_which_items_is_part_of_the_question() {
    let standard = Setup::new().order.work.standard().unwrap().clone();
    let every = |name: &str, digest| {
        let result = ResultRef::Conflict {
            conflict: name.into(),
        };
        let (fact, word) = (name.to_owned(), name.to_owned());
        [
            Seen::Fact { fact, digest },
            Seen::Result { result, digest },
            Seen::Word { word, digest },
            Seen::Person {
                name: name.into(),
                digest,
            },
        ]
    };
    for (work, by_item) in [
        (
            Work::Recheck {
                standard: standard.clone(),
            },
            true,
        ),
        (
            Work::Reconcile {
                standard: standard.clone(),
            },
            true,
        ),
        (
            Work::Scan {
                standard: standard.clone(),
            },
            true,
        ),
        (
            Work::CloseCheck {
                standard: standard.clone(),
            },
            false,
        ),
        (Work::Report { standard }, false),
    ] {
        let mut setup = Setup::new();
        setup.order.work = work;
        let mut purpose = |read: &[Seen]| {
            setup.read = read.iter().cloned().map(decisive).collect();
            setup.keys().purpose
        };
        let (old, new) = (text_digest("旧"), text_digest("新"));
        let mut seen = BTreeSet::from([purpose(&[])]);
        let all = every("一", old).into_iter().zip(every("一", new));
        for ((one, edited), other) in all.zip(every("二", old)) {
            let what = format!("{one:?}");
            let both = purpose(&[one.clone(), other.clone()]);
            assert_eq!(purpose(&[other.clone(), one.clone()]), both, "{what}");
            let first = purpose(&[one]);
            assert_eq!(purpose(&[edited]), first, "内容变了，还是那一条：{what}");
            for purpose in [first, purpose(&[other]), both] {
                assert_eq!(seen.insert(purpose), by_item, "{what}");
            }
        }
        // 当时没有搜到、现在搜到了，查的还是那个词。
        let word = "一".to_owned();
        let found = Seen::Word {
            word: word.clone(),
            digest: new,
        };
        assert_eq!(purpose(&[Seen::NotFound { word }]), purpose(&[found]));
    }
}

/// 查过的清单、命中的规则是一堆，谁先查到不算数；给重了只算一条。
#[test]
fn the_order_rules_were_found_in_does_not_matter() {
    let mut setup = Setup::new();
    let rules = [rule("年份用数字"), rule("“晓得”照旧"), rule("书名号不漏")];
    let notes = reference(Seen::Brief {
        digest: text_digest("民国旧事"),
    });
    setup.read = rules.clone().map(decisive).to_vec();
    setup.read.push(notes.clone());
    let keys = setup.keys();
    setup.read.reverse();
    setup.read.extend(rules.clone().map(decisive));
    // 同一条又当了参考，仍算决定性的，不记两条。
    setup.read.push(reference(rules[0].clone()));
    assert_eq!(setup.keys(), keys);
    let table = setup.keys().read;
    // 十段正文、三条规则、一份标准、一份简报。
    assert_eq!(table.len(), 15);
    for (at, one) in table.iter().enumerate() {
        assert!(!table[..at].contains(one), "记了两条：{one:?}");
    }
    let neighbour = Seen::Paragraph {
        paragraph: setup.draft[0].id,
        digest: setup.draft[0].text,
    };
    setup.read.push(reference(neighbour));
    assert_eq!(setup.keys(), keys, "正文里已经有的段，不再当邻句记");
}

/// 同一片地方，切成几截给、倒着给、叠着给，都是同一件事。
#[test]
fn cutting_the_same_range_differently_is_the_same_thing() {
    let mut setup = Setup::new();
    let whole = setup.keys();
    let draft = setup.draft.clone();
    setup.spans = vec![
        span(&draft, (4, 3), (9, 10)),
        span(&draft, (0, 0), (2, 10)),
        span(&draft, (2, 5), (4, 7)),
    ];
    assert_eq!(setup.keys(), whole);
    // 只沾到下一段的开头，没有读到它的字。
    setup.spans = vec![span(&draft, (0, 0), (3, 0))];
    let three = setup.keys();
    setup.spans = vec![span(&draft, (0, 0), (2, 10))];
    assert_eq!(setup.keys(), three);
    assert_eq!(three.send.spans, setup.spans);
}

/// 范围只有一种写法：叠着的、挨着的、套着的并成一处，隔着的不连，哪怕只隔几个字。
#[test]
fn places_are_written_one_way() {
    let mut setup = Setup::new();
    let draft = setup.draft.clone();
    let place = |(from, to)| span(&draft, from, to);
    type Place = ((usize, u32), (usize, u32));
    let cases: [(&[Place], &[Place]); 7] = [
        // 挨着的：句子中间、段落交界。
        (&[((0, 0), (4, 5)), ((4, 5), (9, 10))], &[((0, 0), (9, 10))]),
        (
            &[((0, 0), (4, 10)), ((5, 0), (9, 10))],
            &[((0, 0), (9, 10))],
        ),
        // 套在里面的。
        (&[((1, 0), (1, 9)), ((1, 2), (1, 4))], &[((1, 0), (1, 9))]),
        // 隔着的：隔了几段，隔了段末几个字，隔了段首几个字，隔了段中几个字。
        (
            &[((0, 0), (1, 10)), ((5, 0), (7, 10))],
            &[((0, 0), (1, 10)), ((5, 0), (7, 10))],
        ),
        (
            &[((0, 0), (2, 9)), ((3, 0), (4, 10))],
            &[((0, 0), (2, 9)), ((3, 0), (4, 10))],
        ),
        (
            &[((0, 0), (2, 10)), ((3, 1), (4, 10))],
            &[((0, 0), (2, 10)), ((3, 1), (4, 10))],
        ),
        (
            &[((2, 0), (2, 3)), ((2, 4), (2, 10))],
            &[((2, 0), (2, 3)), ((2, 4), (2, 10))],
        ),
    ];
    for (given, written) in cases {
        let written: Vec<_> = written.iter().copied().map(place).collect();
        setup.spans = given.iter().copied().map(place).collect();
        assert_eq!(setup.keys().send.spans, written, "{given:?}");
        setup.spans.reverse();
        assert_eq!(setup.keys().send.spans, written, "{given:?}");
    }
}

/// 空段也算读过：后来有了字，要重判。
#[test]
fn an_empty_paragraph_that_gets_words_is_noticed() {
    let mut setup = Setup::new();
    setup.draft = draft(&["灯灭了。", "", "他站起来。"]);
    setup.spans = all(&setup.draft);
    let before = setup.keys();
    assert_eq!(before.read.len(), 4);
    setup.draft[1].len = 3;
    setup.draft[1].text = text_digest("又亮了");
    let after = setup.keys();
    assert_ne!(result_text(&before.result), result_text(&after.result));
}

/// 指不准的地方不猜。
#[test]
fn a_place_that_is_not_there_gives_no_key() {
    let mut setup = Setup::new();
    let elsewhere = ten();
    for wrong in [
        span(&elsewhere, (0, 0), (0, 3)),
        span(&setup.draft, (0, 0), (0, 11)),
        span(&setup.draft, (3, 0), (2, 5)),
        span(&setup.draft, (3, 5), (3, 4)),
    ] {
        setup.spans = vec![wrong];
        let keys = setup.question().keys(&VIA);
        assert_eq!(keys, Err(GapWhy::Unplaced {}), "{wrong:?}");
    }
}

/// 照改动更新：旧结论换了一版、改动的内容变了一点，都是另一次；和从头问也不是一回事。
#[test]
fn an_update_is_known_by_the_old_conclusion_and_the_change() {
    let setup = Setup::new();
    let old = |name: &str, version: &str| {
        let result = ResultRef::Archive { entry: name.into() };
        (result, text_digest(version))
    };
    let change = Change {
        paragraph: setup.draft[2].id,
        before: Some(text_digest("他十七岁。")),
        after: Some(text_digest("他十九岁。")),
    };
    let none = || text_digest("");
    let first = [old("第七章", "旧的一版")];
    let mut seen = BTreeSet::from([result_text(&setup.keys().result)]);
    let elsewhere = setup.draft[3].id;
    for (old, changes) in [
        (&first[..], vec![change]),
        (&[old("第七章", "又一版")][..], vec![change]),
        (&[old("第八章", "旧的一版")][..], vec![change]),
        (
            &[first[0].clone(), old("第八章", "旧的一版")][..],
            vec![change],
        ),
        (&first, vec![]),
        (
            &first,
            vec![Change {
                paragraph: elsewhere,
                ..change
            }],
        ),
        (
            &first,
            vec![Change {
                before: None,
                ..change
            }],
        ),
        (
            &first,
            vec![Change {
                after: None,
                ..change
            }],
        ),
        // 没有，和空的一段，不是一回事。
        (
            &first,
            vec![Change {
                before: Some(none()),
                ..change
            }],
        ),
        (
            &first,
            vec![Change {
                after: Some(none()),
                ..change
            }],
        ),
        // 改以前和改以后对调，是另一次改动。
        (
            &first,
            vec![Change {
                before: change.after,
                after: change.before,
                ..change
            }],
        ),
    ] {
        let mut question = setup.question();
        let update = |changes| Update { old, changes };
        question.update = Some(update(&changes));
        let keys = question.keys(&VIA).unwrap();
        assert!(seen.insert(result_text(&keys.result)), "{changes:?}");
        // 问的还是那件事：更新出来的这一份，以后稿件小改，照样算它的旧结论。
        assert_eq!(keys.purpose, setup.keys().purpose);
        assert_eq!(keys.grounds, setup.keys().grounds);
        // 写进输入表，以后旧结论再变，查得到这一份要跟着变。
        for (result, digest) in old {
            let read = Seen::Result {
                result: result.clone(),
                digest: *digest,
            };
            assert!(keys.read.contains(&decisive(read)));
        }
    }
    let two = [
        change,
        Change {
            paragraph: elsewhere,
            ..change
        },
    ];
    let back = [two[1], two[0]];
    let keys = |changes| {
        let mut question = setup.question();
        question.update = Some(Update {
            old: &first,
            changes,
        });
        question.keys(&VIA).unwrap()
    };
    assert_eq!(keys(&two), keys(&back), "先给哪一处改动都一样");
}

fn id<T: std::str::FromStr<Err: std::fmt::Debug>>(last: &str) -> T {
    format!("00000000-0000-4000-8000-0000000000{last}")
        .parse()
        .unwrap()
}

/// 两把键写出来的样子。盘上存着的就是它：变了一个字，以前发过的、结果不明的就都认不出来，会再发一遍。
///
/// 协议里给键加项、改名、换先后，这里也会红。真要变，把 `FORMAT` 加一，并照存下的各项把旧键重算。
#[test]
fn the_way_keys_are_written_stays_the_same() {
    let chapter = id::<ChapterId>("c3");
    let result = ResultKey {
        scope: AuthScope([id("b1"), id("b0")].into()),
        work: WorkKind::CloseCheck,
        target: Target::Chapter { chapter },
        decisive: vec![[1; 32].into(), [2; 32].into()],
        versions: [[4; 32].into(), [3; 32].into()].into(),
        vote: Vote::FIRST,
    };
    let send = SendKey {
        scope: result.scope.clone(),
        provider: "zhipu-bigmodel".into(),
        line: "cn".into(),
        model: "glm-5".into(),
        work: result.work,
        target: result.target,
        spans: vec![Span {
            from: Spot {
                paragraph: id("10"),
                offset: 0,
            },
            to: Spot {
                paragraph: id("1f"),
                offset: 42,
            },
        }],
        inputs: vec![[1; 32].into(), [2; 32].into(), [5; 32].into()],
        versions: result.versions.clone(),
        vote: result.vote,
    };
    assert_eq!(
        result_text(&result),
        "result:1:35677b7916cff0f1af1cb66cb58f6fa48265cea5602570d211c4ceb0e446ba8e"
    );
    assert_eq!(
        send_text(&send),
        "send:1:c1145591b759ce9f21e268f793d01f9d9e63e8ee3b04f8bd4b0a89252ef7787c"
    );
    // 先后不同的不是一把键。
    let mut back = result.clone();
    back.decisive.reverse();
    assert_ne!(result_text(&back), result_text(&result));

    // 从工单算出来的也钉住：哪一项不再算进去，这里看得见。
    let mut setup = Setup::new();
    for (at, one) in setup.draft.iter_mut().enumerate() {
        one.id = id(&format!("1{at}"));
    }
    setup.spans = all(&setup.draft);
    setup.order.asked = Some("怀表后来在哪里？".into());
    setup.read = vec![
        decisive(Seen::NotFound {
            word: "旧怀表".into(),
        }),
        reference(Seen::ChapterList {
            digest: [6; 32].into(),
        }),
    ];
    let keys = setup.keys();
    assert_eq!(
        result_text(&keys.result),
        "result:1:8af843f4103e5c47c8a91a25437cfa2b0d89445389ffbf430a62098aba99657a"
    );
    assert_eq!(
        send_text(&keys.send),
        "send:1:628a960546b8da990c48d5124b4aa1fe34759ccb3af61d7c73731836826b931b"
    );
    assert_eq!(
        keys.purpose,
        "purpose:1:54a568110ea099483af32c80e0d2daf21a272bc2aa5c8386f5554443afd12319"
    );
    assert_eq!(
        keys.grounds,
        "grounds:1:f001bf3d7d647f237893645d6b96c59c8796ae16c6c2428e476d1400254f2670"
    );
    // 分到几条规则的，先给哪一条都一样。
    setup.rules = [[8; 32].into(), [7; 32].into()].into();
    let keys = setup.keys();
    assert_eq!(
        result_text(&keys.result),
        "result:1:269cfd8935a9de4b003704a920807dd0b6fcd1184fff4be97cb8e84e898aa065"
    );
    assert_eq!(
        send_text(&keys.send),
        "send:1:8483f7f535766ac133857e747d9bfdc684ced40d8b505ce69e4eb97801896f84"
    );
    assert_eq!(
        keys.purpose,
        "purpose:1:8c9460d6379ea539793ac115e3f20bddf6fbbf25bfa90954be678246700f81de"
    );
}

/// 文字的摘要和库里算的是同一个数，拿覆盖账里存的直接来比。
#[test]
fn a_text_has_the_same_digest_as_in_the_library() {
    let stored = ai7_store::digest::Digest::default().text("灯灭了。").done();
    assert_eq!(text_digest("灯灭了。"), Digest::from(stored));
}

/// 正文里的一段又当决定性输入给了一遍：只记一条，键不变。
#[test]
fn a_paragraph_given_twice_is_written_down_once() {
    let mut setup = Setup::new();
    let bare = setup.keys();
    let again = Seen::Paragraph {
        paragraph: setup.draft[3].id,
        digest: setup.draft[3].text,
    };
    for weight in [Weight::Decisive, Weight::Reference] {
        setup.read = vec![Input {
            read: again.clone(),
            weight,
        }];
        assert_eq!(setup.keys(), bare, "{weight:?}");
    }
    let times = bare.read.iter().filter(|one| one.read == again).count();
    assert_eq!(times, 1);
}

/// 分批判定的一步，不管是哪一类工作，问的是哪几条都算“问的是什么”；别的步骤照工作类别来。
#[test]
fn a_batch_is_known_by_its_items_in_any_work() {
    let standard = Setup::new().order.work.standard().unwrap().clone();
    let result = |name: &str| {
        decisive(Seen::Result {
            result: ResultRef::Conflict {
                conflict: name.into(),
            },
            digest: text_digest("内容"),
        })
    };
    for work in [
        Work::Report {
            standard: standard.clone(),
        },
        Work::DeepRead {
            standard: standard.clone(),
        },
        Work::Recheck { standard },
    ] {
        let mut setup = Setup::new();
        setup.order.work = work;
        let mut keys = |read: &[Input]| {
            setup.read = read.to_vec();
            let question = setup.question();
            (question.batch_keys(&VIA).unwrap(), question.keys(&VIA))
        };
        let (one, plain) = keys(&[result("一")]);
        let (two, _) = keys(&[result("二")]);
        assert_ne!(one.purpose, two.purpose);
        assert_eq!(one.series, two.series, "只有问的那几条不同");
        let plain = plain.unwrap();
        let same = matches!(setup.order.work, Work::Recheck { .. });
        assert_eq!(one.purpose == plain.purpose, same);
        assert_eq!(one.result == plain.result, same);
        assert_eq!(one.send == plain.send, same);
    }
}

/// 两次问的有没有一样的：候选、矛盾看有没有同一条，专项查词另要那几段沾着，别的只看那几段。
#[test]
fn what_two_batches_have_in_common() {
    let standard = Setup::new().order.work.standard().unwrap().clone();
    let words = |names: &[&str]| -> Vec<Seen> {
        let word = |name: &&str| Seen::NotFound {
            word: (*name).into(),
        };
        names.iter().map(word).collect()
    };
    let conflicts = |names: &[&str]| -> Vec<Seen> {
        let conflict = |name: &&str| Seen::Result {
            result: ResultRef::Conflict {
                conflict: (*name).into(),
            },
            digest: text_digest(name),
        };
        names.iter().map(conflict).collect()
    };
    let facts = |names: &[&str]| -> Vec<Seen> {
        let fact = |name: &&str| Seen::Fact {
            fact: (*name).into(),
            digest: text_digest(name),
        };
        names.iter().map(fact).collect()
    };
    let items = |work: Work, read: &[Vec<Seen>]| {
        let mut setup = Setup::new();
        setup.order.work = work;
        setup.read = read.concat().into_iter().map(decisive).collect();
        setup.keys().items
    };
    let recheck = |read: &[Vec<Seen>]| {
        let standard = standard.clone();
        items(Work::Recheck { standard }, read)
    };
    let scan = |read: &[Vec<Seen>]| {
        let standard = standard.clone();
        items(Work::Scan { standard }, read)
    };
    let check = |read: &[Vec<Seen>]| {
        let standard = standard.clone();
        items(Work::CloseCheck { standard }, read)
    };
    // 沾着几段时、不沾时，各算不算有一样的。
    let meets = |one: &Items, other: &Items| {
        let both = [true, false].map(|touch| one.meet(other, touch));
        assert_eq!([true, false].map(|touch| other.meet(one, touch)), both);
        both
    };
    let old = recheck(&[conflicts(&["一", "二"]), facts(&["林舟/3"])]);
    let same = recheck(&[conflicts(&["二", "三"])]);
    let apart = recheck(&[conflicts(&["三", "四"]), facts(&["林舟/3"])]);
    assert_eq!(meets(&old, &same), [true, true]);
    assert_eq!(meets(&old, &apart), [false, false], "凭着同一条事实");
    assert_eq!(meets(&old, &recheck(&[])), [true, false], "说不出哪几条");
    // 没有照着放的，都算是问的。
    let loose = recheck(&[facts(&["林舟/3"])]);
    assert_eq!(meets(&loose, &recheck(&[facts(&["林舟/3"])])), [true, true]);

    let old = scan(&[words(&["怀表", "渡船"]), conflicts(&["一"])]);
    let same = scan(&[words(&["渡船"])]);
    let apart = scan(&[words(&["灯"]), conflicts(&["一"])]);
    assert_eq!(meets(&old, &same), [true, false], "同一个词，另一处");
    assert_eq!(meets(&old, &apart), [false, false]);

    let one = check(&[conflicts(&["一"])]);
    assert_eq!(meets(&one, &check(&[conflicts(&["二"])])), [true, false]);
}

/// 同一条依据不能让两条断言、两段资料或两份文档里的同名条目串成同一批。
#[test]
fn item_keys_follow_the_subject_even_with_shared_evidence() {
    let mut setup = Setup::new();
    let standard = setup.order.work.standard().unwrap().clone();
    let digest = text_digest("同一段内容");
    let common = Seen::Result {
        result: ResultRef::Artifact {
            artifact: "同一份依据".into(),
        },
        digest,
    };
    let claim = |id: &str| Seen::Claim {
        claim: id.into(),
        digest,
    };
    let material = |id: &str| Seen::Material {
        material: id.into(),
        digest,
    };
    let entry = |document| Seen::Result {
        result: ResultRef::Entry {
            document,
            entry: "同一行".into(),
        },
        digest,
    };
    let first = DocumentId::random();
    let second = DocumentId::random();
    for (work, a, b, evidence) in [
        (
            Work::FactCheck {
                standard: standard.clone(),
            },
            claim("甲"),
            claim("乙"),
            common.clone(),
        ),
        (
            Work::Translate {},
            material("甲"),
            material("乙"),
            common.clone(),
        ),
        (
            Work::ArrangeWords {},
            material("甲"),
            material("乙"),
            common,
        ),
        (
            Work::CompareDocument {
                standard: standard.clone(),
            },
            entry(first),
            entry(second),
            Seen::Fact {
                fact: "同一条事实".into(),
                digest,
            },
        ),
    ] {
        setup.order.work = work;
        let mut keys = |subject| {
            setup.read = vec![decisive(subject), decisive(evidence.clone())];
            setup.keys()
        };
        let (one, two) = (keys(a), keys(b));
        assert_ne!(one.result, two.result);
        assert_ne!(one.send, two.send);
        assert_ne!(one.purpose, two.purpose);
        assert_eq!(one.series, two.series);
        assert!(!one.items.meet(&two.items, true));
    }
}
