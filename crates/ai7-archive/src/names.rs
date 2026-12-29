//! 常用称谓表和称呼的分类。
//!
//! 只为两件事：改动碰到称谓要计入；归并时哪些称呼不能单独当作一个人的名字。

use std::{collections::HashMap, sync::LazyLock};

use ai7_text::{Lexicon, TextRange};

use crate::compare::folded;

/// 常用称谓。改动碰到它们按碰到关键词算，撞上别的词的除外（见 [`is_accidental`]）。
/// 只收两个字以上的：单字的“总、哥”会撞上普通的词。
#[rustfmt::skip]
const HONORIFICS: &[&str] = &[
    "先生", "太太", "夫人", "小姐", "女士", "老爷", "少爷", "公子", "姑娘", "大人", "娘子", "相公",
    "师傅", "师父", "师娘", "师母", "老师", "同志", "掌柜", "东家", "老板", "大夫", "医生", "校长",
    "院长", "厂长", "局长", "处长", "科长", "部长", "主任", "经理", "书记", "队长", "班长", "县长",
    "村长", "将军", "元帅", "陛下", "殿下", "爷爷", "奶奶", "外公", "外婆", "姥姥", "姥爷", "爸爸",
    "妈妈", "父亲", "母亲", "爹爹", "哥哥", "姐姐", "弟弟", "妹妹", "嫂子", "姐夫", "妹夫",
    "叔叔", "婶婶", "伯伯", "伯父", "伯母", "舅舅", "舅妈", "姑妈", "姨妈", "儿子", "女儿",
    "媳妇", "女婿", "丈夫", "妻子", "老太太", "老头子", "老人家", "祖父", "祖母", "岳父", "岳母",
    "皇帝", "皇后", "太后", "太子", "王子", "王后", "国王", "公主", "教授", "博士", "律师", "警官",
    "法官", "记者", "导演", "会计", "护士", "秘书", "知县", "知府", "县令", "太守", "员外", "秀才",
    "举人", "进士", "监生", "贡生", "御史", "翰林", "侍郎", "尚书", "市长", "省长", "团长", "连长",
    "主席", "会长", "总督", "巡抚", "状元", "师兄", "学道", "学台", "典史", "主簿", "道台", "抚台",
    "藩台", "臬台", "制台", "镇台", "押司",
];

/// 按职业、身份、年纪叫人的泛称，归并时和称谓一样看。列像“姓加名”、末字又不在 [`GENERIC_ENDS`] 里的，和
/// 词典里不是一个现成词也要这样看的。它们不是称谓，改动碰到不算碰到关键词。
#[rustfmt::skip]
const CALLINGS: &[&str] = &[
    "和尚", "师太", "居士", "方丈", "童生", "公差", "强盗", "管家", "房东", "门房", "门卫",
    "司机", "司令", "单身汉", "方士", "掌柜的", "老板娘", "老汉", "老头", "警察", "女人", "男人",
    "孩子", "老人", "小伙子", "丫头", "丫鬟", "年轻人", "那人", "众人", "老者", "少年", "道士",
    "店主", "店小二", "伙计", "老伴", "婆婆", "船夫", "车夫", "士兵", "媒婆", "厨子",
];

/// 以这些字收尾的像泛称（“车夫”“杭州人”），也可能真是名字（“周树人”）：程序不自己合，只列候选。
const GENERIC_ENDS: &str = "人匠夫父母兵客长主师子民头将僧女";

/// 不带书里名称的分词词典。整个称呼或去掉姓的部分是词典里的一个词（“管事”“门斗”“都督”）就拿不准是不是名字：
/// 按职业和身份叫人的词列不完，认得的词一律只列候选，连“诸葛亮”这样的名人名字也是。
static DICTIONARY: LazyLock<Lexicon> = LazyLock::new(|| Lexicon::new([""; 0]));

/// 职务多半以这些字收尾。去掉姓以后是词典里的词、又这样收尾的（“王厨师”“陈营长”），按带姓称谓认。
const POST_ENDS: &str = "长员官师尉校";

/// 只在称呼末尾认的单字称谓。
const SHORT_TITLES: &str = "总工董爷叔伯婶姨舅姑爸妈爹娘哥姐弟妹嫂翁公婆氏某兄";

/// 排行和“老、大、小”，加在称谓前面仍是称谓：“三叔”“大嫂”。跟在姓后面也是：“李老四”“张老大”。
const RANKS: &str = "一二三四五六七八九十大小老幺阿";

/// 只跟在姓后面认的单字职务：“张局”“王队”。它们也常是名字里的字，所以不在别处认。
const OFFICES: &str = "局处队科导所律校台编连营团";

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
    "平计索宣晋相初门云容敬来扈晁芮都普阙浦戈伏鹿薄邸雍辜羊乌母裘亓修邰赫杭况宿鲜印逯隆茹诸战慕危玉银亢嵇公",
    "哈湛宾戎勾茅利于呼居揭干但尉冶斯元束檀衣信展阴昝智幸奉植衡富尧闭由",
    "洪荀凤铁蘧弘缑郏訾毋乜蒯竺桓濮厍蓟牧暨庹"
);

const COMPOUND_SURNAMES: &[&str] = &[
    "欧阳", "司马", "上官", "诸葛", "东方", "皇甫", "尉迟", "公孙", "慕容", "长孙", "宇文", "司徒",
    "令狐", "夏侯", "轩辕", "独孤", "南宫", "西门", "端木", "呼延",
];

/// 称呼里常见的繁体字和它的简体，一对一对挨着写。只收名字、姓和称谓里常见的，不是整套简繁表。
const TRADITIONAL: &str = concat!(
    "張张劉刘陳陈楊杨黃黄趙赵吳吴孫孙馬马鄭郑謝谢韓韩馮冯鄧邓許许蕭肖葉叶蘇苏呂吕盧卢蔣蒋賈贾韋韦",
    "鄒邹閻阎龍龙賀贺顧顾龔龚萬万錢钱嚴严湯汤溫温齊齐喬乔龐庞顏颜莊庄聶聂魯鲁嶽岳歐欧關关蘭兰",
    "紀纪畢毕盧卢駱骆藍蓝遊游華华鮑鲍費费繆缪簡简車车項项連连衛卫鄔邬鄧邓歷历勞劳諶谌藺蔺樓楼盤盘",
    "滿满聞闻厲厉陽阳韓韩寶宝鳳凤鐵铁閔闵欒栾榮荣濟济澤泽潔洁瑩莹穎颖麗丽紅红雲云飛飞國国",
    "強强偉伟軍军東东興兴慶庆貴贵發发財财壽寿義义禮礼實实寧宁靜静蓮莲鶯莺鵑鹃嬌娇嬰婴媽妈爺爷",
    "嬸婶兒儿孫孙婦妇師师長长員员書书記记縣县鎮镇學学醫医護护會会計计廠厂處处總总經经",
    "親亲聲声業业雙双靈灵憲宪賢贤鈺钰銘铭錦锦鋒锋璽玺瓊琼璣玑"
);

/// 全半角、简繁归成一种写法的称呼。只用来认“是不是同一个称呼”，不改原写法。
pub(crate) fn normal_name(name: &str) -> String {
    static SIMPLIFIED: LazyLock<HashMap<char, char>> = LazyLock::new(|| {
        let mut chars = TRADITIONAL.chars();
        std::iter::from_fn(|| Some((chars.next()?, chars.next()?))).collect()
    });
    let simple = |c| SIMPLIFIED.get(&c).copied().unwrap_or(c);
    folded(name).chars().map(simple).collect()
}

/// 名字里常见的字。同一个常见字说明不了什么。
const COMMON: &str = concat!(
    "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面",
    "而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实量都两体制机当使点从业本去",
    "把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但",
    "质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式",
    "活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回",
    "则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己",
    "美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空",
    "元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周",
    "王李赵刘陈杨黄吴徐孙朱胡郭何罗郑梁谢宋唐韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶苏魏吕丁任沈姚卢姜崔钟谭陆",
    "汪范金石廖贾夏韦付傅方白邹孟熊秦邱江尹薛闫阎段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤爷奶爸妈哥姐",
    "弟妹叔伯姨舅姑嫂翁婆公父母儿女先生太夫少师傅阿小老大二三四五六七八九"
);

pub(crate) fn is_common(c: char) -> bool {
    COMMON.contains(c) || !('\u{4E00}'..='\u{9FFF}').contains(&c)
}

/// 一本书的分词和关键词：`names` 是事实表里的名称和别名，常用称谓表一起放进去。
///
/// 比对前正文会把全角折成半角，名称也照样折，交出的关键词表只用来查折过的文字。
pub fn lexicon(names: &[&str]) -> Lexicon {
    let names = names.iter().map(|name| folded(name));
    Lexicon::new(names.chain(HONORIFICS.iter().map(|&one| one.to_owned())))
}

/// 认出的称谓是不是撞上了别的词：“社会计划”里的“会计”，“机会长久”里的“会长”。
///
/// 有一个词和它咬着，各占对方一半，就是撞上的。一个词整个包住它（“大会计”），或它正好是几个词，都照算。
/// 前面紧挨着姓的也照算：“刘书记录下这句话”会切出“记录”，宁可多核对。
pub(crate) fn is_accidental(text: &str, hit: TextRange) -> bool {
    let is_honorific = hit.slice(text).is_ok_and(|hit| HONORIFICS.contains(&hit));
    let before = TextRange::new(0, hit.start).slice(text).unwrap_or_default();
    is_honorific
        && !before.ends_with(|c| SURNAMES.contains(c))
        && DICTIONARY.words(text).iter().any(|word| {
            word.start < hit.start && hit.start < word.end && word.end < hit.end
                || hit.start < word.start && word.start < hit.end && hit.end < word.end
        })
}

/// 整个是词典里的一个现成词。
pub(crate) fn worded(text: &str) -> bool {
    text.chars().count() > 1 && DICTIONARY.words(text).len() == 1
}

/// “老张”“大张”这样排行加姓的叫法。词典认得，可是叫的是某一个人。
pub(crate) fn is_ranked_surname(name: &str) -> bool {
    let mut chars = name.chars();
    let (Some(rank), Some(surname), None) = (chars.next(), chars.next(), chars.next()) else {
        return false;
    };
    "大小老阿".contains(rank) && SURNAMES.contains(surname)
}

/// 称呼属于哪一类。看全书的用 [`classify_all`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NameKind<'a> {
    /// 姓加名。只有拿得准不是泛称的（`sure`）能让程序自己合。
    Full {
        surname: &'a str,
        given: &'a str,
        sure: bool,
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
    let listed = |one| HONORIFICS.contains(&one) || CALLINGS.contains(&one);
    listed(name) || listed(bare) || (bare.chars().count() == 1 && SHORT_TITLES.contains(bare))
}

/// 一本书里用过的称呼各属哪一类。
///
/// 单看“文卿”，像是姓文名卿；书里有“鲍文卿”，它就是去了姓的名，那个“文”不是姓。
/// 有没有这样的全名要看遍全书才知道，所以归并一律用这里的结果，不单看一个称呼。
pub(crate) fn classify_all<'a>(
    names: impl Iterator<Item = &'a str>,
) -> HashMap<&'a str, NameKind<'a>> {
    let mut kinds = HashMap::new();
    for name in names {
        kinds.entry(name).or_insert_with(|| classify(name));
    }
    let bare: Vec<&str> = kinds
        .values()
        .filter_map(|kind| match kind {
            NameKind::Full { given, .. } => Some(*given),
            _ => None,
        })
        .collect();
    for given in bare {
        if let Some(kind @ (NameKind::Full { .. } | NameKind::Titled { .. })) = kinds.get_mut(given)
        {
            *kind = NameKind::Other;
        }
    }
    kinds
}

/// 单看这一个称呼。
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
    let office = given.chars().count() == 1 && OFFICES.contains(given);
    let ranked = given.chars().all(|c| RANKS.contains(c));
    let post = given.ends_with(|c| POST_ENDS.contains(c)) && worded(given);
    if is_title(given) || office || ranked || post {
        return NameKind::Titled { surname };
    }
    let ends_titled = HONORIFICS.iter().any(|title| given.ends_with(title))
        || given.ends_with(|c| SHORT_TITLES.contains(c));
    if ends_titled || given.chars().count() > 2 {
        return NameKind::Other;
    }
    // 去掉姓以后整个是一个现成的词（“张法医”），多半是姓加职业，不是名字。
    let sure = !given.ends_with(|c| GENERIC_ENDS.contains(c)) && !worded(name) && !worded(given);
    NameKind::Full {
        surname,
        given,
        sure,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_surname_and_given_name_count_as_a_full_name() {
        assert!(matches!(classify("沈知远"), NameKind::Full { .. }));
        assert!(matches!(classify("诸葛亮"), NameKind::Full { .. }));
        for name in ["张总", "王老爷", "沈先生", "王妈", "张氏", "张局", "李老四"]
        {
            assert!(matches!(classify(name), NameKind::Titled { .. }), "{name}");
        }
        for name in ["三叔", "老爷", "妈", "先生", "大嫂"] {
            assert_eq!(classify(name), NameKind::Title, "{name}");
        }
        for name in ["王厨师", "陈营长", "赵司令员", "孙少校", "李科员"] {
            assert!(matches!(classify(name), NameKind::Titled { .. }), "{name}");
        }
        assert_eq!(classify("他"), NameKind::Pronoun);
        for name in ["知远", "老张", "小王", "阿强"] {
            assert_eq!(classify(name), NameKind::Other, "{name}");
        }
    }

    #[test]
    fn a_title_cut_out_of_other_words_is_an_accident() {
        let accidental = |text: &str, title: &str| {
            let start = text.find(title).unwrap();
            let start = text[..start].chars().count() as u32;
            let end = start + title.chars().count() as u32;
            is_accidental(text, TextRange::new(start, end))
        };
        for (text, title) in [
            ("这是社会计划的一部分。", "会计"),
            ("他从不会计较这些。", "会计"),
            ("孩子会长大成人。", "会长"),
            ("这座城市长大了。", "市长"),
            ("他接连长叹了几声。", "连长"),
        ] {
            assert!(accidental(text, title), "{text}");
        }
        for (text, title) in [
            ("会计回来了。", "会计"),
            ("他去找老会计说话。", "会计"),
            ("刘书记录下了这句话。", "书记"),
            ("李连长长叹一声。", "连长"),
            ("张教授回来了。", "教授"),
        ] {
            assert!(!accidental(text, title), "{text}");
        }
    }
}
