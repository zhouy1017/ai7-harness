//! 随机拼的稿子随机改，三种选项各导一遍。种子固定，失败了照种子重来。
//!
//! 该是什么从现稿直接算，文件用 [`reader`] 自己的读法读：字、注号、图和公式的位置、批注圈着哪几个字。
//! 导不出来的也记着数：好好的稿子不该导不出来。

use std::collections::{HashMap, HashSet};

use ai7_docx::{
    export::{Built, ExportOptions, Failed, Mark, Reply},
    import::RevisionChoice::{AsMarks, IntoText},
};
use ai7_protocol::{
    ids::{ParagraphId, SourceId},
    ops::{
        manuscript::{Anchor, Anchored, Part},
        marks::{MarkKind, MarkState},
    },
};

use super::{
    AT, Book,
    make::{bold, docx, para, plain, run},
    moved::{join, paste, split, write},
    places::formula,
    reader::{self, Line, Node, View},
};

const SEEDS: std::ops::Range<u64> = 0..200;
const BODY: &str = "word/document.xml";
const NOTES: &str = "word/footnotes.xml";
type Read = fn(&[u8], View) -> Vec<Line>;
const PARTS: [(Part, Read); 2] = [(Part::Body, body), (Part::Footnote, notes)];
/// 带注音的字只用这几个，别处不出现：圈着半个词的批注，写出来圈着整个词。
const RUBY: [char; 3] = ['鼋', '鼍', '亳'];

/// 固定种子的小随机数。
pub(super) struct Dice(u64);

impl Dice {
    pub(super) fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    pub(super) fn under(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) as usize) % n.max(1)
    }

    pub(super) fn words(&mut self, count: usize) -> String {
        let all: Vec<char> = "潮水记得每一条船灯塔建于光绪年间雾散很慢的是了，。"
            .chars()
            .collect();
        (0..count).map(|_| all[self.under(all.len())]).collect()
    }
}

/// 随机拼一份：批注、脚注、图、公式、文本框、空行、挨着的两个人的修订、作者并过和拆过的段。
struct Maker {
    dice: Dice,
    id: u32,
    notes: String,
    comments: String,
    /// 批注的回复关系。
    threads: String,
    count: u32,
    /// 批在文本框里的：第几条批注、框和哪一张图在一起。
    boxed: Vec<(u32, String)>,
    /// 同一张图可以用在几处，大小不同。这样的稿子里不抄图：编辑贴进来的只有字，几处又认不出抄的是哪一处。
    again: bool,
    /// 画过的图：是哪一张、多宽。
    drawn: Vec<(u32, u32)>,
    /// 稿件里的每一处图写出去叫什么。稿件只记是哪一张，不记多宽，靠 `original` 认。
    names: HashMap<SourceId, String>,
}

impl Maker {
    /// 一条批注，返回起、止两头的记号。
    fn comment(&mut self, who: &str, text: Option<&str>, parent: Option<u32>) -> [String; 2] {
        let id = self.count;
        self.count += 1;
        let own = format!("原批{id}。");
        let text = run(text.unwrap_or(&own));
        self.comments += &format!(
            "<w:comment w:id=\"{id}\" w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\">\
             <w:p xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" w14:paraId=\"{:08X}\">{text}</w:p></w:comment>",
            id + 1
        );
        let parent = parent.map_or(String::new(), |one| {
            format!(" w15:paraIdParent=\"{:08X}\"", one + 1)
        });
        self.threads += &format!(
            "<w15:commentEx xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\" w15:paraId=\"{:08X}\"{parent} w15:done=\"0\"/>",
            id + 1
        );
        [
            format!("<w:commentRangeStart w:id=\"{id}\"/>"),
            format!(
                "<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>"
            ),
        ]
    }

    fn note(&mut self) -> String {
        let id = self.next();
        let mut text = run(&format!("注{id}。"));
        if self.dice.under(3) == 0 {
            let [start, end] = self.comment("甲", None, None);
            text = format!("{start}{text}{end}");
        }
        text = format!("<w:r><w:footnoteRef/></w:r>{text}");
        match self.dice.under(6) {
            0 => text += &self.inserted("甲"),
            1 => text += &self.deleted("乙"),
            2 => text += &self.image(),
            _ => {}
        }
        // 有的注不止一段。
        let mut all = para(&text);
        if self.dice.under(5) == 0 {
            all += &plain(&self.dice.words(3));
        }
        self.notes += &format!("<w:footnote w:id=\"{id}\">{all}</w:footnote>");
        format!("<w:r><w:footnoteReference w:id=\"{id}\"/></w:r>")
    }

    /// 一张图。有的和一个文本框在同一个图形里，框里有书签、内容控件和修订。有的前面用过，
    /// 多半大小不同；一模一样的两处，认成哪一处都对。
    fn image(&mut self) -> String {
        let id = self.next();
        let (kind, nth) = (self.dice.under(4), self.dice.under(self.drawn.len()));
        let (source, wide) = match self.drawn.get(nth).filter(|_| self.again) {
            Some(&same) if kind == 0 => same,
            Some(&(source, _)) => (source, id),
            None => (id, id),
        };
        // Word 自己存的图，里面那个编号常常都是 0。
        let inner = self.dice.under(2) * id as usize;
        let mut framed = String::new();
        if self.dice.under(3) == 0 && wide == id {
            let mut words = self.inserted("甲") + &run("框里");
            if self.dice.under(2) == 0 {
                self.boxed
                    .push((self.count, format!("[rI{source}×{wide}]")));
                let [start, end] = self.comment("乙", None, None);
                words = format!("{start}{words}{end}");
            }
            let (mark, control) = (self.next(), self.next());
            framed = format!(
                "<wps:wsp xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\">\
                 <wps:cNvPr id=\"{control}\" name=\"框\"/><wps:txbx><w:txbxContent>\
                 <w:p xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" w14:paraId=\"0A{:06X}\">\
                 <w:bookmarkStart w:id=\"{mark}\" w:name=\"签{mark}\"/>{words}<w:bookmarkEnd w:id=\"{mark}\"/>\
                 <w:sdt><w:sdtPr><w:id w:val=\"{control}\"/></w:sdtPr><w:sdtContent>{}</w:sdtContent></w:sdt>\
                 </w:p></w:txbxContent></wps:txbx></wps:wsp>",
                id & 0xFF_FFFF,
                run("控件")
            );
        } else {
            self.drawn.push((source, wide));
        }
        format!(
            "<w:r><w:drawing><wp:inline xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\">\
             <wp:extent cx=\"{wide}\" cy=\"9\"/><wp:docPr id=\"{id}\" name=\"图 {id}\"/><a:graphic xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\">\
             <a:graphicData>{framed}<pic:pic xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">\
             <pic:nvPicPr><pic:cNvPr id=\"{inner}\" name=\"图\"/></pic:nvPicPr><pic:blipFill><a:blip r:embed=\"rI{source}\"/></pic:blipFill>\
             </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
        )
    }

    /// 一个公式，各不相同。
    fn sum(&mut self) -> String {
        formula(&format!("x+{}", self.next()))
    }

    /// 一个字也没有的注，稿件里看不见它的注号。
    fn blank(&mut self) -> String {
        let id = self.next();
        let text = para("<w:r><w:footnoteRef/></w:r>");
        self.notes += &format!("<w:footnote w:id=\"{id}\">{text}</w:footnote>");
        format!("<w:r><w:footnoteReference w:id=\"{id}\"/></w:r>")
    }

    /// 同一段里两条一模一样的批注，各带一条回复；回复里写着是回第几条的。
    fn twins(&mut self) -> String {
        let mut out = String::new();
        for _ in 0..2 {
            let top = self.count;
            let one = self.comment("甲", Some("请核实。"), None);
            let two = self.comment("乙", Some(&format!("回{top}。")), Some(top));
            let words = [self.dice.words(2), self.dice.words(1)].map(|one| run(&one));
            out += &[
                &*one[0], &*two[0], &*words[0], &*one[1], &*two[1], &*words[1],
            ]
            .concat();
        }
        out
    }

    fn next(&mut self) -> u32 {
        self.id += 1;
        self.id
    }

    fn revision(&mut self, name: &str, who: &str) -> String {
        let id = self.next();
        format!("w:{name} w:id=\"{id}\" w:author=\"{who}\" w:date=\"2026-01-01T00:00:00Z\"")
    }

    fn inserted(&mut self, who: &str) -> String {
        let open = self.revision("ins", who);
        let count = 1 + self.dice.under(4);
        format!("<{open}>{}</w:ins>", run(&self.dice.words(count)))
    }

    fn deleted(&mut self, who: &str) -> String {
        let open = self.revision("del", who);
        let count = 1 + self.dice.under(4);
        let words = self.dice.words(count);
        format!("<{open}><w:r><w:delText>{words}</w:delText></w:r></w:del>")
    }

    fn piece(&mut self) -> String {
        let count = 1 + self.dice.under(6);
        let words = run(&self.dice.words(count));
        match self.dice.under(26) {
            0 | 1 => words + &self.note(),
            2 | 3 => self.image(),
            4 => self.inserted("甲") + &self.inserted("乙"),
            5 => self.inserted("甲") + &self.deleted("乙"),
            6 => self.deleted("甲") + &self.inserted("甲"),
            7 => self.inserted("甲"),
            8 => self.deleted("乙"),
            9..=11 => {
                let [start, end] = self.comment("甲", None, None);
                format!("{start}{words}{end}")
            }
            13 => {
                let open = self.revision("ins", "甲");
                format!("<{open}>{words}{}</w:ins>", self.note())
            }
            14 | 15 => {
                let base: String = (0..2).map(|_| RUBY[self.dice.under(3)]).collect();
                format!(
                    "<w:r><w:ruby><w:rt>{}</w:rt><w:rubyBase>{}</w:rubyBase></w:ruby></w:r>",
                    run("yīn"),
                    run(&base)
                )
            }
            16 => format!("{words}<w:r><w:tab/></w:r>"),
            17 | 18 => self.twins(),
            19 => words + &self.blank(),
            20 => self.image() + &words,
            21 => format!("{words}{}", self.sum()),
            22 => self.sum() + &self.image() + &words,
            23 => self.image() + &self.sum() + &self.image(),
            12 => format!(
                "<w:hyperlink w:anchor=\"a\">{words}{}</w:hyperlink>",
                bold("链")
            ),
            _ => words,
        }
    }

    fn paragraph(&mut self) -> String {
        let count = 1 + self.dice.under(4);
        let inner: String = (0..count).map(|_| self.piece()).collect();
        let mark = match self.dice.under(12) {
            0 => format!("<w:rPr><{}/></w:rPr>", self.revision("del", "甲")),
            1 => format!("<w:rPr><{}/></w:rPr>", self.revision("ins", "甲")),
            _ => String::new(),
        };
        para(&format!("<w:pPr>{mark}</w:pPr>{inner}"))
    }

    fn body(&mut self) -> String {
        let count = 4 + self.dice.under(7);
        let one = |_| match self.dice.under(6) {
            0 => "<w:p/>".to_string(),
            1..=3 if self.again => para(&self.image()),
            _ => self.paragraph(),
        };
        (0..count).map(one).collect::<String>() + &plain("末段。")
    }
}

/// 稿件里的公式都叫这个，看不出是哪一个。测试里在后面记着它在原件里叫什么，导出以前去掉，见 [`built`]。
const SUM: &str = "math";

/// 刚导入的稿件里每一处图、每一个公式各是原件里的哪一处，照先后。
fn named(book: &mut Book) -> HashMap<SourceId, String> {
    let mut names = HashMap::new();
    for (part, read) in PARTS {
        let found = read(&book.original, View::Accept).into_iter();
        let found = found.flat_map(|one| one.things).map(|one| one.1);
        let found = found.filter(|one| one.starts_with("[rI") || one.starts_with('{'));
        let (images, sums): (Vec<_>, Vec<_>) = found.partition(|one| one.starts_with('['));
        let (mut images, mut sums) = (images.into_iter(), sums.into_iter());
        let mine = book.paragraphs.iter_mut().filter(|one| one.part == part);
        for one in mine.flat_map(|one| &mut one.anchors) {
            match &mut one.what {
                Anchored::Image { original, .. } => {
                    *original = SourceId::random();
                    names.insert(*original, images.next().unwrap());
                }
                Anchored::Other { source, .. } if source == SUM => *source += &sums.next().unwrap(),
                _ => {}
            }
        }
        assert_eq!((images.next(), sums.next()), (None, None));
    }
    names
}

/// 照稿件真正的样子导一份：公式只说是公式。
fn built(book: &mut Book, options: ExportOptions) -> Result<Built, Failed> {
    let kept = book.paragraphs.clone();
    for one in book.paragraphs.iter_mut().flat_map(|one| &mut one.anchors) {
        if let Anchored::Other { source, .. } = &mut one.what
            && source.starts_with(SUM)
        {
            source.truncate(SUM.len());
        }
    }
    let built = book.build(options);
    book.paragraphs = kept;
    built
}

fn length(book: &Book, at: usize) -> usize {
    Book::units(&book.paragraphs[at].text) as usize
}

/// 改注文：换几个字、拆开、并回去、删掉一段。写着号的头几个字不动，靠它认是哪一条。
fn annotate(book: &mut Book, dice: &mut Dice) {
    let from = bodies(book);
    let at = from + dice.under(book.paragraphs.len() - from);
    let Some(text) = book.paragraphs.get(at).map(|one| &*one.text) else {
        return;
    };
    let named = |text: &str| text.starts_with('注');
    let head = text.find('。').filter(|_| named(text));
    let head = head.map_or(0, |at| Book::units(&text[..at]) as usize + 1);
    let size = length(book, at);
    let next = book.paragraphs.get(at + 1);
    match dice.under(6) {
        0 => drop(book.cut(at, (head + dice.under(size + 1 - head)) as u32)),
        1 if next.is_some_and(|next| !named(&next.text)) => book.merge(at),
        2 if head == 0 => book.remove(at),
        _ => {
            let start = head + dice.under(size + 1 - head);
            let end = (start + dice.under(3)).min(size);
            let count = dice.under(4);
            let new = dice.words(count);
            book.change(at, start as u32, end as u32, &new);
        }
    }
}

/// 改一下。`again`：同一张图用在了几处，不抄图。
fn edit(book: &mut Book, dice: &mut Dice, again: bool) {
    let count = bodies(book);
    if count < book.paragraphs.len() && dice.under(4) == 0 {
        return annotate(book, dice);
    }
    let at = dice.under(count);
    let size = length(book, at);
    match dice.under(13) {
        // 一段里剪下一截，贴到别处，或者贴回原处。
        10 | 11 if size > 1 => {
            let start = dice.under(size);
            let end = start + 1 + dice.under(size - start);
            let text: Vec<char> = book.paragraphs[at].text.chars().collect();
            let taken: String = text[start..end].iter().collect();
            book.change(at, start as u32, end as u32, "");
            let place = match dice.under(3) {
                0 => start,
                _ => dice.under(size - (end - start) + 1),
            };
            write(book, at, place as u32, &taken, dice.under(2) == 0);
        }
        // 光标停在图、公式前面打字。
        12 if !book.paragraphs[at].anchors.is_empty() => {
            let anchors = &book.paragraphs[at].anchors;
            let place = anchors[dice.under(anchors.len())].at;
            let count = 1 + dice.under(4);
            let new = dice.words(count);
            write(book, at, place, &new, true);
        }
        0..=2 => {
            let start = dice.under(size + 1);
            let end = (start + dice.under(4)).min(size);
            let new = dice.under(4);
            let mut new = dice.words(new);
            if dice.under(6) == 0 {
                new.push('\t');
            }
            book.change(at, start as u32, end as u32, &new);
        }
        3 | 4 => {
            let place = dice.under(size + 1);
            // 图和框是一个图形，跟着框走。拆到两段里、又删了一段的，本来就要拦，不在这里试。
            let anchors = &book.paragraphs[at].anchors;
            let framed = |one: &Anchor| matches!(&one.what, Anchored::Other { source, .. } if source == "textbox");
            let before = match anchors.iter().any(framed) {
                true => {
                    let text: String = book.paragraphs[at].text.chars().take(place).collect();
                    text.trim().is_empty() && !book.paragraphs[at].text.trim().is_empty()
                }
                false => dice.under(2) == 0,
            };
            split(book, at, place as u32, before);
        }
        5 if at + 1 < count => join(book, at),
        6 if count > 3 => book.remove(at),
        7 => book.shift(at, dice.under(count)),
        // 带图的一段抄一份，多半贴在旁边，有的再和原段并起来。
        8 if !again && pictured(book, at) => {
            let to = match dice.under(3) {
                0 => dice.under(count + 1),
                one => at + one - 1,
            };
            paste(book, at, to);
            let front = at.min(to);
            if dice.under(2) == 0 {
                join(book, front);
            }
        }
        _ => {
            let new = dice.words(4);
            book.insert(at, &new);
            book.paragraphs[at].part = Part::Body;
        }
    }
}

fn pictured(book: &Book, at: usize) -> bool {
    let mut all = book.paragraphs[at].anchors.iter();
    all.any(|one| matches!(one.what, Anchored::Image { .. }))
}

fn bodies(book: &Book) -> usize {
    let mut all = book.paragraphs.iter();
    all.position(|one| one.part != Part::Body)
        .unwrap_or(book.paragraphs.len())
}

/// 作者的建议和批注处置几条，再添几条建议和批注。
fn mark(book: &mut Book, dice: &mut Dice) {
    for one in &mut book.marks {
        if one.kind != MarkKind::Comment {
            continue;
        }
        match dice.under(8) {
            0 | 1 => one.state = MarkState::Rejected,
            2 => one.state = MarkState::Resolved,
            3 => one.replies.push(Reply {
                author: String::new(),
                body: "知道了。".into(),
                at: AT,
            }),
            _ => {}
        }
    }
    for at in 0..book.marks.len() {
        let one = book.marks[at].clone();
        if one.kind != MarkKind::Suggestion || !one.placed {
            continue;
        }
        match dice.under(4) {
            0 => book.marks[at].state = MarkState::Rejected,
            1 => {
                let paragraph = book.paragraphs.iter().position(|p| p.id == one.paragraph);
                let words = one.replacement.unwrap();
                book.marks[at].state = MarkState::Accepted;
                book.change(paragraph.unwrap(), one.start, one.end, &words);
            }
            _ => {}
        }
    }
    for nth in 0..dice.under(4) {
        let at = dice.under(bodies(book));
        let size = length(book, at);
        if size < 2 {
            continue;
        }
        let start = dice.under(size) as u32;
        let end = (start + 1 + dice.under(3) as u32).min(size as u32);
        let id = book.paragraphs[at].id;
        let new = dice.words(2);
        let mark = match nth % 2 {
            0 if touching(book, id, start, end) => continue,
            0 => book.suggest(at, "", &new),
            _ => book.comment(at, "", &format!("新批{nth}。")),
        };
        (mark.start, mark.end) = (start, end);
    }
}

fn open_in(book: &Book, id: ParagraphId) -> impl Iterator<Item = &Mark> {
    let all = book.marks.iter().filter(move |one| one.paragraph == id);
    all.filter(|one| one.placed && one.kind == MarkKind::Suggestion && one.state == MarkState::Open)
}

/// 有建议挨着这一截。
fn touching(book: &Book, id: ParagraphId, start: u32, end: u32) -> bool {
    open_in(book, id).any(|one| one.start <= end && one.end >= start)
}

/// 一样东西在第几个字以前：最早、最晚。
type Spot = (usize, usize);

/// 一段该读出来的：字，注号、图和公式。
struct Wanted {
    id: ParagraphId,
    text: Vec<char>,
    /// 同一个位置上的几条插入：从第几个字起，各是什么。谁在前都算对。
    ties: Vec<(usize, Vec<Vec<char>>)>,
    things: Vec<(Spot, String)>,
    /// 用过的建议，照先后：起、止、换上的字数。
    swaps: Vec<(usize, usize, usize)>,
    /// 带注音的词（连着改到它的建议）从哪里到哪里：批注的一头停在里面的，圈到边上也对。
    whole: Vec<Spot>,
}

/// 这几截排成某一种先后，正好是这些字。
fn shuffled(text: &[char], left: &[Vec<char>]) -> bool {
    let first = |nth: usize| {
        let mut rest = left.to_vec();
        let one = rest.remove(nth);
        text.strip_prefix(&*one)
            .is_some_and(|after| shuffled(after, &rest))
    };
    text.is_empty() && left.is_empty() || (0..left.len()).any(first)
}

impl Wanted {
    fn reads(&self, found: &[char]) -> bool {
        let mut at = 0;
        let ties = self.ties.iter().all(|(from, parts)| {
            let to = from + parts.iter().map(Vec::len).sum::<usize>();
            let same = found.get(at..*from) == Some(&self.text[at..*from]);
            at = to;
            same && found
                .get(*from..to)
                .is_some_and(|text| shuffled(text, parts))
        });
        ties && found.get(at..) == Some(&self.text[at..])
    }

    /// 批注的一头可以在哪里。
    fn edge(&self, at: usize) -> Spot {
        let (mut low, mut high) = self.spot(at);
        for one in &self.whole {
            if one.0 <= high && low <= one.1 {
                (low, high) = (low.min(one.0), high.max(one.1));
            }
        }
        (low, high)
    }

    /// 现稿第几个字，用过建议以后在第几个字以前。挨着的建议，换上的字在前在后都算对。
    fn spot(&self, at: usize) -> Spot {
        let mut shift = 0;
        let mut near: Option<Spot> = None;
        for &(start, end, size) in self.swaps.iter().take_while(|one| one.0 <= at) {
            let from = (start as isize + shift) as usize;
            if end >= at {
                near = Some((near.map_or(from, |one| one.0), from + size));
            }
            shift += size as isize - (end - start) as isize;
        }
        let here = (at as isize + shift) as usize;
        near.unwrap_or((here, here))
    }
}

/// 现稿的正文（或者注文），`suggested` 是用上哪几条建议。
fn wanted(
    book: &Book,
    part: Part,
    suggested: &HashSet<ai7_protocol::ids::MarkId>,
    images: &HashMap<SourceId, String>,
) -> Vec<Wanted> {
    let mut numbers = HashMap::new();
    for one in &book.paragraphs {
        if one.part == Part::Footnote {
            // 注文写着自己的号：“注12。”
            let number: String = one.text.chars().filter(char::is_ascii_digit).collect();
            numbers.insert(one.id, number);
        }
    }
    let name = |one: &Anchor| match &one.what {
        Anchored::Note { note } => Some(format!("[{}]", numbers[note])),
        Anchored::Image { original, .. } => Some(images[original].clone()),
        Anchored::Other { source, .. } if source.starts_with(SUM) => {
            Some(source[SUM.len()..].into())
        }
        // 和图是一个图形，认图就行。
        Anchored::Other { source, .. } if source == "textbox" => None,
        other => panic!("没有拼过这种：{other:?}"),
    };
    let mut out = Vec::new();
    for one in book.paragraphs.iter().filter(|one| one.part == part) {
        // 制表符读回来是空格。
        let old: Vec<char> = one.text.replace('\t', " ").chars().collect();
        let mut mine: Vec<&Mark> = open_in(book, one.id)
            .filter(|one| suggested.contains(&one.id))
            .collect();
        mine.sort_by_key(|one| (one.start, one.end));
        let (mut text, mut at) = (Vec::new(), 0);
        let (mut swaps, mut ties) = (Vec::new(), Vec::new());
        // 稿件里全是一个码元的字。
        for mark in mine {
            let (start, end) = (mark.start as usize, mark.end as usize);
            let new: Vec<char> = mark.replacement.as_deref().unwrap().chars().collect();
            text.extend(&old[at..start]);
            if start == end {
                match swaps.last() {
                    Some(&(from, to, _)) if (from, to) == (start, end) => {}
                    _ => ties.push((text.len(), Vec::new())),
                }
                ties.last_mut().unwrap().1.push(new.clone());
            }
            swaps.push((start, end, new.len()));
            text.extend(new);
            at = end;
        }
        text.extend(&old[at..]);
        let mut one = Wanted {
            id: one.id,
            text,
            ties,
            things: Vec::new(),
            swaps,
            whole: Vec::new(),
        };
        let mut words: Vec<Spot> = Vec::new();
        for at in (0..old.len()).filter(|&at| RUBY.contains(&old[at])) {
            match words.last_mut() {
                Some(last) if last.1 == at => last.1 = at + 1,
                _ => words.push((at, at + 1)),
            }
        }
        for (mut from, mut to) in words {
            for _ in 0..2 {
                for swap in &one.swaps {
                    if swap.0 < to && swap.1 > from {
                        (from, to) = (from.min(swap.0), to.max(swap.1));
                    }
                }
            }
            one.whole.push((one.spot(from).0, one.spot(to).1));
        }
        let anchors = book.paragraphs.iter().find(|p| p.id == one.id).unwrap();
        for anchor in &anchors.anchors {
            let spot = one.spot(anchor.at as usize);
            one.things.extend(name(anchor).map(|name| (spot, name)));
        }
        out.push(one);
    }
    out
}

/// 没有字的注的注号。稿件里没有它，单看它丢没丢，见 [`blanks`]。
const BLANK: &str = "[]";

/// 字对得上，注号和图落在该在的地方。`optional` 里的（作者自己删掉的）可以没有。
fn compare(found: &[Line], wanted: &[Wanted], optional: &HashSet<String>) -> Result<(), String> {
    // 只剩一个可有可无的图或注号的段，它在，段就在。
    let there = |name: &String| {
        found
            .iter()
            .any(|one| one.things.iter().any(|one| one.1 == *name))
    };
    let gone = |one: &&Wanted| {
        let mut things = one.things.iter();
        one.text.is_empty() && things.all(|one| optional.contains(&one.1) && !there(&one.1))
    };
    let still: Vec<&Wanted> = wanted.iter().filter(|one| !gone(one)).collect();
    let thing = |one: &&(usize, String)| one.1.starts_with(['[', '{']) && one.1 != BLANK;
    let solid = |one: &&Line| !one.text.is_empty() || one.things.iter().any(|one| thing(&one));
    let found: Vec<&Line> = found.iter().filter(solid).collect();
    let show = |all: &[char]| all.iter().collect::<String>();
    if found.len() != still.len() {
        let found: Vec<String> = found.iter().map(|one| show(&one.text)).collect();
        let still: Vec<String> = still.iter().map(|one| show(&one.text)).collect();
        return Err(format!("段数：{found:?}\n该是 {still:?}"));
    }
    for (found, wanted) in found.iter().zip(still) {
        if !wanted.reads(&found.text) {
            return Err(format!("{}\n该是 {}", found.show(), show(&wanted.text)));
        }
        let mut things: Vec<&(usize, String)> = found.things.iter().filter(thing).collect();
        for (spot, name) in &wanted.things {
            // 一张图抄了几份的，一处对一处。
            let there = |one: &&(usize, String)| one.1 == *name;
            let here = |one: &&(usize, String)| there(one) && spot.0 <= one.0 && one.0 <= spot.1;
            match things.iter().position(here) {
                Some(nth) => _ = things.remove(nth),
                None if optional.contains(name) && !things.iter().any(there) => {}
                None => return Err(format!("{}：{name} 该在 {spot:?}", found.show())),
            }
        }
        if !things.is_empty() {
            return Err(format!("{}：多出 {things:?}", found.show()));
        }
    }
    Ok(())
}

/// 没有字的注，注号要么还在，要么列出来了。
fn blanks(book: &Book, options: ExportOptions, built: &Built) -> Result<(), String> {
    let count = |bytes: &[u8]| {
        let all = body(bytes, View::Accept).into_iter();
        let all = all.flat_map(|one| one.things);
        all.filter(|one| one.1 == BLANK).count()
    };
    let (found, before) = (count(&built.bytes), count(&book.original));
    let said = built
        .lost
        .iter()
        .filter(|one| one.author.is_empty())
        .count();
    match options.show_edits {
        true if found <= before && said == 0 => Ok(()),
        false if found + said == before => Ok(()),
        _ => Err(format!(
            "没有字的注有 {before} 条，在 {found} 条，说了 {said} 条"
        )),
    }
}

/// 文本框里的批注：框在，它就在框里，只有一处；框没有了，它也没有了，列出来。
fn framed(
    book: &Book,
    built: &Built,
    boxed: &[(u32, String)],
    all: &[(Part, Vec<Line>, Vec<Wanted>)],
) -> Result<(), String> {
    /// 各处图形里的批注：在哪一张图旁边、是几号、在不在删掉的里面。
    fn walk(one: &Node, gone: bool, out: &mut Vec<(String, String, bool)>) {
        let gone = gone || one.name == "w:del";
        if one.name == "w:drawing" {
            let image = reader::pictured(one);
            let marks = one.every("w:commentReference").into_iter();
            let marks = marks.map(|one| one.attr("w:id").unwrap());
            out.extend(marks.map(|id| (image.clone(), id.to_string(), gone)));
            return;
        }
        one.kids.iter().for_each(|kid| walk(kid, gone, out));
    }
    let mut found = Vec::new();
    for (_, part) in reader::unzip(&built.bytes)
        .iter()
        .filter(|one| [BODY, NOTES].contains(&&**one.0))
    {
        walk(&reader::parse(part), false, &mut found);
    }
    for (comment, image) in boxed {
        let words = format!("原批{comment}。");
        let mark = book
            .marks
            .iter()
            .find(|one| one.body.as_ref() == Some(&words));
        let lines = all.iter().flat_map(|one| &one.1);
        let there = lines.flat_map(|one| &one.things).any(|one| one.1 == *image);
        let number = comment.to_string();
        let here: Vec<bool> = found
            .iter()
            .filter(|one| (&one.0, &one.1) == (image, &number))
            .map(|one| one.2)
            .collect();
        let anywhere = found.iter().filter(|one| one.1 == number).count();
        let said = built.lost.iter().any(|one| one.body == words);
        let left = |one: &Mark| built.left_out.iter().any(|two| two.0 == one.id);
        let refused = mark.is_some_and(|one| one.state == MarkState::Rejected);
        let right = match (refused, there) {
            (true, _) => anywhere == 0,
            (_, true) => here == [false] && anywhere == 1 && !said,
            _ => anywhere == 0 && (said || mark.is_some_and(left)) || here == [true] && !said,
        };
        if !right {
            return Err(format!(
                "框里的批注 {comment}：图在不在 {there}，批注在 {here:?}，共 {anywhere} 处，说没说 {said}"
            ));
        }
        // 回复和它在同一个框里。
        let rows = built
            .ledger
            .iter()
            .filter(|row| Some(row.mark) == mark.map(|one| one.id));
        for row in rows.filter_map(|row| row.comment.as_ref()) {
            let reply = (image.clone(), row.number.to_string(), false);
            if there && !found.contains(&reply) {
                return Err(format!("框里的批注 {comment} 的回复不在框里"));
            }
        }
    }
    Ok(())
}

/// 位置认准的批注，一条条看圈着哪一段的哪几个字。`all` 是正文和注文，各是读出来的和该是的。
fn covers(
    book: &Book,
    built: &Built,
    boxed: &[(u32, String)],
    all: &[(Part, Vec<Line>, Vec<Wanted>)],
) -> Result<(), String> {
    let mut numbers: HashMap<String, String> = HashMap::new();
    for row in &built.ledger {
        let one = row.comment.as_ref().filter(|_| row.removed.is_none());
        if let Some(one) = one {
            numbers.insert(format!("{:?}", row.mark), one.number.to_string());
        }
    }
    for mark in &book.marks {
        let body = mark.body.as_deref().unwrap_or_default();
        if mark.kind != MarkKind::Comment {
            continue;
        }
        // 原有的批注文里写着自己的号：“原批3。”；一模一样的，号在回复里：“回3。”
        let reply = mark.replies.first().map(|one| &*one.body);
        let own = body.strip_prefix("原批");
        let own = own.or(reply.and_then(|one| one.strip_prefix("回")));
        let framed = |one: &str| boxed.iter().any(|two| one == format!("{}。", two.0));
        if own.is_some_and(framed) {
            continue;
        }
        if let Some(own) = own.map(|one| one.trim_end_matches('。'))
            && mark.state == MarkState::Rejected
        {
            let name = format!("^{own}");
            let mut all = all
                .iter()
                .flat_map(|one| &one.1)
                .flat_map(|one| &one.things);
            match all.any(|one| one.1 == name) {
                true => return Err(format!("不要的批注 {own} 还在")),
                false => continue,
            }
        }
        if !mark.placed {
            continue;
        }
        let id = match own {
            Some(rest) => rest.trim_end_matches('。').to_string(),
            None => match numbers.get(&format!("{:?}", mark.id)) {
                Some(number) => number.clone(),
                // 按作者的修订写的说明，那处修订原样还在，就不用再写。
                None if !body.starts_with("新批") => continue,
                None => return Err(format!("批注没有进账：{:?}", built.left_out)),
            },
        };
        let home = book.paragraphs.iter().find(|one| one.id == mark.paragraph);
        let home = home.ok_or("批注的段不在了")?.part;
        let (_, found, wanted) = all.iter().find(|one| one.0 == home).unwrap();
        let paragraph = wanted.iter().position(|one| one.id == mark.paragraph);
        let paragraph = paragraph.ok_or("批注的段不在了")?;
        let place = |name: String| {
            found.iter().enumerate().find_map(|(line, one)| {
                let at = one.things.iter().find(|one| one.1 == name)?.0;
                Some((line, at))
            })
        };
        let wrong = |why: &str| {
            let lines: Vec<String> = found.iter().map(Line::show).collect();
            Err(format!(
                "批注 {id} {why}：{lines:#?}\n该在 {:?} {}..{}",
                wanted[paragraph].text.iter().collect::<String>(),
                mark.start,
                mark.end
            ))
        };
        let (Some(start), Some(end)) = (place(format!("‹{id}")), place(format!("{id}›")))
        else {
            return wrong("没有");
        };
        // 同一段：前面有字的段一样多。
        let filled = |at: usize| {
            found[..at]
                .iter()
                .filter(|one| !one.text.is_empty())
                .count()
        };
        let before = wanted[..paragraph]
            .iter()
            .filter(|one| !one.text.is_empty())
            .count();
        if start.0 != end.0 || filled(start.0) != before {
            return wrong("不在那一段");
        }
        let (low, high) = (
            wanted[paragraph].edge(mark.start as usize),
            wanted[paragraph].edge(mark.end as usize),
        );
        if start.1 < low.0 || start.1 > low.1 || end.1 < high.0 || end.1 > high.1 {
            return wrong("圈错了字");
        }
    }
    Ok(())
}

fn lines(bytes: &[u8], view: View) -> Vec<Line> {
    reader::lines(&reader::parse(&reader::unzip(bytes)[BODY]), view)
}

/// 正文，注号换成那条注自己写着的号：“注12。”
fn body(bytes: &[u8], view: View) -> Vec<Line> {
    let mut all = lines(bytes, view);
    let Some(notes) = reader::unzip(bytes).remove(NOTES) else {
        return all;
    };
    let notes = reader::parse(&notes);
    let numbers = notes.kids.iter().map(|note| {
        let words = reader::lines(note, view).into_iter();
        let number = words.flat_map(|one| one.text).filter(char::is_ascii_digit);
        let id = note.attr("w:id").unwrap();
        (
            format!("[{id}]"),
            format!("[{}]", number.collect::<String>()),
        )
    });
    let numbers: HashMap<String, String> = numbers.collect();
    for (_, name) in all.iter_mut().flat_map(|one| &mut one.things) {
        if let Some(number) = numbers.get(name) {
            name.clone_from(number);
        }
    }
    all
}

/// 注文，先后照部件里的。
fn notes(bytes: &[u8], view: View) -> Vec<Line> {
    let notes = reader::unzip(bytes).remove(NOTES);
    notes.map_or_else(Vec::new, |one| reader::lines(&reader::parse(&one), view))
}

/// 只看字、注号、图和公式，不看批注。
fn plainly(all: Vec<Line>) -> Vec<String> {
    let all = all.into_iter().map(|mut one| {
        one.things.retain(|one| one.1.starts_with(['[', '{']));
        one.show()
    });
    all.filter(|one| !one.is_empty()).collect()
}

fn check(book: &Book, options: ExportOptions, built: &Built, made: &Maker) -> Result<(), String> {
    reader::sound(&built.bytes);
    reader::lawful(&built.bytes);
    let left: HashSet<_> = built.left_out.iter().map(|one| one.0).collect();
    let suggested = match options.suggestions {
        true => {
            let all = book.marks.iter().map(|one| one.id);
            all.filter(|one| !left.contains(one)).collect()
        }
        false => HashSet::new(),
    };
    // 原件里作者删掉的注号和图。
    let names = |view| -> HashSet<String> {
        let all = lines(&book.original, view).into_iter();
        all.flat_map(|one| one.things).map(|one| one.1).collect()
    };
    let optional = &names(View::Reject) - &names(View::Accept);
    let mut accepted = Vec::new();
    for (part, read) in PARTS {
        let (found, wanted) = (
            read(&built.bytes, View::Accept),
            wanted(book, part, &suggested, &made.names),
        );
        compare(&found, &wanted, &optional)?;
        accepted.push((part, found, wanted));
    }
    blanks(book, options, built)?;
    if options.comments {
        covers(book, built, &made.boxed, &accepted)?;
        framed(book, built, &made.boxed, &accepted)?;
    }
    if options.show_edits {
        // 全部拒绝就是原件。
        for (_, read) in PARTS {
            let found = plainly(read(&built.bytes, View::Reject));
            let original = plainly(read(&book.original, View::Reject));
            if found != original {
                return Err(format!("拒绝以后 {found:?}\n该是 {original:?}"));
            }
        }
        return Ok(());
    }
    // 不记修订：全部拒绝就是没用建议的现稿。作者插的注号拒绝以后可以没有。
    let author = &names(View::Accept) - &names(View::Reject);
    let optional = &optional | &author;
    for (part, read) in PARTS {
        let found = read(&built.bytes, View::Reject);
        let wanted = wanted(book, part, &HashSet::new(), &made.names);
        compare(&found, &wanted, &optional)?;
    }
    Ok(())
}

#[test]
fn any_mess_of_edits_reads_back_as_the_manuscript() {
    let shown = ExportOptions {
        suggestions: true,
        comments: true,
        notes: false,
        show_edits: true,
    };
    let hidden = ExportOptions {
        show_edits: false,
        ..shown
    };
    let (mut tried, mut refused) = (0, Vec::new());
    for seed in SEEDS {
        let mut maker = Maker {
            dice: Dice::new(seed),
            // 有的稿子编号跨在大小两边。
            id: if seed % 8 == 0 { 0x0FFF_FFF0 } else { 1 },
            notes: String::new(),
            comments: String::new(),
            threads: String::new(),
            count: 0,
            boxed: Vec::new(),
            again: seed % 2 == 0,
            drawn: Vec::new(),
            names: HashMap::new(),
        };
        let body = maker.body();
        let parts = [
            ("footnotes", &*maker.notes),
            ("comments", &*maker.comments),
            ("commentsExtended", &*maker.threads),
        ];
        let choice = [IntoText, AsMarks][maker.dice.under(2)];
        let mut book = Book::open(docx(&body, &parts), choice);
        maker.names = named(&mut book);
        for _ in 0..maker.dice.under(7) {
            edit(&mut book, &mut maker.dice, maker.again);
        }
        mark(&mut book, &mut maker.dice);
        for options in [shown, hidden, ExportOptions::CLEAN] {
            tried += 1;
            let why = match built(&mut book, options) {
                Ok(built) => check(&book, options, &built, &maker).err(),
                Err(Failed::Blocked(blocked)) => {
                    refused.push((seed, blocked));
                    None
                }
                Err(other) => Some(format!("{other:?}")),
            };
            if let Some(why) = why {
                panic!("种子 {seed} {choice:?} {options:?}：{why}\n{body}");
            }
        }
    }
    // 里面没有该拒绝的稿子，上限是千分之一：这么多次里一次也不许有。
    println!("导了 {tried} 次，导不出来 {} 次", refused.len());
    assert!(refused.len() * 1000 <= tried, "导不出来的太多：{refused:?}");
}
