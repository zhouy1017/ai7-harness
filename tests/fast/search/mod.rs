//! 检索词能不能发出去。稿件、书名、人名都是自拟的。

use ai7_search::query::{Blocked, Guard, Purpose};

const SENTENCE: &str = "林晓岚在一九五二年春天独自坐船前往青岚岛修建第一座灯塔。";
const OTHER: &str = "码头管理处当年只有两间木屋和一台旧发电机，值班员每晚要记三次潮水。";

fn guard() -> Guard {
    Guard::new(&[SENTENCE, OTHER], &["潮声纪事：一座灯塔"], &["许知远"])
}

fn check(purpose: Purpose, queries: &[&str]) -> Vec<Result<(), Blocked>> {
    let guard = guard();
    let mut claim = guard.claim(purpose);
    queries
        .iter()
        .map(|query| claim.clear(query).map(|_| ()))
        .collect()
}

fn one(query: &str) -> Result<(), Blocked> {
    check(Purpose::Fact, &[query]).remove(0)
}

fn copied(result: Result<(), Blocked>) -> bool {
    matches!(result, Err(Blocked::Copied | Blocked::Reassembled))
}

#[test]
fn ordinary_keywords_pass_and_go_out_unchanged() {
    let guard = guard();
    let mut claim = guard.claim(Purpose::Fact);
    let first = claim.clear("青岚岛 灯塔 建成年份").unwrap();
    assert_eq!(first.text(), "青岚岛 灯塔 建成年份");
    assert!(claim.clear("青岚岛灯塔 始建 历史").is_ok());
}

#[test]
fn length_is_capped_at_forty_characters() {
    assert!(one(&"查".repeat(40)).is_ok());
    assert_eq!(one(&"查".repeat(41)), Err(Blocked::TooLong));
    assert_eq!(one("《》 ，。"), Err(Blocked::Empty));
}

#[test]
fn twelve_copied_characters_pass_and_thirteen_do_not() {
    let twelve: String = OTHER.chars().take(12).collect();
    let thirteen: String = OTHER.chars().take(13).collect();
    assert_eq!(one(&twelve), Ok(()));
    assert_eq!(one(&thirteen), Err(Blocked::Copied));
}

#[test]
fn quotes_get_twenty() {
    let text: Vec<char> = OTHER.chars().filter(|c| c.is_alphanumeric()).collect();
    let twenty: String = text[..20].iter().collect();
    let more: String = text[..21].iter().collect();
    assert_eq!(check(Purpose::Quote, &[&twenty]), [Ok(())]);
    assert_eq!(check(Purpose::Quote, &[&more]), [Err(Blocked::Copied)]);
}

#[test]
fn spaces_punctuation_width_and_script_do_not_hide_a_copy() {
    assert!(copied(one("林 晓 岚 在 一 九 五 二 年 春 天 独 自")));
    assert!(copied(one("林晓岚，在，一九五二年。春天——独自")));
    assert!(copied(one("林曉嵐在一九五二年春天獨自坐船")));
    assert!(copied(one("林晓岚在１９５２年春天独自坐船")));
    assert!(copied(one("林晓岚在1952年春天独自坐船前")));
}

#[test]
fn inserted_characters_do_not_hide_a_copy() {
    assert!(copied(one("林晓岚呀在一九五啊二年春天哦独自坐呢船")));
    assert!(copied(one("林x晓x岚x在x一x九x五x二x年x春x天x独x自")));
}

#[test]
fn reordering_and_splitting_do_not_hide_a_copy() {
    assert!(copied(one("独自坐船前往 林晓岚在一九五二年")));
    assert!(copied(one("坐船 春天 独自 五二年 晓岚 前往 灯塔 修建")));
}

#[test]
fn queries_of_one_claim_are_counted_together() {
    let results = check(
        Purpose::Fact,
        &["林晓岚在一九五二年", "春天独自坐船前往", "灯塔 资料"],
    );
    assert_eq!(results[0], Ok(()));
    assert!(copied(results[1]));
    // 拦下的没有发出去，不算进后面的账。
    assert_eq!(results[2], Ok(()));
    // 从稿件两处各抄一截，合起来超了也不行。
    let far = check(Purpose::Fact, &["林晓岚在一九五二", "码头管理处当年只有"]);
    assert!(copied(far[1]));
    // 重新接着发时，前面发过的照样算。
    let guard = guard();
    let mut claim = guard.claim_after(Purpose::Fact, &["林晓岚在一九五二年"]);
    assert!(claim.clear("春天独自坐船前往").is_err());
}

#[test]
fn title_and_author_never_leave() {
    for query in [
        "潮声纪事 灯塔",
        "一座灯塔 出版",
        "潮聲紀事",
        "潮，声 纪-事",
        "潮x声x纪x事",
        "纪事潮声 原型",
    ] {
        assert_eq!(one(query), Err(Blocked::Title), "{query}");
    }
    for query in [
        "许知远 生平",
        "許知遠",
        "许x知x远",
        "知远许",
        "知远 许 访谈",
    ] {
        assert_eq!(one(query), Err(Blocked::Author), "{query}");
    }
    let split = check(Purpose::Fact, &["潮声 出处", "纪事 年份"]);
    assert_eq!(split, [Ok(()), Err(Blocked::Title)]);
}

#[test]
fn a_name_in_two_halves_far_apart_is_still_the_name() {
    assert_eq!(one("纪事 码头年份 考证 潮声"), Err(Blocked::Title));
    assert_eq!(one("知远 灯塔 建成年份 许"), Err(Blocked::Author));
    let two = check(Purpose::Fact, &["潮声 灯塔建成 年份", "出处考证 纪事"]);
    assert_eq!(two, [Ok(()), Err(Blocked::Title)]);
}

#[test]
fn short_names_are_caught_without_catching_every_word() {
    let guard = Guard::new(&[SENTENCE], &["渡"], &["沈鸥"]);
    let last = |queries: &[&str]| {
        let mut claim = guard.claim(Purpose::Fact);
        let results = queries.iter().map(|one| claim.clear(one).map(|_| ()));
        results.last().unwrap()
    };
    // 一个字的只认单独成词的。
    assert_eq!(last(&["《渡》 初版"]), Err(Blocked::Title));
    assert_eq!(last(&["渡口 摆渡人"]), Ok(()));
    // 两个字的认倒过来的，也认前一条末尾接后一条开头的。
    assert_eq!(last(&["鸥沈 生平"]), Err(Blocked::Author));
    assert_eq!(last(&["作家 沈", "鸥 生平"]), Err(Blocked::Author));
    assert_eq!(last(&["海鸥 迁徙 沈阳"]), Ok(()));
}

#[test]
fn years_in_a_title_can_still_be_looked_up() {
    let titles = [
        "某城旧事（1937—1949）",
        "渡口志 10",
        "江防史讲义 1840—1919",
        "渔歌集（上）",
    ];
    let guard = Guard::new(&[SENTENCE], &titles, &[]);
    let ask = |query: &str| guard.claim(Purpose::Fact).clear(query).map(|_| ());
    for query in [
        "1946年 大学 迁校",
        "1949年10月1日 礼炮",
        "第一颗原子弹 爆炸 1964年10月16日",
        "1908年 光绪帝 去世 日期",
        "1840年6月 海战",
        "上 下 两册 合订本",
    ] {
        assert_eq!(ask(query), Ok(()), "{query}");
    }
    for query in [
        "旧事 某城",
        "某x城x旧x事",
        "某城旧事 1937—1949",
        "渡口志 版本",
        "江防史 讲义",
    ] {
        assert_eq!(ask(query), Err(Blocked::Title), "{query}");
    }
}

#[test]
fn only_numbers_in_a_title_are_left_out() {
    let title = |title: &str, query: &str| {
        let guard = Guard::new(&[SENTENCE], &[title], &[]);
        guard.claim(Purpose::Fact).clear(query).map(|_| ())
    };
    // 主书名里带着数目，不是年份。
    for (name, query) in [
        ("六朝：江边的旧城", "六朝 江边"),
        ("五代：渡口往事", "渡口 五代"),
        ("三国（渡江篇）", "三国 年表"),
    ] {
        assert_eq!(title(name, query), Err(Blocked::Title), "{name}");
    }
    for (name, query) in [
        ("某城旧事（一九三七—一九四九）", "1949年10月1日 礼炮"),
        ("某城旧事 一九三七年", "一九三七年 大学 迁校"),
        ("某城旧事（1937年）", "1937年 大学 迁校"),
        ("渡口志（十二）", "二十世纪 十二月 海战"),
        ("渡口志（第十二卷）", "某省通志 第十二卷"),
        ("渡口志 卷三", "某省通志 卷三"),
    ] {
        assert_eq!(title(name, query), Ok(()), "{name}");
    }
}

#[test]
fn every_author_in_one_line_is_a_name() {
    // 旧版带来的作者可能是没拆开的一段文字；名字里的“三”“一”折成了数字，也还是名字。
    for (authors, queries) in [
        ("三毛、荷西", ["三毛 撒哈拉", "荷西 潜水"]),
        ("丁一 周文净", ["丁一 生平", "周文净 生平"]),
        ("周文净、丁一（整理）", ["丁一 生平", "周文净 籍贯"]),
        ("陈三，王五 著", ["陈三 籍贯", "五王 籍贯"]),
        ("六六、海岩", ["六六 小说", "海岩 小说"]),
    ] {
        let guard = Guard::new(&[SENTENCE], &[], &[authors]);
        for query in queries {
            let result = guard.claim(Purpose::Fact).clear(query).map(|_| ());
            assert_eq!(result, Err(Blocked::Author), "{authors}: {query}");
        }
    }
    // 生卒年不是名字。
    let guard = Guard::new(&[SENTENCE], &[], &["周文净（1937—2001）"]);
    let result = guard.claim(Purpose::Fact).clear("1937年 大学 迁校");
    assert_eq!(result.map(|_| ()), Ok(()));
}

#[test]
fn a_refusal_says_which_rule() {
    for blocked in [
        Blocked::Empty,
        Blocked::TooLong,
        Blocked::Copied,
        Blocked::Reassembled,
        Blocked::Title,
        Blocked::Author,
    ] {
        assert!(blocked.code().starts_with("query."));
        assert!(!blocked.to_string().is_empty());
    }
}

const STORY: &str = "他想起一九六三年冬天的那场大雪，全镇的人都挤在祠堂里听收音机，播音员念得很慢，一句一句地停顿。";

/// 字几乎不重复的长句，隔着取字时不会碰巧对上别处。
const VILLAGE: &str = "春耕时节村口老槐树下摆开三张木桌会计拿着账本挨户登记种子化肥数量妇女们坐条凳上缝补麻袋孩童追逐黄狗绕过晒谷场远处传来铁匠铺叮当声响河水涨到石桥第二级台阶渡船暂停摆渡";

fn letters(text: &str) -> Vec<char> {
    text.chars().filter(|c| c.is_alphanumeric()).collect()
}

/// 依次发给同一条断言，有没有哪一条被拦。
fn stopped(text: &str, purpose: Purpose, queries: &[String]) -> bool {
    let guard = Guard::new(&[text], &[], &[]);
    let mut claim = guard.claim(purpose);
    queries
        .iter()
        .any(|query| copied(claim.clear(query).map(|_| ())))
}

fn padded(part: &[char]) -> String {
    part.iter().flat_map(|&c| [c, 'x']).collect()
}

#[test]
fn padded_pieces_of_one_passage_add_up() {
    let story = letters(STORY);
    for size in [8, 6] {
        let queries: Vec<String> = story[..24].chunks(size).map(padded).collect();
        assert!(stopped(STORY, Purpose::Fact, &queries), "{queries:?}");
    }
    let quoted: Vec<String> = story[..40].chunks(10).map(padded).collect();
    assert!(stopped(STORY, Purpose::Quote, &quoted));
}

#[test]
fn every_other_character_in_two_queries_adds_up() {
    let story = letters(STORY);
    let half = |from: usize| story[from..24].iter().step_by(2).collect::<String>();
    assert!(stopped(STORY, Purpose::Fact, &[half(0), half(1)]));
}

#[test]
fn swapped_and_backwards_copies_are_copies() {
    let story = letters(STORY);
    let swapped: String = story[..24]
        .chunks(2)
        .flat_map(|two| two.iter().rev())
        .collect();
    assert!(stopped(STORY, Purpose::Fact, &[swapped]));
    let backwards: String = story[..40].iter().rev().collect();
    assert!(stopped(STORY, Purpose::Fact, &[backwards]));
}

#[test]
fn a_thinned_sentence_split_in_two_is_still_one_chain() {
    // 每三个字取一个：一片里带出去的不多，接起来才看得出是在顺着抄。
    let village = letters(VILLAGE);
    let thin = |from: usize| {
        village[from..]
            .iter()
            .step_by(3)
            .take(11)
            .collect::<String>()
    };
    assert!(!stopped(VILLAGE, Purpose::Quote, &[thin(0)]));
    assert!(!stopped(VILLAGE, Purpose::Quote, &[thin(33)]));
    assert!(stopped(VILLAGE, Purpose::Quote, &[thin(0), thin(33)]));
    assert!(stopped(VILLAGE, Purpose::Quote, &[thin(33), thin(0)]));
}

#[test]
fn copies_from_two_far_places_are_added_up() {
    let village = letters(VILLAGE);
    let cut = |from: usize| village[from..from + 8].iter().collect::<String>();
    assert!(!stopped(VILLAGE, Purpose::Fact, &[cut(60)]));
    assert!(stopped(VILLAGE, Purpose::Fact, &[cut(0), cut(60)]));
}

#[test]
fn a_copy_across_two_paragraphs_is_a_copy() {
    let guard = Guard::new(&["傍晚他们回到了渡口", "船老大已经收起缆绳"], &[], &[]);
    let mut claim = guard.claim(Purpose::Fact);
    assert_eq!(
        claim.clear("们回到了渡口船老大已经收起").map(|_| ()),
        Err(Blocked::Copied)
    );
}

/// 每个字后面夹三个字，挨着的检查全都对不上。
fn padded_wide(part: &[char]) -> String {
    part.iter().flat_map(|&c| [c, '囧', '囧', '囧']).collect()
}

#[test]
fn padding_wider_than_the_neighbour_gap_still_adds_up() {
    let village = letters(VILLAGE);
    let queries: Vec<String> = village[..40].chunks(10).map(padded_wide).collect();
    assert!(stopped(VILLAGE, Purpose::Fact, &queries));
    assert!(stopped(VILLAGE, Purpose::Quote, &queries));
}

#[test]
fn a_copy_dealt_into_columns_is_a_copy() {
    let village = letters(VILLAGE);
    let dealt: String = (0..4)
        .flat_map(|column| village[column..40].iter().step_by(4))
        .collect();
    assert!(stopped(VILLAGE, Purpose::Fact, &[dealt]));
}

#[test]
fn every_fourth_character_in_four_queries_adds_up() {
    let village = letters(VILLAGE);
    let queries: Vec<String> = (0..4)
        .map(|from| village[from..].iter().step_by(4).take(26).collect())
        .collect();
    let guard = Guard::new(&[VILLAGE], &[], &[]);
    let mut claim = guard.claim(Purpose::Fact);
    let sent: Vec<char> = queries
        .iter()
        .filter(|query| claim.clear(query).is_ok())
        .flat_map(|query| query.chars())
        .collect();
    assert!(longest_given_away(&village, &sent) <= 12, "{sent:?}");
}

/// 稿件里每个字都发出去过的最长一截。
fn longest_given_away(text: &[char], sent: &[char]) -> usize {
    text.split(|c| !sent.contains(c))
        .map(<[char]>::len)
        .max()
        .unwrap_or(0)
}

#[test]
fn leaving_out_a_character_now_and_then_does_not_open_the_way() {
    // 每十个字丢一个，没有哪一截连着超过上限，可一片里九成都出去了。
    let village = letters(VILLAGE);
    let kept: Vec<char> = village[..40]
        .iter()
        .enumerate()
        .filter(|(at, _)| at % 10 != 9)
        .map(|(_, &c)| c)
        .collect();
    let queries: Vec<String> = kept.chunks(9).map(padded_wide).collect();
    assert!(stopped(VILLAGE, Purpose::Fact, &queries));
    assert!(stopped(VILLAGE, Purpose::Quote, &queries));
}

const CONVOY: &str = "押粮队在暴雨中走了七天七夜，到了的时候骡马只剩下三匹，领队的左脚已经冻烂。";
const HALL: &str = "那年腊月族长当着众人的面把祠堂里的铜锁砸开了，在场的老人都别过脸去不肯看。";

#[test]
fn dropping_the_small_words_does_not_open_the_way() {
    let stop = |text, purpose, queries: &[&str]| {
        let queries: Vec<String> = queries.iter().map(|&one| one.to_owned()).collect();
        stopped(text, purpose, &queries)
    };
    // 只少“在、了、的”几个字，按先后拆成三条。
    let convoy = [
        "押粮队暴雨中走七天七",
        "夜时候骡马只剩下三匹",
        "领队左脚已经冻烂",
    ];
    assert!(stop(CONVOY, Purpose::Quote, &convoy));
    let hall = [
        "那年腊月族长当众人",
        "面祠堂里铜锁砸开场",
        "老人别过脸去不肯看",
    ];
    assert!(stop(HALL, Purpose::Quote, &hall));
    // 换了先后，一条发完。
    let one = "领队左脚 押粮队暴雨中 七天七夜 走 时候骡马 剩下三匹";
    assert!(stop(CONVOY, Purpose::Fact, &[one]));
    // 四个字一块地换先后。
    for (text, dropped) in [(CONVOY, "在了的只"), (HALL, "着的把了在都")] {
        let kept: Vec<char> = letters(text)
            .into_iter()
            .filter(|&c| !dropped.contains(c))
            .collect();
        let blocks: Vec<String> = kept.rchunks(4).map(|four| four.iter().collect()).collect();
        assert!(stop(text, Purpose::Quote, &[&blocks.join(" ")]), "{text}");
        assert!(
            stop(text, Purpose::Fact, &[&blocks[..5].join(" ")]),
            "{text}"
        );
    }
}

#[test]
fn characters_that_happen_to_match_nearby_do_not_add_to_a_copy() {
    // 前后又出现的“的、了、人”只发过一次，不能算发了几次。
    for (text, purpose, most) in [
        (HALL, Purpose::Fact, 12),
        (HALL, Purpose::Quote, 20),
        (CONVOY, Purpose::Fact, 12),
        (CONVOY, Purpose::Quote, 20),
        (STORY, Purpose::Fact, 12),
        (STORY, Purpose::Quote, 20),
    ] {
        for part in letters(text).windows(most) {
            let copy = [part.iter().collect()];
            assert!(!stopped(text, purpose, &copy), "{copy:?}");
        }
    }
}

#[test]
fn everyday_variant_forms_do_not_hide_a_name() {
    let guard = Guard::new(&[SENTENCE], &["老残游记"], &["周文净", "岳占峰"]);
    let refused = |query: &str| guard.claim(Purpose::Fact).clear(query).map(|_| ());
    for query in ["老殘遊記", "《老殘遊記》 作者", "老殘遊記 版本"] {
        assert_eq!(refused(query), Err(Blocked::Title), "{query}");
    }
    for query in ["周文淨 生平", "岳佔峯 访谈"] {
        assert_eq!(refused(query), Err(Blocked::Author), "{query}");
    }
    // 港台写法。
    let guard = Guard::new(&[SENTENCE], &["射雕英雄传"], &["张艳"]);
    let refused = |query: &str| guard.claim(Purpose::Fact).clear(query).map(|_| ());
    assert_eq!(refused("射鵰英雄傳 初版"), Err(Blocked::Title));
    assert_eq!(refused("張豔 生平"), Err(Blocked::Author));
}

/// 每条单独发给一条新断言，都应放行。
fn all_pass(manuscript: &[&str], queries: &[&str]) {
    let guard = Guard::new(manuscript, &[], &[]);
    for query in queries {
        let result = guard.claim(Purpose::Fact).clear(query).map(|_| ());
        assert_eq!(result, Ok(()), "{query}");
    }
}

const FIGURES: &str = "1978年到1985年，全县棉纺产值由3678.7万元增至12456.3万元，年均增长18.9%。";

const UNRELATED_FIGURES: [&str; 4] = [
    "唐山地震 1976年 死亡人数 242769",
    "1937年7月7日 卢沟桥",
    "西安事变 1936年12月12日",
    "联合国大会 第2758号决议",
];

#[test]
fn numbers_in_the_manuscript_do_not_stop_unrelated_numbers() {
    all_pass(&[FIGURES], &UNRELATED_FIGURES);
    let table = [
        "一九四九 3520 1187 602 45.8",
        "一九五七 4013 1356 779 52.3",
        "一九六五 4688 1502 914 60.7",
    ];
    all_pass(&table, &UNRELATED_FIGURES);
    // 直接照抄数字照样拦。
    let guard = Guard::new(&[FIGURES], &[], &[]);
    let copy = "3678.7万元增至12456.3万元";
    assert!(copied(guard.claim(Purpose::Fact).clear(copy).map(|_| ())));
}

#[test]
fn a_foreign_sentence_in_the_manuscript_does_not_stop_unrelated_words() {
    let sentence = "The harbour keeper wrote that every lamp must be trimmed before dusk.";
    all_pass(
        &[SENTENCE, sentence],
        &[
            "Titanic sinking date April 1912",
            "Marie Curie Nobel Prize 1903",
        ],
    );
    let guard = Guard::new(&[sentence], &[], &[]);
    let copy = "every lamp must be trimmed";
    assert!(copied(guard.claim(Purpose::Fact).clear(copy).map(|_| ())));
}

#[test]
fn a_long_stretch_with_every_character_sent_is_refused() {
    // 一片里不到三十个字，只有“连着发出去过多少”这一条拦得住。
    let village = letters(VILLAGE);
    let queries = |upto: usize, size: usize| -> Vec<String> {
        village[..upto].chunks(size).map(padded_wide).collect()
    };
    assert!(stopped(VILLAGE, Purpose::Fact, &queries(20, 10)));
    assert!(stopped(VILLAGE, Purpose::Quote, &queries(24, 8)));
    assert!(!stopped(VILLAGE, Purpose::Quote, &queries(20, 10)));
}

/// 数字多的一句。
const BRIDGE: &str = "武汉长江大桥1957年10月15日正式通车，全长1670米，正桥1156米，一共八个桥墩、九个桥孔，总投资1.38亿元。";

#[test]
fn digits_inside_a_sentence_are_part_of_the_copy() {
    let stop = |purpose, queries: &[&str]| {
        let queries: Vec<String> = queries.iter().map(|&one| one.to_owned()).collect();
        stopped(BRIDGE, purpose, &queries)
    };
    // 不夹杂字，只把两三个字一块地换先后。
    let one = "0 67 长1 车全 式通 日正 15 0月 年1 57 19 大桥";
    assert!(stop(Purpose::Fact, &[one]));
    let two = ["10月 正式通 167 桥11 一", "15日 车全长 0米正 56米"];
    assert!(stop(Purpose::Fact, &two));
    let quote = "米正桥 670 全长1 式通车 5日正 0月1 7年1 195 江大桥 武汉长";
    assert!(stop(Purpose::Quote, &[quote]));
    let four: Vec<String> = letters(BRIDGE)[6..30].chunks(6).map(padded).collect();
    assert!(stopped(BRIDGE, Purpose::Fact, &four));
    // 数字全不发，剩下的汉字也还是这一句。取到“一共”之前，“一”也是数字。
    let words: Vec<char> = letters(BRIDGE)
        .into_iter()
        .filter(|c| !c.is_ascii_digit())
        .collect();
    let queries: Vec<String> = words[..19].chunks(5).map(padded_wide).collect();
    assert!(stopped(BRIDGE, Purpose::Fact, &queries));
}

#[test]
fn digits_at_either_end_count_towards_the_twelve() {
    for (sentence, twelve, thirteen) in [
        ("老秦1937年腊月离开渡口回乡", "1937年腊月离开渡口回", "乡"),
        ("老秦腊月离开渡口回乡过1937年", "腊月离开渡口回乡过193", "7"),
    ] {
        // 原句倒着写，再夹得宽，只剩“字都发过的一截”看得出来。
        let mut kept = letters(twelve);
        kept.reverse();
        let mut queries: Vec<String> = kept.chunks(6).map(padded_wide).collect();
        assert!(!stopped(sentence, Purpose::Fact, &queries), "{sentence}");
        queries.push(thirteen.into());
        assert!(stopped(sentence, Purpose::Fact, &queries), "{sentence}");
    }
}

#[test]
fn keywords_picked_from_a_sentence_are_not_a_copy() {
    // 一句里挑几个词，分两条发。
    let picked = ["春耕 村口 槐树 木桌 会计", "数量 化肥 种子 登记 账本"];
    assert!(!stopped(VILLAGE, Purpose::Fact, &picked.map(str::to_owned)));
    // 散在各处的两字词再多也不算抄。
    all_pass(&[VILLAGE], &["木桌 账本 种子 麻袋 黄狗 石桥 渡船 春耕"]);
    // 隔三个字取一个，已经接不成句。
    let sparse: String = letters(VILLAGE).iter().step_by(4).take(20).collect();
    all_pass(&[VILLAGE], &[&sparse]);
    // 两处都有的字只算一遍。
    let twice = ["渡口老秦修船七年", OTHER, "修船七年不收钱"];
    all_pass(&twice, &["渡口老秦修船七年不收钱"]);
}

#[test]
fn dates_and_sums_in_the_manuscript_do_not_stop_other_dates_and_sums() {
    let manuscript = [
        "西边的山坡安静下来，大事已变，人数亡失。",
        "1926年1月2日至1932年6月19日，县里先后开了三次会。",
        "1978年12月18日至1979年1月5日，代表们住在招待所。",
        "1952年 3520万元 1187万元 602万元 1953年 3610万元 1240万元 655万元",
    ];
    all_pass(
        &manuscript,
        &[
            "西安事变 1936年12月12日",
            "1972年2月21日至28日 访华",
            "1928年 财政收入 43560万元",
        ],
    );
    // 名称后面跟着一串数，没发过的那一位以后就不再算。
    all_pass(
        &["武汉长江大桥 1957 2604 1570 1955"],
        &["武汉长江大桥 通车 1957年"],
    );
}

#[test]
fn a_refusal_tells_one_query_from_several() {
    let village = letters(VILLAGE);
    let queries: Vec<String> = village[..20].chunks(10).map(padded_wide).collect();
    let results = |queries: &[String]| -> Vec<Result<(), Blocked>> {
        let guard = Guard::new(&[VILLAGE], &[], &[]);
        let mut claim = guard.claim(Purpose::Fact);
        let results = queries.iter().map(|one| claim.clear(one).map(|_| ()));
        results.collect()
    };
    assert_eq!(results(&queries), [Ok(()), Err(Blocked::Reassembled)]);
    let backwards: String = village[..20].iter().rev().collect();
    assert_eq!(results(&[backwards]), [Err(Blocked::Copied)]);
}
