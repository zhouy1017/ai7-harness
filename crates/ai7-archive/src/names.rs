//! 常用称谓表和称呼的分类。
//!
//! 只为两件事：改动碰到称谓要计入；归并时哪些称呼不能单独当作一个人的名字。

use ai7_text::Lexicon;

/// 常用称谓。改动碰到它们按碰到关键词算。只收两个字以上的：单字的“总、哥”会撞上普通的词。
#[rustfmt::skip]
const HONORIFICS: &[&str] = &[
    "先生", "太太", "夫人", "小姐", "女士", "老爷", "少爷", "公子", "姑娘", "大人", "娘子", "相公",
    "师傅", "师父", "师娘", "师母", "老师", "同志", "掌柜", "东家", "老板", "大夫", "医生", "校长",
    "院长", "厂长", "局长", "处长", "科长", "部长", "主任", "经理", "书记", "队长", "班长", "县长",
    "村长", "将军", "元帅", "陛下", "殿下", "爷爷", "奶奶", "外公", "外婆", "姥姥", "姥爷", "爸爸",
    "妈妈", "父亲", "母亲", "爹爹", "哥哥", "姐姐", "弟弟", "妹妹", "嫂子", "姐夫", "妹夫",
    "叔叔", "婶婶", "伯伯", "伯父", "伯母", "舅舅", "舅妈", "姑妈", "姨妈", "儿子", "女儿",
    "媳妇", "女婿", "丈夫", "妻子", "老太太", "老头子", "老人家",
];

/// 只在称呼末尾认的单字称谓。
const SHORT_TITLES: &str = "总工董爷叔伯婶姨舅姑爸妈爹娘哥姐弟妹嫂翁公婆氏某兄";

/// 排行和“老、大、小”，加在称谓前面仍是称谓：“三叔”“大嫂”。
const RANKS: &str = "一二三四五六七八九十大小老幺阿";

const PRONOUNS: &[&str] = &[
    "我", "你", "您", "他", "她", "它", "我们", "你们", "他们", "她们", "它们", "自己", "人家",
    "大家",
];

const SURNAMES: &str = concat!(
    "王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖萧田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈",
    "姚卢姜崔钟谭陆汪范金石廖贾夏韦付傅方白邹孟熊秦邱江尹薛闫阎段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤",
    "常温康施文牛樊葛邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单季裴霍",
    "涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳时穆农司卓古吉缪简车项连芦麦褚娄窦戚岑景党",
    "宫费卜冷晏席卫米柏宗瞿桂全佟应臧闵苟邬边卞姬师和仇栾隋商刁沙荣巫寇桑郎甄丛仲虞敖巩明佘池查麻苑迟邝封谈匡",
    "鞠惠荆乐冀郁胥南班储原栗燕楚鄢劳谌奚皮蔺楼盘满闻位厉伊仝区郜海阚花权强帅屠豆朴盖练廉禹井祖漆巴丰支卿国狄",
    "平计索宣晋相初门云容敬来扈晁芮都普阙浦戈伏鹿薄邸雍辜羊乌母裘亓修邰赫杭况那宿鲜印逯隆茹诸战慕危玉银亢嵇公",
    "哈湛宾戎勾茅利于呼居揭干但尉冶斯元束檀衣信展阴昝智幸奉植衡富尧闭由"
);

const COMPOUND_SURNAMES: &[&str] = &[
    "欧阳", "司马", "上官", "诸葛", "东方", "皇甫", "尉迟", "公孙", "慕容", "长孙", "宇文", "司徒",
    "令狐", "夏侯", "轩辕", "独孤", "南宫", "西门", "端木", "呼延",
];

/// 一本书的分词和关键词：`names` 是事实表里的名称和别名，常用称谓表一起放进去。
pub fn lexicon(names: &[&str]) -> Lexicon {
    Lexicon::new(names.iter().chain(HONORIFICS))
}

/// 称呼属于哪一类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NameKind<'a> {
    /// 姓加名。只有它能让程序自己合。
    Full {
        surname: &'a str,
        given: &'a str,
    },
    /// 带姓的称谓：“张总”“王老爷”。
    Titled {
        surname: &'a str,
    },
    /// 无姓的称谓：“三叔”“先生”。只在同一章里有意义。
    Title,
    Pronoun,
    /// 只有名、字号、绰号，以及认不出的。
    Other,
}

fn is_title(name: &str) -> bool {
    let bare = name.trim_start_matches(|c| RANKS.contains(c));
    HONORIFICS.contains(&name)
        || HONORIFICS.contains(&bare)
        || (bare.chars().count() == 1 && SHORT_TITLES.contains(bare))
}

pub(crate) fn classify(name: &str) -> NameKind<'_> {
    if PRONOUNS.contains(&name) {
        return NameKind::Pronoun;
    }
    if is_title(name) {
        return NameKind::Title;
    }
    let compound = COMPOUND_SURNAMES
        .iter()
        .find(|surname| name.starts_with(**surname))
        .map(|surname| surname.len());
    let single = name
        .chars()
        .next()
        .filter(|&c| SURNAMES.contains(c))
        .map(char::len_utf8);
    let Some(length) = compound.or(single) else {
        return NameKind::Other;
    };
    let (surname, given) = name.split_at(length);
    if given.is_empty() {
        return NameKind::Other;
    }
    if is_title(given) {
        return NameKind::Titled { surname };
    }
    let ends_titled = HONORIFICS.iter().any(|title| given.ends_with(title))
        || given.ends_with(|c| SHORT_TITLES.contains(c));
    if ends_titled || given.chars().count() > 2 {
        return NameKind::Other;
    }
    NameKind::Full { surname, given }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_surname_and_given_name_count_as_a_full_name() {
        assert!(matches!(classify("沈知远"), NameKind::Full { .. }));
        assert!(matches!(classify("诸葛亮"), NameKind::Full { .. }));
        for name in ["张总", "王老爷", "沈先生", "王妈", "张氏"] {
            assert!(matches!(classify(name), NameKind::Titled { .. }), "{name}");
        }
        for name in ["三叔", "老爷", "妈", "先生", "大嫂"] {
            assert_eq!(classify(name), NameKind::Title, "{name}");
        }
        assert_eq!(classify("他"), NameKind::Pronoun);
        for name in ["知远", "老张", "小王", "阿强"] {
            assert_eq!(classify(name), NameKind::Other, "{name}");
        }
    }
}
