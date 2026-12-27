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
