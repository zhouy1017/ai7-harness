//! 藏着的字、粗体和斜体：随机拼一份稿子，像编辑那样改，再导出，逐字核。
//!
//! 藏不藏照稿面上的标记算，粗体、斜体照这个字原来的样子算；文件用 [`reader::dressed`] 自己的读法读。

use std::{
    collections::{BTreeSet, HashMap, HashSet},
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
    reader::{self, Dressed, View, dressed, framed, merged},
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

/// 第几个 UTF-16 码元以前，是第几个字节以前。
fn byte(text: &str, units: u32) -> usize {
    let mut at = 0;
    let mut all = text.char_indices();
    let found = all.find(|one| {
        let here = at >= units;
        at += one.1.len_utf16() as u32;
        here
    });
    found.map_or(text.len(), |one| one.0)
}

/// 照稿面排好。作者插在同一处的几条，照原件里的先后：收进来编的号和回车合在一起算，不一定是字的先后，
/// 照哪个先后接起来在原件里读得到，就是哪个。
pub fn in_turn(book: &Book, marks: &mut [&Mark]) {
    /// `at` 以后的几条怎么接，`words` 是前面已经接好的，`tail` 是最后还要接上的。
    fn chain(original: &str, marks: &mut [&Mark], at: usize, words: &str, tail: &str) -> bool {
        for next in at..marks.len() {
            marks[at..=next].rotate_right(1);
            let words = words.to_string() + marks[at].replacement.as_deref().unwrap();
            if original.contains(&words) && chain(original, marks, at + 1, &words, tail) {
                return true;
            }
            marks[at..=next].rotate_left(1);
        }
        at == marks.len() && original.contains(&(words.to_string() + tail))
    }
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
    let mut original = String::new();
    for line in dressed(&book.original, View::Accept) {
        original.extend(line.iter().map(|one| one.letter));
        original.push('\n');
    }
    // 照刚收进来的时候排：夹在中间的后来处置了、挪走了，两头就接不上。
    let fresh = Book::open(book.original.clone(), book.choice);
    let mut turns = Vec::new();
    for paragraph in &fresh.paragraphs {
        let here = |one: &&Mark| one.paragraph == paragraph.id && nth(one) != u32::MAX;
        let mut mine: Vec<&Mark> = fresh.marks.iter().filter(here).collect();
        mine.sort_by_key(|one| (one.start, one.end, nth(one)));
        for all in mine.chunk_by_mut(meet) {
            // 字少的稿子，不照原来的先后接也可能碰巧读得到：先连前后的字一起接，接不上（旁边另有改动）
            // 的再单接。回车不算字，另敲的回车不一定在稿子里。
            let (front, rear) = paragraph.text.split_at(byte(&paragraph.text, all[0].start));
            let start = front.char_indices().rev().take(3).last();
            let front = start.map_or("", |one| &front[one.0..]);
            let rear: String = rear.chars().take(3).collect();
            let flat = original.replace('\n', "");
            // 空段前后没有字可连，直接认带回车的：抹掉回车，会和下一段的字接错。
            let beside = !front.is_empty() || !rear.is_empty();
            let _ = beside && chain(&flat, all, 0, front, &rear)
                || chain(&original, all, 0, "", "")
                || chain(&flat, all, 0, "", "");
            turns.extend(all.iter().map(|one| nth(one)));
        }
    }
    let turn = |one: &Mark| turns.iter().position(|&two| two == nth(one));
    marks.sort_by_key(|one| (one.start, one.end, turn(one).unwrap_or(usize::MAX)));
}

/// 该读出来的：现在的稿子，带建议的连建议一起用上。几条建议挤在一处、先后说不准的没有。
fn wanted(book: &Book, options: ExportOptions, built: &Built) -> Option<Vec<Vec<(char, char)>>> {
    let left: Vec<MarkId> = built.left_out.iter().map(|one| one.0).collect();
    let mut out = Vec::new();
    let part = |one: &Part| match one {
        Part::Body => 0,
        Part::Footnote => 1,
        Part::Endnote => 2,
    };
    let mut paragraphs: Vec<_> = book.paragraphs.iter().collect();
    paragraphs.sort_by_key(|one| part(&one.part));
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
        in_turn(book, &mut mine);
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
            line.extend(words.map(|(letter, at)| {
                let mut hidden = hidden.clone();
                let own = hidden.find(|one| one.0 <= at && at < one.1);
                let own = own.map_or('见', |one| sight(one.2));
                (letter, if author { own } else { first })
            }));
            at = end;
        }
        line.extend(&old[at..]);
        out.push(line);
    }
    out.retain(|one| !one.is_empty());
    Some(out)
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

/// 作者删掉的段落标记，接受以后会让几个字变样：原样照抄的一份里另外说的。
fn warned(one: &Lost) -> bool {
    one.body.contains("接受这处修订以后")
}

/// 这样的提醒里，一共说了几个字会怎么样。
fn counted(built: &Built, how: &str) -> usize {
    let mut count = 0;
    for one in built.lost.iter().filter(|one| warned(one)) {
        for part in one
            .body
            .split(['，', '。'])
            .filter(|one| one.ends_with(how))
        {
            let digits = part.chars().filter(char::is_ascii_digit);
            count += digits.collect::<String>().parse::<usize>().unwrap();
        }
    }
    count
}

/// 提醒里的几种说法，见 [`turned`]。
const TURNS: [&str; 6] = [
    "个字会露出来",
    "个字会看不见",
    "个字会换一种样子藏着",
    "个字就会露出来",
    "个字可能会露出来",
    "个字说不定会露出来",
];

/// 段落标记删掉了的，前面几个字会变样：藏着的露出来、看得见的看不见、换一种藏法，只接受前面几处才变的也算；
/// 另外删掉的、单独退回来才露的；在算不准的表格里、说不定会露的，没删的和另外删掉的分开数。
pub fn turned(docx: &[u8]) -> [usize; 6] {
    let mut out = [0; 6];
    // 换行没有样子，图和注号也不是字。
    let all = merged(docx).into_iter();
    for one in all.filter(|one| !['\n', '\u{fffc}'].contains(&one.own.letter)) {
        let own = one.own.sight;
        let any = |test: &dyn Fn(char) -> bool| {
            let mut later = one.later.iter().map(|one| one.sight);
            later.any(|now| now != own && test(now))
        };
        let shows = own != '见' && any(&|now| now == '见');
        let doubt =
            one.own.loose.is_some() && one.later.iter().any(|two| two.loose != one.own.loose);
        let all = match one.cut {
            true => [false, false, false, shows, false, doubt && !shows],
            false => [
                shows,
                own == '见' && any(&|_| true),
                own != '见' && any(&|now| now != '见'),
                false,
                doubt,
                false,
            ],
        };
        all.iter()
            .zip(&mut out)
            .for_each(|one| *one.1 += usize::from(*one.0));
    }
    out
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
    // 空白和底色一样不一样都看不出来。
    let flat = |mut all: Vec<Vec<(char, char)>>| {
        for one in all.iter_mut().flatten() {
            if one.0.is_whitespace() && one.1 == '色' {
                one.1 = '见';
            }
        }
        all
    };
    let found = dressed(&built.bytes, View::Accept).into_iter();
    let found = found.map(|one| one.iter().map(|one| (one.letter, one.sight)).collect());
    let mut found = flat(found.collect());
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
    let turned = turned(&built.bytes);
    for (count, how) in turned.into_iter().zip(TURNS) {
        let said = counted(&built, how);
        if said != count {
            return Err(format!("{count} {how}，说了 {said} 个"));
        }
    }
    if let Some(wanted) = wanted(book, options, &built).map(flat)
        && found != wanted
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
    let mut spare = counted(built, "的粗体、斜体会变");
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

/// 拼一份稿子时手里拿着的。
struct Maker<'d> {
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

    fn close(&mut self, id: usize) -> String {
        self.comments += &format!(
            "<w:comment w:id=\"{id}\" w:author=\"甲\" w:date=\"2026-01-01T00:00:00Z\">{}</w:comment>",
            para(&dress("", "作者问的。"))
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
                // 表格后面总要有一段。前面那段的段落标记删掉了也并不过去，所以隔一段。
                if !inner && self.dice.under(6) == 0 {
                    out += &(para("") + &self.table(true) + &para(""));
                }
                out += "</w:tc>";
            }
            out += "</w:tr>";
        }
        out + "</w:tbl>"
    }
}

/// 随机拼一份，有的带一张表。
fn original(dice: &mut Dice, unique: bool) -> Vec<u8> {
    let mut maker = Maker {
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
    body += &para("");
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

/// 哪几局里有分不清文本框、没有导的。
static UNCLEAR: Mutex<BTreeSet<u64>> = Mutex::new(BTreeSet::new());

/// 一局：拼一份，改一通，中间存几版，恢复、返回、撤销，再把现稿和存着的每一版都导一遍。
///
/// `unique`：稿子里每个字各不相同，连粗体、斜体一起核。
pub fn play(seed: u64, unique: bool) -> Result<(), String> {
    let mut dice = Dice::new(seed);
    let dice = &mut dice;
    let choice = [IntoText, AsMarks][dice.under(2)];
    let book = Book::open(original(dice, unique), choice);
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
        let now = desk.book(&book, version);
        for options in ALL {
            let one = check(&now, options);
            let one = one.and_then(|built| match unique {
                true => keeps_style(&now, &built),
                false => Ok(()),
            });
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
pub fn play_all(seeds: impl IntoIterator<Item = u64>, unique: bool) {
    let seeds: Vec<u64> = seeds.into_iter().collect();
    rounds(seeds.iter().copied(), |seed| play(seed, unique));
    let unclear = UNCLEAR.lock().unwrap();
    let count = seeds.iter().filter(|one| unclear.contains(one)).count();
    assert!(count * 50 <= seeds.len(), "分不清、不导的太多：{unclear:?}");
}
