//! 分词、否定词、数字和“碰到关键词”。这份期望在两个平台上都要一字不差。

use ai7_archive::{Baselines, Chapter, Level, Paragraph, assess_chapters};
use ai7_protocol::ids::{ChapterId, ParagraphId};
use ai7_text::{KeywordKind, Lexicon, TextRange, Version};

use super::{json, list, string};

fn cut(text: &str, ranges: &[TextRange]) -> String {
    let parts: Vec<_> = ranges
        .iter()
        .map(|range| range.slice(text).unwrap())
        .collect();
    parts.join("|")
}

#[test]
fn words_and_negations_are_fixed() {
    for case in list(&json("words.json")["words"]) {
        let text = string(&case["text"]);
        let lexicon = Lexicon::new(list(&case["names"]).iter().map(string));
        let words = lexicon.words(text);
        assert_eq!(cut(text, &words), string(&case["words"]), "{text}");
        let mut at = 0;
        for word in words {
            assert_eq!(word.start, at, "{text}");
            at = word.end;
        }
        let negations = cut(text, &lexicon.negations(text));
        assert_eq!(negations, string(&case["negations"]), "{text}");
    }
}

#[test]
fn numbers_are_fixed() {
    let lexicon = Lexicon::new([""; 0]);
    for case in list(&json("words.json")["numbers"]) {
        let text = string(&case["text"]);
        let numbers = cut(text, &lexicon.numbers(text));
        assert_eq!(numbers, string(&case["numbers"]), "{text}");
    }
}

#[test]
fn only_touched_keywords_count() {
    let mut wrong = Vec::new();
    for case in list(&json("words.json")["touched"]) {
        let (old, new) = (string(&case["old"]), string(&case["new"]));
        let names: Vec<_> = list(&case["names"]).iter().map(string).collect();
        let hits: Vec<_> = Lexicon::new(names)
            .touched(old, new)
            .into_iter()
            .map(|touch| {
                let (version, text) = match touch.version {
                    Version::Old => ("old", old),
                    Version::New => ("new", new),
                };
                let kind = match touch.kind {
                    KeywordKind::Name => "name",
                    KeywordKind::Number => "number",
                    KeywordKind::Negation => "negation",
                };
                format!("{version} {kind} {}", touch.range.slice(text).unwrap())
            })
            .collect();
        let expected: Vec<_> = list(&case["hits"]).iter().map(string).collect();
        if hits != expected {
            wrong.push(format!(
                "{} {old} {new}：期望 {expected:?}，得到 {hits:?}",
                case["name"]
            ));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn sentence_stops_before_chinese_numbers_do_not_upgrade_a_chapter() {
    let lexicon = Lexicon::new([""; 0]);
    let chapter = ChapterId::random();
    let paragraph = ParagraphId::random();
    for (before, after) in [
        ("钟响了", "一位客人来了。"),
        ("客人告别了", "三年后重逢。"),
        ("第一句结束", "第一章"),
        ("说完了", "初三"),
        ("结束", "一天"),
    ] {
        let versions = ['。', '.', '．'].map(|stop| format!("{before}{stop}{after}"));
        let books = versions.each_ref().map(|text| {
            [Chapter {
                id: chapter,
                level: 1,
                paragraphs: vec![Paragraph {
                    id: paragraph,
                    text,
                }],
            }]
        });
        for old in &books {
            for new in &books {
                let result = assess_chapters(
                    &Baselines::all(old),
                    new,
                    &lexicon,
                    &[],
                    &Default::default(),
                );
                assert_eq!(
                    result.chapters[0].level,
                    Level::Untouched,
                    "{before} {after}"
                );
            }
        }
    }
}

/// 句号换了写法，否定词仍旧一句对一句地比：没改的不报，真改反的照报。
#[test]
fn sentence_stops_do_not_mix_up_negations() {
    let lexicon = Lexicon::new([""; 0]);
    let negations = |old: &str, new: &str| {
        let touches = lexicon.touched(old, new).into_iter();
        touches
            .filter(|touch| touch.kind == KeywordKind::Negation)
            .map(|touch| {
                let text = match touch.version {
                    Version::Old => old,
                    Version::New => new,
                };
                (touch.version, touch.range.slice(text).unwrap().to_owned())
            })
            .collect::<Vec<_>>()
    };
    // 句子要多，中间夹着问号、叹号：那几处两边都断句，才配得错。
    let old = concat!(
        "他不肯去。她没有答话。我也不想问。天黑了。谁都没走。比率是3.14。门外是谁？",
        "老人从不提起往事。孩子们在院里玩耍。没有人注意到那封信。快把灯点上！",
        "她终于笑了。这件事不能再拖。明早六点动身。行李还没收拾。灯灭以后只听见钟声。"
    );
    let one = |version, word: &str| (version, word.to_owned());
    for stop in [".", "．"] {
        let stops = |text: &str| text.replace('。', stop);
        for (from, to) in [(old.to_owned(), stops(old)), (stops(old), old.to_owned())] {
            assert_eq!(negations(&from, &to), [], "{from} -> {to}");
        }
        // 同时改了不相干的字，也不牵连别的句子。
        let reworded = stops(old).replace("天黑", "天亮");
        assert_eq!(negations(old, &reworded), [], "{reworded}");
        // 改反了的照报。照点来分是一长句，会连旁边的否定词一起列出来。
        let reversed = stops(old).replace("我也不想", "我也想");
        assert!(negations(old, &reversed).contains(&one(Version::Old, "不想")));
        let swapped = stops("甲去，乙不去。天黑了。");
        assert_eq!(
            negations("甲不去，乙去。天黑了。", &swapped),
            [one(Version::Old, "不"), one(Version::New, "不")]
        );
    }
    // 否定的对象换了，合成一长句看不出来：两个“不”都跟在“好”后面。
    for stop in [".", "．"] {
        let new = format!("好{stop}不留在家。");
        for (from, to) in [
            ("好。不走。留在家吧。", new.as_str()),
            (&new, "好。不走。留在家吧。"),
        ] {
            assert_ne!(negations(from, to), [], "{from} -> {to}");
        }
    }
    // 少了一个“不”，照哪种写法断都像整句删掉，原样比才看得出。
    for stop in [".", "．"] {
        let (old, new) = (
            "好。好在甲已决定不去北京了！乙去北京。",
            format!("好{stop}甲去北京。"),
        );
        assert_ne!(negations(old, &new), [], "{old} -> {new}");
        assert_ne!(negations(&new, old), [], "{new} -> {old}");
        // 顺手新加了一句，也不许把旁边改掉的否定词带丢。
        let (old, new) = (
            "乙去北京。灯亮着，乙不去。",
            format!("乙去北京{stop}灯亮着，甲去北京{stop}甲去北京{stop}乙不去{stop}"),
        );
        assert_ne!(negations(old, &new), [], "{old} -> {new}");
        assert_ne!(negations(&new, old), [], "{new} -> {old}");
        // 前面的点改成逗号、后面的句号改成点，两边标点的顺序碰巧一样，也算换过写法。
        let (old, new) = (
            format!("等等{stop}下雨了。不去"),
            format!("等等，下雨了{stop}去。"),
        );
        assert_ne!(negations(&old, &new), [], "{old} -> {new}");
        assert_ne!(negations(&new, &old), [], "{new} -> {old}");
        // 一处换过去、一处换回来，句号个数没变，也不算改了否定。
        let (old, new) = (
            format!("不去。三更天了{stop}回家吧。"),
            format!("不去{stop}三更天了。回家吧。"),
        );
        assert_eq!(negations(&old, &new), [], "{old} -> {new}");
        assert_eq!(negations(&new, &old), [], "{new} -> {old}");
    }
    // 半角、全角的点混着用，也是换过写法。
    for new in ["下雨．去.", "下雨.去．"] {
        assert_ne!(negations("下雨！不去。", new), [], "{new}");
        assert_ne!(negations(new, "下雨！不去。"), [], "{new}");
    }
    // 编号后面的点不是句号，改掉的否定词不许当成整句删掉。
    for (old, new, word) in [
        ("12.没有", "12、有", "没"),
        ("12．没有", "12、有", "没"),
        ("12.没有", "12...有", "没"),
        ("12.没有", "12。有", "没"),
        ("一.没有", "一。有", "没"),
        ("Dr.不去", "Dr 去", "不"),
        ("𠮷.不去", "𠮷.去", "不"),
        ("12。没有", "12.有", "没"),
        (
            "他不认识 Dr. 这位教授，大家都知道。",
            "他认识这位教授，大家都知道。",
            "不",
        ),
    ] {
        for (from, to, version) in [(old, new, Version::Old), (new, old, Version::New)] {
            let found = negations(from, to);
            assert!(
                found.len() == 1 && found[0].0 == version && found[0].1.contains(word),
                "{from} -> {to}: {found:?}"
            );
        }
    }
    // 省略号不当句号。
    assert_eq!(negations("他不……去。", "他不...去."), []);
}

#[test]
fn decimal_points_signs_and_percent_marks_still_touch_numbers() {
    let lexicon = Lexicon::new([""; 0]);
    for (old, new) in [
        ("比率是3.14。", "比率是314。"),
        ("比率是 ．５。", "比率是 ５。"),
        ("账上-.5元", "账上-5元"),
        ("气温−１２.5度", "气温１２.5度"),
        ("3．14", "314"),
        ("比率是+3。", "比率是-3。"),
        ("涨了3.14%", "涨了3.14"),
        ("-.五", "+.五"),
        ("气温－．五度", "气温＋．五度"),
        ("负.五", ".五"),
    ] {
        assert!(
            lexicon
                .touched(old, new)
                .iter()
                .any(|touch| touch.kind == KeywordKind::Number),
            "{old} -> {new}"
        );
    }
}

#[test]
fn names_do_not_depend_on_the_order_they_were_given() {
    let text = "张三丰和张三说：“李四不在。”";
    let one = Lexicon::new(["张三", "张三丰", "李四"]);
    let two = Lexicon::new(["李四", "张三丰", "", "张三", "李四"]);
    assert_eq!(one.words(text), two.words(text));
    assert_eq!(cut(text, &one.names(text)), "张三|张三丰|张三|李四");
    assert_eq!(
        cut(text, &one.words(text)),
        "张三丰|和|张三|说|：|“|李四|不|在|。|”"
    );
}
