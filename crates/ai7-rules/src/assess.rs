//! 不调模型，从正文里看这本书是什么年代、什么语体，先定一份审阅标准（FR-REF-066、069）。
//!
//! 只认正文里看得见的：用字、虚词、章回套语、引号样式、落款的年份。作者是谁不看。
//! 拿不准的取较宽的一档。各章分开看：今人写的导读和旧作正文各定各的。
//! 一个落款只管它所在的那一章；早年的日期是写作时间还是故事里的日子，看它在书里的位置和正文的写法。

use ai7_protocol::{
    ids::ChapterId,
    work::standard::{
        Basis, Level, PartStandard, Quoted, ReviewStandard, SetBy, Standard, StandardPart,
    },
};

use crate::{
    context::{Context, Form, OPENERS, Paragraph, is_verse, spans},
    matching::Text,
};

/// 简体、繁体还是混着。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Script {
    Simplified,
    Traditional,
    Mixed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assessment {
    /// 落款里写明的写作年份。故事里提到的年份不算。
    pub written_year: Option<u16>,
    pub script: Script,
    /// 全书一份，另有导读、引文、诗词的。由 AI7 定。依据都在各自的 `basis` 里。
    pub standard: ReviewStandard,
}

/// 章回小说和文言、旧白话的几样痕迹。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Mark {
    /// “且听下回分解”“第几回”。
    Chaptered,
    /// 文言虚词多。
    Classical,
    /// 只用“他”，不用“她”。
    OnePronoun,
    /// 问话用“么”，不用“吗”。
    MoQuestion,
    /// “那里”作“哪里”。
    NaAsWhich,
    /// “著”作助词。
    ZhuParticle,
    /// 直角引号。
    CornerQuotes,
}

impl Mark {
    fn says(self) -> &'static str {
        match self {
            Self::Chaptered => "章回小说的套语或回目",
            Self::Classical => "文言虚词多",
            Self::OnePronoun => "指人不分“他”“她”",
            Self::MoQuestion => "问话用“么”不用“吗”",
            Self::NaAsWhich => "用“那”作“哪”",
            Self::ZhuParticle => "用“著”作助词",
            Self::CornerQuotes => "用直角引号",
        }
    }

    fn allowed(self) -> Option<&'static str> {
        match self {
            Self::OnePronoun => Some("“他”兼指女性和事物"),
            Self::MoQuestion => Some("“么”作疑问语气词"),
            Self::NaAsWhich => Some("“那”作“哪”"),
            Self::ZhuParticle => Some("“著”作助词"),
            Self::CornerQuotes => Some("直角引号『』「」"),
            Self::Chaptered | Self::Classical => None,
        }
    }
}

/// 今天的白话里常见的字，和民国时还没有、或很少见的东西。
const TODAYS: [&str; 15] = [
    "吗", "哪", "她", "它", "手机", "电话", "电脑", "电视", "网络", "网站", "微信", "短信", "空调",
    "超市", "地铁",
];

/// 一行落款和它在哪里。
struct Signed {
    paragraph: usize,
    year: u16,
    /// 带“写于、完稿”这类写作字样，不只是一个日期。
    signing: bool,
    /// 后面只剩落款。
    closing: bool,
    at: Quoted,
}

/// 一批段落里看到的东西。
#[derive(Default)]
struct Seen {
    chars: usize,
    old: Vec<(Mark, Option<Quoted>)>,
    /// [`TODAYS`] 里的出现了几种。
    modern: Vec<(&'static str, Quoted)>,
    /// 不止一种、用得密，引号外面又没有“么”问话、“著”作助词。
    plainly_modern: bool,
    /// 引号外面还有旧用法：章回套语、问话用“么”、“著”作助词。
    old_outside_quotes: bool,
    year: Option<(u16, Quoted)>,
    /// 没有选作写作年代的落款，和是不是按故事里的日子看的。
    other_years: Vec<(u16, Quoted, bool)>,
    /// 有 1950 年以前的落款，不论怎么看它。
    dated_early: bool,
    quotation: Option<Quoted>,
    verse: Option<Quoted>,
}

pub fn assess(paragraphs: &[Paragraph]) -> Assessment {
    let whole = look(paragraphs.iter());
    // 章：按给的章号分；导读另看。
    let mut chapters: Vec<(ChapterId, Vec<&Paragraph>)> = Vec::new();
    for one in paragraphs {
        let Some(chapter) = one.chapter else { continue };
        match chapters.iter_mut().find(|(id, _)| *id == chapter) {
            Some((_, held)) => held.push(one),
            None => chapters.push((chapter, vec![one])),
        }
    }
    // 要另定的章，先认章名标明是今人写的。
    let mut apart: Vec<(ChapterId, Option<&Paragraph>, Seen)> = chapters
        .iter()
        .filter_map(|(id, held)| {
            let title = held.iter().copied().find(|one| introduces(one))?;
            let seen = look(held.iter().copied());
            // 引号外没有真正的旧用法、落款也不早，才按今天的看。导读里总说作者“他”，
            // 说明文也少有“吗”“哪”，这两样不作数。
            let todays = !seen.old_outside_quotes
                && seen.year.as_ref().is_none_or(|(year, _)| *year >= 1950);
            todays.then_some((*id, Some(title), seen))
        })
        .collect();
    // 其余的正文本身是旧作时，落着今人款的章另定；全书本来就按当代标准时不必分。
    let without = |apart: &[(ChapterId, Option<&Paragraph>, Seen)]| -> Vec<&Paragraph> {
        paragraphs
            .iter()
            .filter(|one| !apart.iter().any(|(id, ..)| one.chapter == Some(*id)))
            .collect()
    };
    if standard(&look(without(&apart).into_iter())).level != Level::Contemporary {
        for (id, held) in &chapters {
            if apart.iter().any(|(known, ..)| known == id) {
                continue;
            }
            let seen = look(held.iter().copied());
            if !seen.old_outside_quotes
                && !seen.dated_early
                && seen.year.as_ref().is_some_and(|(year, _)| *year >= 1979)
            {
                apart.push((*id, None, seen));
            }
        }
        apart.sort_by_key(|(id, ..)| chapters.iter().position(|(known, _)| known == id));
    }
    let rest = without(&apart);
    // 整本都是导读、说明时，没有旧作可分；剩下的也是当代的，就照全书看。
    let body = (!apart.is_empty() && !rest.is_empty())
        .then(|| look(rest.into_iter()))
        .filter(|seen| standard(seen).level != Level::Contemporary);
    let seen = body.as_ref().unwrap_or(&whole);
    let book = standard(seen);

    let mut parts = Vec::new();
    if body.is_some() {
        let mut basis: Vec<Basis> = Vec::new();
        for (_, title, seen) in &apart {
            match title {
                Some(title) => basis.push(Basis {
                    says: "章名标明是今人写的导读、说明".to_owned(),
                    seen: Some(Quoted {
                        at: Text::new(title).position(0..title.text.len()),
                        quote: title.text.clone(),
                    }),
                }),
                None => basis.extend(seen.year.as_ref().map(|(year, at)| Basis {
                    says: format!("这一章落款写于 {year} 年"),
                    seen: Some(at.clone()),
                })),
            }
            basis.extend(modern_basis(seen));
        }
        parts.push(PartStandard {
            part: StandardPart::Chapters {
                chapters: apart.iter().map(|(id, ..)| *id).collect(),
            },
            standard: Standard {
                level: Level::Contemporary,
                allowed: Vec::new(),
                strict: Vec::new(),
                basis,
                set_by: SetBy::Ai7,
            },
        });
    }
    // 引来的旧诗文照原样，不按正文的尺子。
    if book.level != Level::Original {
        let kept = [
            (StandardPart::Verse {}, &seen.verse, "正文里引了诗词"),
            (StandardPart::Quotations {}, &seen.quotation, "正文里有引文"),
        ];
        for (part, found, says) in kept {
            let Some(found) = found else { continue };
            parts.push(PartStandard {
                part,
                standard: Standard {
                    level: Level::Original,
                    allowed: Vec::new(),
                    strict: Vec::new(),
                    basis: vec![Basis {
                        says: says.to_owned(),
                        seen: Some(found.clone()),
                    }],
                    set_by: SetBy::Ai7,
                },
            });
        }
    }

    Assessment {
        written_year: seen.year.as_ref().map(|(year, _)| *year),
        script: script(paragraphs),
        standard: ReviewStandard { book, parts },
    }
}

fn introduces(one: &Paragraph) -> bool {
    one.form == Form::Heading
        && [
            "导读",
            "导言",
            "出版说明",
            "出版前言",
            "编者",
            "解读",
            "赏析",
            "校注说明",
            "编后",
            "出版后记",
            "重版",
            "整理说明",
            "点校说明",
        ]
        .iter()
        .any(|word| one.text.contains(word))
}

/// 正文本身就看得出是旧作。
fn plainly_old(old: &[(Mark, Option<Quoted>)]) -> bool {
    old.len() >= 2
        || old
            .iter()
            .any(|(mark, _)| matches!(mark, Mark::Chaptered | Mark::Classical))
}

fn standard(seen: &Seen) -> Standard {
    let oldish = plainly_old(&seen.old);
    let old = seen.old.len();
    let modern = seen.modern.len();
    let year = seen.year.as_ref().map(|(year, _)| *year);
    let early = year.is_some_and(|year| year < 1950);
    let level = if seen.plainly_modern && !oldish && year.is_some_and(|year| year >= 1979) {
        Level::Contemporary
    } else if seen.plainly_modern && !early && oldish {
        // 通篇今天的白话，又没有早年的落款，旧痕迹再多也只到轻度规范。
        Level::Light
    } else if oldish || early {
        Level::Original
    } else if old == 1 || year.is_some_and(|year| year < 1979) {
        Level::Light
    } else if modern >= 2 || (year.is_some() && modern >= 1) {
        Level::Contemporary
    } else {
        // 看不出来，取较宽的。
        Level::Light
    };

    let mut basis: Vec<Basis> = seen
        .old
        .iter()
        .map(|(mark, at)| Basis {
            says: mark.says().to_owned(),
            seen: at.clone(),
        })
        .collect();
    if let Some((year, at)) = &seen.year {
        basis.push(Basis {
            says: format!("落款写于 {year} 年"),
            seen: Some(at.clone()),
        });
    }
    for (year, at, story) in &seen.other_years {
        basis.push(Basis {
            says: if *story {
                format!("早年日期 {year} 年，按故事里的日子看")
            } else {
                format!("另有落款写于 {year} 年")
            },
            seen: Some(at.clone()),
        });
    }
    if level == Level::Contemporary {
        basis.extend(modern_basis(seen));
    }
    if basis.is_empty() {
        basis.push(Basis {
            says: "正文里看不出写作年代，先取较宽的一档".to_owned(),
            seen: None,
        });
    }
    let allowed = if level == Level::Contemporary {
        Vec::new()
    } else {
        seen.old
            .iter()
            .filter_map(|(mark, _)| mark.allowed().map(str::to_owned))
            .collect()
    };
    Standard {
        level,
        allowed,
        strict: Vec::new(),
        basis,
        set_by: SetBy::Ai7,
    }
}

fn modern_basis(seen: &Seen) -> impl Iterator<Item = Basis> {
    seen.modern.iter().map(|(one, at)| Basis {
        says: format!("用“{one}”，是今天的白话"),
        seen: Some(at.clone()),
    })
}

fn look<'a>(paragraphs: impl Iterator<Item = &'a Paragraph>) -> Seen {
    let mut seen = Seen::default();
    let paragraphs: Vec<&Paragraph> = paragraphs.collect();
    // 每一样：出现几次、第一处在哪。
    let mut counts: std::collections::BTreeMap<&str, (usize, Option<Quoted>)> = Default::default();
    // 同样几样在引号、引文、诗词外面的次数。
    let mut outside: std::collections::BTreeMap<&str, usize> = Default::default();
    // 落款里的年份，全收着，最后再挑。
    let mut signed: Vec<Signed> = Vec::new();
    let is_signature = |one: &Paragraph| {
        one.text.trim().is_empty()
            || (one.form != Form::Heading && signed_year(&one.text).is_some())
    };
    for (nth, paragraph) in paragraphs.iter().enumerate() {
        let text = paragraph.text.as_str();
        seen.chars += text.chars().count();
        let view = Text::new(paragraph);
        let around = spans(paragraph);
        let narrated = |byte: usize| around.at(byte) == Context::Narration;
        let quoted = |byte: usize, length: usize| Quoted {
            at: view.position(byte..byte + length),
            quote: text[byte..byte + length].to_owned(),
        };
        // `counts_here` 说这个字节位置上的这一处算不算。
        let mut count_if =
            |key: &'static str, needle: &str, counts_here: &dyn Fn(usize) -> bool| {
                for (byte, _) in text
                    .match_indices(needle)
                    .filter(|(at, _)| counts_here(*at))
                {
                    let held = counts.entry(key).or_default();
                    held.0 += 1;
                    held.1.get_or_insert_with(|| quoted(byte, needle.len()));
                    if narrated(byte) {
                        *outside.entry(key).or_default() += 1;
                    }
                }
            };
        let before = |byte: usize| text[..byte].chars().next_back();
        // 套语只认段首，不认句子中间的“她却说”“换句话说”。
        let opening = text.len() - text.trim_start().len();
        for (needle, not_before) in [
            ("话说", "回得的到完起多"),
            ("却说", "不"),
            ("看官", "方员僚网"),
        ] {
            count_if("formula", needle, &|at| {
                at == opening
                    && !text[at + needle.len()..].starts_with(|one| not_before.contains(one))
            });
        }
        // 这一句要自成一句。
        count_if("formula", "且听下回分解", &|at| {
            before(at).is_none_or(|one| "，。！？：；".contains(one))
                && text[at + "且听下回分解".len()..]
                    .chars()
                    .next()
                    .is_none_or(|one| "。！”』」".contains(one))
        });
        for needle in ["矣", "焉", "哉", "乎", "曰"] {
            // “几乎”“心不在焉”是今天的话。
            // 引来的古话不是这本书自己的话，“子曰：”后面接引号的也是在引。
            count_if("classical", needle, &|at| {
                narrated(at)
                    && match needle {
                        "乎" => !before(at).is_some_and(|one| "几似在合关近确于".contains(one)),
                        "焉" => before(at) != Some('在'),
                        "曰" => !text[at + needle.len()..]
                            .trim_start_matches(['：', ':'])
                            .starts_with(OPENERS),
                        _ => true,
                    }
            });
        }
        for needle in ["他"].into_iter().chain(TODAYS) {
            count_if(needle, needle, &|_| true);
        }
        for needle in ["么？", "么?", "么，你", "么！"] {
            // “什么”“怎么”里的“么”不是问话的语气词。
            count_if("mo", needle, &|at| {
                !before(at).is_some_and(|one| "什甚怎这那多要".contains(one))
            });
        }
        for needle in ["那里知道", "那知", "那里肯"] {
            count_if("na", needle, &|at| {
                !text[at + needle.len()..].starts_with(['识', '府', '县', '州'])
            });
        }
        // 这几样在今天的话里是“那儿”，只在问句里才像“哪”。
        for needle in ["那里有", "那里还", "那能", "那见"] {
            count_if("na", needle, &|at| asks(&text[at..]));
        }
        for needle in [
            "笑著", "看著", "听著", "坐著", "站著", "拿著", "说著", "道著", "带著", "走著", "跟著",
            "望著", "等著", "念著", "陪著", "吃著",
        ] {
            count_if("zhu", needle, &|_| true);
        }
        for needle in ["『", "「"] {
            count_if("corner", needle, &|_| true);
        }
        count_if("curly", "“", &|_| true);

        if is_return(paragraph) {
            count_if("return", "第", &|at| at == 0);
        }
        // 落款在书末或篇末，几行落款可以连着。章首的时间行、章名里的年月不算。
        let after = &paragraphs[nth + 1..];
        let last = after
            .iter()
            .take_while(|next| next.form != Form::Heading && next.chapter == paragraph.chapter)
            .all(|next| is_signature(next));
        if last
            && paragraph.form != Form::Heading
            && let Some((year, signing)) = signed_year(text)
        {
            signed.push(Signed {
                paragraph: nth,
                year,
                signing,
                closing: after.iter().all(|next| is_signature(next)),
                at: quoted(0, text.len()),
            });
        }
        if seen.verse.is_none() && (paragraph.form == Form::Verse || is_verse(text)) {
            seen.verse = Some(quoted(0, text.len()));
        }
        if seen.quotation.is_none() && paragraph.form == Form::Quotation {
            seen.quotation = Some(quoted(0, text.len()));
        }
    }

    let times = |key: &str| counts.get(key).map_or(0, |one| one.0);
    let at = |key: &str| counts.get(key).and_then(|one| one.1.clone());
    for one in TODAYS {
        // 偶尔一处不算数。
        if times(one) >= 2 {
            let first = at(one).expect("数到了就有第一处");
            seen.modern.push((one, first));
        }
    }
    let out = |key: &str| outside.get(key).copied().unwrap_or_default();
    // 章回套语要看篇幅：几万字里才有一处的，是今人随口一说。
    let often_told = |count: usize| count >= 3 && count * 15_000 >= seen.chars;
    seen.old_outside_quotes =
        out("return") >= 2 || often_told(out("formula")) || out("mo") >= 2 || out("zhu") >= 3;
    let often: usize = TODAYS.iter().map(|one| times(one)).sum();
    // 正文自己用“么”问话、用“著”作助词的，“她”“它”再多也是早年的白话。引来的不算。
    let early_particles = out("zhu") >= 3 || (out("mo") >= 2 && times("吗") == 0);
    seen.plainly_modern =
        !early_particles && seen.modern.len() >= 2 && often * 1000 >= seen.chars * 3;
    let plainly_modern = seen.plainly_modern;
    let mut mark = |mark: Mark, there: bool, key: &str| {
        if there {
            seen.old.push((mark, at(key)));
        }
    };
    let told = often_told(times("formula"));
    mark(
        Mark::Chaptered,
        times("return") >= 2 || told,
        if told { "formula" } else { "return" },
    );
    mark(
        Mark::Classical,
        times("classical") >= 5 && times("classical") * 1000 >= seen.chars * 4,
        "classical",
    );
    mark(
        Mark::OnePronoun,
        // 今天的白话里写一群男人，本来就只用“他”。
        !plainly_modern && times("他") >= 10 && times("她") == 0,
        "他",
    );
    mark(Mark::MoQuestion, times("mo") >= 2 && times("吗") == 0, "mo");
    // 书里照常用“哪”的，“那能”多半就是“那样能”。
    mark(
        Mark::NaAsWhich,
        times("na") >= 2 && times("na") > times("哪"),
        "na",
    );
    mark(Mark::ZhuParticle, times("zhu") >= 3, "zhu");
    mark(
        Mark::CornerQuotes,
        times("corner") >= 5 && times("corner") > times("curly"),
        "corner",
    );
    // 正文是今天的白话、看不出旧作时，早年的日期要落在书末、后面又没有今人的落款，
    // 才是写作时间；别处的是故事里的日子。
    let doubtful = seen.plainly_modern && !plainly_old(&seen.old);
    let closing = signed
        .iter()
        .any(|one| one.year < 1950 && one.closing && (one.signing || !seen.old.is_empty()));
    let story: Vec<bool> = signed
        .iter()
        .map(|one| {
            let finished_later = signed
                .iter()
                .any(|next| next.year >= 1979 && next.paragraph > one.paragraph);
            one.year < 1950 && doubtful && (finished_later || !closing)
        })
        .collect();
    let counted = || {
        signed
            .iter()
            .zip(&story)
            .filter(|(_, story)| !**story)
            .map(|(one, _)| one)
    };
    let chosen = counted()
        .filter(|one| one.year < 1950)
        .min_by_key(|one| one.year)
        .or_else(|| {
            counted()
                .filter(|one| seen.plainly_modern && one.year >= 1979)
                .max_by_key(|one| one.year)
        })
        .or_else(|| counted().min_by_key(|one| one.year));
    seen.year = chosen.map(|one| (one.year, one.at.clone()));
    seen.dated_early = signed.iter().any(|one| one.year < 1950);
    for (one, story) in signed.iter().zip(&story) {
        let chosen = seen
            .year
            .as_ref()
            .is_some_and(|(year, _)| *year == one.year);
        if !chosen && !seen.other_years.iter().any(|(year, ..)| *year == one.year) {
            seen.other_years.push((one.year, one.at.clone(), *story));
        }
    }
    seen
}

/// 回目：标题，或段首“第几回”后面空开。“第二天……回”“第一回是民国元年”不是。
fn is_return(paragraph: &Paragraph) -> bool {
    let Some(rest) = paragraph.text.trim_start().strip_prefix('第') else {
        return false;
    };
    let after = rest.trim_start_matches(|one: char| {
        one.is_ascii_digit() || "零〇一二三四五六七八九十百两".contains(one)
    });
    if after.len() == rest.len() {
        return false;
    }
    after.strip_prefix('回').is_some_and(|title| {
        title.chars().next().is_none_or(|one| {
            one.is_whitespace()
                || "：:".contains(one)
                || (paragraph.form == Form::Heading && one != '合')
        })
    })
}

/// 从这里起的这一句是不是问句。用“吗”“呢”收尾的问的是别的，“那里”还是“那儿”。
fn asks(rest: &str) -> bool {
    rest.find(['。', '！', '？', '!', '?']).is_some_and(|end| {
        rest[end..].starts_with(['？', '?']) && !rest[..end].ends_with(['吗', '呢'])
    })
}

/// 落款里的年份，和它带不带写作字样：括起来的日期，或带“写、记、改定、于某地”的那一行。
/// 不带括号的光一个日期可能是信末、日记的日子，不算。
fn signed_year(text: &str) -> Option<(u16, bool)> {
    let text = text.trim();
    if text.chars().count() > 40 {
        return None;
    }
    if ["出版", "版次", "印刷", "ISBN", "印次"]
        .iter()
        .any(|word| text.contains(word))
    {
        return None;
    }
    let bracketed = text.starts_with(['（', '(', '〔']);
    let inner = text.trim_start_matches(['（', '(', '〔']);
    let (year, rest) = read_year(inner)?;
    if !rest.starts_with('年') {
        return None;
    }
    const DATE: &str =
        "年月日元初末春夏秋冬夜晨之上中下旬底一二三四五六七八九十〇零0123456789。，.）)〕 、";
    let said = rest.trim_start_matches(|one| DATE.contains(one));
    // 括号里只有日期，或日期后面接着写作的话。
    if said.is_empty() {
        return bracketed.then_some((year, false));
    }
    let signing = [
        "记于", "写于", "作于", "识于", "序于", "书于", "改定", "定稿", "写完", "完稿",
    ]
    .iter()
    .any(|word| said.contains(word))
        || said.starts_with('于')
        || said
            .trim_end_matches(['。', '）', ')', '〕'])
            .ends_with(['记', '识', '写', '序']);
    signing.then_some((year, true))
}

/// 开头的年份，公元或民国，连同后面剩下的字。
fn read_year(text: &str) -> Option<(u16, &str)> {
    let digit = |one: char| {
        one.to_digit(10)
            .or_else(|| {
                "〇一二三四五六七八九"
                    .chars()
                    .position(|d| d == one)
                    .map(|d| d as u32)
            })
            .or_else(|| (one == '零' || one == '○').then_some(0))
    };
    if let Some(rest) = text.strip_prefix("民国") {
        let mut year = 0u32;
        let mut end = 0;
        for (at, one) in rest.char_indices() {
            match one {
                '十' => year = if year == 0 { 10 } else { year * 10 },
                _ => match digit(one) {
                    Some(d) if year > 0 && year.is_multiple_of(10) => year += d,
                    Some(d) => year = year * 10 + d,
                    None => break,
                },
            }
            end = at + one.len_utf8();
        }
        return (1..=38)
            .contains(&year)
            .then(|| (1911 + year as u16, &rest[end..]));
    }
    let mut chars = text.char_indices();
    let mut year = 0u32;
    for _ in 0..4 {
        let (_, one) = chars.next()?;
        year = year * 10 + digit(one)?;
    }
    let end = chars.next().map_or(text.len(), |(at, _)| at);
    (1600..=2100)
        .contains(&year)
        .then(|| (year as u16, &text[end..]))
}

fn script(paragraphs: &[Paragraph]) -> Script {
    const PAIRS: &str =
        "個个 們们 這这 來来 說说 時时 國国 過过 會会 對对 與与 為为 學学 點点 開开 關关";
    let (mut traditional, mut simplified) = (0usize, 0usize);
    for one in paragraphs.iter().flat_map(|one| one.text.chars()) {
        for pair in PAIRS.split_whitespace() {
            let mut pair = pair.chars();
            if pair.next() == Some(one) {
                traditional += 1;
            } else if pair.next() == Some(one) {
                simplified += 1;
            }
        }
    }
    if traditional * 10 <= simplified {
        Script::Simplified
    } else if simplified * 10 <= traditional {
        Script::Traditional
    } else {
        Script::Mixed
    }
}
