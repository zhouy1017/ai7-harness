//! 一篇文章：对内的意见、逐句依据、引文、范例、标点和验讫。

use ai7_documents::check::{
    Answer, Article, Basis, BlockWhy, Check, Claim, Example, Examples, Ground, HintWhy, Material,
    Passage, Person, Report, SentenceAt, Sources, State, article_digest, check_article,
    factual_sentences, limits,
};
use ai7_protocol::work::terms::{Channel, Seal, Tag, Tags};

const PEOPLE: [Person; 2] = [
    Person {
        names: &["林晚", "林老师"],
    },
    Person { names: &["周砚"] },
];

fn article<'a>(passages: &'a [Passage]) -> Article<'a> {
    Article {
        channel: Channel::External,
        passages,
        people: &PEOPLE,
        titles: &["雪夜无人归"],
        manuscript: None,
        sources: None,
        secrets: None,
        materials: None,
        examples: None,
    }
}

const OPINION: &str = "第三章节奏拖沓，周砚的动机交代得太晚，结尾也写得过于仓促。";

/// 和这条意见一起交进去，拦下的原话。
fn stopped(texts: &[&str], opinion: &str, tags: &[Tag], manuscript: &[&str]) -> Vec<String> {
    let passages: Vec<_> = texts.iter().map(|text| Passage::text(text)).collect();
    let tags = Tags::of(tags.iter().copied());
    let materials = [Material {
        name: "第三章的评估笔记",
        text: opinion,
        tags: &tags,
    }];
    let report = check_article(&Article {
        materials: Some(&materials),
        manuscript: Some(manuscript),
        ..article(&passages)
    });
    let words = |block: ai7_documents::check::Block| {
        assert_eq!(block.why, BlockWhy::Internal { material: 0 });
        assert!(block.says.contains("“第三章的评估笔记”"), "{}", block.says);
        for at in &block.at {
            assert_eq!(at.range.slice(texts[at.passage]).unwrap(), at.words);
        }
        let words: Vec<_> = block.at.into_iter().map(|at| at.words).collect();
        words.join("/")
    };
    report.blocks.into_iter().map(words).collect()
}

/// 连着十二个字拦，十一个字不拦；怎么夹字符、换写法都一样。
#[test]
fn internal_opinions_never_leave_whatever_they_are_wrapped_in() {
    let internal = [Tag::InternalOnly];
    let check = |texts: &[&str]| stopped(texts, OPINION, &internal, &[]);
    assert_eq!(limits::INTERNAL_RUN, 12);
    assert_eq!(
        check(&["可惜周砚的动机交代得太晚，结尾，"]),
        ["周砚的动机交代得太晚，结尾"]
    );
    assert_eq!(check(&["可惜周砚的动机交代得太晚，结，"]), [""; 0]);
    for wrapped in [
        "周砚的动机交代得太晚结尾也写得过于仓促",
        "周砚的动机，交代得太晚；结尾也写得，过于仓促！",
        "周 砚 的 动 机 交 代 得 太 晚 结 尾 也 写 得",
        "周\u{200B}砚\u{200B}的\u{200B}动\u{200B}机\u{200B}交代得太晚结尾也写得",
        "周砚的动機交代得太晚，結尾也寫得過於倉促",
        "周砚的动机交代得\n太晚，结尾也写得",
        "**周砚的动机**交代得太晚，_结尾_也写得",
        "３章节奏拖沓，周砚的动机交代得太晚",
        "这本书第3章节奏拖沓，周砚的动机交代得太晚",
    ] {
        assert_eq!(check(&[wrapped]).len(), 1, "{wrapped}");
    }
    // 拆到两段里也认得出，两段各给一处。
    assert_eq!(
        check(&["评论说，周砚的动机交代", "得太晚，结尾也写得好。"]),
        ["周砚的动机交代/得太晚，结尾也写得"]
    );
    // 没有标对内的不比。
    assert_eq!(
        stopped(&[OPINION], OPINION, &[Tag::NoSpoiler], &[]),
        [""; 0]
    );
    assert_eq!(stopped(&[OPINION], OPINION, &[], &[]), [""; 0]);
}

/// 每一份材料、每一份范例都比，不只比第一份。
#[test]
fn every_material_and_every_example_is_compared() {
    let (internal, open) = (Tags::of([Tag::InternalOnly]), Tags::of([]));
    let material = |name, text, tags| Material { name, text, tags };
    let materials = [
        material(
            "第一章的评估笔记",
            "开头写得很稳，人物一出场就立住了。",
            &internal,
        ),
        material(
            "第二章的评估笔记",
            "这一章没有写进来的对话太多，读着喘不过气。",
            &open,
        ),
        material("第三章的评估笔记", OPINION, &internal),
    ];
    let long = "她把一生的积蓄都换成了种子撒在那片没有人要的荒地上";
    let examples = [
        Example {
            name: "春天的那篇",
            text: "河水涨了又落，渡口的人换了一茬又一茬。",
        },
        Example {
            name: "秋天的那篇",
            text: long,
        },
    ];
    let passages = [Passage::text(OPINION), Passage::text(long)];
    let report = check_article(&Article {
        materials: Some(&materials),
        examples: Some(Examples {
            list: &examples,
            exempt: &[],
        }),
        ..article(&passages)
    });
    let stopped: Vec<_> = report.blocks.iter().map(|block| block.why).collect();
    assert_eq!(stopped, [BlockWhy::Internal { material: 2 }]);
    assert!(report.blocks[0].says.contains("第三章的评估笔记"));
    let copied = whys(&report);
    assert_eq!(copied, [(HintWhy::SameAsExample { example: 1 }, long)]);
    assert_eq!(
        says(&report, Check::Internal),
        "比过 2 份，1 处照搬了对内的意见"
    );
    assert_eq!(says(&report, Check::Examples), "比过 2 份范例，1 处一样");
}

/// 意见里引的稿件原文不算字数，自己的话照算。
#[test]
fn words_taken_from_the_manuscript_are_not_an_opinion() {
    let manuscript = ["雪落了一整夜，林晚坐在灯下，把那封信看了一遍又一遍。"];
    let internal = [Tag::InternalOnly];
    let opinion =
        "“林晚坐在灯下，把那封信看了一遍又一遍”这句拖沓，前面已经写过两回，建议删掉一回。";
    let quoted = "林晚坐在灯下，把那封信看了一遍又一遍。";
    assert_eq!(stopped(&[quoted], opinion, &internal, &manuscript), [""; 0]);
    // 稿件没有交进来，分不出是不是原文，照拦。
    assert_eq!(stopped(&[quoted], opinion, &internal, &[]).len(), 1);
    // 原文连着自己的话：自己的话不到十二个字不拦，到了就拦。
    let more = "把那封信看了一遍又一遍这句拖沓前面已经写过两";
    assert_eq!(stopped(&[more], opinion, &internal, &manuscript), [""; 0]);
    let more = "把那封信看了一遍又一遍这句拖沓前面已经写过两回";
    assert_eq!(stopped(&[more], opinion, &internal, &manuscript), [more]);
    // 意见里加了引号的，两个字也算原文。
    let text = "灯下两个字用得太多了一些";
    let short = "“灯下”两个字用得太多了一些。";
    assert_eq!(stopped(&[text], short, &internal, &manuscript), [""; 0]);
    assert_eq!(stopped(&[text], short, &internal, &[]), [text]);
    // 没有加引号，连着六个字和稿件一样的也算原文。
    let opinion = "写到雪落了一整夜林晚坐在灯下的时候可以再慢一点。";
    let text = "雪落了一整夜，林晚坐在灯下的时候。";
    assert_eq!(stopped(&[text], opinion, &internal, &manuscript), [""; 0]);
    assert_eq!(stopped(&[text], opinion, &internal, &[]).len(), 1);
}

fn with_sources(passages: &[Passage], sources: Sources) -> Report {
    check_article(&Article {
        sources: Some(sources),
        ..article(passages)
    })
}

fn whys(report: &Report) -> Vec<(HintWhy, &str)> {
    let hints = report.hints.iter();
    hints
        .map(|hint| (hint.why, hint.at[0].words.as_str()))
        .collect()
}

fn says(report: &Report, check: Check) -> &str {
    match &report.items[&check] {
        State::Done(says) | State::Partly(says) => says,
        other => panic!("{other:?}"),
    }
}

#[test]
fn every_factual_sentence_answers_for_its_grounds() {
    let passages = [
        Passage::title("一座小镇的三十年"),
        Passage::text(
            "林晚回到了一个小镇。一九三七年，周砚修了一座桥。她教了35年书。这是一本温柔的书。桥长三百米。镇上有七口井。周砚来过。",
        ),
    ];
    let at = |sentence| SentenceAt {
        passage: 1,
        sentence,
    };
    let numbered: Vec<_> = factual_sentences(&passages)
        .into_iter()
        .map(|one| one.0)
        .collect();
    assert_eq!(numbered, (0..7).map(at).collect::<Vec<_>>());
    let (plain, derived) = (Tags::of([]), Tags::of([Tag::DerivedSummary]));
    let ground = |id, text, tags| Ground { id, text, tags };
    let grounds = [
        ground("甲", "林老师在秋天回到了小镇。", &plain),
        ground("乙", "1937年3月，一位工匠修了那座桥，全长200米。", &plain),
        ground("丙", "她在镇上教了三十五年书。", &plain),
        ground("丁", "镇上有七口井，周砚来过。", &derived),
    ];
    let claim = |sentence, ids| Claim {
        at: at(sentence),
        basis: Basis::Grounds(ids),
    };
    let claims = [
        claim(0, &["甲"]),
        claim(1, &["乙"]),
        claim(2, &["丙"]),
        Claim {
            at: at(3),
            basis: Basis::Opinion,
        },
        claim(4, &["乙", "没有这一条"]),
        claim(6, &["丁"]),
    ];
    let sources = Sources {
        grounds: &grounds,
        claims: &claims,
        answers: None,
    };
    let report = with_sources(&passages, sources);
    use HintWhy::{NoGround, NotInGround, OnlyDerived, UnknownGround};
    assert_eq!(
        whys(&report),
        [
            (NotInGround, "一九三七年，周砚修了一座桥。"),
            (UnknownGround, "桥长三百米。"),
            (NotInGround, "桥长三百米。"),
            (NoGround, "镇上有七口井。"),
            (OnlyDerived, "周砚来过。"),
        ]
    );
    assert_eq!(report.hints[0].says, "所引的依据里没有人名“周砚”。");
    assert_eq!(report.hints[2].says, "所引的依据里没有数字“三百”。");
    assert_eq!(
        says(&report, Check::Grounds),
        "查了 6 句，3 句没有依据，1 句只有一部分依据；另有 1 句写明是评价，没有查"
    );
    // 没有问过模型的，不当作对照过。
    assert_eq!(report.items[&Check::Meaning], State::NotDone);
    assert_eq!(report.blocks, []);
}

/// 一句话和它的依据，查出来的提示和结论。
fn grounded(sentence: &str, bases: &[Basis], grounds: &[Ground]) -> (Vec<HintWhy>, String) {
    let passages = [Passage::text(sentence)];
    let at = SentenceAt {
        passage: 0,
        sentence: 0,
    };
    let claims: Vec<_> = bases.iter().map(|&basis| Claim { at, basis }).collect();
    let report = with_sources(
        &passages,
        Sources {
            grounds,
            claims: &claims,
            answers: None,
        },
    );
    let hints = report.hints.iter().map(|hint| hint.why).collect();
    (hints, says(&report, Check::Grounds).to_owned())
}

#[test]
fn a_ground_that_does_not_exist_is_no_ground() {
    let plain = Tags::of([]);
    let grounds = [Ground {
        id: "甲",
        text: "雪停了。",
        tags: &plain,
    }];
    // 别的都对，只有依据号是没有的。
    for ids in [&["没有这一条"][..], &["甲", "没有这一条"]] {
        let found = grounded("雪停了。", &[Basis::Grounds(ids)], &grounds);
        let without = "查了 1 句，1 句没有依据".to_owned();
        assert_eq!(found, (vec![HintWhy::UnknownGround], without), "{ids:?}");
    }
    let found = grounded("雪停了。", &[Basis::Grounds(&["甲"])], &grounds);
    assert_eq!(found, (vec![], "查了 1 句，0 句没有依据".to_owned()));
}

/// 写了依据又写明是评价的，依据照查。
#[test]
fn an_opinion_with_grounds_still_answers_for_them() {
    let plain = Tags::of([]);
    let grounds = [Ground {
        id: "甲",
        text: "这本书写了二十年。",
        tags: &plain,
    }];
    let both = [Basis::Opinion, Basis::Grounds(&["甲"])];
    let without = "查了 1 句，1 句没有依据".to_owned();
    assert_eq!(
        grounded("这本温柔的书写了三十年。", &both, &grounds),
        (vec![HintWhy::NotInGround], without)
    );
    let fine = "查了 1 句，0 句没有依据".to_owned();
    assert_eq!(
        grounded("这本温柔的书写了二十年。", &both, &grounds),
        (vec![], fine)
    );
}

/// 有一条是原文的，就不能说只有转述。
#[test]
fn one_original_among_the_grounds_is_enough() {
    let (plain, derived) = (Tags::of([]), Tags::of([Tag::DerivedSummary]));
    let ground = |id, tags| Ground {
        id,
        text: "雪停了。",
        tags,
    };
    let grounds = [ground("甲", &plain), ground("乙", &derived)];
    let check = |ids: &[&str]| grounded("雪停了。", &[Basis::Grounds(ids)], &grounds);
    let fine = "查了 1 句，0 句没有依据".to_owned();
    assert_eq!(check(&["甲", "乙"]), (vec![], fine));
    let partly = "查了 1 句，0 句没有依据，1 句只有一部分依据".to_owned();
    assert_eq!(check(&["乙"]), (vec![HintWhy::OnlyDerived], partly));
}

/// 日期用汉字写、用数字写是同一天，差一天就不是。
#[test]
fn a_date_matches_its_ground_however_it_is_written() {
    let plain = Tags::of([]);
    let check = |sentence: &str, text: &str| {
        let ground = Ground {
            id: "甲",
            text,
            tags: &plain,
        };
        grounded(sentence, &[Basis::Grounds(&["甲"])], &[ground]).0
    };
    for (one, other) in [
        ("他出生于1979年10月15日。", "他生于一九七九年十月十五日。"),
        ("那是1949年10月1日。", "一九四九年十月一日，天晴。"),
        ("那是1949年11月。", "一九四九年十一月，下了雪。"),
        ("那是1949年12月30日。", "一九四九年十二月卅日，下了雪。"),
        ("火车3点15分开。", "三点十五分，火车开了。"),
    ] {
        assert_eq!(check(one, other), [], "{one} {other}");
        assert_eq!(check(other, one), [], "{other} {one}");
    }
    for (one, other) in [
        ("他出生于1979年10月15日。", "他生于一九七九年十月五日。"),
        ("那是1949年10月1日。", "一九四九年十一月一日，天晴。"),
        (
            "他生于一九七九年十月十五日。",
            "那年是1979年，十月他满了月。",
        ),
    ] {
        assert_eq!(check(one, other), [HintWhy::NotInGround], "{one} {other}");
    }
}

/// 只认“支持、部分、不支持”。认不出的、漏答的、答了两样的，都当没答，一句句列出来。
#[test]
fn an_answer_that_is_not_one_of_three_is_no_answer() {
    let passages = [Passage::text(
        "雪停了。门开了。灯灭了。风来了。人走了。天亮了。",
    )];
    let at = |sentence| SentenceAt {
        passage: 0,
        sentence,
    };
    let plain = Tags::of([]);
    let grounds = [Ground {
        id: "甲",
        text: "雪停了，门开了，灯灭了。",
        tags: &plain,
    }];
    let claims: Vec<_> = (0..6)
        .map(|sentence| Claim {
            at: at(sentence),
            basis: Basis::Grounds(&["甲"]),
        })
        .collect();
    let answer = |sentence, said| Answer {
        at: at(sentence),
        said,
    };
    let answers = [
        answer(0, " 支持\n"),
        answer(1, "部分"),
        answer(2, "不支持"),
        answer(3, "基本支持"),
        answer(4, "支持"),
        answer(4, "不支持"),
        // 答的是没有的一句。
        answer(9, "支持"),
    ];
    let report = with_sources(
        &passages,
        Sources {
            grounds: &grounds,
            claims: &claims,
            answers: Some(&answers),
        },
    );
    use HintWhy::{NotAnswered, NotSupported, PartlySupported};
    assert_eq!(
        whys(&report),
        [
            (PartlySupported, "门开了。"),
            (NotSupported, "灯灭了。"),
            (NotAnswered, "风来了。"),
            (NotAnswered, "人走了。"),
            (NotAnswered, "天亮了。"),
        ]
    );
    assert_eq!(
        says(&report, Check::Grounds),
        "查了 6 句，1 句没有依据，1 句只有一部分依据"
    );
    let meaning = &report.items[&Check::Meaning];
    let missed = "有 3 句没有得到回答，等于没有查".to_owned();
    assert_eq!(*meaning, State::Partly(missed));
}

#[test]
fn quoted_words_must_be_the_original_words() {
    let manuscript = [
        "“你回来了。”周砚说，“雪下得真大。”",
        "桥修好的那天，全镇的人都来了，锣鼓响了一整天。",
    ];
    let passages = [
        // 一字不差。
        Passage::text("开头第一句就是“你回来了。”"),
        // 差一个字。
        Passage::text("周砚说：“你终于回来了。”"),
        // 字一样，逗号的写法不一样。
        Passage::text("书里写道：“桥修好的那天,全镇的人都来了”。"),
        // 末尾的标点跟着自己的句子走。
        Passage::text("书的最后写着“锣鼓响了一整天，”就停住了。"),
        // 短，但是整整一句。
        Passage::text("他只回了“走了。”两个字。"),
        // 少了一个逗号，不是原话。
        Passage::text("书里写道：“桥修好的那天全镇的人都来了”。"),
        // 着重、反话、叫法、书名。
        Passage::text(
            "他是镇上有名的“铁人”，这样的“好意”谁也受不起，这就是所谓“人情”。人称“打不倒的铁人”。",
        ),
        Passage::text("“《雪夜无人归》”是她的第三本书。"),
        // 拿不准：不长不短，前后又没有说是谁说的。
        Passage::text("她心里只剩下“一直往北边走”这个念头。"),
        // 没有收句，但是很长，或者后面写着是谁说的。
        Passage::text("她一直记得“全镇的人都来看这座新修的桥”这几个字。"),
        Passage::text("“一直往北边走”，周砚说。"),
        // 小说的“说”不是在说话。
        Passage::text("这部小说“越走越远的人”写得真好。"),
        // 没有引号的引文块。
        Passage::quote("锣鼓响了一整天。"),
        Passage::quote("锣鼓响了一整夜。"),
        // 参考材料里的原话也算核上，转述的不算。
        Passage::text("评论家说：“这是她最安静的一本书。”"),
        Passage::text("评论家说：“这是她最热闹的一本书。”"),
    ];
    let (plain, derived) = (Tags::of([]), Tags::of([Tag::DerivedSummary]));
    let grounds = [
        Ground {
            id: "甲",
            text: "有人写道：这是她最安静的一本书。",
            tags: &plain,
        },
        Ground {
            id: "乙",
            text: "这是她最热闹的一本书。",
            tags: &derived,
        },
    ];
    let report = check_article(&Article {
        manuscript: Some(&manuscript),
        sources: Some(Sources {
            grounds: &grounds,
            claims: &[],
            answers: None,
        }),
        ..article(&passages)
    });
    let quotes: Vec<_> = whys(&report)
        .into_iter()
        .filter(|(why, _)| *why != HintWhy::NoGround)
        .collect();
    use HintWhy::{QuoteMarksDiffer, QuoteMissing, QuoteUnsure};
    assert_eq!(
        quotes,
        [
            (QuoteMissing, "你终于回来了。"),
            (QuoteMarksDiffer, "桥修好的那天,全镇的人都来了"),
            (QuoteMarksDiffer, "锣鼓响了一整天，"),
            (QuoteMissing, "走了。"),
            (QuoteMissing, "桥修好的那天全镇的人都来了"),
            (QuoteUnsure, "一直往北边走"),
            (QuoteMissing, "全镇的人都来看这座新修的桥"),
            (QuoteMissing, "一直往北边走"),
            (QuoteUnsure, "越走越远的人"),
            (QuoteMissing, "锣鼓响了一整夜。"),
            (QuoteMissing, "这是她最热闹的一本书。"),
        ]
    );
    assert_eq!(
        says(&report, Check::Quotes),
        "查了 14 处，7 处和稿件对不上，2 处拿不准"
    );
}

#[test]
fn twenty_words_from_an_example_are_flagged_and_names_are_not() {
    let twenty = "她把一生的积蓄都换成了种子撒在那片没有人";
    assert_eq!((twenty.chars().count(), limits::EXAMPLE_RUN), (20, 20));
    let example = format!("在北方，{twenty}要的荒地上，等了整整十个春天。");
    let boiler = "版权所有，侵权必究。如有印装质量问题，请与印刷厂联系调换。";
    let example = [
        example.as_str(),
        boiler,
        "北方文艺青年联合出版发行总公司向全国读者推荐这一本",
    ]
    .concat();
    let found = |text: &str, exempt: &[&str]| {
        let passages = [Passage::text(text)];
        let list = [Example {
            name: "去年的那篇长文",
            text: &example,
        }];
        let report = check_article(&Article {
            examples: Some(Examples {
                list: &list,
                exempt,
            }),
            ..article(&passages)
        });
        assert_eq!(report.blocks, []);
        let copied = report
            .hints
            .into_iter()
            .filter(|hint| hint.why == HintWhy::SameAsExample { example: 0 });
        copied
            .map(|hint| (hint.at[0].words.clone(), hint.says))
            .collect::<Vec<_>>()
    };
    let nineteen: String = twenty.chars().skip(1).collect();
    assert_eq!(found(&format!("听说{nineteen}，"), &[]), []);
    assert_eq!(
        found(&format!("听说{twenty}，"), &[]),
        [(
            twenty.to_owned(),
            "连着 20 个字和范例“去年的那篇长文”一样，建议换个写法。".to_owned()
        )]
    );
    assert_eq!(found(&twenty.replace('都', "，都\u{200B}"), &[]).len(), 1);
    // 法定套话不算。
    assert_eq!(found(boiler, &[]), []);
    // 机构名不算字数。
    let company = "北方文艺青年联合出版发行总公司向全国读者推荐";
    // 书名也不算字数。
    let titled = "这个冬天读完《雪夜无人归》你会想起某个久别的人";
    let other = titled.replace("雪夜无人归", "春山有客来了");
    let same = |text: &str| {
        let passages = [Passage::text(text)];
        let list = [Example {
            name: "范例", text
        }];
        let report = check_article(&Article {
            examples: Some(Examples {
                list: &list,
                exempt: &[],
            }),
            ..article(&passages)
        });
        report.hints.len()
    };
    assert_eq!((same(titled), same(&other)), (0, 1));
    assert_eq!(found(company, &[]).len(), 1);
    assert_eq!(found(company, &["北方文艺青年联合出版发行总公司"]), []);
}

#[test]
fn marks_are_checked_passage_by_passage() {
    let passages = [
        Passage::text("她走了，。又回来（还是那身衣裳。"),
        Passage::text("他说：“走吧。"),
        Passage::text("“快点！”她喊：“真的？！”"),
        // 一段引文分几个自然段，每段开头都有前引号。
        Passage::text("“第一段话。\n“第二段话。”"),
        Passage::text("她哼着 It’s a long way。"),
        Passage::text("他说：\"走吧。"),
    ];
    let report = check_article(&article(&passages));
    use HintWhy::{DoubledMarks, Unpaired};
    assert_eq!(
        whys(&report),
        [
            (DoubledMarks, "，。"),
            (Unpaired, "（"),
            (Unpaired, "“"),
            (Unpaired, "\""),
        ]
    );
    assert_eq!(report.hints[2].at[0].passage, 1);
    assert_eq!(report.hints[1].says, "“（”没有成对，少了另一半。");
}

/// 没有交材料的那一项写“没有查”，一个验讫也不给。
#[test]
fn what_was_not_checked_never_counts_as_passed() {
    let passages = [Passage::text("雪落了一夜。")];
    let report = check_article(&article(&passages));
    assert_eq!(report.stamps(), []);
    let lines = report.lines();
    for name in [
        "引号里的话",
        "每句话的依据",
        "意思和依据对不对得上",
        "泄底",
        "对内的意见",
        "和范例相同的长段",
    ] {
        assert!(lines.contains(&format!("{name}：没有查")), "{lines:?}");
    }
    assert_eq!(lines.len(), 7, "{lines:?}");
    // 没有人物表，依据只查了一部分，也没有验讫。
    let sources = Sources {
        grounds: &[],
        claims: &[],
        answers: None,
    };
    let sealed = |people| {
        let report = check_article(&Article {
            people,
            sources: Some(sources),
            ..article(&passages)
        });
        report
            .stamps()
            .iter()
            .any(|one| one.seal() == Seal::FactScanned)
    };
    assert!(sealed(&PEOPLE));
    assert!(!sealed(&[]));
}

/// 改一个字、挪一段、换一个去向，原来的验讫都对不上；拦下的没有验讫。
#[test]
fn a_stamp_holds_for_this_article_only() {
    let passages = [Passage::text("雪落了一夜。"), Passage::text("天亮了。")];
    let checked = |channel, passages: &[Passage], materials: &[Material]| {
        let report = check_article(&Article {
            channel,
            manuscript: Some(&[]),
            materials: Some(materials),
            ..article(passages)
        });
        report.stamps()
    };
    let stamps = checked(Channel::Author, &passages, &[]);
    let seals: Vec<_> = stamps.iter().map(|one| one.seal()).collect();
    assert_eq!(seals, [Seal::QuoteVerified, Seal::SpoilerScanned]);
    for stamp in stamps {
        assert!(stamp.holds_article(Channel::Author, &passages));
        assert_eq!(stamp.digest(), article_digest(Channel::Author, &passages));
        assert!(!stamp.holds_article(Channel::External, &passages));
        for other in [
            &[Passage::text("雪落了一夜。"), Passage::text("天亮了！")][..],
            &[Passage::text("雪落了一夜。天"), Passage::text("亮了。")],
            &[Passage::text("雪落了一夜。天亮了。")],
            &[Passage::text("雪落了一夜。/Text/天亮了。")],
            &[Passage::title("雪落了一夜。"), Passage::text("天亮了。")],
            &passages[..1],
        ] {
            assert!(!stamp.holds_article(Channel::Author, other), "{other:?}");
        }
    }
    let internal = Tags::of([Tag::InternalOnly]);
    let material = Material {
        name: "评估笔记",
        text: OPINION,
        tags: &internal,
    };
    let leaked = [Passage::text(OPINION)];
    let seals: Vec<_> = checked(Channel::Author, &leaked, &[material])
        .iter()
        .map(|one| one.seal())
        .collect();
    assert_eq!(seals, [Seal::QuoteVerified]);
}

/// 说给编辑听的每一句话里，不许有打包票的话，也不露工程术语；同样的输入永远同样的输出。
#[test]
fn nothing_is_ever_promised_and_nothing_sounds_like_a_machine() {
    let plain = Tags::of([]);
    let internal = Tags::of([Tag::InternalOnly]);
    let passages = [
        Passage::text("林晚回到小镇，，“走吧。第三章节奏拖沓周砚的动机交代得太晚。"),
        Passage::text("周砚说：“没有这句话的。”她心里只剩下“往北边走”。"),
        Passage::text("雪停了。门开了。"),
    ];
    let grounds = [Ground {
        id: "甲",
        text: "雪停了。",
        tags: &plain,
    }];
    let materials = [Material {
        name: "评估笔记",
        text: OPINION,
        tags: &internal,
    }];
    let examples = [Example {
        name: "范例",
        text: "林晚回到小镇，走吧。第三章节奏拖沓周砚的动机交代得太晚。",
    }];
    let claims = [
        Claim {
            at: SentenceAt {
                passage: 2,
                sentence: 0,
            },
            basis: Basis::Grounds(&["甲"]),
        },
        Claim {
            at: SentenceAt {
                passage: 2,
                sentence: 1,
            },
            basis: Basis::Grounds(&["乙"]),
        },
    ];
    let run = |claims: &[Claim], answers| {
        check_article(&Article {
            manuscript: Some(&["雪停了。"]),
            sources: Some(Sources {
                grounds: &grounds,
                claims,
                answers,
            }),
            materials: Some(&materials),
            examples: Some(Examples {
                list: &examples,
                exempt: &[],
            }),
            ..article(&passages)
        })
    };
    let clean = Article {
        manuscript: Some(&["雪停了。"]),
        ..article(&passages[2..])
    };
    let reports = [
        run(&claims, None),
        run(&claims, Some(&[])),
        check_article(&clean),
    ];
    assert_eq!(reports[0], run(&claims, None));
    assert!(reports[0].hints.len() > 6, "{:?}", reports[0].hints);
    for report in reports {
        let blocks = report.blocks.iter().map(|one| one.says.clone());
        let hints = report.hints.iter().map(|one| one.says.clone());
        for says in blocks.chain(hints).chain(report.lines()) {
            for promise in [
                "核实",
                "编造",
                "无误",
                "没有问题",
                "保证",
                "通过",
                "准确",
                "可以放心",
            ] {
                let allowed = says.contains("可能是编出来的");
                assert!(allowed || !says.contains(promise), "{says}");
            }
            assert!(!says.contains(|c: char| c.is_ascii_alphabetic()), "{says}");
            for jargon in [
                "字符",
                "匹配",
                "哈希",
                "命中",
                "阈值",
                "校验",
                "段落编号",
                "索引",
            ] {
                assert!(!says.contains(jargon), "{says}");
            }
        }
    }
}
