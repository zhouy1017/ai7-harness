//! 藏着的字、粗体和斜体：随机拼一份稿子，像编辑那样改，再导出，逐字核。
//!
//! 藏不藏照稿面上的标记算，粗体、斜体照这个字原来的样子算；文件用 [`reader::dressed`] 自己的读法读。

use std::{
    cell::LazyCell,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    sync::Mutex,
};

use ai7_docx::{
    export::{Built, ExportOptions, Lost, Mark, Which},
    import::{
        HiddenWhy,
        RevisionChoice::{AsMarks, IntoText},
    },
};
use ai7_protocol::{
    ids::{MarkId, ParagraphId, VersionId},
    ops::{
        manuscript::{Anchored, EditChange, Half, NewParagraph, Part, TextChange},
        marks::{MarkKind, MarkSource, MarkState, NewMark},
    },
    position::Position,
};

use super::{
    Book,
    dice::{Dice, rounds},
    library::{Desk, stock},
    make::{docx, para},
    reader::{self, Dressed, Shows, View, dressed, forced, framed, merged},
    returned::carried,
    wrote::Wrote,
};

pub const EDITS: ExportOptions = ExportOptions {
    show_edits: true,
    ..ExportOptions::CLEAN
};
pub const SHOWN: ExportOptions = ExportOptions {
    suggestions: true,
    comments: true,
    notes: true,
    show_edits: true,
};
pub const PLAIN: ExportOptions = ExportOptions {
    show_edits: false,
    ..SHOWN
};
pub const ALL: [ExportOptions; 4] = [ExportOptions::CLEAN, EDITS, SHOWN, PLAIN];

/// 三种藏法，各是哪几样格式。
pub const VEILS: [&str; 3] = [
    "<w:vanish/>",
    "<w:sz w:val=\"2\"/>",
    "<w:color w:val=\"FFFFFF\"/>",
];

/// 带格式的一截字。
pub fn dress(look: &str, text: &str) -> String {
    let look = match look {
        "" => String::new(),
        look => format!("<w:rPr>{look}</w:rPr>"),
    };
    format!("<w:r>{look}<w:t xml:space=\"preserve\">{text}</w:t></w:r>")
}

/// 几个样式：整段隐藏的、整段白字的、整段粗斜的、隐藏的和粗的字符样式、带隐藏的表格样式。
pub const STYLES: &str = "\
    <w:style w:type=\"paragraph\" w:styleId=\"Unseen\"><w:name w:val=\"藏段\"/><w:rPr><w:vanish/></w:rPr></w:style>\
    <w:style w:type=\"paragraph\" w:styleId=\"White\"><w:name w:val=\"白段\"/><w:rPr><w:color w:val=\"FFFFFF\"/></w:rPr></w:style>\
    <w:style w:type=\"paragraph\" w:styleId=\"Heavy\"><w:name w:val=\"粗段\"/><w:rPr><w:b/><w:i/></w:rPr></w:style>\
    <w:style w:type=\"character\" w:styleId=\"Veiled\"><w:name w:val=\"藏字\"/><w:rPr><w:vanish/></w:rPr></w:style>\
    <w:style w:type=\"character\" w:styleId=\"Strong\"><w:name w:val=\"粗字\"/><w:rPr><w:b/></w:rPr></w:style>\
    <w:style w:type=\"table\" w:styleId=\"Ghost\"><w:name w:val=\"藏表\"/><w:rPr><w:vanish/></w:rPr></w:style>";

/// 另外几种表格样式：照着藏表的、照着它又写了不藏的、只在头一行写隐藏的、写在整张表那个条件里的（Word 不理）、
/// 整张表藏着而头一行不藏的。
const TABLES: &str = "\
    <w:style w:type=\"table\" w:styleId=\"Child\"><w:basedOn w:val=\"Ghost\"/></w:style>\
    <w:style w:type=\"table\" w:styleId=\"Cleared\"><w:basedOn w:val=\"Ghost\"/><w:rPr><w:vanish w:val=\"0\"/></w:rPr></w:style>\
    <w:style w:type=\"table\" w:styleId=\"Head\"><w:tblStylePr w:type=\"firstRow\"><w:rPr><w:vanish/></w:rPr></w:tblStylePr></w:style>\
    <w:style w:type=\"table\" w:styleId=\"Whole\"><w:tblStylePr w:type=\"wholeTable\"><w:rPr><w:vanish/></w:rPr></w:tblStylePr></w:style>\
    <w:style w:type=\"table\" w:styleId=\"Bare\"><w:basedOn w:val=\"Ghost\"/><w:tblStylePr w:type=\"firstRow\"><w:rPr><w:vanish w:val=\"0\"/></w:rPr></w:tblStylePr></w:style>";

fn sight(why: HiddenWhy) -> char {
    match why {
        HiddenWhy::Hidden => '藏',
        HiddenWhy::TooSmall => '小',
        HiddenWhy::SameColour => '色',
        HiddenWhy::ZeroWidth => '见',
    }
}

/// 稿面上每个字藏不藏。几种叠在一起的，设成隐藏的盖过字小的，字小的盖过颜色。
fn seen(one: &ai7_docx::export::Paragraph) -> Vec<(char, char)> {
    let mut at = 0;
    let letters = one.text.chars().map(|letter| {
        let here = at;
        at += letter.len_utf16() as u32;
        let mine = one.anchors.iter().filter_map(|one| match one.what {
            Anchored::Hidden { end, why } if one.at <= here && here < end => Some(sight(why)),
            _ => None,
        });
        let all: Vec<char> = mine.collect();
        let found = ['藏', '小', '色'].into_iter().find(|one| all.contains(one));
        (letter, found.unwrap_or('见'))
    });
    letters.collect()
}

/// 照稿面排好。作者插在同一处的几条，照原件里写着的先后：收进来编的号和回车合在一起算，不一定是字的先后。
/// `wrote` 要读一遍原件，一份稿只读一次，用得上才读。
pub fn in_turn(wrote: &LazyCell<Wrote, impl FnOnce() -> Wrote>, marks: &mut [&Mark]) {
    let nth = |one: &Mark| match one.imported.map(|one| one.which) {
        Some(Which::Suggestion(nth)) => nth,
        _ => u32::MAX,
    };
    marks.sort_by_key(|one| (one.start, one.end, nth(one)));
    let point = |one: &Mark| (one.start == one.end && nth(one) != u32::MAX).then_some(one.start);
    let meet = |one: &&Mark, two: &&Mark| point(one).is_some() && point(one) == point(two);
    if !marks.windows(2).any(|two| meet(&two[0], &two[1])) {
        return;
    }
    let first = |one: &Mark| Some(wrote.added.get(&nth(one))?.first()?.turn);
    // 插在一处的几条，每一条都要在原件里找得到。
    marks.sort_by_key(|one| {
        let turn = point(one).map(|_| first(one).expect("作者插的字，原件里有"));
        (one.start, one.end, turn)
    });
}

/// 该读出来的：现在的稿子，带建议的连建议一起用上。几条建议挤在一处、先后说不准的没有。
/// 每一段的每个字：是什么字、看得见还是怎么藏着。
pub type Lines = Vec<Vec<(char, char)>>;
/// 一条建议换上的字写在第几行的第几个到第几个。
pub type Spans = Vec<(MarkId, usize, std::ops::Range<usize>)>;

/// 同 [`wanted`]，连每条建议换上的字落在哪里。
pub fn wanted_with(book: &Book, options: ExportOptions, built: &Built) -> Option<(Lines, Spans)> {
    let left: Vec<MarkId> = built.left_out.iter().map(|one| one.0).collect();
    let mut out = Vec::new();
    let mut spans: Spans = Vec::new();
    let part = |one: &Part| match one {
        Part::Body => 0,
        Part::Footnote => 1,
        Part::Endnote => 2,
    };
    let mut paragraphs: Vec<_> = book.paragraphs.iter().collect();
    paragraphs.sort_by_key(|one| part(&one.part));
    let wrote = LazyCell::new(|| Wrote::read(book));
    for one in paragraphs {
        let old = seen(one);
        // 稿子里全是一个码元的字。
        let mut mine: Vec<_> = book
            .marks
            .iter()
            .filter(|mark| {
                (mark.kind, mark.state) == (MarkKind::Suggestion, MarkState::Open)
                    && mark.placed
                    && mark.paragraph == one.id
                    && options.suggestions
                    && !left.contains(&mark.id)
            })
            .collect();
        in_turn(&wrote, &mut mine);
        // 挨着的照先后接上。套在一起的，导出时只留一条，别的列在 `left_out` 里，不会走到这里。
        if mine.windows(2).any(|two| two[1].start < two[0].end) {
            return None;
        }
        let (mut line, mut at) = (Vec::new(), 0);
        for mark in mine {
            let (start, end) = (mark.start as usize, mark.end as usize);
            line.extend(&old[at..start]);
            let author = matches!(mark.source, MarkSource::Author { .. });
            // 编辑和模型的，照换掉的头一个字；接受以后稿面上就是这样标的。
            let first = old.get(start).map_or('见', |one| one.1);
            let hidden = book.veiled.get(&mark.id).into_iter().flatten();
            let words = mark.replacement.as_deref().unwrap().chars().zip(0..);
            let from = line.len();
            line.extend(words.map(|(letter, at)| {
                let mut hidden = hidden.clone();
                let own = hidden.find(|one| one.0 <= at && at < one.1);
                let own = own.map_or('见', |one| sight(one.2));
                (letter, if author { own } else { first })
            }));
            spans.push((mark.id, out.len(), from..line.len()));
            at = end;
        }
        line.extend(&old[at..]);
        out.push(line);
    }
    // 没有字的段不算一行，后面的行号往前挪。
    for one in &mut spans {
        one.1 -= out[..one.1].iter().filter(|line| line.is_empty()).count();
    }
    out.retain(|one| !one.is_empty());
    Some((out, spans))
}

fn show(all: &[Vec<(char, char)>]) -> String {
    let mut out = String::new();
    for line in all {
        let mut last = '见';
        for &(letter, sight) in line {
            if sight != last {
                out.push_str(&format!("‹{sight}›"));
                last = sight;
            }
            out.push(letter);
        }
        out.push('\n');
    }
    out
}

/// 作者删掉的段落标记、移走的字，处置以后会让几个字变样：原样照抄的一份里另外说的。
fn warned(one: &Lost) -> bool {
    one.body.contains("接受这处修订以后") || one.body.contains("退回这处移动以后")
}

/// 一句提醒里说了几个字会怎么样，照 [`Turn`] 的先后。
fn counted(one: &Lost) -> Turn {
    // 说的是哪一处，和那一处的几种说法。
    const ALL: [(&str, &[&str]); 4] = [
        (
            "段落标记：接受这处修订以后，",
            &[
                "个字会露出来",
                "个字会看不见",
                "个字会换一种样子藏着",
                "个字可能会露出来",
            ],
        ),
        (
            "先退回那处删除，再接受这处修订以后，",
            &["个字就会露出来", "个字说不定会露出来"],
        ),
        (
            "先退回那处移动，再接受这处修订以后，",
            &["个字就会露出来", "个字说不定会露出来"],
        ),
        (
            "：退回这处移动以后，",
            &["个字就会露出来", "个字说不定会露出来"],
        ),
    ];
    let mut out = Vec::new();
    for (place, hows) in ALL {
        let said = one.body.split_once(place).map_or("", |one| one.1);
        let said = said.split_once('。').map_or("", |one| one.0);
        for how in hows {
            let mut parts = said.split('，').filter(|one| one.ends_with(how));
            let digits = parts.next().map(|one| {
                let digits = one.chars().filter(char::is_ascii_digit);
                digits.collect::<String>().parse::<usize>().unwrap()
            });
            assert!(parts.next().is_none(), "一样的话说了两遍：{}", one.body);
            out.push(digits.unwrap_or_default());
        }
    }
    out.try_into().unwrap()
}

/// 退回作者新敲的一个回车，几个字会露：照还要先处置什么（见 [`Merged`](reader::Merged)），一定会、说不定会。
type Taken = [usize; 8];

/// 一处一处的，照先后：在第几个段落末尾。
pub fn taken(docx: &[u8]) -> Vec<(usize, Taken)> {
    let mut out: BTreeMap<usize, Taken> = BTreeMap::new();
    let all = merged(docx).into_iter();
    let all = all.filter(|one| !['\n', '\u{fffc}'].contains(&one.own.letter));
    for (at, needs, how) in all.filter_map(|one| one.joined) {
        let count = out.entry(at).or_default();
        count[2 * needs + usize::from(how == Shows::Maybe)] += 1;
    }
    out.into_iter().collect()
}

/// 退回新敲的一个回车，几个本来看得见的字会看不见：照还要先处置什么。
type Faded = [usize; 4];

/// 一处一处的，照先后：在第几个段落末尾。
pub fn faded(docx: &[u8]) -> Vec<(usize, Faded)> {
    let mut out: BTreeMap<usize, Faded> = BTreeMap::new();
    let all = merged(docx).into_iter();
    let all = all.filter(|one| !['\n', '\u{fffc}'].contains(&one.own.letter));
    for (at, needs) in all.filter_map(|one| one.faded) {
        out.entry(at).or_default()[needs] += 1;
    }
    out.into_iter().collect()
}

/// 提醒里一处一处说的。
pub fn told_faded(built: &Built) -> Vec<Faded> {
    const ALL: [&str; 4] = [
        "回车：退回这个回车",
        "连着前后别的段落标记一起处置",
        "先退回前面另外删掉的字",
        "先退回前面移走的字",
    ];
    let mine = built.lost.iter();
    let mine = mine.filter(|one| one.body.contains("有一处记着修订的回车"));
    let mine = mine.map(|one| {
        assert!(one.author.is_empty() && one.body.ends_with("请在 Word 里核对。"));
        ALL.map(|place| {
            let said = one.body.split_once(place).map_or("", |one| one.1);
            let said = said.split_once("原来看得见的 ").map_or("", |one| one.1);
            let said = said.split_once(" 个字会和底色一样或者藏起来，看不见。");
            said.map_or(0, |one| one.0.parse().unwrap_or_default())
        })
    });
    mine.collect()
}

/// 提醒里一处一处说的。
fn told_taken(built: &Built) -> Vec<Taken> {
    const ALL: [&str; 4] = [
        "新敲的回车：退回这个回车以后，",
        "连着前后别的段落标记一起处置以后，",
        "先退回那处删除，再退回这个回车以后，",
        "退回那处移动，再退回这个回车以后，",
    ];
    let mine = built.lost.iter();
    let mine = mine.filter(|one| one.body.contains("作者新敲的回车"));
    let mine = mine.map(|one| {
        assert!(one.author.is_empty() && one.body.contains("请在 Word 里核对"));
        let mut out = Taken::default();
        for (nth, place) in ALL.into_iter().enumerate() {
            let said = one.body.split_once(place).map_or("", |one| one.1);
            let said = said.split_once('。').map_or("", |one| one.0);
            for one in said.split('，').filter(|one| !one.is_empty()) {
                let digits: String = one.chars().filter(char::is_ascii_digit).collect();
                let maybe = usize::from(one.ends_with("个字说不定会露出来"));
                assert!(maybe == 1 || one.ends_with("个字就会露出来"), "{one}");
                out[2 * nth + maybe] = digits.parse().unwrap();
            }
        }
        out
    });
    mine.collect()
}

/// 说了几个字的粗体、斜体会变。
fn restyled(built: &Built) -> usize {
    let all = built
        .lost
        .iter()
        .flat_map(|one| one.body.split(['，', '。']));
    let all = all.filter(|one| one.ends_with("个字的粗体、斜体会变"));
    let digits = all.map(|one| one.chars().filter(char::is_ascii_digit).collect::<String>());
    digits.map(|one| one.parse::<usize>().unwrap()).sum()
}

/// 一处里几个字各会怎么样。段落标记接受以后：藏着的露出来、看得见的看不见、换一种藏法、算不准的可能露；
/// 另外删掉的退回来以后再接受：露、说不定露；移走的退回来以后再接受，和退回来就：也各是这两样。
type Turn = [usize; 10];

/// 段落标记删掉了的，前面几个字会变样，只接受前面几处才变的也算；另外删掉的、移走的，单独退回来才露的分开数。
/// 一处一处的，照先后：在第几段、是不是单说移动的那一句。
pub fn turned(docx: &[u8]) -> Vec<(usize, bool, Turn)> {
    let mut out: Vec<(usize, bool, Turn)> = Vec::new();
    let mut last = 0;
    let mut mine: Turn = [0; 10];
    let mut close = |nth: usize, mine: &mut Turn| {
        let mut own = [0; 10];
        own[8..].copy_from_slice(&mine[8..]);
        mine[8..].fill(0);
        for (alone, one) in [(false, *mine), (true, own)] {
            if one != [0; 10] {
                out.push((nth, alone, one));
            }
        }
        *mine = [0; 10];
    };
    // 换行没有样子，图和注号也不是字。
    let all = merged(docx).into_iter();
    for one in all.filter(|one| !['\n', '\u{fffc}'].contains(&one.own.letter)) {
        if one.nth != last {
            close(last, &mut mine);
            last = one.nth;
        }
        let own = one.own.sight;
        let any = |test: &dyn Fn(char) -> bool| {
            let mut later = one.later.iter().map(|one| one.sight);
            later.any(|now| now != own && test(now))
        };
        let shows = own != '见' && any(&|now| now == '见');
        let mut later = one.later.iter().map(|two| two.loose);
        let doubt = own != '见' && later.any(|two| two.is_some() && two != one.own.loose);
        let away = |nth: usize, how: Shows| one.away.is_some_and(|away| away[nth] == how);
        let all = match one.cut {
            true => [
                false,
                false,
                false,
                false,
                shows,
                doubt && !shows,
                away(1, Shows::Yes),
                away(1, Shows::Maybe),
                away(0, Shows::Yes),
                away(0, Shows::Maybe),
            ],
            false => [
                shows,
                own == '见' && any(&|_| true),
                own != '见' && any(&|now| now != '见'),
                doubt,
                false,
                false,
                false,
                false,
                false,
                false,
            ],
        };
        all.iter()
            .zip(&mut mine)
            .for_each(|one| *one.1 += usize::from(*one.0));
    }
    close(last, &mut mine);
    out
}

/// 说的是原件的哪一段：正文、脚注还是尾注里的，第几段（从 1 数）。
fn numbered(body: &str) -> Option<(usize, usize)> {
    let parts = ["原件第 ", "原件脚注里第 ", "原件尾注里第 "];
    let mut all = parts.iter().enumerate();
    let (part, rest) = all.find_map(|one| Some((one.0, body.strip_prefix(one.1)?)))?;
    Some((part, rest.split_once(" 段")?.0.parse().ok()?))
}

/// 算不准的表格里动过的字，哪一段列了几个。
fn listed(built: &Built) -> impl Iterator<Item = ((usize, usize), usize)> {
    built.lost.iter().filter_map(|one| {
        let (_, rest) = one.body.split_once(" 段在表格里")?;
        let (_, rest) = rest.split_once("这里动过的 ")?;
        let count = rest.split_once(" 个字")?.0.parse().ok()?;
        Some((numbered(&one.body)?, count))
    })
}

/// 每一段在哪一格里，照原件里的哪一段算；编辑新加的跟着挨着的那一段。
fn homes(book: &Book, of: &[Vec<Option<usize>>; 3]) -> Vec<Option<usize>> {
    let mut known: HashMap<ParagraphId, usize> = HashMap::new();
    for one in &book.origins {
        let place = of[one.part as usize].get(one.number as usize);
        if let Some(cell) = place.copied().flatten() {
            known.entry(one.paragraph).or_insert(cell);
        }
    }
    let all = &book.paragraphs;
    let mut out: Vec<_> = all.iter().map(|one| known.get(&one.id).copied()).collect();
    let near = |out: &mut Vec<Option<usize>>, at: usize, beside: usize| {
        if all[at].cell.is_some() && all[at].cell == all[beside].cell {
            out[at] = out[at].or(out[beside]);
        }
    };
    (1..all.len()).for_each(|at| near(&mut out, at, at - 1));
    (1..all.len())
        .rev()
        .for_each(|at| near(&mut out, at - 1, at));
    out
}

/// 算不准的表格里补写了隐藏的字，照着列了没有。
pub fn listed_right(book: &Book, options: ExportOptions, built: &Built) -> Result<(), String> {
    // 算不准的表格里动过、写成了藏着的，实际写了几个就列几个。
    // 不留作者的修订的，和处置过的原件比。
    let whole = match book.choice {
        IntoText => options.show_edits,
        AsMarks => options.suggestions,
    };
    let view = match book.choice {
        IntoText => View::Accept,
        AsMarks => View::Reject,
    };
    let was = forced(
        &book.original,
        (!whole).then_some(view),
        book.choice == AsMarks,
    );
    let now = forced(&built.bytes, None, false);
    let crossed = &was.crossed | &now.crossed;
    // 编辑不能添格、删格，头一份的第几格就是这一份的第几格。
    assert_eq!(was.cells.len(), now.cells.len());
    let mut said = vec![0; was.cells.len()];
    for ((part, place), count) in listed(built) {
        said[was.of[part][place - 1].unwrap_or_else(|| {
            panic!(
                "说的那一段在表格里 {part} {place} {:?} {:?}",
                was.of,
                built.lost.iter().map(|one| &one.body).collect::<Vec<_>>()
            )
        })] += count;
    }
    // 格子里换上了新字的，新字照的可能是旁边直接写着隐藏的，那几个不用列；原来就直接写着隐藏的字
    // 整串换掉时另抄一份，也不用。一格一格、一个字一个字对，用掉一个少一个：别的格里、套着的表里
    // 少列了，不能拿它来抵；换上的看得见的字，也不能拿来抵藏着的。原来就藏着的，这次删掉了几个，才可能
    // 另抄了几份。
    type Count = HashMap<char, usize>;
    let first = Book::open(book.original.clone(), book.choice);
    let hidden = |book: &Book| -> Vec<Count> {
        let mut out = vec![Count::new(); was.cells.len()];
        for (one, home) in book.paragraphs.iter().zip(homes(book, &was.of)) {
            let Some(home) = home else { continue };
            for (letter, _) in seen(one).into_iter().filter(|one| one.1 != '见') {
                *out[home].entry(letter).or_default() += 1;
            }
        }
        out
    };
    let mut fresh = hidden(book);
    for (now, old) in fresh.iter_mut().zip(hidden(&first)) {
        for (letter, count) in now {
            *count = count.saturating_sub(old.get(letter).copied().unwrap_or_default());
        }
    }
    let here = homes(book, &was.of);
    let asked = book.marks.iter().filter(|mark| {
        options.suggestions && mark.state == MarkState::Open && mark.kind == MarkKind::Suggestion
    });
    for mark in asked {
        let at = book
            .paragraphs
            .iter()
            .position(|one| one.id == mark.paragraph);
        let Some((at, home)) = at.and_then(|at| Some((at, here[at]?))) else {
            continue;
        };
        // 编辑换上的字照换掉的头一个字，那一格里本来就有直接写着隐藏的，才可能照得到；作者的照原件，这里不分。
        let first = book.paragraphs[at]
            .text
            .encode_utf16()
            .take(mark.start as usize);
        let first = String::from_utf16_lossy(&first.collect::<Vec<_>>())
            .chars()
            .count();
        let veiled = seen(&book.paragraphs[at])
            .get(first)
            .is_some_and(|one| one.1 != '见');
        let veiled = veiled && !was.cells[home].is_empty();
        if veiled || matches!(mark.source, MarkSource::Author { .. }) {
            for letter in mark.replacement.iter().flat_map(|one| one.chars()) {
                *fresh[home].entry(letter).or_default() += 1;
            }
        }
    }
    // 作者插的字编辑处置过，不再是建议，里面直接写着隐藏的跟着没了，会抵掉补写的：最多抵掉那一格里的几个。
    let kept = book.marks.iter().filter(|one| one.state == MarkState::Open);
    let kept: Vec<_> = kept.filter_map(|one| one.imported).collect();
    let mut dropped = vec![0; was.cells.len()];
    let homes = homes(&first, &was.of);
    for one in first
        .marks
        .iter()
        .filter(|one| one.kind == MarkKind::Suggestion)
    {
        let gone = |one| kept.iter().all(|kept| kept.which != one);
        let at = first
            .paragraphs
            .iter()
            .position(|two| two.id == one.paragraph);
        if let Some(home) = at.and_then(|at| homes[at])
            && one.imported.is_some_and(|one| gone(one.which))
        {
            dropped[home] += one.replacement.iter().flat_map(|one| one.chars()).count();
        }
    }
    let rest = said.into_iter().zip(fresh.iter().zip(dropped));
    let away = was.gone.iter().zip(&now.gone);
    let cells = was.cells.iter().zip(&now.cells).zip(away).zip(rest);
    for (nth, (((was, now), away), (said, (fresh, dropped)))) in cells.enumerate() {
        // 两张表并在一起、说不清的，只放过那一格。
        if crossed.contains(&nth) {
            continue;
        }
        let added = now.iter().map(|(letter, count)| {
            let was = was.get(letter).copied().unwrap_or_default();
            (letter, count.saturating_sub(was))
        });
        let added: Vec<_> = added.collect();
        let spare = added.iter().map(|(letter, count)| {
            let fresh = fresh.get(letter).copied().unwrap_or_default();
            let was = was.get(letter).copied().unwrap_or_default();
            let [before, after] =
                [away.0, away.1].map(|one| one.get(letter).copied().unwrap_or_default());
            (fresh + was.min(after.saturating_sub(before))).min(*count)
        });
        let spare: usize = spare.sum();
        let added: usize = added.iter().map(|one| one.1).sum();
        if added > said + spare || said > added + dropped {
            return Err(format!(
                "算不准的一格里补写了 {added} 个字的隐藏，列了 {said} 个"
            ));
        }
    }
    Ok(())
}

/// 同一位作者在同一处插了两笔一样的字，藏得不一样，收进来的两条说不出谁先谁后。这时只许这两笔对调：
/// 和算出来的不一样的那一行，把同一行、同一处的这两笔的藏法换过来就一字不差，而且和原件接受以后的同一段
/// 一模一样：照第几行对，段数对不上的不认，别的段长得一样也不能替它作证。别的行、同一行里别的字，照旧逐字比。
pub fn twins_as_written(
    book: &Book,
    options: ExportOptions,
    found: &[Vec<(char, char)>],
    wanted: &[Vec<(char, char)>],
    spans: &Spans,
) -> bool {
    let twins = |one: &Mark, two: &Mark| {
        let key = |one: &Mark| (one.paragraph, one.start, one.end, one.replacement.clone());
        let author = |one: &Mark| match &one.source {
            MarkSource::Author { name } => Some(name.clone()),
            _ => None,
        };
        one.id < two.id
            && key(one) == key(two)
            && author(one).is_some()
            && author(one) == author(two)
            && book.veiled.get(&one.id) != book.veiled.get(&two.id)
    };
    let place = |mark: &Mark| spans.iter().find(|one| one.0 == mark.id);
    // 每一对落在第几行的哪两截，头一笔是原件的第几条建议。
    let mut pairs = Vec::new();
    for one in &book.marks {
        for two in book.marks.iter().filter(|two| twins(one, two)) {
            if let (Some(first), Some(second)) = (place(one), place(two))
                && first.1 == second.1
                && first.2.len() == second.2.len()
            {
                let which = one.imported.map(|one| one.which);
                pairs.push((first.1, first.2.clone(), second.2.clone(), which));
            }
        }
    }
    if found.len() != wanted.len() || pairs.is_empty() {
        return false;
    }
    // 那一处在原件里是哪一段：把原件原样收一遍，看同一条建议落在第几行；原件接受以后字和那一行一样的几段里，
    // 照先后是第几个就是第几个。作者动过段落标记的，两边段数不一样，所以不照行号对。
    let original = looks(&book.original);
    let pristine = Book::open(book.original.clone(), book.choice);
    let home = pristine.build(options).ok();
    let Some((lines, homes)) = home.and_then(|built| wanted_with(&pristine, options, &built))
    else {
        return false;
    };
    let letters = |line: &[(char, char)]| line.iter().map(|one| one.0).collect::<String>();
    let at_home = |which: &Option<Which>| {
        let same = |one: &&Mark| one.imported.map(|one| one.which) == *which;
        let mark = pristine.marks.iter().find(same)?;
        let line = homes.iter().find(|one| one.0 == mark.id)?.1;
        let words = letters(lines.get(line)?);
        let alike = |all: &[Vec<(char, char)>]| -> Vec<usize> {
            let all = all.iter().enumerate();
            all.filter(|one| letters(one.1) == words)
                .map(|one| one.0)
                .collect()
        };
        let (mine, theirs) = (alike(&lines), alike(&original));
        let nth = mine.iter().position(|one| *one == line)?;
        (mine.len() == theirs.len()).then(|| theirs[nth])
    };
    let each = found.iter().zip(wanted).enumerate();
    let mut each = each.filter(|(_, (one, two))| one != two);
    each.all(|(line, (one, two))| {
        let mine: Vec<_> = pairs.iter().filter(|pair| pair.0 == line).collect();
        // 几对里对调哪几对，一种一种试。
        let ways = 1_usize << mine.len().min(16);
        let turned = (1..ways).any(|way| {
            let mut tried = two.clone();
            for (nth, (_, first, second, _)) in mine.iter().enumerate() {
                if way >> nth & 1 == 1 {
                    for (a, b) in first.clone().zip(second.clone()) {
                        let (one, other) = (tried[a].1, tried[b].1);
                        (tried[a].1, tried[b].1) = (other, one);
                    }
                }
            }
            tried == *one
        });
        // 这一行在原件里就是这个样子：照这一处自己的那一段比，别的段长得一样不算。
        let was = mine.first().and_then(|pair| at_home(&pair.3));
        turned && was.is_some_and(|was| original.get(was) == Some(one))
    })
}

/// 空白和底色一样不一样都看不出来。
fn flat(mut all: Lines) -> Lines {
    for one in all.iter_mut().flatten() {
        if one.0.is_whitespace() && one.1 == '色' {
            one.1 = '见';
        }
    }
    all
}

/// 全部接受以后，文件里每一段的每个字和它藏不藏。
pub fn looks(bytes: &[u8]) -> Lines {
    let found = dressed(bytes, View::Accept).into_iter();
    let found = found.map(|one| one.iter().map(|one| (one.letter, one.sight)).collect());
    flat(found.collect())
}

/// 导一份，逐字核藏不藏；记修订的，全部拒绝以后每个字和原件里一模一样，格式也算。
pub fn check(book: &Book, options: ExportOptions) -> Result<Built, String> {
    let built = book.build(options).map_err(|why| format!("{why:?}"))?;
    reader::sound(&built.bytes);
    reader::lawful(&built.bytes);
    // 一处也没有要写的，正文照原件抄；作者删掉的段落标记让哪几个字接受以后变样的，要说出来，别的字照核。
    let texts = |bytes: &[u8]| {
        let mut parts = reader::unzip(bytes);
        ["document", "footnotes", "endnotes"].map(|one| parts.remove(&format!("word/{one}.xml")))
    };
    let told = built.lost.iter().any(warned);
    if told && texts(&built.bytes) != texts(&book.original) {
        return Err("改了文件，却没有把接受以后会变样的字补上".into());
    }
    let mut found = looks(&built.bytes);
    if told {
        // 接受以后会变样的，照它在自己那一段里的样子比；几个字怎么变，下面另数。
        let stay = dressed(&book.original, View::Stay);
        let mut stay = flat(
            stay.iter()
                .map(|one| one.iter().map(|one| (one.letter, one.sight)).collect())
                .collect(),
        )
        .concat()
        .into_iter();
        for one in found.iter_mut().flatten() {
            *one = stay.next().filter(|own| own.0 == one.0).unwrap();
        }
    }
    // 改过文件的，怎么接受、先退回哪一处都不变样；照抄的，几个字会怎么变要一个不差地说出来。
    // 一处一处对，合起来一样多不算。只有粗体、斜体会变的那几处这里不数。
    let turned = turned(&built.bytes);
    let told = built.lost.iter().filter(|one| warned(one));
    let told = told.map(|one| (one, one.body.contains("：退回这处移动以后"), counted(one)));
    let told: Vec<_> = told.filter(|one| one.2 != [0; 10]).collect();
    let same = turned.len() == told.len()
        && turned.iter().zip(&told).all(|(one, two)| {
            // 说是第几段的，就得是那一段。
            let place = numbered(&two.0.body).is_none_or(|named| named.1 == one.0 + 1);
            (one.1, one.2) == (two.1, two.2) && place
        });
    if !same {
        let told: Vec<_> = told.iter().map(|one| &*one.0.body).collect();
        return Err(format!("会变样的 {turned:?}，说的是 {told:?}"));
    }
    let taken = taken(&built.bytes);
    let said = told_taken(&built);
    if !taken.iter().map(|one| one.1).eq(said.iter().copied()) {
        let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
        return Err(format!("退回新敲的回车会露的 {taken:?}，说的是 {said:?}"));
    }
    // 退回哪几个回车会有字看不见，一处不差地说出来；照抄的一份，原件自己是什么样就是什么样，不说。
    let copied = texts(&built.bytes) == texts(&book.original);
    let mut fading = faded(&built.bytes);
    fading.retain(|_| !copied);
    let said = told_faded(&built);
    if !fading.iter().map(|one| one.1).eq(said.iter().copied()) {
        let said: Vec<_> = built.lost.iter().map(|one| &*one.body).collect();
        return Err(format!("退回回车会看不见的 {fading:?}，说的是 {said:?}"));
    }
    listed_right(book, options, &built)?;
    let wanted = wanted_with(book, options, &built).map(|one| (flat(one.0), one.1));
    if let Some((wanted, spans)) = wanted
        && found != wanted
        && !twins_as_written(book, options, &found, &wanted, &spans)
    {
        return Err(format!("读出\n{}该是\n{}", show(&found), show(&wanted)));
    }
    // 文本框里的字不在稿子里，跟着框走，一个也不能变。
    let known = framed(&book.original, View::Reject);
    for one in framed(&built.bytes, View::Reject) {
        if !known.contains(&one) {
            return Err(format!("文本框里变了：{one:?}"));
        }
    }
    if options.show_edits {
        let [found, before] = [&built.bytes, &book.original].map(|one| dressed(one, View::Reject));
        // 作者新敲的回车，拒绝以后前一段并到后一段去，样子照后一段的。前一段的字要是另写了格式（搬动、
        // 并段要它在别处也藏着），拒绝以后就是它在自己那一段里的样子：编辑在稿面上看见的也是这个样子。
        // 粗体、斜体只有自己带着的跟着字，别的总是照落到的那一段。
        // 转成标记带进来的，这个回车的记号不一定留得住，断没断开也不比。
        let either = || {
            let apart = dressed(&book.original, View::Apart).concat();
            let (now, joined) = (found.concat(), before.concat());
            let mut all = now.iter().zip(joined.iter().zip(&apart));
            let sizes = |all: &[Vec<Dressed>]| all.iter().map(Vec::len).collect::<Vec<_>>();
            (book.choice == AsMarks && joined.len() == now.len() || sizes(&found) == sizes(&before))
                && all.all(|(one, (joined, apart))| {
                    let look = |one: &Dressed| [one.bold, one.italic];
                    let kept = |nth: usize| apart.carried[nth].unwrap_or(one.ground[nth]);
                    let stressed = look(one) == look(joined) || look(one) == [0, 1].map(kept);
                    let sight = one.sight == joined.sight || one.sight == apart.sight;
                    one.letter == joined.letter && sight && stressed
                })
        };
        if found != before && !either() {
            let plain = |all: &[Vec<Dressed>]| -> Vec<Vec<(char, char)>> {
                let line = all.iter().map(|one| one.iter());
                line.map(|one| one.map(|one| (one.letter, one.sight)).collect())
                    .collect()
            };
            let (found, before) = (show(&plain(&found)), show(&plain(&before)));
            return Err(format!("拒绝以后\n{found}该是\n{before}"));
        }
        // 靠段落样式藏着的，作者把回车退回去，原件里本来就会露；我们重写过的那一段不行，得真的藏住。
        // 每个字各不相同的稿子才认得出一个字在哪一段。
        let apart = dressed(&book.original, View::Apart).concat();
        let apart = apart.iter().filter(|one| !one.letter.is_whitespace());
        let apart: Vec<_> = apart.filter(|one| one.letter != '\u{fffc}').collect();
        let hidden = apart.iter().filter(|one| one.sight != '见');
        let hidden: HashSet<char> = hidden.map(|one| one.letter).collect();
        let every: HashSet<char> = apart.iter().map(|one| one.letter).collect();
        if every.len() == apart.len() {
            let [now, was] = [&built.bytes, &book.original].map(|one| {
                let all = texts(one).into_iter().flatten();
                let all: Vec<u8> = all.flatten().collect();
                // 只拿掉批注记号的，字没有重写。
                let all = String::from_utf8(all).unwrap();
                let mut kept = String::new();
                for tag in all.split_inclusive('>') {
                    if !tag.starts_with("<w:comment") {
                        kept += tag;
                    }
                }
                kept.replace("<w:r></w:r>", "")
            });
            let lines: Vec<&str> = now.split("</w:p>").collect();
            let shown = found.iter().flatten().filter(|one| one.sight == '见');
            for one in shown.filter(|one| hidden.contains(&one.letter)) {
                let letter = one.letter;
                let mut mine = lines.iter().enumerate().filter(|(_, line)| {
                    let line = line.rsplit("<w:p>").next().unwrap_or_default();
                    // 尖括号里的是修订的作者名，不是稿子里的字。
                    let mut words = line.split('<').filter_map(|one| one.split_once('>'));
                    words.any(|one| one.1.contains(letter))
                });
                // 它并到的那几段也一样：后面那一段换了样子才露的，也是我们弄的。
                if mine.any(|(at, _)| {
                    let mut at = at;
                    loop {
                        let line = lines[at];
                        if !was.contains(line) {
                            return true;
                        }
                        let own = line.rsplit("<w:p>").next().unwrap_or_default();
                        let mark = own.split_once("</w:pPr>").map_or("", |one| one.0);
                        if !mark.contains("<w:ins ") && !mark.contains("<w:moveTo ") {
                            return false;
                        }
                        // 格子里的末段不会并到外面去。
                        if lines[at + 1].starts_with("</w:tc>") {
                            return false;
                        }
                        at += 1;
                    }
                }) {
                    return Err(format!("重写过的一段，拒绝以后“{}”露出来了", one.letter));
                }
            }
        }
    }
    Ok(built)
}

/// 原件里的每个字在它自己那一段里，粗体、斜体有哪样是自己带着的。只对每个字各不相同的稿子有用。
fn styled(original: &[u8]) -> HashMap<char, [Option<bool>; 2]> {
    let all = [View::Stay, View::Apart].map(|view| dressed(original, view));
    let all = all.into_iter().flatten().flatten();
    all.map(|one: Dressed| (one.letter, one.carried)).collect()
}

/// 搬了地方的字，自己带着的粗体、斜体照旧，别的照落到的那一段的样式。原样照抄的，变了几个字要说。
pub fn keeps_style(book: &Book, built: &Built) -> Result<(), String> {
    let styled = styled(&book.original);
    let mut spare = restyled(built);
    let found = dressed(&built.bytes, View::Accept);
    let found = found.iter().flatten();
    // 从旧版返回以后稿子里会有两份一样的，多出来的一份是新写的，不认得原来是什么样。
    let twice = |letter: char| found.clone().filter(|one| one.letter == letter).count() > 1;
    let mut right = HashSet::new();
    let mut doubtful = HashSet::new();
    for one in found.clone() {
        let known = styled.get(&one.letter);
        let wanted = |known: &[Option<bool>; 2]| {
            [0, 1].map(|nth| known[nth].unwrap_or(one.ground[nth])) == [one.bold, one.italic]
        };
        if known.is_some_and(wanted) {
            right.insert(one.letter);
        } else if known.is_some() {
            if twice(one.letter) {
                doubtful.insert(one.letter);
                continue;
            }
            if spare > 0 {
                spare -= 1;
                continue;
            }
            let lines = |bytes: &[u8], view| {
                let spell = |line: &Vec<Dressed>| -> String {
                    let all = line.iter().map(|one| {
                        let mark = ["", "*", "/", "*/"];
                        let look = usize::from(one.bold) + 2 * usize::from(one.italic);
                        format!("{}{}", one.letter, mark[look])
                    });
                    all.collect()
                };
                dressed(bytes, view)
                    .iter()
                    .map(spell)
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            return Err(format!(
                "“{}”的粗体、斜体变了\n原来\n{}\n拒绝\n{}\n现在\n{}",
                one.letter,
                lines(&book.original, View::Accept),
                lines(&book.original, View::Reject),
                lines(&built.bytes, View::Accept),
            ));
        }
    }
    match doubtful.difference(&right).next() {
        None => Ok(()),
        Some(one) => Err(format!("“{one}”有两份，粗体、斜体没有一份是原来的")),
    }
}

/// 原件里的字从哪里来：只有几个的，认错的机会多；各不相同的，能认出搬去了哪里。
struct Letters {
    unique: bool,
    next: u32,
}

impl Letters {
    fn take(&mut self, dice: &mut Dice, count: usize) -> String {
        let one = |_| match self.unique {
            true => {
                self.next += 1;
                char::from_u32(0x4E00 + self.next).unwrap()
            }
            false => ['潮', '水', '船', '灯', '。'][dice.under(5)],
        };
        (0..count).map(one).collect()
    }
}

/// 编辑打的字，和原件里的一个也不同。
fn typed(dice: &mut Dice, unique: bool) -> String {
    let count = dice.under(4);
    match unique {
        true => (0..count)
            .map(|_| char::from_u32(0x8000 + dice.under(200) as u32).unwrap())
            .collect(),
        false => dice.words(count) + ["", "潮", "水船"][dice.under(3)],
    }
}

const LOOKS: [&str; 14] = [
    "",
    "",
    "<w:b/>",
    "<w:i/>",
    "<w:vanish/>",
    "<w:sz w:val=\"2\"/>",
    "<w:color w:val=\"FFFFFF\"/>",
    "<w:b/><w:vanish/>",
    "<w:i/><w:color w:val=\"FFFFFF\"/><w:sz w:val=\"3\"/>",
    "<w:color w:val=\"C00000\"/><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"C00000\"/>",
    "<w:rStyle w:val=\"Veiled\"/>",
    "<w:rStyle w:val=\"Strong\"/>",
    "<w:rStyle w:val=\"Strong\"/><w:i w:val=\"0\"/>",
    "<w:b w:val=\"0\"/>",
];

/// 段落的样子：多半没有，有的整段隐藏、整段白字、整段粗斜，有的是黑底。
const SHAPES: [&str; 7] = [
    "",
    "",
    "",
    "<w:pStyle w:val=\"Unseen\"/>",
    "<w:pStyle w:val=\"White\"/>",
    "<w:pStyle w:val=\"Heavy\"/>",
    "<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"000000\"/>",
];

/// 随机拼哪一种稿子。
#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    /// 只有几个不同的字，认错的机会多。
    Alike,
    /// 字各不相同，粗体、斜体也核。
    Unique,
    /// 另外有移动，批注里有藏着的字，套着的表前面紧挨着一段。
    Moved,
    /// 批注多半圈着作者插进来的字，挨着的两笔只圈一笔。
    Inserted,
}

/// 拼一份稿子时手里拿着的。
struct Maker<'d> {
    moved: bool,
    inserted: bool,
    /// 还没有放下的：移动的另一头。
    ends: Vec<String>,
    dice: &'d mut Dice,
    letters: Letters,
    id: usize,
    notes: String,
    comments: String,
}

impl Maker<'_> {
    fn id(&mut self) -> usize {
        self.id += 1;
        self.id
    }

    fn who(&mut self) -> String {
        format!(
            "w:id=\"{}\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\"",
            self.id()
        )
        .replace("甲", ["甲", "甲", "乙"][self.dice.under(3)])
    }

    fn words(&mut self) -> String {
        let count = 1 + self.dice.under(5);
        dress(
            LOOKS[self.dice.under(LOOKS.len())],
            &self.letters.take(self.dice, count),
        )
    }

    /// 一段：几种藏法、粗体、斜体混着，有的带作者的修订、批注、注号、文本框，段落标记也有删掉、插进来的。
    /// `inner`：是在注文、文本框里面的，不再往里套。
    fn line(&mut self, inner: bool) -> String {
        let shape = SHAPES[self.dice.under(SHAPES.len())];
        let mark = match self.dice.under(12) {
            0 | 1 if !inner => format!("<w:rPr><w:del {}/></w:rPr>", self.who()),
            2 if !inner => format!("<w:rPr><w:ins {}/></w:rPr>", self.who()),
            _ => String::new(),
        };
        let mut out = String::new();
        let mut open = None;
        for _ in 0..1 + self.dice.under(5) {
            if open.is_none() && !inner && self.dice.under(6) == 0 {
                let id = self.id();
                out += &format!("<w:commentRangeStart w:id=\"{id}\"/>");
                open = Some(id);
            }
            if self.moved && !inner && self.dice.under(3) == 0 {
                out += &self.shift();
            }
            if self.inserted && !inner && open.is_none() && self.dice.under(3) == 0 {
                out += &self.circled();
            }
            let words = self.words();
            out += &match self.dice.under(10) {
                0 if !inner => format!("<w:ins {}>{words}</w:ins>", self.who()),
                1 if !inner => {
                    let words = words
                        .replace("w:t>", "w:delText>")
                        .replace("<w:t ", "<w:delText ");
                    format!("<w:del {}>{words}</w:del>", self.who())
                }
                2 if !inner && self.dice.under(2) == 0 => {
                    let id = self.id();
                    let note = self.line(true);
                    self.notes += &format!("<w:footnote w:id=\"{id}\">{note}</w:footnote>");
                    words + &format!("<w:r><w:footnoteReference w:id=\"{id}\"/></w:r>")
                }
                // 圈到注音、文本框的，要连整个词、整个框一起圈，圈着哪几笔就不好逐条核了。
                3 | 4 if self.inserted => words,
                3 if !inner && self.dice.under(2) == 0 => {
                    let framed = self.line(true);
                    words
                        + &format!(
                            "<w:r><w:pict><w:txbxContent>{framed}</w:txbxContent></w:pict></w:r>"
                        )
                }
                4 => {
                    // 注音：底字有两截，各有各的格式，外层又是另一样。
                    let base = words + &self.words();
                    let outer = LOOKS[self.dice.under(LOOKS.len())];
                    let above = dress("", "yin");
                    format!(
                        "<w:r><w:rPr>{outer}</w:rPr><w:ruby><w:rt>{above}</w:rt>\
                         <w:rubyBase>{base}</w:rubyBase></w:ruby></w:r>"
                    )
                }
                _ => words,
            };
            if let Some(id) = open.take_if(|_| self.dice.under(3) == 0) {
                out += &self.close(id);
            }
        }
        if let Some(id) = open {
            out += &self.close(id);
        }
        para(&format!("<w:pPr>{shape}{mark}</w:pPr>{out}"))
    }

    /// 作者插的一笔、挨着的两笔，有的旁边还有稿子的字：批注从哪一笔圈到哪一笔。
    fn circled(&mut self) -> String {
        let mut all: Vec<String> = Vec::new();
        for _ in 0..2 + self.dice.under(3) {
            let words = self.words();
            all.push(match self.dice.under(4) {
                0 => words,
                _ => format!("<w:ins {}>{words}</w:ins>", self.who()),
            });
        }
        let id = self.id();
        let from = self.dice.under(all.len());
        let to = from + self.dice.under(all.len() - from) / 2;
        all[to] += &self.close(id);
        all[from].insert_str(0, &format!("<w:commentRangeStart w:id=\"{id}\"/>"));
        all.concat()
    }

    /// 移动的一头，或者先前那一处的另一头：字一样，格式不一定一样。有的找不到另一头。
    fn shift(&mut self) -> String {
        if !self.ends.is_empty() && self.dice.under(2) == 0 {
            return self.ends.remove(0);
        }
        let count = 1 + self.dice.under(3);
        let letters = self.letters.take(self.dice, count);
        let (id, who) = (self.id(), self.who());
        let mut ends = ["From", "To"].map(|end| {
            let look = LOOKS[self.dice.under(LOOKS.len())];
            let (range, own) = (self.id(), self.id());
            let who = &who[who.find("w:author").unwrap()..];
            format!(
                "<w:move{end}RangeStart w:id=\"{range}\" w:name=\"move{id}\" {who}/>\
                 <w:move{end} w:id=\"{own}\" {who}>{}</w:move{end}>\
                 <w:move{end}RangeEnd w:id=\"{range}\"/>",
                dress(look, &letters)
            )
        });
        if self.dice.under(2) == 0 {
            ends.reverse();
        }
        let [now, later] = ends;
        if self.dice.under(6) > 0 {
            self.ends.push(later);
        }
        now
    }

    fn close(&mut self, id: usize) -> String {
        let secret = self.moved && self.dice.under(2) == 0;
        let said = match secret {
            true => dress("", "作者问") + &dress("<w:vanish/>", "密") + &dress("", "的。"),
            false => dress("", "作者问的。"),
        };
        self.comments += &format!(
            "<w:comment w:id=\"{id}\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\">{}</w:comment>",
            para(&said)
        );
        format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>")
    }

    /// `inner`：套在别的表格里的，里面的段不带作者的修订，也不再往里套。
    fn table(&mut self, inner: bool) -> String {
        let styles = [
            "", "", "Ghost", "Ghost", "Child", "Cleared", "Head", "Head", "Whole", "Bare",
        ];
        let style = match styles[self.dice.under(styles.len())] {
            "" => String::new(),
            id => format!("<w:tblStyle w:val=\"{id}\"/>"),
        };
        let mut out = format!(
            "<w:tbl><w:tblPr>{style}</w:tblPr><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>"
        );
        for _ in 0..1 + self.dice.under(2) {
            out += "<w:tr>";
            for _ in 0..2 {
                let fill = ["auto", "auto", "000000"][self.dice.under(3)];
                out += &format!(
                    "<w:tc><w:tcPr><w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/></w:tcPr>"
                );
                for _ in 0..1 + self.dice.under(2) {
                    out += &self.line(inner);
                }
                // 表格后面总要有一段。
                if !inner && self.dice.under(6) == 0 {
                    let before = if self.moved { String::new() } else { para("") };
                    out += &(before + &self.table(true) + &para(""));
                }
                out += "</w:tc>";
            }
            out += "</w:tr>";
        }
        out + "</w:tbl>"
    }
}

/// 随机拼一份，有的带一张表。
fn original(dice: &mut Dice, kind: Kind) -> Vec<u8> {
    let unique = kind == Kind::Unique;
    let mut maker = Maker {
        moved: kind == Kind::Moved,
        inserted: kind == Kind::Inserted,
        ends: Vec::new(),
        dice,
        letters: Letters { unique, next: 0 },
        id: 0,
        notes: String::new(),
        comments: String::new(),
    };
    let mut body = String::new();
    for _ in 0..3 + maker.dice.under(4) {
        body += &match maker.dice.under(8) {
            0 | 1 => maker.table(false),
            _ => maker.line(false),
        };
    }
    // Word 要求末尾有一段。
    body += &para(&std::mem::take(&mut maker.ends).concat());
    // 没写样式的段落、表格用哪一个：多半没有默认的，有的写着，开关几种写法都有。
    let usual = ["1", "true", "on", "0"][maker.dice.under(4)];
    let kind = ["", "", "", "Unseen", "Ghost"][maker.dice.under(5)];
    let styles = (STYLES.to_string() + TABLES).replace(
        &format!("w:styleId=\"{kind}\""),
        &format!("w:default=\"{usual}\" w:styleId=\"{kind}\""),
    );
    let mut parts = vec![("styles", &*styles)];
    for (name, inner) in [("comments", &maker.comments), ("footnotes", &maker.notes)] {
        if !inner.is_empty() {
            parts.push((name, inner));
        }
    }
    docx(&body, &parts)
}

/// 编辑做一件事。
fn edit(desk: &Desk, dice: &mut Dice, unique: bool) {
    let now = desk.paragraphs();
    let nth = dice.under(now.len());
    let one = &now[nth];
    let size = Book::units(&one.text) as usize;
    let text = |paragraph: ParagraphId, start: usize, end: usize, text: &str| {
        EditChange::Text(TextChange {
            paragraph,
            start: start as u32,
            end: end as u32,
            text: text.into(),
            before_anchors: false,
        })
    };
    let half = |dice: &mut Dice| [Half::Front, Half::Rear][dice.under(2)];
    let at = dice.under(size + 1);
    match dice.under(20) {
        0..=3 => {
            let end = (at + dice.under(4)).min(size);
            let new = typed(dice, unique);
            if at < end || !new.is_empty() {
                // 换上去的和原来一样的，不算动过。
                _ = desk.edit(vec![text(one.id, at, end, &new)]);
            }
        }
        4..=7 => {
            let split = EditChange::Split {
                paragraph: one.id,
                at: at as u32,
                new: ParagraphId::random(),
                kept: half(dice),
                before_anchors: false,
            };
            _ = desk.edit(vec![split]);
        }
        8..=11 if nth + 1 < now.len() => {
            let merge = EditChange::Merge {
                front: one.id,
                rear: now[nth + 1].id,
                kept: half(dice),
            };
            _ = desk.edit(vec![merge]);
        }
        // 剪一截，贴到别处。
        12 | 13 if size > 1 && !unique => {
            let start = dice.under(size);
            let end = start + 1 + dice.under(size - start);
            let taken: String = one.text.chars().take(end).skip(start).collect();
            let mut changes = vec![text(one.id, start, end, "")];
            let to = &now[dice.under(now.len())];
            let mut room = Book::units(&to.text) as usize;
            if to.id == one.id {
                room -= end - start;
            }
            let place = dice.under(room + 1);
            changes.push(text(to.id, place, place, &taken));
            if dice.under(2) == 0 {
                _ = desk.edit(vec![changes.remove(0)]);
            }
            _ = desk.edit(changes);
        }
        // 一条批注，长的跨过藏着的字。
        19 if size > 0 => {
            let new = NewMark {
                id: MarkId::random(),
                kind: MarkKind::Comment,
                position: Position {
                    paragraph: one.id,
                    start: at.min(size - 1) as u32,
                    end: (at.min(size - 1) + 1 + dice.under(9)).min(size) as u32,
                },
                replacement: None,
                body: Some("问一句。".into()),
            };
            desk.add(vec![new], None);
        }
        14 => {
            let after = now[dice.under(now.len())].id;
            if after != one.id {
                let paragraph = one.id;
                let after = Some(after);
                _ = desk.edit(vec![EditChange::Move { paragraph, after }]);
            }
        }
        15 if now.len() > 2 => {
            let paragraph = one.id;
            _ = desk.edit(vec![EditChange::Remove { paragraph }]);
        }
        16 => {
            let new = NewParagraph {
                id: ParagraphId::random(),
                text: typed(dice, unique) + "添",
                level: 0,
            };
            let after = Some(one.id);
            let paragraphs = vec![new];
            _ = desk.edit(vec![EditChange::Insert { after, paragraphs }]);
        }
        17 | 18 => {
            let open = desk.marks().into_iter();
            let open = open.filter(|one| one.state == MarkState::Open);
            let open: Vec<_> = open.map(|one| one.id).collect();
            if let Some(&mark) = open.get(dice.under(open.len())) {
                let state = [MarkState::Accepted, MarkState::Rejected][dice.under(4) / 3];
                // 换上的字里有藏着的，接受不了。
                _ = desk.decide(mark, state, None);
            }
        }
        _ if !unique && dice.under(2) == 0 => {
            let from = ["潮", "水", "船灯", "。"][dice.under(4)];
            desk.replace_all(from, &typed(dice, unique));
        }
        // 一条建议，或者紧挨着的几条。
        _ if at < size => {
            let mut start = at;
            for _ in 0..1 + dice.under(3) {
                let end = (start + 1 + dice.under(3)).min(size);
                if start < end {
                    let new = NewMark {
                        id: MarkId::random(),
                        kind: MarkKind::Suggestion,
                        position: Position {
                            paragraph: one.id,
                            start: start as u32,
                            end: end as u32,
                        },
                        replacement: Some(typed(dice, unique) + "议"),
                        body: None,
                    };
                    desk.add(vec![new], None);
                }
                start = end;
            }
        }
        _ => {}
    }
}

/// 作者批注里藏着的那个字：写出去的批注里还藏着，说明里不露。
fn secrets(built: &Built) -> Result<(), String> {
    let all = reader::whispers(&built.bytes).concat();
    let shows = all
        .iter()
        .any(|one| one.letter == '密' && one.sight == '见');
    let told = built.lost.iter().any(|one| one.body.contains('密'));
    match shows || told {
        true => Err("批注里藏着的字露出来了".into()),
        false => Ok(()),
    }
}

/// 哪几局里有分不清文本框、没有导的。
static UNCLEAR: Mutex<BTreeSet<u64>> = Mutex::new(BTreeSet::new());

/// 一局：拼一份，改一通，中间存几版，恢复、返回、撤销，再把现稿和存着的每一版都导一遍。
///
/// `unique`：稿子里每个字各不相同，连粗体、斜体一起核。
pub fn play(seed: u64, kind: Kind) -> Result<(), String> {
    let unique = kind == Kind::Unique;
    let mut dice = Dice::new(seed);
    let dice = &mut dice;
    let choice = [IntoText, AsMarks][dice.under(2)];
    let book = Book::open(original(dice, kind), choice);
    let library = stock(&book);
    let desk = library.desk();
    let mut versions: Vec<VersionId> = vec![library.received];
    for _ in 0..3 + dice.under(8) {
        match dice.under(12) {
            0 => versions.push(desk.save("存一版")),
            1 => _ = desk.restore(versions[dice.under(versions.len())]),
            2 => _ = desk.go_back(),
            3 => _ = desk.undo(),
            4 => _ = desk.redo(),
            _ => edit(&desk, dice, unique),
        }
    }
    let mut done = Ok(());
    for version in versions.into_iter().map(Some).chain([None]) {
        let mut now = desk.book(&book, version);
        // 作者的批注，有的改写几个字。
        for mark in &mut now.marks {
            let said = mark.body.as_mut();
            if let Some(said) = said.filter(|said| said.contains('密') && dice.under(2) == 0) {
                *said += "？";
            }
        }
        for options in ALL {
            let one = check(&now, options);
            let one = one.and_then(|built| secrets(&built).map(|()| built));
            let one = one.and_then(|built| match unique {
                true => keeps_style(&now, &built).map(|()| built),
                false => Ok(built),
            });
            // 记着修订、带着建议的那一种，圈着哪几笔逐条照原件核。
            let one = one.and_then(|built| match kind {
                Kind::Inserted if choice == AsMarks && options == SHOWN => {
                    let done = carried(&now, &built, &BTreeSet::new());
                    if let Err(why) = &done {
                        let name = format!("藏字圈插入-{seed}");
                        super::returned::keep(&name, &now.original, &built.bytes, why);
                    }
                    done.map(|()| built)
                }
                _ => Ok(built),
            });
            let one = one.map(drop);
            let old = version.is_some();
            // 几个文本框的叫法一样，旁边的字又差不多的，分不清挪去了哪里：按定好的不猜，不导。
            if !unique && matches!(&one, Err(why) if why.contains("分不清是哪一个")) {
                UNCLEAR.lock().unwrap().insert(seed);
                continue;
            }
            done = done.and(one.map_err(|why| format!("{choice:?} 旧版 {old} {options:?}\n{why}")));
        }
    }
    desk.close();
    done
}

/// 几个种子各玩一局。
pub fn play_all(seeds: impl IntoIterator<Item = u64>, kind: Kind) {
    let seeds: Vec<u64> = seeds.into_iter().collect();
    rounds(seeds.iter().copied(), |seed| play(seed, kind));
    let unclear = UNCLEAR.lock().unwrap();
    let count = seeds.iter().filter(|one| unclear.contains(one)).count();
    assert!(count * 50 <= seeds.len(), "分不清、不导的太多：{unclear:?}");
}
