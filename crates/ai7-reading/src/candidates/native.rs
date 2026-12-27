//! 籍贯里的两个地方：是一处、是两处，还是可能一个在另一个里面。
//!
//! 表里只有省和大些的城，县、镇、村一概没有：碰上就说不准，不猜。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Within {
    /// 是一处，或者一个在另一个里面。
    Same,
    Apart,
    Unsure,
}
use Within::{Apart, Same, Unsure};

/// 哪个省有哪些城。
const PROVINCES: &[(&str, &[&str])] = &[
    (
        "江苏",
        &[
            "南京", "苏州", "无锡", "常州", "镇江", "扬州", "南通", "徐州", "盐城", "淮安",
        ],
    ),
    (
        "浙江",
        &[
            "杭州", "宁波", "绍兴", "温州", "嘉兴", "湖州", "金华", "衢州", "台州", "丽水", "舟山",
        ],
    ),
    (
        "安徽",
        &["合肥", "芜湖", "安庆", "蚌埠", "阜阳", "滁州", "徽州"],
    ),
    ("福建", &["福州", "厦门", "泉州", "漳州", "莆田", "龙岩"]),
    (
        "江西",
        &["南昌", "九江", "赣州", "景德镇", "上饶", "吉安", "抚州"],
    ),
    (
        "山东",
        &[
            "济南", "青岛", "烟台", "威海", "潍坊", "淄博", "临沂", "济宁", "德州", "菏泽",
        ],
    ),
    (
        "河南",
        &["开封", "郑州", "洛阳", "南阳", "信阳", "商丘", "安阳"],
    ),
    (
        "河北",
        &["保定", "石家庄", "唐山", "张家口", "沧州", "邯郸", "邢台"],
    ),
    ("山西", &["太原", "大同", "临汾", "运城", "长治"]),
    ("陕西", &["西安", "延安", "宝鸡", "咸阳", "汉中", "榆林"]),
    ("甘肃", &["兰州", "天水", "酒泉", "武威", "张掖"]),
    (
        "湖北",
        &["汉口", "武昌", "汉阳", "宜昌", "襄阳", "荆州", "黄冈"],
    ),
    (
        "湖南",
        &["长沙", "湘潭", "衡阳", "岳阳", "常德", "邵阳", "株洲"],
    ),
    (
        "广东",
        &["广州", "佛山", "汕头", "潮州", "梅州", "惠州", "湛江"],
    ),
    ("广西", &["南宁", "桂林", "柳州", "梧州"]),
    (
        "四川",
        &["成都", "自贡", "泸州", "宜宾", "乐山", "绵阳", "南充"],
    ),
    ("贵州", &["贵阳", "遵义", "安顺"]),
    ("云南", &["昆明", "大理", "曲靖"]),
    ("辽宁", &["沈阳", "大连", "鞍山", "抚顺", "锦州", "丹东"]),
    ("吉林", &["长春", "四平", "通化"]),
    ("黑龙江", &["哈尔滨", "齐齐哈尔", "牡丹江", "佳木斯"]),
    ("上海", &[]),
    ("北京", &[]),
    ("天津", &[]),
    ("重庆", &[]),
    ("海南", &["海口"]),
    ("台湾", &["台北", "台南", "高雄"]),
    ("香港", &[]),
    ("澳门", &[]),
];
/// 从前归别的省的，书里两种写法都有。
const ONCE_INSIDE: &[(&str, &str)] = &[
    ("江苏", "上海"),
    ("河北", "北京"),
    ("河北", "天津"),
    ("四川", "重庆"),
    ("广东", "海南"),
    ("福建", "台湾"),
];
const OLD_NAMES: &[(&str, &str)] = &[
    ("北平", "北京"),
    ("燕京", "北京"),
    ("直隶", "河北"),
    ("奉天", "辽宁"),
    ("金陵", "南京"),
];

pub(super) fn within(one: &str, other: &str) -> Within {
    let plain = |text: &str| {
        let mut text = text.replace(['省', '市', '府'], "");
        for (old, new) in OLD_NAMES {
            text = text.replace(old, new);
        }
        text
    };
    let (one, other) = (plain(one), plain(other));
    if one.contains(&other) || other.contains(&one) {
        return Same;
    }
    let (Some((here, city)), Some((there, town))) = (located(&one), located(&other)) else {
        return Unsure;
    };
    if here != there {
        let once = |pair: &&(&str, &str)| **pair == (here, there) || **pair == (there, here);
        return match ONCE_INSIDE.iter().find(once) {
            Some(_) => Unsure,
            None => Apart,
        };
    }
    match (city, town) {
        (Some(city), Some(town)) if city != town => Apart,
        // “江苏”和“苏州”。“江苏昆山”和“苏州”不知道。
        (Some(_), None) if other == there => Same,
        (None, Some(_)) if one == here => Same,
        _ => Unsure,
    }
}

/// 在哪个省、哪个城。省没写、城不在表里的是 `None`。
pub(super) fn located(text: &str) -> Option<(&'static str, Option<&'static str>)> {
    PROVINCES.iter().find_map(|(province, cities)| {
        let city = cities.iter().copied().find(|city| text.contains(city));
        (city.is_some() || text.contains(province)).then_some((*province, city))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_place_inside_another() {
        for (one, other, expected) in [
            ("苏州", "江苏苏州", Same),
            ("江苏", "苏州", Same),
            ("江苏省", "苏州府", Same),
            ("北平", "北京", Same),
            ("孤山村", "孤山", Same),
            ("苏州", "宁波", Apart),
            ("江苏", "宁波", Apart),
            ("苏州", "无锡", Apart),
            ("江苏苏州", "浙江昆山", Apart),
            ("苏州", "昆山", Unsure),
            ("江苏昆山", "苏州", Unsure),
            ("苏州吴县", "苏州常熟", Unsure),
            ("江苏", "上海", Unsure),
            ("本县", "外县", Unsure),
        ] {
            assert_eq!(within(one, other), expected, "{one} {other}");
            assert_eq!(within(other, one), expected, "{other} {one}");
        }
    }
}
