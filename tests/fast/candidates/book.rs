//! 自拟的一本三十章：埋了十处真矛盾，二十处看着像其实不是的。

use std::collections::BTreeSet;

use ai7_protocol::work::archive::{Attribute::*, Layer};
use ai7_reading::candidates::{Item, Kept, Reason, Rule, Tier};

use super::{Book, shape, unchecked};

/// 一处真矛盾：照哪条规则，牵涉哪几条。
pub(super) struct Planted {
    what: &'static str,
    rule: Rule,
    ends: Vec<Item>,
}

/// 一处看着像、其实不是的：哪几条。
type Lookalike = (&'static str, Vec<Item>);

pub(super) fn novel() -> (Book, Vec<Planted>, Vec<Lookalike>) {
    let mut book = Book::default();
    let mut planted = Vec::new();
    let mut lookalikes = Vec::new();
    let mut plant = |what, rule, ends: &[Item]| {
        planted.push(Planted {
            what,
            rule,
            ends: ends.to_vec(),
        });
    };

    // ---- 十处真矛盾 ----
    book.fact(1, "沈知远", Age, "17", "1937");
    let twenty = book.fact(9, "沈知远", Age, "20", "1940");
    let wrong = book.fact(24, "沈知远", Age, "21", "1945");
    plant("五年后只长了一岁", Rule::Age, &[wrong]);

    book.fact(2, "周敏", Birth, "民国9", "");
    book.fact(3, "周敏", Age, "17-18", "民国26");
    let wrong = book.fact(11, "周敏", Age, "25", "1938");
    plant("出生年份和岁数对不上", Rule::Age, &[wrong]);

    let ferry = book.event(3, "渡船翻在江心", &["沈知远"], "", "1937-07-07");
    let wake = book.event(4, "沈知远给船工守灵", &["沈知远"], "", "+3天");
    book.after(wake, ferry);
    book.also_on(wake, "1937-08-20");
    plant("三天后变成了一个多月以后", Rule::Order, &[ferry, wake]);

    let fire = book.event(14, "布庄失火", &["周老爷"], "", "1941-12");
    let reopen = book.event(15, "布庄重新开张", &["周老爷"], "", "+1年");
    book.after(reopen, fire);
    let wedding = book.event(17, "周敏出嫁", &["周敏"], "", "+2个月");
    book.after(wedding, reopen);
    let photo = book.event(26, "照相馆取回婚礼当天的照片底版", &["周敏"], "", "+0天");
    book.after(photo, wedding);
    book.also_on(photo, "1944-05-02");
    plant("绕了三道弯才看得出差了两年", Rule::Order, &[fire, photo]);

    let hankou = book.fact(6, "沈知远", Whereabouts, "汉口江边", "1938-03-05 晚上");
    let chongqing = book.fact(21, "沈知远", Whereabouts, "重庆", "1938-03-05 晚上");
    plant("同一个晚上在两座城", Rule::Place, &[hankou, chongqing]);

    book.kin(2, "周老爷", "周敏", "父亲");
    book.kin(7, "周老爷", "周敏", "父亲");
    let uncle = book.kin(23, "周老爷", "周敏", "舅父");
    plant("父亲成了舅舅", Rule::Kin, &[uncle]);

    let death = book.fact(10, "老魏", Alive, "死亡", "1939-10");
    let back = book.fact(18, "老魏", Whereabouts, "茶馆", "1942-04");
    let again = book.event(
        19,
        "老魏和掌柜吵了一架",
        &["老魏", "掌柜"],
        "茶馆",
        "1942-06-01",
    );
    plant("死了三年又坐在茶馆里", Rule::Life, &[death, back, again]);

    let lost = book.fact(6, "沈知远", Possession, "怀表|失去", "1938-03");
    let used = book.fact(12, "沈知远", Possession, "怀表|在手", "1940-08");
    plant("掉进江里的怀表又掏出来", Rule::Thing, &[lost, used]);

    let gone = book.fact(13, "赵团长", Health, "左腿|失去", "1940-12");
    let runs = book.fact(22, "赵团长", Health, "左腿|完好", "1943");
    plant("截了的腿又好了", Rule::Thing, &[gone, runs]);

    let clerk = book.fact(14, "孙二", Role, "文书", "1941");
    let cook = book.fact(16, "孙二", Role, "炊事班长", "1941");
    plant("同一年里两种差事", Rule::Identity, &[clerk, cook]);

    // ---- 二十处看着像、其实不是的 ----
    let mut like = |what, items: &[Item]| lookalikes.push((what, items.to_vec()));
    let later = book.fact(29, "沈知远", Age, "30", "1950");
    like("长大了", &[twenty, later]);

    let nominal = book.fact(5, "阿秀", Age, "19", "1937");
    book.facts.last_mut().unwrap().age_basis = ai7_protocol::work::archive::AgeBasis::Nominal;
    let full = book.fact(5, "阿秀", Age, "17", "1937");
    book.facts.last_mut().unwrap().age_basis = ai7_protocol::work::archive::AgeBasis::Full;
    like("一个说虚岁一个说周岁", &[nominal, full]);

    let rough = book.fact(13, "沈知远", Age, "20-24", "1941");
    like("约数", &[rough]);

    let half = book.fact(3, "周老爷", Age, "45-49", "1937");
    let old = book.fact(25, "周老爷", Age, "56", "1946");
    like("半百不是整五十", &[half, old]);

    let one = book.fact(8, "李明", Age, "17", "1938");
    let other = book.fact(8, "李明#二", Age, "40", "1938");
    let port = book.fact(8, "李明", Whereabouts, "宜昌码头", "1938-09-01");
    let camp = book.fact(20, "李明#二", Whereabouts, "长沙", "1938-09-01");
    like("同名两个人", &[one, other, port, camp]);

    let mistaken = book.fact(5, "小满", Age, "15", "1937");
    let corrected = book.fact(9, "小满", Age, "更正|12", "1937");
    let settled = book.fact(27, "小满", Age, "20", "1945");
    like("记错了又更正", &[mistaken, corrected, settled]);

    let earlier = book.fact(20, "老魏", Whereabouts, "渡口", "1935");
    like("第二十章倒叙四年前", &[earlier]);

    let recalled = book.told(Layer::Memory, 28, "老魏", Whereabouts, "渡口", "1936");
    like("回忆里他还在", &[recalled]);

    let funeral = book.event(11, "给老魏出殡", &["掌柜"], "后山", "1939-11-03");
    like("出殡的时候人已经不在了", &[funeral]);

    let twelfth = book.event(7, "沈知远离家", &["沈知远"], "", "农历民国26-12");
    book.dated(twelfth, "1938-01-24");
    let first = book.event(7, "沈知远到了汉口", &["沈知远"], "", "+1年");
    book.after(first, twelfth);
    book.also_on(first, "1938-02-03");
    like("腊月到次年正月只隔十天", &[twelfth, first]);

    let leap = book.event(8, "大水退了", &["李明"], "", "农历1938-闰07-05");
    book.also_on(leap, "1938-08-29");
    like("闰七月就是八月底", &[leap]);

    let morning = book.fact(12, "周敏", Whereabouts, "武昌", "1940-04-02 上午");
    let evening = book.fact(12, "周敏", Whereabouts, "汉阳", "1940-04-02 傍晚");
    like("上午和傍晚", &[morning, evening]);

    let before = book.fact(12, "掌柜", Whereabouts, "汉口", "1940-04-02");
    let next = book.fact(12, "掌柜", Whereabouts, "重庆", "1940-04-03");
    like("隔了一天", &[before, next]);

    let city = book.fact(21, "赵团长", Whereabouts, "上海", "1942-08-09");
    let street = book.fact(21, "赵团长", Whereabouts, "上海/闸北", "民国31-08-09");
    like("一处说得细", &[city, street]);

    let platoon = book.fact(6, "赵团长", Role, "排长", "1938");
    let battalion = book.fact(22, "赵团长", Role, "营长", "1943");
    like("升了官", &[platoon, battalion]);

    let pen = book.fact(5, "周敏", Possession, "钢笔|失去", "1937-08");
    let found = book.fact(6, "周敏", Possession, "钢笔|失而复得", "1938-03");
    let writes = book.fact(18, "周敏", Possession, "钢笔|在手", "1942-05");
    like("丢了又找回来", &[pen, found, writes]);

    let broken = book.fact(4, "阿秀", Health, "左腿|伤病", "1937-09");
    let healed = book.fact(8, "阿秀", Health, "左腿|痊愈", "1938-06");
    like("骨折养好了", &[broken, healed]);

    let picked = book.fact(19, "掌柜", Possession, "怀表|在手", "1942");
    like("别人捡去了", &[picked]);

    let rumour = book.fact(13, "孙二", Alive, "死亡", "1940");
    let alive = book.fact(14, "孙二", Alive, "原来没死", "1941");
    let seen = book.fact(24, "孙二", Whereabouts, "南京", "1945");
    like("误传死讯", &[rumour, alive, seen]);

    let lie = book.told(Layer::Dialogue, 10, "沈知远", Age, "25", "1940");
    let dream = book.told(Layer::Dream, 24, "老魏", Whereabouts, "床前", "1945");
    like("说谎和做梦", &[lie, dream]);

    // 说的是别的，没有规则对。
    book.fact(1, "沈知远", Appearance, "左眉有一道疤", "1937");
    book.fact(30, "沈知远", Appearance, "右眉有一道疤", "1950");
    book.fill(5_000);
    (book, planted, lookalikes)
}

#[test]
fn ten_real_contradictions_and_none_of_the_twenty_lookalikes() {
    let (book, planted, lookalikes) = novel();
    assert_eq!(
        (book.chapters.len(), planted.len(), lookalikes.len()),
        (30, 10, 20)
    );
    let report = book.run();
    let found = shape(&report);
    let mut matched = BTreeSet::new();
    for one in &planted {
        let at = found.iter().position(|(rule, tier, items, against)| {
            let inside = |end: &Item| items.contains(end) || against.contains(end);
            *rule == one.rule && *tier == Tier::Narrated && one.ends.iter().all(inside)
        });
        let at = at.unwrap_or_else(|| panic!("没找到：{}\n{:#?}", one.what, report.candidates));
        assert!(matched.insert(at), "{}和另一处混成了一条", one.what);
    }
    // 除了十处真的，叙述这一档没有别的。
    let narrated = found.iter().filter(|one| one.1 == Tier::Narrated).count();
    assert_eq!(narrated, 10, "{:#?}", report.candidates);
    // 说谎和做梦的排除不了，排在最后，写明为什么留着。
    let told: Vec<&Item> = found
        .iter()
        .filter(|one| one.1 == Tier::Told)
        .flat_map(|one| &one.2)
        .collect();
    let (_, unsure) = lookalikes.last().unwrap();
    assert_eq!(told.len(), 2);
    assert!(unsure.iter().all(|item| told.contains(&item)));
    assert!(found[..10].iter().all(|one| one.1 == Tier::Narrated));
    for one in &report.candidates[10..] {
        assert!(one.kept.contains(&Kept::Told));
    }
    for (what, items) in &lookalikes[..19] {
        for item in items {
            assert!(
                !found.iter().any(|one| one.2.contains(item)),
                "{what}：不该挂出来"
            );
        }
    }
    // 每条都有话说，取得到两头的原文，也不说哪边对。
    for one in &report.candidates {
        assert!(
            !one.note.is_empty() && one.places.len() >= 2 && one.unplaced == 0,
            "{one:#?}"
        );
        assert!(!one.known && !one.changed && one.proposals.is_empty());
    }
    assert!(report.alarms.is_empty() && report.unfinished.is_empty() && report.gone.is_empty());
    // 三十章里没给时间、没有规则的都记着，一条不漏地说得出为什么。
    assert_eq!(unchecked(&report, Rule::Other, Reason::NoRule).len(), 2);
}
