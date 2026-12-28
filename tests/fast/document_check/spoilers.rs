//! 泄底和对内的意见：确凿的各种写法都拦得住，正常文案一处也不误拦。

use ai7_documents::check::{
    Article, BlockWhy, Check, HintWhy, Material, Outcome, Passage, Person, Report, Secret, Secrets,
    State, check_article,
};
use ai7_protocol::{
    ids::ChapterId,
    work::{
        archive::Reveal,
        terms::{Channel, Seal, Tag, Tags},
    },
};

const LIN: Person = Person {
    names: &["林晚", "晚晚", "林老师", "小林"],
};
const ZHOU: Person = Person {
    names: &["周砚", "老周"],
};
const SHEN: Person = Person { names: &["沈青"] };
/// 名字里套着“林晚”的另一个人。
const QIU: Person = Person {
    names: &["林晚秋"]
};
const PEOPLE: [Person; 4] = [LIN, ZHOU, SHEN, QIU];
const TITLES: [&str; 2] = ["雪夜无人归", "凶手的花园"];

const LIN_DIES: usize = 0;
const ZHOU_KILLS: usize = 1;
const ZHOU_IS_FATHER: usize = 2;
const SHEN_VANISHES: usize = 3;
const SHEN_IS_A_MOLE: usize = 4;

/// 五条谜底都在第三章揭开。
struct Book {
    chapters: Vec<ChapterId>,
    reveals: Vec<Reveal>,
}

impl Book {
    fn new() -> Self {
        let chapters: Vec<_> = (0..5).map(|_| ChapterId::random()).collect();
        let reveal = |secret: &str| Reveal {
            secret: secret.to_owned(),
            chapter: chapters[2],
            at: None,
        };
        let reveals = [
            "林晚死了",
            "周砚是凶手",
            "周砚是林晚的生父",
            "沈青失踪",
            "沈青是卧底",
        ]
        .map(reveal)
        .to_vec();
        Self { chapters, reveals }
    }

    fn secrets(&self) -> Vec<Secret<'_>> {
        let secret = |at: usize, who, outcome, words| Secret {
            reveal: &self.reveals[at],
            who,
            outcome,
            words,
            told_in: &[],
        };
        vec![
            secret(LIN_DIES, &[LIN], Outcome::Happens, &["死"]),
            secret(ZHOU_KILLS, &[ZHOU], Outcome::Is, &["凶手"]),
            secret(
                ZHOU_IS_FATHER,
                &[ZHOU, LIN],
                Outcome::Is,
                &["生父", "亲生父亲"],
            ),
            secret(
                SHEN_VANISHES,
                &[SHEN],
                Outcome::Happens,
                &["失踪", "下落不明"],
            ),
            secret(SHEN_IS_A_MOLE, &[SHEN], Outcome::Is, &["卧底"]),
        ]
    }

    fn check(&self, passages: &[&str]) -> Report {
        self.check_with(passages, &TITLES, &self.secrets())
    }

    fn check_with(&self, passages: &[&str], titles: &[&str], list: &[Secret]) -> Report {
        let passages: Vec<_> = passages.iter().map(|text| Passage::text(text)).collect();
        let secrets = Secrets {
            list,
            chapters: &self.chapters,
        };
        check_article(&Article {
            secrets: Some(secrets),
            ..article(Channel::External, &passages, titles)
        })
    }
}

fn article<'a>(channel: Channel, passages: &'a [Passage], titles: &'a [&str]) -> Article<'a> {
    Article {
        channel,
        passages,
        people: &PEOPLE,
        titles,
        manuscript: None,
        sources: None,
        secrets: None,
        materials: None,
        examples: None,
    }
}

/// 拦了哪几条谜底。
fn secrets_of(report: &Report) -> Vec<usize> {
    let secrets = report.blocks.iter().filter_map(|block| match block.why {
        BlockWhy::Spoiler { secret } => Some(secret),
        BlockWhy::Internal { .. } => None,
    });
    let mut secrets: Vec<_> = secrets.collect();
    secrets.sort_unstable();
    secrets.dedup();
    secrets
}

fn hinted(report: &Report, secret: usize) -> bool {
    let why = HintWhy::MaybeSpoiler { secret };
    report.hints.iter().any(|hint| hint.why == why)
}

#[test]
fn only_same_sentence_pairs_block() {
    let book = Book::new();
    for (text, secret) in [
        ("林晚在离家很多年以后，终于去世。", LIN_DIES),
        ("晚晚遇害。", LIN_DIES),
        ("林老師已經身亡。", LIN_DIES),
        ("小林死了。", LIN_DIES),
        ("真兇原來是老周。", ZHOU_KILLS),
        ("周砚竟是林晚的亲生父亲。", ZHOU_IS_FATHER),
        ("沈青下落不明。", SHEN_VANISHES),
        ("卧底就是沈青。", SHEN_IS_A_MOLE),
    ] {
        for gap in ["", " ", "　", "\u{200b}", "\u{2060}\u{feff}"] {
            let disguised = text
                .chars()
                .map(|c| c.to_string())
                .collect::<Vec<_>>()
                .join(gap);
            assert_eq!(
                secrets_of(&book.check(&[&disguised])),
                [secret],
                "{disguised}"
            );
        }
    }
    for text in [
        "林晚回来了。",
        "真凶现身。",
        "林晚秋遇害。",
        "沈青去世。",
        "林晚读完凶手的花园。",
        "周砚是孩子的生父。",
        "林晚回来了。天亮了。她去世了。",
    ] {
        let report = book.check(&[text]);
        assert!(
            report.blocks.is_empty() && report.hints.is_empty(),
            "{text} {report:?}"
        );
    }
}

#[test]
fn adjacent_sentences_and_indirect_wording_only_hint() {
    let book = Book::new();
    for (text, secret) in [
        ("林晚回来了。她去世了。", LIN_DIES),
        ("她遇害了！她叫林晚。", LIN_DIES),
        ("林晚再也没有醒来。", LIN_DIES),
        ("周砚是幕后黑手。", ZHOU_KILLS),
        ("周砚来了。他是林晚的生父。", ZHOU_IS_FATHER),
    ] {
        let report = book.check(&[text]);
        assert!(
            report.blocks.is_empty() && hinted(&report, secret),
            "{text}"
        );
    }
    let report = book.check(&["林晚", "身亡"]);
    assert!(report.blocks.is_empty() && hinted(&report, LIN_DIES));
    let mut list = book.secrets();
    list[LIN_DIES].words = &["死", "再也没有醒来"];
    assert_eq!(
        secrets_of(&book.check_with(&["林晚再也没有醒来。"], &TITLES, &list)),
        [LIN_DIES]
    );
}

#[test]
fn locations_preserve_the_original_words() {
    let book = Book::new();
    let report = book.check(&["序", "林\u{200B}晚最终遇 害。"]);
    let [block] = report.blocks.as_slice() else {
        panic!("{:?}", report.blocks)
    };
    let words: Vec<_> = block
        .at
        .iter()
        .map(|at| (at.passage, at.words.as_str()))
        .collect();
    assert_eq!(words, [(1, "林\u{200B}晚"), (1, "遇 害")]);
    assert!(block.says.contains("改写"));
}

#[test]
fn each_channel_checks_what_it_must() {
    let book = Book::new();
    let internal = Tags::of([Tag::InternalOnly]);
    let materials = [Material {
        name: "第三章的评估笔记",
        text: "人物动机不足，节奏拖沓，结尾仓促。",
        tags: &internal,
    }];
    let passages = [Passage::text(
        "林晚死了。人物动机不足，节奏拖沓，结尾仓促。",
    )];
    let list = book.secrets();
    for (channel, spoiler, opinion) in [
        (Channel::External, true, true),
        (Channel::Author, false, true),
        (Channel::Tool, false, true),
        (Channel::Internal, false, false),
    ] {
        let report = check_article(&Article {
            materials: Some(&materials),
            secrets: Some(Secrets {
                list: &list,
                chapters: &book.chapters,
            }),
            ..article(channel, &passages, &TITLES)
        });
        assert_eq!(!secrets_of(&report).is_empty(), spoiler, "{channel:?}");
        let stopped = |why| report.blocks.iter().any(|block| block.why == why);
        let internal = stopped(BlockWhy::Internal { material: 0 });
        assert_eq!(internal, opinion, "{channel:?}");
        for (check, needed) in [(Check::Spoilers, spoiler), (Check::Internal, opinion)] {
            let state = &report.items[&check];
            assert_eq!(*state != State::NotNeeded, needed, "{channel:?}");
        }
    }
}

/// 揭底以前稿件里就写明了的不算；同一章、更后面、对不上章的都照拦。
#[test]
fn what_the_book_has_already_told_is_not_a_spoiler() {
    let book = Book::new();
    let stranger = [ChapterId::random()];
    let told = |chapters: &[ChapterId]| {
        let mut list = book.secrets();
        list[LIN_DIES].told_in = chapters;
        book.check_with(&["林晚死了。"], &TITLES, &list)
    };
    let report = told(&book.chapters[1..2]);
    assert_eq!(report.blocks, []);
    let State::Done(says) = &report.items[&Check::Spoilers] else {
        panic!("{:?}", report.items);
    };
    assert!(
        says.contains("1 条在揭开以前稿件里就写明了，不算"),
        "{says}"
    );
    for later in [&book.chapters[2..3], &book.chapters[3..], &stranger[..]] {
        assert_eq!(secrets_of(&told(later)), [LIN_DIES]);
    }
}

/// 书名和主角名自己不算；借书名号藏不住真的泄底。
#[test]
fn titles_and_names_alone_are_not_spoilers() {
    let book = Book::new();
    let titled = |text: &str, titles: &[&str]| {
        secrets_of(&book.check_with(&[text], titles, &book.secrets()))
    };
    assert_eq!(
        titled("长篇小说《林晚之死》今日上市。", &["林晚之死"]),
        [0; 0]
    );
    assert_eq!(titled("长篇小说林晚之死今日上市。", &["林晚之死"]), [0; 0]);
    assert_eq!(titled("《林晚》写尽一座小镇的死亡。", &["林晚"]), [0; 0]);
    assert_eq!(titled("《林晚》：死在雪夜里的秘密。", &["林晚"]), [0; 0]);
    assert_eq!(titled("周砚是《凶手》的主角。", &["凶手"]), [0; 0]);
    assert_eq!(titled("林晚写完了《死于雪夜》。", &["死于雪夜"]), [0; 0]);
    assert_eq!(titled("林晚最后死了。", &["林晚"]), [LIN_DIES]);
    assert_eq!(
        titled("《林晚之死》里，林晚死在雪夜。", &["林晚之死"]),
        [LIN_DIES]
    );
    // 不是书名的，加了书名号也照拦。
    assert_eq!(
        titled("《林晚之死》是最后一章。", &["雪夜无人归"]),
        [LIN_DIES]
    );
}

/// 缺人物或者结果词的谜底查不了：写明没有查全，不给验讫。
#[test]
fn a_secret_that_cannot_be_checked_never_counts_as_passed() {
    let book = Book::new();
    let passages = [Passage::text("雪落了一夜。")];
    let nameless = [Person {
        names: &[" ", "—"]
    }];
    let sealed = |list: &[Secret], materials: Option<&[Material]>| {
        let report = check_article(&Article {
            materials,
            secrets: Some(Secrets {
                list,
                chapters: &book.chapters,
            }),
            ..article(Channel::External, &passages, &TITLES)
        });
        let mut stamps = report.stamps().into_iter();
        let sealed = stamps.any(|stamp| stamp.seal() == Seal::SpoilerScanned);
        (report, sealed)
    };
    assert!(sealed(&book.secrets(), Some(&[])).1);
    for broken in 0..3 {
        let mut list = book.secrets();
        match broken {
            0 => list[1].who = &[],
            1 => list[1].who = &nameless,
            _ => list[1].words = &["", "。"],
        }
        let (report, sealed) = sealed(&list, Some(&[]));
        let State::Partly(says) = &report.items[&Check::Spoilers] else {
            panic!("{:?}", report.items);
        };
        let missing = "第 2 条没有写明是谁、是什么结果，没有查";
        assert!(says.contains(missing), "{says}");
        assert!(!sealed);
    }
    // 对内的材料没有交进来，也不算查过。
    let (report, sealed) = sealed(&book.secrets(), None);
    assert_eq!(report.items[&Check::Internal], State::NotDone);
    assert!(!sealed);
}

/// 外文名、带间隔号的名、一个字的称呼、名字套名字，和一条谜底说两个人的。
#[test]
fn names_of_every_kind_are_told_apart() {
    let book = Book::new();
    let anna = [Person {
        names: &["Anna", "安娜·谢维奇", "晚"],
    }];
    let list = [Secret {
        reveal: &book.reveals[0],
        who: &anna,
        outcome: Outcome::Happens,
        words: &["去世"],
        told_in: &[],
    }];
    let check = |text: &str| book.check_with(&[text], &TITLES, &list);
    for text in [
        "Anna 死了。",
        "ＡＮＮＡ死了。",
        "安娜谢维奇死了。",
        "安娜•谢维奇在雪夜里死去。",
    ] {
        assert_eq!(secrets_of(&check(text)), [0], "{text}");
    }
    for text in [
        "Annabel 死了。",
        "Joanna 死了。",
        "安娜死了。",
        "夜晚，他死了。",
    ] {
        let report = check(text);
        assert_eq!((report.blocks, report.hints), (vec![], vec![]), "{text}");
    }
    // 一个字的称呼认不准，只提示。
    let report = check("晚死了。");
    assert_eq!(report.blocks, []);
    assert!(hinted(&report, 0));
    // 隔着逗号的两个字不是名字。
    let report = book.check(&["他走进树林，晚上死在了山里。"]);
    assert_eq!((report.blocks, report.hints), (vec![], vec![]));
    // 两个人的事，只写到一个人不算。
    let report = book.check(&["周砚是一个孩子的生父。", "雪落了一夜。", "林晚睡着了。"]);
    assert_eq!((report.blocks, report.hints), (vec![], vec![]));
}

/// 结果词给的不是死、也不是凶手的，只认给的那几个写法。
#[test]
fn other_outcomes_are_matched_by_the_words_given() {
    let book = Book::new();
    let secret = |outcome, words| Secret {
        reveal: &book.reveals[0],
        who: &[LIN],
        outcome,
        words,
        told_in: &[],
    };
    let list = [
        secret(Outcome::Happens, &["疯"]),
        secret(Outcome::Is, &["卧底"]),
    ];
    let check = |text: &str| secrets_of(&book.check_with(&[text], &TITLES, &list));
    assert_eq!(check("林晚最后疯了。"), [0]);
    assert_eq!(check("林晚看着院子里疯长的草。"), [0; 0]);
    assert_eq!(check("林晚死了。"), [0; 0]);
    assert_eq!(check("林晚其实是卧底。"), [1]);
    assert_eq!(check("卧底正是林晚。"), [1]);
    assert_eq!(check("林晚追查那个嫌疑人。"), [0; 0]);
}
