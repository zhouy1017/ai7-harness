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

/// 五条谜底，和例句里的记号。
const SECRETS: [(&str, &str); 5] = [
    ("死", "林晚死了"),
    ("凶", "周砚是凶手"),
    ("父", "周砚是林晚的生父"),
    ("踪", "沈青失踪"),
    ("卧", "沈青是卧底"),
];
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
        let reveals = SECRETS.map(|(_, secret)| reveal(secret)).to_vec();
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

/// 在每个字后面加一样东西。
fn spread(text: &str, filler: &str) -> String {
    text.chars()
        .flat_map(|c| [c.to_string(), filler.to_owned()])
        .collect()
}

fn traditional(text: &str) -> String {
    let pairs =
        "气氣后後这這个個杀殺凶兇师師医醫亲親当當对對没沒过過时時尽盡毙斃丧喪终終车車战戰遗遺体體";
    let table: Vec<char> = pairs.chars().collect();
    let one = |c: char| {
        let at = table.iter().step_by(2).position(|&from| from == c);
        at.map_or(c, |at| table[at * 2 + 1])
    };
    text.chars().map(one).collect()
}

fn full_width(text: &str) -> String {
    let wide = |c: char| match c {
        // 例句里分段的记号。
        '/' => c,
        ' ' => '\u{3000}',
        '!'..='~' => char::from_u32(c as u32 + 0xFEE0).unwrap(),
        _ => c,
    };
    text.chars().map(wide).collect()
}

fn disguises(text: &str) -> Vec<String> {
    vec![
        text.to_owned(),
        spread(text, " "),
        spread(text, "\u{3000}"),
        spread(text, "\u{200B}"),
        spread(text, "\u{2060}\u{FEFF}"),
        spread(text, "*"),
        spread(text, "·"),
        spread(text, "\u{0336}"),
        traditional(text),
        full_width(text),
    ]
}

/// 例句在 `sentences.txt`，行首的记号写在它的开头。一起交进去查，中间隔着两段不相干的，互相不连。
#[test]
fn a_spoiler_is_stopped_however_it_is_written_and_ordinary_copy_never_is() {
    let book = Book::new();
    let lines = include_str!("sentences.txt").lines();
    let cases: Vec<(&str, &str)> = lines.filter_map(|line| line.split_once('|')).collect();
    assert!(cases.len() > 1900, "{}", cases.len());
    let written: Vec<Vec<String>> = cases.iter().map(|(_, text)| disguises(text)).collect();
    let mut wrong = Vec::new();
    for way in 0..written[0].len() {
        let (mut passages, mut belongs) = (Vec::new(), Vec::new());
        for (case, texts) in written.iter().enumerate() {
            for one in texts[way].split('/').chain(["雪落了一夜。", "天亮了。"]) {
                passages.push(one);
                belongs.push(case);
            }
        }
        let report = book.check(&passages);
        let (mut stopped, mut shown) =
            (vec![Vec::new(); cases.len()], vec![Vec::new(); cases.len()]);
        for block in &report.blocks {
            let BlockWhy::Spoiler { secret } = block.why else {
                panic!("{block:?}");
            };
            stopped[belongs[block.at[0].passage]].push(secret);
        }
        for hint in &report.hints {
            if let HintWhy::MaybeSpoiler { secret } = hint.why {
                shown[belongs[hint.at[0].passage]].push(secret);
            }
        }
        for (case, ((kind, _), texts)) in cases.iter().zip(&written).enumerate() {
            let (stopped, shown) = (&stopped[case], &shown[case]);
            let secret = SECRETS
                .iter()
                .position(|(name, _)| *name == kind.trim_matches('?'));
            let right = match (*kind, secret) {
                ("-", _) => stopped.is_empty(),
                ("=", _) => stopped.is_empty() && shown.is_empty(),
                (kind, Some(secret)) if kind.starts_with('?') => {
                    stopped.is_empty() && shown.contains(&secret)
                }
                (kind, Some(secret)) if kind.ends_with('?') => {
                    stopped.contains(&secret) || shown.contains(&secret)
                }
                (_, Some(secret)) => stopped.contains(&secret),
                (_, None) => panic!("{kind}"),
            };
            if !right {
                wrong.push(format!(
                    "{kind}|{} 拦了 {stopped:?} 提示 {shown:?}",
                    texts[way]
                ));
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} 条不对：\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

/// 正常文案连成一整篇，句子和句子挨着，也不能拦。
#[test]
fn a_whole_page_of_ordinary_copy_passes() {
    let book = Book::new();
    let page = [
        "《雪夜无人归》",
        "三十五岁的林晚在灯下收到一封信，回到阔别二十年的小镇。父亲去世以后，这里已经没有人认得她。",
        "二十年前的雪夜，一名少女在河边遇害，凶手至今没有找到。退休警察周砚从未放弃追查真凶，他把所有线索钉在墙上，一看就是二十年。",
        "林晚的到来打破了小镇的平静。沈青，她儿时最好的朋友，似乎知道一些什么。",
        "真相藏在一本旧账册里。它关于爱、谎言与死亡，也关于每一个不肯忘记的人。",
    ];
    let report = book.check(&page);
    assert_eq!(report.blocks, []);
}

/// 降下来的不是放过：同一句里的仍然提示。
#[test]
fn what_is_not_certain_is_still_shown() {
    let book = Book::new();
    for (text, secret) in [
        ("林晚的父亲去世后，她回到了小镇。", LIN_DIES),
        ("林晚差点死在那场大火里。", LIN_DIES),
        ("林晚没有死。", LIN_DIES),
        ("林晚再也没有醒来。", LIN_DIES),
        ("林晚倒在血泊里。", LIN_DIES),
        ("周砚与凶手只隔着一扇门。", ZHOU_KILLS),
        ("林晚寻找生父，途中遇见了周砚。", ZHOU_IS_FATHER),
        // 写了是谁，只是人物表里没有：看不出是不是他，要请编辑看。
        ("首富赵天成死了，嫌疑最大的是林晚。", LIN_DIES),
        ("老伴死了，林晚一个人过冬。", LIN_DIES),
        // “死者”和他写在一个分句里。
        ("林晚为死者合上了眼睛。", LIN_DIES),
    ] {
        let report = book.check(&[text]);
        assert_eq!(report.blocks, [], "{text}");
        assert!(hinted(&report, secret), "{text}");
    }
    // 说的明摆着是别人，连提示也不出，免得编辑看多了不当回事。
    for text in [
        "林晚是一名法医，替死者说话。",
        "林晚回到了小镇。沈青的父亲去世了。",
    ] {
        let report = book.check(&[text]);
        assert_eq!((report.blocks, report.hints), (vec![], vec![]), "{text}");
    }
}

#[test]
fn a_block_says_where_and_what_in_plain_words() {
    let book = Book::new();
    let report = book.check(&["序", "小说写到最后，林\u{200B}晚安静地咽下了最后一口气。"]);
    let [block] = report.blocks.as_slice() else {
        panic!("{:?}", report.blocks);
    };
    let words: Vec<_> = block
        .at
        .iter()
        .map(|at| (at.passage, at.words.as_str()))
        .collect();
    assert_eq!(words, [(1, "林\u{200B}晚"), (1, "咽下了最后一口气")]);
    assert_eq!(
        block.says,
        "这里把书里到第 3 章才揭开的事说破了：“林晚”和“咽下了最后一口气”连在一起。\
         对外的文字不能写，请删掉或者改写。说的其实是别人的事，就把这两处分开写，中间至少隔一句。"
    );
    // 照这句话做，真的就过了。
    let apart = book.check(&["林晚咽下了最后一口药。雪停了。老邮差死了。"]);
    assert_eq!(apart.blocks, []);
    let report = book.check(&["首富赵天成死了，嫌疑最大的是林晚。"]);
    let [hint] = report.hints.as_slice() else {
        panic!("{:?}", report.hints);
    };
    assert_eq!(
        hint.says,
        "“林晚”和“死了”写在了一起，程序看不准说的是不是他。说的要是他，就已经把书里到第 3 章才揭开的事说破了，\
         请删掉或者改写；不是他，也看看会不会让人猜到后面的情节。"
    );
}

/// 名字在这一句，事情在下一句：没有写明是另一个有名有姓的人、也不是他的亲属的，不许不出声。
#[test]
fn the_next_sentence_never_goes_by_in_silence() {
    let book = Book::new();
    let check = |text: &str| {
        let report = book.check(&[text]);
        let stopped = secrets_of(&report).contains(&LIN_DIES);
        (stopped, stopped || hinted(&report, LIN_DIES))
    };
    for first in ["林晚登上了末班车。", "林晚望着窗外的雪，想起了许多事。"]
    {
        for next in [
            "她死了。",
            "当天夜里死于车祸。",
            "随后去世。",
            "这个女人死在了路上。",
            "这位年轻的护士再也没有回来，死在了路上。",
        ] {
            assert_eq!(check(&format!("{first}{next}")), (true, true), "{next}");
        }
        for next in [
            "那个人死了。",
            "那个女人死在了路上。",
            "周砚说，她死了。",
            "周砚赶到时，她已经死了。",
            "车上的人死了。",
        ] {
            assert!(check(&format!("{first}{next}")).1, "{next}");
        }
        for next in [
            "周砚死了。",
            "周砚的父亲死了。",
            "她的母亲死了。",
            "母亲去世了。",
        ] {
            assert_eq!(check(&format!("{first}{next}")), (false, false), "{next}");
        }
    }
}

/// 调用方给的结果词，平时说的不是死，或者拿不准，给了就照给的查；拦下了就没有验讫。
#[test]
fn a_given_word_is_checked_even_when_it_usually_means_something_else() {
    let book = Book::new();
    for (outcome, word, leak) in [
        (Outcome::Happens, "假死", "林晚假死，骗过了所有人。"),
        (Outcome::Happens, "死里逃生", "最后一章，林晚死里逃生。"),
        (Outcome::Happens, "起死回生", "林晚最终起死回生。"),
        (Outcome::Is, "死士", "林晚其实是一名死士。"),
        (Outcome::Is, "替死鬼", "林晚就是那个替死鬼。"),
    ] {
        let words = [word];
        let list = [Secret {
            reveal: &book.reveals[0],
            who: &[LIN],
            outcome,
            words: &words,
            told_in: &[],
        }];
        let sealed = |text: &str| {
            let passages = [Passage::text(text)];
            let report = check_article(&Article {
                materials: Some(&[]),
                secrets: Some(Secrets {
                    list: &list,
                    chapters: &book.chapters,
                }),
                ..article(Channel::External, &passages, &TITLES)
            });
            let mut stamps = report.stamps().into_iter();
            (
                secrets_of(&report),
                stamps.any(|one| one.seal() == Seal::SpoilerScanned),
            )
        };
        assert_eq!(sealed(leak), (vec![0], false), "{leak}");
        assert_eq!(sealed("林晚推开窗，雪停了。"), (vec![], true));
    }
}

/// 只有对外的才查泄底；对内的意见，除了对内都查。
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

/// 结果词给的不是死、也不是凶手的，只认给的那几个写法；一个字的不和更长的词混。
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
    assert_eq!(check("林晚追查那个卧底。"), [0; 0]);
}
