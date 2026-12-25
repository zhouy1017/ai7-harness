//! 原件的一个 `w:p` 拆成一个个记号：字、夹在字里不能编辑的东西、段落标记。
//!
//! 字照导入读出来的给，在原件里是哪几个字节另外记着；两边对不上就停，不猜。

use std::{collections::HashMap, ops::Range};

use super::{Failed, xml::El};
use crate::model::{Anchor, Inline, Paragraph, View};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Tok {
    Char(char),
    /// 脚注引用、图片、公式这些：同一个键是同一样东西。
    Anchor(String),
    Break,
    /// 整段挪到这里：现在稿件里的第几段。
    Moved(usize),
}

/// 一截可以单独取下来的原文。
#[derive(Debug, Clone)]
pub(super) struct Unit {
    /// 占的记号，是全部原件记号里的第几个到第几个。不占的是看不见的东西（域指令、分页符）。
    pub toks: Range<usize>,
    pub emit: Emit,
}

#[derive(Debug, Clone)]
pub(super) enum Emit {
    /// `w:t` 里的字，照原件的写法（拆开写的字母还是拆开的）。
    Text(String),
    /// 原件里的一个元素，照抄。
    Element(Range<usize>),
}

pub(super) fn is_insertion(name: &str) -> bool {
    matches!(name, "w:ins" | "w:moveTo")
}

pub(super) fn is_deletion(name: &str) -> bool {
    matches!(name, "w:del" | "w:moveFrom")
}

/// 兼容写法里挑一个分支，和导入挑的一样。
pub(super) fn branch(alternate: &El) -> Option<&El> {
    let choice = alternate.child("mc:Choice");
    let fallback = alternate.child("mc:Fallback");
    let worded =
        |one: Option<&El>| one.is_some_and(|one| one.has("w:t") || one.has("w:txbxContent"));
    match worded(fallback) && !worded(choice) {
        true => fallback,
        false => choice.or(fallback),
    }
}

/// 图形里占几个记号、各是什么。
fn drawn(element: &El, keys: &mut Vec<String>) {
    fn chosen<'a>(element: &'a El, boxes: &mut usize, pictures: &mut Vec<&'a El>) {
        for one in &element.kids {
            match one.name.as_str() {
                "w:txbxContent" => *boxes += 1,
                "a:blip" | "v:imagedata" => pictures.push(one),
                "mc:AlternateContent" => {
                    if let Some(one) = branch(one) {
                        chosen(one, boxes, pictures);
                    }
                }
                _ => chosen(one, boxes, pictures),
            }
        }
    }
    let (mut boxes, mut pictures) = (0, Vec::new());
    chosen(element, &mut boxes, &mut pictures);
    keys.extend((0..boxes).map(|_| "o:textbox".to_string()));
    for picture in &pictures {
        let embedded = picture.attr("r:embed").or_else(|| picture.attr("r:id"));
        if let Some(source) = embedded.or_else(|| picture.attr("r:link")) {
            keys.push(format!("i:{source}"));
        }
    }
    if boxes == 0 && pictures.is_empty() {
        keys.push("o:drawing".to_string());
    }
}

/// 一个 `w:r` 里的子元素占的记号（文字除外）。
pub(super) fn anchors_of(element: &El) -> Vec<String> {
    let id = || element.attr("w:id").unwrap_or_default();
    let mut keys = Vec::new();
    match element.name.as_str() {
        "w:footnoteReference" => keys.push(format!("n:f:{}", id())),
        "w:endnoteReference" => keys.push(format!("n:e:{}", id())),
        "w:drawing" | "w:pict" => drawn(element, &mut keys),
        "w:object" => {
            let mut source = None;
            element.walk(&mut |one| {
                if one.name == "o:OLEObject" && source.is_none() {
                    source = one.attr("r:id");
                }
            });
            keys.push(format!("o:{}", source.unwrap_or("object")));
        }
        _ => {}
    }
    keys
}

/// 段落里直接放着的、占一个记号的元素。
pub(super) fn inline_anchor(element: &El) -> Option<&'static str> {
    match element.name.as_str() {
        "m:oMath" | "m:oMathPara" => Some("o:math"),
        "w:txbxContent" => Some("o:textbox"),
        _ => None,
    }
}

/// 模型里的锚点对应哪个记号。批注、书签、域不算：它们跟着字走。
pub(super) fn model_key(anchor: &Anchor) -> Option<String> {
    use crate::model::Part;
    Some(match anchor {
        Anchor::Note { part, id } => match part {
            Part::Endnote => format!("n:e:{id}"),
            _ => format!("n:f:{id}"),
        },
        Anchor::Image { source } => format!("i:{source}"),
        Anchor::Other { source } => format!("o:{source}"),
        _ => return None,
    })
}

/// 看一段时手里拿着的。
pub(super) struct Reading<'a> {
    pub view: View,
    pub toks: &'a mut Vec<Tok>,
    /// 按元素开头在部件里的位置记。
    pub units: &'a mut HashMap<usize, Vec<Unit>>,
    /// 域显示的字到这里结束：它前面那个记号后面要插的东西，挪到它后面。
    pub field_ends: &'a mut HashMap<usize, usize>,
}

/// 记号读完以后和导入读出来的逐字对一遍。
pub(super) fn read(
    reading: &mut Reading<'_>,
    element: &El,
    model: &Paragraph,
) -> Result<(), Failed> {
    let mut texts: HashMap<usize, String> = HashMap::new();
    let mut anchors = Vec::new();
    let mut expected = String::new();
    for inline in &model.content {
        match inline {
            Inline::Text(run) => {
                texts
                    .entry(run.bytes.start)
                    .or_default()
                    .push_str(&run.text);
                let kept = match reading.view {
                    View::Clean => run.revised.deleted.is_none(),
                    View::Original => run.revised.inserted.is_none(),
                };
                if kept {
                    expected.push_str(&run.text);
                }
            }
            Inline::Anchor(anchor) => anchors.extend(model_key(anchor)),
        }
    }
    let first = reading.toks.len();
    walk(reading, element, &texts, (false, false))?;
    let mut found = String::new();
    let mut keys = Vec::new();
    for tok in &reading.toks[first..] {
        match tok {
            Tok::Char(one) => found.push(*one),
            Tok::Anchor(key) => keys.push(key.clone()),
            _ => {}
        }
    }
    keys.sort();
    anchors.sort();
    if found != expected || keys != anchors {
        return Err(Failed::broken(format!(
            "原件第 {} 段的字和图读得和导入时不一样",
            model.number + 1
        )));
    }
    Ok(())
}

fn walk(
    reading: &mut Reading<'_>,
    element: &El,
    texts: &HashMap<usize, String>,
    revised: (bool, bool),
) -> Result<(), Failed> {
    for one in &element.kids {
        match one.name.as_str() {
            "w:pPr" | "w:rPr" | "w:sdtPr" | "w:sdtEndPr" | "w:rubyPr" => {}
            "w:r" => run(reading, one, texts.get(&one.start), revised)?,
            "w:fldSimple" => match texts.get(&one.start) {
                // 域指令里画出来的字：整个元素是一截。
                Some(text) => {
                    let first = reading.toks.len();
                    if kept(reading.view, revised) {
                        reading.toks.extend(text.chars().map(Tok::Char));
                    }
                    let unit = Unit {
                        toks: first..reading.toks.len(),
                        emit: Emit::Element(one.range()),
                    };
                    reading.units.insert(one.start, vec![unit]);
                }
                None => walk(reading, one, texts, revised)?,
            },
            "mc:AlternateContent" => {
                if let Some(one) = branch(one) {
                    walk(reading, one, texts, revised)?;
                }
            }
            name => {
                if let Some(key) = inline_anchor(one) {
                    let first = reading.toks.len();
                    reading.toks.push(Tok::Anchor(key.to_string()));
                    let unit = Unit {
                        toks: first..first + 1,
                        emit: Emit::Element(one.range()),
                    };
                    reading.units.insert(one.start, vec![unit]);
                    continue;
                }
                let inside = (
                    revised.0 || is_insertion(name),
                    revised.1 || is_deletion(name),
                );
                walk(reading, one, texts, inside)?;
            }
        }
    }
    Ok(())
}

fn kept(view: View, (inserted, deleted): (bool, bool)) -> bool {
    match view {
        View::Clean => !deleted,
        View::Original => !inserted,
    }
}

/// 一个字在稿件里写成什么。
fn plain(raw: char) -> char {
    match raw {
        '\t' | '\r' | '\n' => ' ',
        one => one,
    }
}

fn combining(one: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&one)
}

/// `w:t` 按字拆开。`rest` 是导入读出来、还没有对上的字。
fn letters(
    raw: &str,
    rest: &mut std::iter::Peekable<std::str::Chars<'_>>,
    out: &mut Vec<(Option<char>, Emit)>,
) {
    let mut raw = raw.chars().peekable();
    while let Some(one) = raw.next() {
        let mut spelled = one.to_string();
        let mut read = rest.next();
        // 拆开写的字母导入时合上了：几个原字对一个字。
        if read != Some(plain(one)) && raw.peek().copied().is_some_and(combining) {
            while let Some(mark) = raw.next_if(|next| combining(*next)) {
                spelled.push(mark);
            }
        } else if read != Some(plain(one)) {
            read = None;
        }
        out.push((read, Emit::Text(spelled)));
    }
}

/// 一个元素里面的字和锚点。
fn nested(element: &El, words: &mut String, keys: &mut Vec<String>) {
    match element.name.as_str() {
        "w:t" | "w:delText" => words.push_str(&element.text),
        "mc:AlternateContent" => {
            if let Some(one) = branch(element) {
                nested(one, words, keys);
            }
        }
        _ => {
            let found = anchors_of(element);
            if found.is_empty() {
                for one in &element.kids {
                    nested(one, words, keys);
                }
            } else {
                keys.extend(found);
            }
        }
    }
}

fn run(
    reading: &mut Reading<'_>,
    element: &El,
    text: Option<&String>,
    revised: (bool, bool),
) -> Result<(), Failed> {
    let counted = kept(reading.view, revised);
    // 每一截：一个字，或者几个锚点，或者什么也不占。
    enum Piece {
        Chars(Vec<char>, Emit),
        Anchors(Vec<String>, Emit),
        /// 域的收尾，和指令里画出来的字。
        FieldEnd(Emit),
    }
    let mut pieces = Vec::new();
    let text = text.map(String::as_str);
    let mut rest = text.unwrap_or_default().chars().peekable();
    for one in &element.kids {
        let emit = Emit::Element(one.range());
        let single = |read: char, rest: &mut std::iter::Peekable<std::str::Chars<'_>>| {
            let found = rest.next_if_eq(&read);
            Piece::Chars(found.into_iter().collect(), emit.clone())
        };
        pieces.push(match one.name.as_str() {
            "w:rPr" => continue,
            "w:t" | "w:delText" if text.is_some() => {
                let mut found = Vec::new();
                letters(&one.text, &mut rest, &mut found);
                for (read, emit) in found {
                    pieces.push(Piece::Chars(read.into_iter().collect(), emit));
                }
                continue;
            }
            "w:t" | "w:delText" => Piece::Chars(Vec::new(), Emit::Text(one.text.clone())),
            "w:tab" | "w:ptab" => single(' ', &mut rest),
            "w:br" if matches!(one.attr("w:type"), Some("page" | "column")) => {
                Piece::Chars(Vec::new(), emit)
            }
            "w:br" | "w:cr" => single('\n', &mut rest),
            "w:noBreakHyphen" => single('\u{2011}', &mut rest),
            "w:softHyphen" => single('\u{ad}', &mut rest),
            "w:sym" => {
                let symbol = one
                    .attr("w:char")
                    .and_then(|code| u32::from_str_radix(code, 16).ok())
                    .and_then(char::from_u32)
                    .unwrap_or('\u{fffd}');
                single(symbol, &mut rest)
            }
            "w:ruby" => {
                let mut base = String::new();
                if let Some(inner) = one.child("w:rubyBase") {
                    inner.walk(&mut |one| {
                        if matches!(one.name.as_str(), "w:t" | "w:delText") {
                            base.push_str(&one.text);
                        }
                    });
                }
                let found = base.chars().filter_map(|one| rest.next_if_eq(&plain(one)));
                Piece::Chars(found.collect(), emit)
            }
            "w:fldChar" if one.attr("w:fldCharType") == Some("end") => Piece::FieldEnd(emit),
            // 兼容写法和认不出的外壳：里面的字和图算整个元素的，不能从中间拆。
            _ => {
                let (mut words, mut keys) = (String::new(), Vec::new());
                nested(one, &mut words, &mut keys);
                let found = words.chars().filter_map(|one| rest.next_if_eq(&plain(one)));
                match keys.is_empty() {
                    true => Piece::Chars(found.collect(), emit),
                    false => Piece::Anchors(keys, emit),
                }
            }
        });
    }
    // 剩下没对上的字是域指令里画出来的，挂在域的收尾上。
    let mut left: Vec<char> = rest.collect();
    let mut units = Vec::new();
    for piece in pieces {
        let first = reading.toks.len();
        let emit = match piece {
            Piece::Chars(chars, emit) => {
                if counted {
                    reading.toks.extend(chars.into_iter().map(Tok::Char));
                }
                emit
            }
            Piece::Anchors(keys, emit) => {
                reading.toks.extend(keys.into_iter().map(Tok::Anchor));
                emit
            }
            Piece::FieldEnd(emit) => {
                if counted {
                    reading.toks.extend(left.drain(..).map(Tok::Char));
                }
                if first == reading.toks.len() && first > 0 {
                    reading.field_ends.insert(first - 1, element.start);
                }
                emit
            }
        };
        units.push(Unit {
            toks: first..reading.toks.len(),
            emit,
        });
    }
    reading.units.insert(element.start, units);
    Ok(())
}
