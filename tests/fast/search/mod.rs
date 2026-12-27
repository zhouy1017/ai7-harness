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
