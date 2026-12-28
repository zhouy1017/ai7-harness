//! 读好的值：读稿的模型把原话归成下面固定的几种，程序只拿它们对账，不再去认原话。
//!
//! 出处是 `docs/0.9/research/02-map-extraction.md` 第 3.3 节：模型只填部件，换算和推算归程序。
//! 归不进来的，规范值空着，程序记“没能检查”，那几条按人物交给模型看。
//!
//! 存的时候写成一行字：事实的在 [`Fact::normalized`](super::archive::Fact)，时间的在
//! [`BookTime`](super::archive::BookTime) 的 `from`、`to`。
//!
//! | 哪一类 | 写成 | 例子 |
//! |---|---|---|
//! | 年龄 | 几岁到几岁，约数写成范围 | `17`、`40-49` |
//! | 出生 | 年月日，或者一段 | `1911`、`1911-01..1911-03` |
//! | 生死 | [`Life`] | `死亡` |
//! | 伤病 | 部位、[`Body`] | `左腿\|失去` |
//! | 持有物 | 东西、[`Hold`] | `怀表\|失去` |
//! | 亲属 | 主体是对方的什么人（[`Kin`]）、对方 | `姐夫\|周敏` |
//! | 所在地 | 从大到小 | `上海/闸北/宝山路` |
//! | 身份职务 | 职务，不是眼下的加 [`Tense`] | `教员`、`教员\|曾任` |
//! | 称呼 | 男女、排行 | `女\|2`、`不明\|3` |
//! | 籍贯出身 | [`Root`]、内容 | `籍贯\|绍兴` |
//!
//! 书里自己说前面写错了、这句才对的，最前面加 `更正|`。外貌、知情、别的三类没有规则可对，规范值不拘。

use std::fmt;

use super::archive::Attribute;

/// 固定取值，写出来是中文。
macro_rules! words {
    ($(#[doc = $about:literal])* $name:ident { $($(#[doc = $doc:literal])* $one:ident = $word:literal,)+ }) => {
        $(#[doc = $about])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub enum $name {
            $($(#[doc = $doc])* $one,)+
        }

        impl $name {
            pub const ALL: &[Self] = &[$(Self::$one),+];

            pub fn word(self) -> &'static str {
                match self { $(Self::$one => $word),+ }
            }

            pub fn from_word(word: &str) -> Option<Self> {
                match word { $($word => Some(Self::$one),)+ _ => None }
            }
        }
    };
}

words! {
    /// 生死。说的是写到这里时，这个人怎么样了。
    Life {
        /// 写明了还活着，或者获救、病好了。
        Alive = "在世",
        Dead = "死亡",
        Missing = "失踪",
        /// 别人报的、以为的，书里没有当真写死。
        SaidDead = "传闻已死",
        /// 说破先前的死不是真的：误传、假死、替身。
        NotDead = "原来没死",
    }
}

words! {
    /// 身上这一处怎么样了。
    Body {
        /// 没了，或者好不了了：截肢、失明、瘫痪。
        Lost = "失去",
        /// 伤着、病着，好得了。
        Hurt = "伤病",
        Healed = "痊愈",
        /// 写明了能用：健步如飞，看得清楚。
        Whole = "完好",
    }
}

words! {
    /// 东西怎么样了。
    Hold {
        /// 在他手里：带着、掏出来、正用着、自己收起来了。
        Has = "在手",
        /// 不在他手里了：丢了、被抢、卖了、送人、毁了、交出去。
        Lost = "失去",
        /// 原来那一件又回来了：找到、赎回、修好、还回来。
        Back = "失而复得",
        /// 又有了另外一件同样的。
        Another = "另有一件",
    }
}

words! {
    /// 这个职务是什么时候的。不写就是眼下的。
    Tense {
        Former = "曾任",
        /// 刚换上：升任、当上。
        JustNow = "新任",
        Future = "将任",
        /// 冒充的、化装的。
        Pretended = "冒充",
    }
}

words! {
    /// 籍贯出身说的是哪一样。
    Root {
        Native = "籍贯",
        Birthplace = "出生地",
        /// 家世、成分。
        Family = "家世",
    }
}

words! {
    Sex {
        Male = "男",
        Female = "女",
    }
}

words! {
    /// 主体是对方的什么人。师徒、结拜、干亲不算亲属，不记在这一类。
    Kin {
        Father = "父亲", Mother = "母亲", StepFather = "继父", StepMother = "继母",
        FosterFather = "养父", FosterMother = "养母",
        Son = "儿子", Daughter = "女儿", StepSon = "继子", StepDaughter = "继女",
        FosterSon = "养子", FosterDaughter = "养女",
        ElderBrother = "哥哥", YoungerBrother = "弟弟", ElderSister = "姐姐", YoungerSister = "妹妹",
        /// 分不出长幼的亲兄弟姐妹。
        Brother = "兄弟", Sister = "姐妹",
        ElderCousin = "堂表兄", YoungerCousin = "堂表弟",
        ElderCousinSister = "堂表姐", YoungerCousinSister = "堂表妹",
        Husband = "丈夫", Wife = "妻子", FormerHusband = "前夫", FormerWife = "前妻",
        GrandFather = "祖父", GrandMother = "祖母",
        MothersFather = "外祖父", MothersMother = "外祖母",
        GrandSon = "孙子", GrandDaughter = "孙女",
        DaughtersSon = "外孙", DaughtersDaughter = "外孙女",
        GreatGrandFather = "曾祖父", GreatGrandMother = "曾祖母",
        GreatGrandSon = "曾孙", GreatGrandDaughter = "曾孙女",
        /// 父亲的哥哥、弟弟和他们的妻子。
        FathersElderBrother = "伯父", FathersYoungerBrother = "叔父",
        FathersElderBrothersWife = "伯母", FathersYoungerBrothersWife = "婶母",
        FathersSister = "姑母", FathersSistersHusband = "姑父",
        MothersBrother = "舅父", MothersBrothersWife = "舅母",
        MothersSister = "姨母", MothersSistersHusband = "姨父",
        Nephew = "侄子", Niece = "侄女", SistersSon = "外甥", SistersDaughter = "外甥女",
        WifesFather = "岳父", WifesMother = "岳母", HusbandsFather = "公公", HusbandsMother = "婆婆",
        SonInLaw = "女婿", DaughterInLaw = "儿媳",
        ElderBrothersWife = "嫂子", YoungerBrothersWife = "弟媳",
        ElderSistersHusband = "姐夫", YoungerSistersHusband = "妹夫",
        HusbandsElderBrother = "大伯子", HusbandsYoungerBrother = "小叔子",
        HusbandsElderSister = "大姑子", HusbandsYoungerSister = "小姑子",
        WifesElderBrother = "大舅子", WifesYoungerBrother = "小舅子",
        WifesElderSister = "大姨子", WifesYoungerSister = "小姨子",
        BrothersWives = "妯娌", SistersHusbands = "连襟",
        /// 上面没有的，只分辈分。
        OtherElder = "长辈亲戚", OtherPeer = "平辈亲戚", OtherYounger = "晚辈亲戚",
    }
}

words! {
    /// 一天里的哪一段。
    Part {
        SmallHours = "凌晨", Dawn = "早晨", Morning = "上午", Noon = "中午",
        Afternoon = "下午", Dusk = "傍晚", Evening = "晚上", Midnight = "深夜",
    }
}

words! {
    Unit {
        Hour = "小时",
        Day = "天",
        Month = "个月",
        Year = "年",
    }
}

/// 年月日，没写到的空着：`1937`、`1937-07-07`、`1937-07-07 上午`、`民国26-07`、`农历1937-闰03-08`。
#[derive(Debug, Clone, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Date {
    /// 月和日照农历数。
    pub lunar: bool,
    /// 年号。空着就是公历的年份。换算归程序。
    pub era: Option<String>,
    pub year: i32,
    pub month: Option<u8>,
    /// 闰月。
    pub leap: bool,
    pub day: Option<u8>,
    pub part: Option<Part>,
}

/// 书中时间的一头。两头写法要一样：不能一头是日子，一头是“三天后”。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Moment {
    On(Date),
    /// 从另一处算起，过了多少：`+3天`、`-2年`。后面可以带上从哪一处算起：`+3天@7`，写什么由存的一方定。
    Since {
        count: i32,
        unit: Unit,
        anchor: Option<String>,
    },
}

/// 一条事实读好以后。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Norm {
    /// 书里自己说先前写错了，以这句为准。
    pub corrects: bool,
    pub said: Said,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Said {
    /// 几岁到几岁，两头都算。
    Age(u16, u16),
    Born(Date, Date),
    Life(Life),
    Body(String, Body),
    Hold(String, Hold),
    Kin(Kin, String),
    /// 从大到小。
    Where(Vec<String>),
    Role(String, Option<Tense>),
    Called(Option<Sex>, Option<u8>),
    Root(Root, String),
}

const CORRECTS: &str = "更正|";
const LUNAR: &str = "农历";
const LEAP: &str = "闰";
const UNKNOWN: &str = "不明";

/// 一格里的字：前后不留空白，不许是空的，也不许带分格的记号。
fn cell(text: &str) -> Option<String> {
    let text = text.trim();
    let plain = !text.is_empty() && text != UNKNOWN && !text.contains(['|', '\n']);
    plain.then(|| text.to_owned())
}

impl Norm {
    /// 照这一类的写法认。认不出是 `None`，不猜。
    pub fn parse(attribute: Attribute, text: &str) -> Option<Self> {
        let text = text.trim();
        let (corrects, text) = match text.strip_prefix(CORRECTS) {
            Some(rest) => (true, rest),
            None => (false, text),
        };
        let mut cells = text.split('|');
        let first = cells.next()?.trim();
        let second = cells.next().map(str::trim);
        if cells.next().is_some() {
            return None;
        }
        let one = second.is_none();
        let said = match attribute {
            Attribute::Age if one => {
                let (from, to) = first.split_once('-').unwrap_or((first, first));
                let (from, to) = (number(from)?, number(to)?);
                (from <= to).then_some(Said::Age(from, to))?
            }
            Attribute::Birth if one => {
                let (from, to) = first.split_once("..").unwrap_or((first, first));
                Said::Born(Date::parse(from)?, Date::parse(to)?)
            }
            Attribute::Alive if one => Said::Life(Life::from_word(first)?),
            Attribute::Health => Said::Body(cell(first)?, Body::from_word(second?)?),
            Attribute::Possession => Said::Hold(cell(first)?, Hold::from_word(second?)?),
            Attribute::Kinship => Said::Kin(Kin::from_word(first)?, cell(second?)?),
            Attribute::Whereabouts if one => {
                Said::Where(first.split('/').map(cell).collect::<Option<_>>()?)
            }
            Attribute::Role => {
                let tense = match second {
                    Some(word) => Some(Tense::from_word(word)?),
                    None => None,
                };
                Said::Role(cell(first)?, tense)
            }
            Attribute::Address => {
                let sex = known(first, Sex::from_word)?;
                let rank = known(second?, number)?;
                (sex.is_some() || rank.is_some()).then_some(Said::Called(sex, rank))?
            }
            Attribute::Origin => Said::Root(Root::from_word(first)?, cell(second?)?),
            _ => return None,
        };
        Some(Self { corrects, said })
    }
}

/// “不明”是 `Some(None)`，认不出是 `None`。
fn known<T>(text: &str, read: impl Fn(&str) -> Option<T>) -> Option<Option<T>> {
    if text == UNKNOWN {
        return Some(None);
    }
    read(text).map(Some)
}

/// 只认光是数字的：`parse` 会把“+3”也收下。
fn number<T: std::str::FromStr>(text: &str) -> Option<T> {
    let digits = !text.is_empty() && text.bytes().all(|one| one.is_ascii_digit());
    digits.then(|| text.parse().ok())?
}

impl fmt::Display for Norm {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.corrects {
            f.write_str(CORRECTS)?;
        }
        match &self.said {
            Said::Age(from, to) if from == to => write!(f, "{from}"),
            Said::Age(from, to) => write!(f, "{from}-{to}"),
            Said::Born(from, to) if from == to => write!(f, "{from}"),
            Said::Born(from, to) => write!(f, "{from}..{to}"),
            Said::Life(life) => f.write_str(life.word()),
            Said::Body(part, body) => write!(f, "{part}|{}", body.word()),
            Said::Hold(thing, hold) => write!(f, "{thing}|{}", hold.word()),
            Said::Kin(kin, other) => write!(f, "{}|{other}", kin.word()),
            Said::Where(places) => f.write_str(&places.join("/")),
            Said::Role(role, None) => f.write_str(role),
            Said::Role(role, Some(tense)) => write!(f, "{role}|{}", tense.word()),
            Said::Called(sex, rank) => {
                let sex = sex.map_or(UNKNOWN, Sex::word);
                match rank {
                    Some(rank) => write!(f, "{sex}|{rank}"),
                    None => write!(f, "{sex}|{UNKNOWN}"),
                }
            }
            Said::Root(root, what) => write!(f, "{}|{what}", root.word()),
        }
    }
}

impl Date {
    /// 月、日出了格的（十三月、三十二日）认不出。年号认不认得、这一天到底有没有，由换算的一方查。
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let (text, part) = match text.split_once(' ') {
            Some((day, part)) => (day, Some(Part::from_word(part.trim())?)),
            None => (text, None),
        };
        let (lunar, text) = match text.strip_prefix(LUNAR) {
            Some(rest) => (true, rest),
            None => (false, text),
        };
        let digits = text.find(|c: char| c.is_ascii_digit() || c == '-')?;
        let (era, text) = text.split_at(digits);
        let before = text.starts_with('-');
        let mut cells = text.strip_prefix('-').unwrap_or(text).split('-');
        let year: i32 = number(cells.next()?)?;
        let month = cells.next();
        let leap = month.is_some_and(|one| one.starts_with(LEAP));
        let month: Option<u8> = match month {
            Some(one) => Some(number(one.strip_prefix(LEAP).unwrap_or(one))?),
            None => None,
        };
        let day: Option<u8> = match cells.next() {
            Some(one) => Some(number(one)?),
            None => None,
        };
        let fits = cells.next().is_none()
            && year > 0
            && month.is_none_or(|one| (1..=12).contains(&one))
            && day.is_none_or(|one| (1..=31).contains(&one))
            && (!leap || lunar)
            && (part.is_none() || day.is_some())
            && !(before && !era.is_empty());
        fits.then(|| Self {
            lunar,
            era: (!era.is_empty()).then(|| era.to_owned()),
            year: if before { -year } else { year },
            month,
            leap,
            day,
            part,
        })
    }
}

impl fmt::Display for Date {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.lunar {
            f.write_str(LUNAR)?;
        }
        write!(f, "{}{}", self.era.as_deref().unwrap_or(""), self.year)?;
        if let Some(month) = self.month {
            write!(f, "-{}{month:02}", if self.leap { LEAP } else { "" })?;
        }
        if let Some(day) = self.day {
            write!(f, "-{day:02}")?;
        }
        if let Some(part) = self.part {
            write!(f, " {}", part.word())?;
        }
        Ok(())
    }
}

impl Moment {
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        // 公元前的年份也以减号开头，所以先看有没有单位。
        let (span, anchor) = match text.split_once('@') {
            Some((span, anchor)) => (span, Some(cell(anchor)?)),
            None => (text, None),
        };
        let unit = Unit::ALL.iter().find(|unit| span.ends_with(unit.word()));
        if let (Some(unit), true) = (unit, span.starts_with(['+', '-'])) {
            let digits = &span[1..span.len() - unit.word().len()];
            let count: i32 = number(digits)?;
            return Some(Self::Since {
                count: if span.starts_with('-') { -count } else { count },
                unit: *unit,
                anchor,
            });
        }
        if anchor.is_some() {
            return None;
        }
        Date::parse(text).map(Self::On)
    }
}

impl fmt::Display for Moment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::On(date) => date.fmt(f),
            Self::Since {
                count,
                unit,
                anchor,
            } => {
                write!(f, "{count:+}{}", unit.word())?;
                match anchor {
                    Some(anchor) => write!(f, "@{anchor}"),
                    None => Ok(()),
                }
            }
        }
    }
}
