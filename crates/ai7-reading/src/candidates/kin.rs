//! 亲属辈分：同两个人的关系前后不同；几条关系连起来辈分对不上；长幼成环；同一个人有男有女。

use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
};

use ai7_protocol::work::archive::Attribute;

use super::{
    Reason, Rule, Tier,
    ledger::{Draft, Ledger, Versus},
    network::{Edge, find_loop},
    table::{Entry, Table},
    tuning::{MAX_KIN_STEPS, MAX_LOOPS},
    words::{corrects, has},
};

/// 一个亲属称呼：这个人是对方的什么人。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Term {
    /// 哪一种关系。“堂哥”和“哥哥”是一种，“叔叔”和“舅舅”不是。
    kind: &'static str,
    /// 比对方高几辈。
    up: i64,
    male: Option<bool>,
    /// 同辈里排在对方前面，还是后面。嫂子、姐夫照她丈夫、他妻子排，不是说年纪大。
    elder: Option<bool>,
    /// 表哥、表妹这些：可以成亲。
    cousin: bool,
    /// 有两种意思的，另一种是哪一类：“小叔”是父亲的弟弟，也是丈夫的弟弟。那一种都是平辈。
    or: Option<&'static str>,
}

type Row = (
    &'static [&'static str],
    &'static str,
    i64,
    Option<bool>,
    Option<bool>,
);
const MALE: Option<bool> = Some(true);
const FEMALE: Option<bool> = Some(false);

/// 句尾对上几个的，认最长的那个。
const TERMS: &[Row] = &[
    (&["高祖父"], "高祖", 4, MALE, None),
    (&["高祖母"], "高祖", 4, FEMALE, None),
    (
        &[
            "曾祖父",
            "太祖父",
            "太爷爷",
            "太公",
            "太姥爷",
            "太外公",
            "外曾祖父",
            "曾外祖父",
        ],
        "曾祖",
        3,
        MALE,
        None,
    ),
    (
        &[
            "曾祖母",
            "太祖母",
            "太奶奶",
            "祖奶奶",
            "太婆",
            "太姥姥",
            "太外婆",
            "外曾祖母",
            "曾外祖母",
        ],
        "曾祖",
        3,
        FEMALE,
        None,
    ),
    (&["外祖父", "外公", "姥爷"], "外祖父", 2, MALE, None),
    (&["外祖母", "外婆", "姥姥"], "外祖母", 2, FEMALE, None),
    (&["祖父", "爷爷"], "祖父", 2, MALE, None),
    (&["祖母", "奶奶"], "祖母", 2, FEMALE, None),
    (&["玄孙女"], "玄孙", -4, FEMALE, None),
    (&["玄孙"], "玄孙", -4, MALE, None),
    (
        &[
            "曾孙女",
            "重孙女",
            "曾外孙女",
            "重外孙女",
            "外曾孙女",
            "外重孙女",
        ],
        "曾孙",
        -3,
        FEMALE,
        None,
    ),
    (
        &[
            "曾孙",
            "曾孙子",
            "重孙",
            "重孙子",
            "曾外孙",
            "重外孙",
            "外曾孙",
            "外重孙",
        ],
        "曾孙",
        -3,
        MALE,
        None,
    ),
    (&["外孙女"], "外孙", -2, FEMALE, None),
    (&["外孙", "外孙子"], "外孙", -2, MALE, None),
    (&["孙女"], "孙", -2, FEMALE, None),
    (&["孙子", "孙儿"], "孙", -2, MALE, None),
    (&["岳父", "丈人"], "岳父", 1, MALE, None),
    (&["岳母", "丈母娘"], "岳母", 1, FEMALE, None),
    (&["公公"], "公公", 1, MALE, None),
    (&["婆婆"], "婆婆", 1, FEMALE, None),
    (&["姑父", "姑丈"], "姑父", 1, MALE, None),
    (&["姨父", "姨丈"], "姨父", 1, MALE, None),
    (&["伯母", "伯娘", "大妈"], "伯母", 1, FEMALE, None),
    (
        &["婶婶", "婶母", "婶子", "婶娘", "叔母", "婶"],
        "婶",
        1,
        FEMALE,
        None,
    ),
    (&["舅母", "舅妈", "舅娘"], "舅母", 1, FEMALE, None),
    (&["伯父", "伯伯", "大伯"], "伯", 1, MALE, None),
    (&["叔叔", "叔父", "小叔", "叔"], "叔", 1, MALE, None),
    (&["舅舅", "舅父", "舅"], "舅", 1, MALE, None),
    (
        &["姑姑", "姑母", "姑妈", "大姑", "小姑"],
        "姑",
        1,
        FEMALE,
        None,
    ),
    (&["姨妈", "姨母", "阿姨", "姨"], "姨", 1, FEMALE, None),
    (&["女婿"], "女婿", -1, MALE, None),
    (&["儿媳妇", "儿媳"], "儿媳", -1, FEMALE, None),
    (&["外甥女"], "外甥", -1, FEMALE, None),
    (&["外甥", "外甥儿"], "外甥", -1, MALE, None),
    (&["侄女"], "侄", -1, FEMALE, None),
    (&["侄子", "侄儿"], "侄", -1, MALE, None),
    (&["嫂子", "嫂嫂", "嫂"], "嫂", 0, FEMALE, Some(true)),
    (&["弟媳妇", "弟媳", "弟妹"], "弟媳", 0, FEMALE, Some(false)),
    (&["姐夫"], "姐夫", 0, MALE, Some(true)),
    (&["妹夫"], "妹夫", 0, MALE, Some(false)),
    (&["大伯子", "夫兄"], "夫兄姐", 0, MALE, Some(true)),
    (&["大姑子", "夫姐"], "夫兄姐", 0, FEMALE, Some(true)),
    (&["小叔子", "夫弟"], "夫弟妹", 0, MALE, Some(false)),
    (&["小姑子", "夫妹"], "夫弟妹", 0, FEMALE, Some(false)),
    (
        &["大舅子", "大舅哥", "内兄", "妻兄", "舅兄"],
        "妻兄姐",
        0,
        MALE,
        Some(true),
    ),
    (&["大姨子", "妻姐", "姨姐"], "妻兄姐", 0, FEMALE, Some(true)),
    (&["小舅子", "内弟", "妻弟"], "妻弟妹", 0, MALE, Some(false)),
    (
        &["小姨子", "内妹", "妻妹", "姨妹"],
        "妻弟妹",
        0,
        FEMALE,
        Some(false),
    ),
    // 妻子的哥哥或者弟弟，见 [`TWO_WAYS`]。
    (&["妻舅"], "妻兄姐", 0, MALE, None),
    (&["丈夫", "老公", "夫君"], "配偶", 0, MALE, None),
    (
        &["妻子", "老婆", "太太", "夫人", "妻"],
        "配偶",
        0,
        FEMALE,
        None,
    ),
    // 两个人一起说的，分不出说的是哪一个。
    (
        &["爱人", "配偶", "夫妻", "夫妇", "两口子"],
        "配偶",
        0,
        None,
        None,
    ),
    (&["兄妹", "姐弟"], "同胞", 0, None, None),
    // “兄弟”也是弟弟的口头说法，不分长幼。
    (&["兄弟", "弟兄"], "同胞", 0, MALE, None),
    (&["姐妹", "姊妹"], "同胞", 0, FEMALE, None),
    (&["哥哥", "兄长", "哥", "兄"], "哥", 0, MALE, Some(true)),
    (&["姐姐", "姐"], "姐", 0, FEMALE, Some(true)),
    (&["弟弟", "弟"], "弟", 0, MALE, Some(false)),
    (&["妹妹", "妹"], "妹", 0, FEMALE, Some(false)),
    (
        &["父亲", "爸爸", "爹爹", "继父", "养父", "父", "爸", "爹"],
        "父",
        1,
        MALE,
        None,
    ),
    (
        &["母亲", "妈妈", "亲娘", "继母", "养母", "母", "妈", "娘"],
        "母",
        1,
        FEMALE,
        None,
    ),
    (
        &["儿子", "长子", "次子", "三子", "幼子", "独子", "养子"],
        "子",
        -1,
        MALE,
        None,
    ),
    (
        &[
            "女儿", "长女", "次女", "三女", "幼女", "独女", "养女", "闺女",
        ],
        "女",
        -1,
        FEMALE,
        None,
    ),
];

/// 有两种意思的几个称呼，另一种是丈夫、妻子的哪一类平辈。
const TWO_WAYS: &[(&str, &str)] = &[
    ("大伯", "夫兄姐"),
    ("大姑", "夫兄姐"),
    ("小叔", "夫弟妹"),
    ("小姑", "夫弟妹"),
    ("大舅", "妻兄姐"),
    ("大姨", "妻兄姐"),
    ("小舅", "妻弟妹"),
    ("小姨", "妻弟妹"),
    ("妻舅", "妻弟妹"),
];

/// 哪一类，反过来对方可以是这个人的哪几类。
///
/// 平辈的姻亲不止一种：“嫂子”是哥哥的妻子，也是丈夫的嫂子（她叫对方弟媳）、妻子的嫂子（她叫对方妹夫），“姐夫”一样；
/// 跟着丈夫、妻子叫的，对方也可以是弟弟、妹妹。
const CLASSES: &[(&[&str], &str, &[&str])] = &[
    (&["高祖"], "高祖", &["玄孙"]),
    (&["玄孙"], "玄孙", &["高祖"]),
    (&["曾祖"], "曾祖", &["曾孙"]),
    (&["曾孙"], "曾孙", &["曾祖"]),
    (&["祖父", "祖母"], "祖", &["孙"]),
    (&["孙"], "孙", &["祖"]),
    (&["外祖父", "外祖母"], "外祖", &["外孙"]),
    (&["外孙"], "外孙", &["外祖"]),
    (&["父", "母"], "父母", &["子女"]),
    (&["子", "女"], "子女", &["父母"]),
    (&["岳父", "岳母"], "岳父母", &["女婿"]),
    (&["女婿"], "女婿", &["岳父母"]),
    (&["公公", "婆婆"], "公婆", &["儿媳"]),
    (&["儿媳"], "儿媳", &["公婆"]),
    (&["伯", "叔", "姑", "伯母", "婶", "姑父"], "伯叔姑", &["侄"]),
    (&["侄"], "侄", &["伯叔姑"]),
    (&["舅", "姨", "舅母", "姨父"], "舅姨", &["外甥"]),
    (&["外甥"], "外甥", &["舅姨"]),
    (&["配偶"], "配偶", &["配偶"]),
    (
        &["同胞", "哥", "姐", "弟", "妹"],
        "同胞",
        &["同胞", "嫂", "弟媳", "姐夫", "妹夫"],
    ),
    (&["嫂"], "嫂", &["夫弟妹", "弟媳", "妹夫", "同胞"]),
    (&["弟媳"], "弟媳", &["夫兄姐", "嫂", "姐夫", "同胞"]),
    (&["姐夫"], "姐夫", &["妻弟妹", "妹夫", "弟媳", "同胞"]),
    (&["妹夫"], "妹夫", &["妻兄姐", "姐夫", "嫂", "同胞"]),
    (&["夫弟妹"], "夫弟妹", &["嫂"]),
    (&["夫兄姐"], "夫兄姐", &["弟媳"]),
    (&["妻弟妹"], "妻弟妹", &["姐夫"]),
    (&["妻兄姐"], "妻兄姐", &["妹夫"]),
];

/// 前面有这些字的不是亲属：师父、徒弟、干爹、义兄、学姐、教母、把兄弟。
const NOT_KIN: &str = "师徒义干学教神把拜盟契";
/// 末几个字像亲属，说的是别人，或者说不准是哪一种。
const NOT_THESE: &[&str] = &[
    "小姐",
    "子弟",
    "姑娘",
    "新娘",
    "伴娘",
    "老板娘",
    "大娘",
    "奶娘",
    "厨娘",
    "姨娘",
    "奶妈",
    "乳母",
    "父母",
    "老公公",
    "老婆婆",
    "老太婆",
    "老太公",
    "老太太",
    "姨太太",
    "房东太太",
    "老夫人",
    "少奶奶",
    "姑奶奶",
    "老爷爷",
    "老奶奶",
    "亲家母",
    "孙女婿",
    "侄女婿",
    "甥女婿",
];

impl Term {
    fn classes(self) -> impl Iterator<Item = (&'static str, &'static [&'static str])> {
        let of = |kind: &'static str| {
            let row = CLASSES.iter().find(|row| row.0.contains(&kind));
            row.map(|row| (row.1, row.2))
        };
        of(self.kind).into_iter().chain(self.or.and_then(of))
    }

    /// 同一个人对同一个人的两种说法，是不是一回事。
    fn same(self, other: Self) -> bool {
        fn fits(one: Option<bool>, other: Option<bool>) -> bool {
            one.is_none() || other.is_none() || one == other
        }
        // “兄弟”和“哥哥”、“夫妻”和“丈夫”。
        let plain = |term: Self| ["同胞", "配偶"].contains(&term.kind);
        let shared = || {
            self.classes()
                .any(|one| other.classes().any(|two| one.0 == two.0))
        };
        // “小叔”也可以是“小叔子”；“小舅”和“妻舅”都可以是妻子的弟弟。
        let or = |one: Self, two: Self| {
            let other = [Some(two.kind), two.or];
            one.or.is_some() && other.contains(&one.or) && fits(one.male, two.male)
        };
        let married =
            |one: Self, two: Self| one.cousin && two.kind == "配偶" && fits(one.male, two.male);
        self.kind == other.kind
            || married(self, other)
            || married(other, self)
            || or(self, other)
            || or(other, self)
            || (plain(self) || plain(other))
                && shared()
                && fits(self.male, other.male)
                && fits(self.elder, other.elder)
    }

    /// 甲是乙的这个，乙是甲的那个，说得通。
    fn answers(self, other: Self) -> bool {
        let mut all = self.classes();
        let known = all.any(|one| other.classes().any(|two| one.1.contains(&two.0)));
        let alike = |one: Option<bool>, other: Option<bool>| one.is_some() && one == other;
        let couple = [self, other].map(|one| one.kind == "配偶");
        let married = couple == [true, false] && other.cousin
            || couple == [false, true] && self.cousin
            || known;
        married
            && !alike(self.elder, other.elder)
            && !(couple.contains(&true) && alike(self.male, other.male))
    }

    /// 高这么几辈，说不说得通。
    fn allows(self, up: i64) -> bool {
        self.up == up || self.or.is_some() && up == 0
    }
}

/// 句尾的亲属称呼，不管是不是真的亲属；和它前面的话。
fn suffix(text: &str) -> Option<(&str, Term)> {
    let longest = |text: &str| {
        let words = TERMS
            .iter()
            .flat_map(|row| row.0.iter().map(move |word| (*word, row)));
        words
            .filter(|(word, _)| text.ends_with(word))
            .max_by_key(|(word, _)| word.len())
    };
    let (mut word, mut row) = longest(text)?;
    let mut text = text;
    // “侄女儿”“外孙儿”是侄女、外孙，不是女儿、孙儿。
    if let Some(bare) = text.strip_suffix('儿')
        && let Some(found) = longest(bare)
        && found.0.len() + '儿'.len_utf8() > word.len()
    {
        (word, row, text) = (found.0, found.1, bare);
    }
    let or = TWO_WAYS
        .iter()
        .find(|one| one.0.ends_with(word) && text.ends_with(one.0))
        .map(|one| one.1);
    let &(_, kind, up, male, elder) = row;
    let before = &text[..text.len() - word.len()];
    let sibling = ["同胞", "哥", "姐", "弟", "妹"].contains(&kind);
    let term = Term {
        kind,
        up,
        male,
        elder,
        cousin: sibling && before.ends_with('表'),
        or,
    };
    Some((before, term))
}

/// 句尾的亲属称呼。
fn ending(text: &str) -> Option<Term> {
    let (before, term) = suffix(text)?;
    let other = before.ends_with(|c| NOT_KIN.contains(c));
    let known = !other && !NOT_THESE.iter().any(|word| text.ends_with(word));
    known.then_some(term)
}

/// 一句亲属的话说的是谁是谁的什么人。
struct Relation {
    term: Term,
    /// “父亲是周老爷”：说的是对方是这个人的什么人。
    reversed: bool,
}

/// 把“周敏的父亲”连到人上的字。
const LINKS: [char; 4] = ['是', '叫', '为', ':'];
/// “其实是周敏的父亲”“先前说错了，是周敏的父亲”：“是”前面这些不是称呼，要看后面。
const LEADING: &[&str] = &[
    "其实",
    "原来",
    "确实",
    "实际",
    "实际上",
    "应",
    "应该",
    "应当",
    "就",
    "正",
    "才",
    "也",
    "都",
    "还",
    "他",
    "她",
    "错",
    "错了",
    "误",
    "岔了",
    "混了",
];

fn relation(said: &str) -> Option<Relation> {
    let said = said
        .trim_start_matches(LINKS)
        .trim_end_matches(['之', '一', ':']);
    let straight = |text: &str| {
        ending(text).map(|term| Relation {
            term,
            reversed: false,
        })
    };
    let Some((at, link)) = said.char_indices().find(|one| LINKS.contains(&one.1)) else {
        return straight(said);
    };
    let (before, after) = (&said[..at], &said[at + link.len_utf8()..]);
    if let Some(term) = ending(before) {
        return Some(Relation {
            term,
            reversed: true,
        });
    }
    // “周老爷是周敏的父亲”说不准这一条记的是哪一个，不猜。
    let leading = LEADING.iter().any(|word| before.ends_with(word));
    leading.then(|| straight(after.trim_start_matches(LINKS)))?
}

/// 一条已经知道两头是谁的关系：`person` 是 `other` 的 `term`。
#[derive(Clone, Copy)]
struct Tie {
    at: usize,
    person: usize,
    other: usize,
    term: Term,
}

pub(super) fn check(table: &Table, ledger: &mut Ledger) {
    let mut ties: Vec<Tie> = Vec::new();
    let mut told: Vec<Tie> = Vec::new();
    let mut sexes: BTreeMap<usize, Sexes> = BTreeMap::new();
    for (at, entry) in table.entries.iter().enumerate() {
        let Some(fact) = entry.fact() else {
            continue;
        };
        let person = entry.who[0];
        if fact.attribute == Attribute::Address {
            if let Some(male) = called(entry) {
                let all = sexes.entry(person).or_default();
                all.add(entry.narrated, at, male);
            }
            continue;
        }
        if fact.attribute != Attribute::Kinship {
            continue;
        }
        let Some(Relation { term, reversed }) = relation(&entry.said) else {
            ledger.skip(Rule::Kin, Reason::Value, at);
            continue;
        };
        if let (Some(male), false) = (term.male, reversed) {
            let all = sexes.entry(person).or_default();
            all.add(entry.narrated, at, male);
        }
        match entry.other {
            Some(other) if other != person => {
                let (person, other) = if reversed {
                    (other, person)
                } else {
                    (person, other)
                };
                let list = if entry.narrated { &mut ties } else { &mut told };
                list.push(Tie {
                    at,
                    person,
                    other,
                    term,
                });
            }
            _ => ledger.skip(Rule::Kin, Reason::NoOther, at),
        }
    }
    let settled = pairs(table, ledger, &ties, &told);
    let ties: Vec<Tie> = ties
        .into_iter()
        .filter(|tie| settled.contains(&tie.at))
        .collect();
    // 嘴里说的不进关系图，等叙述里的全连好了再拿来比。
    told.retain(|tie| !ledger.is_hung(Rule::Kin, tie.at));
    generations(table, ledger, &ties, &told);
    seniority(table, ledger, &ties, &told);
    for (person, facts) in &sexes {
        sex(table, ledger, *person, facts);
    }
}

/// 同两个人之间，从同一头写的同一种说法。
struct Form<'t> {
    tie: Tie,
    /// 各是哪几条，照稿中先后。
    all: Vec<usize>,
    tag: &'t str,
}

/// 说的是同两个人，不管从哪一头写的，合得上。
fn agree(one: &Tie, other: &Tie) -> bool {
    if one.person == other.person {
        one.term.same(other.term)
    } else {
        one.term.answers(other.term)
    }
}

/// 两个人之间说过的几种关系。
#[derive(Default)]
struct Couple<'t> {
    forms: BTreeMap<(usize, Term), Form<'t>>,
    told: Vec<Tie>,
    /// 书里自己更正过的，以最后一次更正为准。
    corrected: Option<Tie>,
}

impl<'t> Couple<'t> {
    fn add(&mut self, table: &'t Table, tie: &Tie) {
        let tag = table.entries[tie.at].tag.as_str();
        let form = self.forms.entry((tie.person, tie.term)).or_insert(Form {
            tie: *tie,
            all: Vec::new(),
            tag,
        });
        form.all.push(tie.at);
        form.tag = form.tag.min(tag);
    }

    /// 更正以前、和更正合不上的旧说法不再对。
    fn superseded(&self, tie: &Tie) -> bool {
        let corrected = self.corrected.as_ref();
        corrected.is_some_and(|corrected| tie.at < corrected.at && !agree(tie, corrected))
    }

    /// 有几条和这种说法合得上。
    fn support(&self, one: &Form) -> usize {
        let same = self.forms.values().filter(|two| agree(&one.tie, &two.tie));
        same.map(|two| two.all.len()).sum()
    }

    fn at_peace(&self) -> bool {
        let mut all = self.forms.values();
        all.all(|one| self.forms.values().all(|two| agree(&one.tie, &two.tie)))
    }
}

/// 同两个人的关系，合得上的最多的那种作参照。给出留下来的那些，后面再连起来看。
///
/// “兄弟”和“哥哥”“弟弟”都合得上，“哥哥”和“弟弟”合不上：所以一种一种往里添，和已经留下的哪一种合不上就挂出来。
/// 一样多时，看从没有争议的那些推出来的辈分合哪一种；还分不出，取指纹最小的。
fn pairs(table: &Table, ledger: &mut Ledger, ties: &[Tie], told: &[Tie]) -> BTreeSet<usize> {
    let mut couples: BTreeMap<(usize, usize), Couple> = BTreeMap::new();
    let both = |tie: &Tie| (tie.person.min(tie.other), tie.person.max(tie.other));
    for tie in ties {
        let fact = table.entries[tie.at].fact();
        let couple = couples.entry(both(tie)).or_default();
        if fact.is_some_and(|fact| corrects(&fact.value)) {
            couple.corrected = Some(*tie);
        }
    }
    for tie in ties.iter().chain(told) {
        let Some(couple) = couples.get_mut(&both(tie)) else {
            continue;
        };
        if couple.superseded(tie) {
            ledger.skip(Rule::Kin, Reason::Corrected, tie.at);
        } else if table.entries[tie.at].narrated {
            couple.add(table, tie);
        } else {
            couple.told.push(*tie);
        }
    }
    let peaceful = |tie: &&Tie| {
        let couple = &couples[&both(tie)];
        !couple.superseded(tie) && couple.at_peace()
    };
    let mut tree = Tree::new(ties.iter().filter(peaceful));
    let mut settled = BTreeSet::new();
    for couple in couples.values() {
        let mut order: Vec<(bool, Reverse<usize>, bool, &Form)> = couple
            .forms
            .values()
            .map(|form| {
                let corrected = couple.corrected.as_ref();
                let first = corrected.is_some_and(|tie| form.all.contains(&tie.at));
                let support = Reverse(couple.support(form));
                (!first, support, tree.denies(&form.tie), form)
            })
            .collect();
        order.sort_by_key(|one| (one.0, one.1, one.2, one.3.tag));
        let mut kept: Vec<(Reverse<usize>, &Form)> = Vec::new();
        let mut hung: Vec<(usize, &Form, Option<Vec<usize>>)> = Vec::new();
        for (_, support, denied, form) in order {
            let Some(&(more, against)) = kept.iter().find(|one| !agree(&one.1.tie, &form.tie))
            else {
                kept.push((support, form));
                continue;
            };
            // 一样多，是靠别的几条推出来的辈分才分出来的，就拿那几条对照。
            let path = (denied && more == support).then(|| tree.path(&form.tie));
            let path = path.flatten();
            hung.extend(form.all.iter().map(|&at| (at, against, path.clone())));
        }
        for tie in &couple.told {
            let against = kept.iter().find(|one| !agree(&one.1.tie, tie));
            hung.extend(against.map(|one| (tie.at, one.1, None)));
        }
        let all: Vec<usize> = kept.iter().flat_map(|one| &one.1.all).copied().collect();
        settled.extend(&all);
        let side = ledger.side(all);
        for (at, against, path) in hung {
            if let Some(path) = path {
                broken(table, ledger, at, path, vec![side]);
                continue;
            }
            let first = against.all[0];
            let note = format!(
                "同两个人的关系有两种说法：“{}”和“{}”。",
                table.entries[at].name(),
                table.entries[first].name()
            );
            ledger.hang_one(Rule::Kin, at, vec![first], vec![side], note, &[]);
        }
    }
    settled
}

/// 谁比谁高几辈连起来算，后来的一条和前面连出来的对不上就出一条。
///
/// 有两种意思的（“小叔”）不拿来推别人的辈分，嘴里说的也不拿来推，只看和推出来的合不合。
fn generations(table: &Table, ledger: &mut Ledger, ties: &[Tie], told: &[Tie]) {
    let mut tree = Tree::new(ties.iter());
    for tie in ties.iter().chain(told) {
        if !tree.denies(tie) {
            continue;
        }
        match tree.path(tie) {
            Some(path) => broken(table, ledger, tie.at, path, Vec::new()),
            None => ledger.skip(Rule::Kin, Reason::TooFar, tie.at),
        }
    }
}

fn broken(table: &Table, ledger: &mut Ledger, item: usize, path: Vec<usize>, side: Vec<usize>) {
    let note = format!(
        "“{}”和这几条连起来辈分对不上：{}。",
        table.entries[item].name(),
        names(table, &path)
    );
    ledger.hang_one(Rule::Kin, item, path, side, note, &[]);
}

/// 几条关系连起来，各比谁高几辈。
struct Tree {
    roots: HashMap<usize, (usize, i64)>,
    forest: Forest,
}

impl Tree {
    fn new<'a>(ties: impl Iterator<Item = &'a Tie>) -> Self {
        let mut near: BTreeMap<usize, Vec<(usize, usize)>> = BTreeMap::new();
        let mut roots: HashMap<usize, (usize, i64)> = HashMap::new();
        for tie in ties.filter(|tie| tie.term.or.is_none()) {
            let (one, up) = root(&mut roots, tie.person);
            let (other, down) = root(&mut roots, tie.other);
            if one != other {
                roots.insert(one, (other, tie.term.up + down - up));
                let mut link = |from: usize, to: usize| {
                    near.entry(from).or_default().push((to, tie.at));
                };
                link(tie.person, tie.other);
                link(tie.other, tie.person);
            }
        }
        Self {
            roots,
            forest: Forest::new(&near),
        }
    }

    /// 连得到一起，推出来的辈分却不是这么说的。
    fn denies(&mut self, tie: &Tie) -> bool {
        let (one, up) = root(&mut self.roots, tie.person);
        let (other, down) = root(&mut self.roots, tie.other);
        one == other && !tie.term.allows(up - down)
    }

    fn path(&self, tie: &Tie) -> Option<Vec<usize>> {
        self.forest.path(tie.person, tie.other)
    }
}

fn names(table: &Table, all: &[usize]) -> String {
    let all: Vec<String> = all
        .iter()
        .map(|&at| format!("“{}”", table.entries[at].name()))
        .collect();
    all.join("、")
}

/// 这个人归在谁名下，比他高几辈。
fn root(roots: &mut HashMap<usize, (usize, i64)>, person: usize) -> (usize, i64) {
    let mut steps = Vec::new();
    let (mut at, mut up) = (person, 0);
    while let Some(&(next, more)) = roots.get(&at) {
        steps.push((at, up));
        at = next;
        up += more;
    }
    // 走过的都直接归到最上面，下次一步就到。
    for (step, before) in steps {
        roots.insert(step, (at, up - before));
    }
    (at, up)
}

/// 连成的几棵树：每个人往上是谁、靠哪一条、在第几层。
struct Forest(HashMap<usize, (usize, usize, usize)>);

impl Forest {
    fn new(near: &BTreeMap<usize, Vec<(usize, usize)>>) -> Self {
        let mut above = HashMap::new();
        for &start in near.keys() {
            if above.contains_key(&start) {
                continue;
            }
            above.insert(start, (start, usize::MAX, 0));
            let mut waiting = VecDeque::from([(start, 0)]);
            while let Some((person, level)) = waiting.pop_front() {
                for &(next, tie) in &near[&person] {
                    above.entry(next).or_insert_with(|| {
                        waiting.push_back((next, level + 1));
                        (person, tie, level + 1)
                    });
                }
            }
        }
        Self(above)
    }

    /// 从一个人连到另一个人要经过哪几条关系。太远的不找了。
    fn path(&self, one: usize, other: usize) -> Option<Vec<usize>> {
        let (mut one, mut other) = (one, other);
        let mut found = Vec::new();
        while one != other {
            if found.len() == MAX_KIN_STEPS {
                return None;
            }
            // 哪个在下面就从哪个往上走一步。
            if self.0.get(&one)?.2 < self.0.get(&other)?.2 {
                (one, other) = (other, one);
            }
            let (next, tie, _) = self.0[&one];
            found.push(tie);
            one = next;
        }
        Some(found)
    }
}

/// 谁大、谁小、是哪一条说的。
fn elders(ledger: &Ledger, ties: &[Tie]) -> Vec<(usize, usize, usize)> {
    ties.iter()
        .filter(|tie| !ledger.is_hung(Rule::Kin, tie.at))
        // 只有哥哥姐姐、弟弟妹妹说的是年纪大小。
        .filter(|tie| ["哥", "姐", "弟", "妹"].contains(&tie.term.kind))
        .filter_map(|tie| match tie.term.elder? {
            true => Some((tie.person, tie.other, tie.at)),
            false => Some((tie.other, tie.person, tie.at)),
        })
        .collect()
}

/// 甲是乙的哥哥、乙是丙的哥哥、丙又是甲的哥哥。
fn seniority(table: &Table, ledger: &mut Ledger, ties: &[Tie], told: &[Tie]) {
    let mut near: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let ordered = elders(ledger, ties);
    for (nth, &(elder, younger, _)) in ordered.iter().enumerate() {
        near.entry(elder).or_default().push(nth);
        near.entry(younger).or_default().push(nth);
    }
    let mut seen: HashMap<usize, usize> = HashMap::new();
    for &start in near.keys() {
        if seen.contains_key(&start) {
            continue;
        }
        seen.insert(start, 0);
        let mut waiting = VecDeque::from([start]);
        let mut used = BTreeSet::new();
        let mut count = 1;
        while let Some(person) = waiting.pop_front() {
            for &nth in &near[&person] {
                used.insert(nth);
                let (elder, younger, _) = ordered[nth];
                for next in [elder, younger] {
                    seen.entry(next).or_insert_with(|| {
                        waiting.push_back(next);
                        count += 1;
                        count - 1
                    });
                }
            }
        }
        // 大的出生早：至多比小的早到差一天。
        let mut edges: Vec<Edge<usize>> = used
            .iter()
            .map(|&nth| {
                let (elder, younger, at) = ordered[nth];
                Edge {
                    from: seen[&younger],
                    to: seen[&elder],
                    weight: -1,
                    why: at,
                }
            })
            .collect();
        let mut rounds = 0;
        while let Some(mut found) = find_loop(count, &edges) {
            if rounds == MAX_LOOPS {
                ledger.unfinished.insert(Rule::Kin);
                break;
            }
            rounds += 1;
            found.sort_by_key(|&at| &table.entries[at].tag);
            let Some(item) = found.pop() else {
                break;
            };
            edges.retain(|edge| edge.why != item);
            circle(table, ledger, item, found);
        }
    }
    // 嘴里说他大的，叙述连起来却是他小。
    let mut younger: BTreeMap<usize, Vec<(usize, usize)>> = BTreeMap::new();
    for (elder, small, at) in elders(ledger, ties) {
        younger.entry(elder).or_default().push((small, at));
    }
    let mut below: HashMap<usize, Below> = HashMap::new();
    for (elder, small, at) in elders(ledger, told) {
        let all = below
            .entry(small)
            .or_insert_with(|| Below::new(&younger, small));
        match all.path(elder) {
            Some(path) => circle(table, ledger, at, path),
            None if all.more => ledger.skip(Rule::Kin, Reason::TooFar, at),
            None => {}
        }
    }
}

fn circle(table: &Table, ledger: &mut Ledger, item: usize, rest: Vec<usize>) {
    let note = format!(
        "“{}”和这几条连起来，长幼转了一圈：{}。",
        table.entries[item].name(),
        names(table, &rest)
    );
    ledger.hang_one(Rule::Kin, item, rest, Vec::new(), note, &[]);
}

/// 比一个人小的有哪些，各是从谁、靠哪一条连过来的。
struct Below {
    from: HashMap<usize, (usize, usize)>,
    start: usize,
    /// 太远的没再往下找。
    more: bool,
}

impl Below {
    fn new(younger: &BTreeMap<usize, Vec<(usize, usize)>>, start: usize) -> Self {
        let mut from = HashMap::new();
        let mut waiting = VecDeque::from([(start, 0)]);
        let mut more = false;
        while let Some((person, steps)) = waiting.pop_front() {
            for &(next, at) in younger.get(&person).into_iter().flatten() {
                if next == start || from.contains_key(&next) {
                    continue;
                }
                if steps == MAX_KIN_STEPS {
                    more = true;
                    break;
                }
                from.insert(next, (person, at));
                waiting.push_back((next, steps + 1));
            }
        }
        Self { from, start, more }
    }

    fn path(&self, person: usize) -> Option<Vec<usize>> {
        let mut found = Vec::new();
        let mut person = person;
        while person != self.start {
            let &(next, at) = self.from.get(&person)?;
            found.push(at);
            person = next;
        }
        Some(found)
    }
}

/// 管他叫什么，听得出是男是女。
fn called(entry: &Entry) -> Option<bool> {
    let said = entry.said.as_str();
    // “先生”“同志”男女都叫；“老板娘”“姑爷”以最后几个字为准。
    let male = ["大爷", "老爷", "少爷", "公子", "大叔", "姑爷", "爷爷"];
    let female = [
        "小姐",
        "女士",
        "姑娘",
        "大娘",
        "大婶",
        "大嫂",
        "老板娘",
        "丫头",
    ];
    let ends = |words: &[&str]| words.iter().any(|word| said.ends_with(word));
    if ends(&female) {
        Some(false)
    } else if ends(&male) {
        Some(true)
    } else {
        // 师兄、干爹不是亲属，男女还是听得出；“徒弟”“子弟”听不出。
        let (_, term) = suffix(said).filter(|_| !ends(&["徒弟", "子弟"]))?;
        term.male
    }
}

/// 说到男女的，各是哪一条、是不是男的。
#[derive(Default)]
struct Sexes {
    narrated: Vec<(usize, bool)>,
    told: Vec<(usize, bool)>,
}

impl Sexes {
    fn add(&mut self, narrated: bool, at: usize, male: bool) {
        let list = if narrated {
            &mut self.narrated
        } else {
            &mut self.told
        };
        list.push((at, male));
    }
}

/// 说男说女都有的，整个人出一条，少的那一边挂出来。嘴里说的和叙述对。
fn sex(table: &Table, ledger: &mut Ledger, person: usize, Sexes { narrated, told }: &Sexes) {
    let facts = narrated;
    let of = |male: bool| -> Vec<usize> {
        facts
            .iter()
            .filter(|one| one.1 == male)
            .map(|one| one.0)
            .collect()
    };
    let tag = |all: &[usize]| all.iter().map(|&at| &table.entries[at].tag).min().cloned();
    let disguised = |at: &usize| {
        table.entries[*at]
            .fact()
            .is_some_and(|fact| has(&fact.value, &["扮", "装"]))
    };
    let (men, women) = (of(true), of(false));
    if men.iter().chain(&women).any(disguised) {
        return;
    }
    if men.is_empty() || women.is_empty() {
        let known = !men.is_empty();
        let all = if known { men } else { women };
        let Some(&first) = all.first() else {
            return;
        };
        let side = ledger.side(all);
        for (at, male) in told {
            if *male == known || disguised(at) || ledger.is_hung(Rule::Kin, *at) {
                continue;
            }
            let note = format!(
                "同一个人有男有女：“{}”和“{}”。",
                table.entries[*at].name(),
                table.entries[first].name()
            );
            ledger.hang_one(Rule::Kin, *at, vec![first], vec![side], note, &[]);
        }
        return;
    }
    let fewer = (men.len(), tag(&men)) < (women.len(), tag(&women));
    let (items, against) = if fewer { (men, women) } else { (women, men) };
    let subject = |at: usize| table.entries[at].fact().map(|fact| fact.subject.as_str());
    let name = facts
        .iter()
        .filter_map(|one| subject(one.0))
        .min()
        .unwrap_or_default();
    let note = format!(
        "同一个人有男有女：“{}”和“{}”。",
        table.entries[items[0]].name(),
        table.entries[against[0]].name()
    );
    let side = ledger.side(against.clone());
    ledger.hang(Draft {
        rule: Rule::Kin,
        tier: Tier::Narrated,
        key: format!("{name}|男女"),
        person: Some(person),
        items,
        versus: vec![Versus {
            against: vec![against[0]],
            side: vec![side],
        }],
        note,
        kept: BTreeSet::new(),
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_is_what_to_whom() {
        let kind =
            |text: &str| relation(text).map(|one| (one.term.kind, one.term.up, one.reversed));
        for (text, kind_of, up, reversed) in [
            ("周敏的父亲", "父", 1, false),
            ("是周敏的父亲", "父", 1, false),
            ("父亲", "父", 1, false),
            ("父亲是周老爷", "父", 1, true),
            ("周敏的外祖父", "外祖父", 2, false),
            ("周敏的堂哥", "哥", 0, false),
            ("周敏的儿媳妇", "儿媳", -1, false),
            ("周敏的次子", "子", -1, false),
            ("周敏的大伯", "伯", 1, false),
            ("周敏的太爷爷", "曾祖", 3, false),
            ("周老爷的重孙子", "曾孙", -3, false),
            ("周敏的兄弟", "同胞", 0, false),
            ("周敏的小舅子", "妻弟妹", 0, false),
            (":是:周敏的父亲", "父", 1, false),
            ("先前说错了是周敏的父亲", "父", 1, false),
        ] {
            assert_eq!(kind(text), Some((kind_of, up, reversed)), "{text}");
        }
        for text in [
            "邻居",
            "师父",
            "周敏的干爹",
            "周家的小姐",
            "叫:老周",
            "不是周敏的父亲",
            ":",
            "",
        ] {
            assert_eq!(kind(text), None, "{text}");
        }
        let of = |text: &str| ending(text).unwrap();
        assert!(of("小叔").answers(of("嫂子")) && of("小叔").answers(of("侄女")));
        assert!(of("兄弟").same(of("哥哥")) && of("弟弟").same(of("兄弟")));
        assert!(!of("哥哥").same(of("弟弟")) && !of("哥哥").answers(of("姐姐")));
        assert!(!of("丈夫").answers(of("丈夫")) && of("夫妻").answers(of("丈夫")));
        assert_eq!(kind("周敏的媳妇"), None, "分不清是妻子还是儿媳");
    }
}
