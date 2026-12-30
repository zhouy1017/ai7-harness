//! 建议和批注：哪些带、哪些作者的原样留着、写在哪几个字上，和导出账。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use ai7_protocol::{
    ids::{MarkId, ReplyId},
    ops::{
        import::{HiddenWhy, RevisionChoice},
        manuscript::Anchored,
        marks::{MarkKind, MarkSource, MarkState, ModelTier},
    },
};
use ai7_text::fingerprint;

use super::{
    Blocked, BlockedWhy, Entry, Failed, LeftOut, Lost, Mark, Request, Which, Written,
    compose::{Alive, Book, Live, Region, rank},
    leaves::{Kind, Leaves, Role, comment_mark, is_deletion, is_insertion},
    pair,
    plan::{At, Ed, Item, Sg, What, characters},
    said::{self, Said},
    veil::{Veil, alike, letters, veil},
    xml::{El, writable},
};
use crate::{
    import::{Annotation, moved_out},
    model::{self, Document, Inline, RevisionKind},
};

mod kept;
pub(super) mod ring;

use ring::Ring;

/// 编辑自己署的名。
pub(super) const EDITOR: &str = "编辑";
/// 批注号落在这一段里：避开别的软件从小往大编的号。
const LOW: u32 = 0x1000_0000;
const HIGH: u32 = 0x7FFF_FFFE;

/// 修订的署名和时间。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Signer {
    pub name: String,
    pub date: String,
}

/// 要写进文件的一条批注。
#[derive(Debug, Clone)]
pub(super) struct Comment {
    pub number: u32,
    /// 写的是哪一条标记，或者它下面的哪一条回复。
    pub mark: MarkId,
    pub reply: Option<ReplyId>,
    /// 回的是哪一条批注的号。
    pub parent: Option<String>,
    pub signer: String,
    pub date: String,
    pub text: String,
    pub said: Said,
    pub resolved: bool,
}

/// 写成修订的一条建议。
pub(super) struct Suggested<'a> {
    pub mark: &'a Mark,
    /// 现稿第几段的第几个字到第几个字。
    pub paragraph: usize,
    pub start: usize,
    pub end: usize,
    pub replacement: &'a str,
    /// 换上的每个字藏不藏。
    pub veils: Vec<Veil>,
    /// 作者的：原件重读出来的第几条。
    base: Option<usize>,
    /// 作者的：那一处修订在原件里排第几。别的排在最后。
    turn: usize,
    /// 作者的：换上的字写在删掉的第几个字前面。写在最后的没有。另写时也这样，圈着哪一头的批注才圈得准。
    split: Option<usize>,
    /// 作者的：由原件里挨着的几处合成的，各是哪天。
    dates: Dates,
    /// 原件里的那一处修订原样留着：哪个单元的第几处。
    pub alive: Option<(usize, usize)>,
    /// 写进去的字上记着的号。
    pub token: u32,
    /// 只盖到半个拆不开的元素，整个换掉时，前后多带上几个字。
    pub around: (usize, usize),
}

impl Suggested<'_> {
    /// 写在批注里的说法：藏着的字不写出来。
    fn spoken(&self) -> String {
        let veils = self.veils.iter().map(Option::is_some);
        said::spoken(self.replacement.chars().zip(veils))
    }

    /// 作者的。
    pub(super) fn authored(&self) -> bool {
        self.base.is_some()
    }
}

/// 几截字各是哪天的，按先后：一截几个字、原件里写的时间（没写的是空的）。
/// 导入把同一个人挨着的几处修订合成一条建议，另写时要各归各的。
#[derive(Default)]
struct Dates {
    removed: Vec<(usize, String)>,
    added: Vec<(usize, String)>,
}

/// 一条建议的每个字归哪个署名。`rest` 是不在里面的。
struct Signs {
    removed: Vec<u32>,
    added: Vec<u32>,
    rest: Sg,
}

impl Signs {
    fn removed(&self, at: usize) -> Sg {
        self.of(self.removed.get(at))
    }

    fn added(&self, at: Option<usize>) -> Sg {
        let one = self.of(at.and_then(|at| self.added.get(at)));
        Sg { add: true, ..one }
    }

    fn of(&self, signer: Option<&u32>) -> Sg {
        let signer = signer.copied().unwrap_or(self.rest.signer);
        Sg {
            signer,
            ..self.rest
        }
    }
}

/// 写成批注的一条。
struct Thread<'a> {
    mark: &'a Mark,
    from: At,
    to: At,
    text: String,
}

/// 原件自带、还留着的一条批注。
struct Held<'a> {
    /// 原件的第几条。
    comment: usize,
    /// 现稿里盖着哪里。有一部分没有着落的没有。
    span: Option<(At, At)>,
    /// 原件里没有圈着字、那几段又没动过的，起止停在现稿的哪里。`span` 是导入时扩成的旁边一个字。
    stands: Option<(At, At)>,
    /// 起止写在前一段末尾、后一段开头，中间又添了东西：不挪就把添的也圈进去了。
    spilled: bool,
    /// 原件里它的记号不成一套，或者一处也没有，回复没有地方跟：整套另写。
    torn: bool,
    /// 回复挂在头一部分上。
    first: &'a Mark,
    note: &'a Annotation,
}

/// 一条批注从原件的第几段圈到第几段，两头各是不是写在段落外面：Word 圈整段的时候，起止写在两段中间。写在外面
/// 的，那一头整段都圈着。
#[derive(Clone, Copy)]
struct Circle {
    from: usize,
    to: usize,
    outside: [bool; 2],
}

/// 圈着的那几个字现在还有没有。
#[derive(Clone, Copy, Default)]
struct Remains {
    /// 还在现稿里的，从哪里到哪里。
    kept: Option<(At, At)>,
    /// 删掉的，头一个、末一个是第几处的第几项。
    gone: Option<[(usize, usize); 2]>,
    /// 写在段落里的那一头是第几处的第几项。
    spot: Option<(usize, usize)>,
}

/// 写出来以后批注该落在哪里，自检用。
pub(super) struct Placed {
    /// 批注的 `w:id`。
    pub id: String,
    pub from: At,
    pub to: At,
    /// 原件里就没有圈着字，导入时扩成了旁边的一个字。
    pub point: bool,
}

/// 写好的正文和注文里，还有记号的批注是哪几个号。
#[derive(Default)]
pub(super) struct Pointed {
    /// 有引用的。
    cited: HashSet<String>,
    /// 起、止、引用有一样就算。
    pub any: HashSet<String>,
}

impl Pointed {
    /// 加上这个部件里的。
    pub(super) fn learn(&mut self, root: &El) {
        root.walk(&mut |one| {
            if let Some(id) = one.attr("w:id").filter(|_| comment_mark(&one.name)) {
                self.any.insert(id.to_string());
                if one.name == "w:commentReference" {
                    self.cited.insert(id.to_string());
                }
            }
        });
    }
}

pub(super) struct Marks<'a> {
    /// 头一个是编辑自己。
    pub signers: Vec<Signer>,
    pub suggested: Vec<Suggested<'a>>,
    pub live: Live,
    threads: Vec<Thread<'a>>,
    /// 按作者的修订写的说明：那一处的修订原样还在的，不用再写。
    echoes: Vec<(usize, Thread<'a>)>,
    held: Vec<Held<'a>>,
    /// 位置变过，写好以前要看一眼的。
    moved: Vec<usize>,
    /// 有起有止的，圈着原件的哪里。
    circles: BTreeMap<usize, Circle>,
    /// 其中段落挪了、并了、删了的：记号留在原处，圈着的就不是那几个字了。圈着的字现在在哪里。
    drifted: BTreeMap<usize, Remains>,
    /// 每一条圈着作者插进来的哪几个字。
    rings: Vec<Ring>,
    /// 编辑自己的批注收回来的、作者的批注改写过的，这次按新的号写在哪里：按原件的第几条记。
    own: HashMap<usize, ring::Site<'a>>,
    /// 各处的第几项是从原件的哪里搬来的，只用来看圈着的字准不准。`Err`：单凭一个字认的，说不准。
    pub claims: Vec<Vec<Result<Option<u32>, ()>>>,
    /// 其中圈不准的，和说的是什么。
    pub loosened: HashMap<usize, String>,
    /// 编辑重新放过位置的，照新的位置写。
    pub replaced: HashSet<usize>,
    /// 还圈着插进来的字的。
    circled: HashSet<usize>,
    /// 要把它们圈准，还得重写原件的哪几个单元。
    pub wants: HashSet<usize>,
    /// 现稿哪几段、原件哪几个单元要重写。
    pub needs: HashSet<usize>,
    pub touched: HashSet<usize>,
    /// 每条原有批注的起止和引用在原件的哪几段。
    spots: Vec<Vec<usize>>,
    /// 哪几条的起写在段落里。
    begun: HashSet<usize>,
    /// 哪几条有范围，不只是一个引用点。
    ranged: HashSet<usize>,
    /// 哪几条有引用。没有引用的，Word 里看不见。
    cited: HashSet<usize>,
    /// 每条原有批注归到最上面的哪一条。
    pub tops: Vec<usize>,
    pub dropped: HashSet<usize>,
    /// 起止挪了地方、另写的原有批注。
    pub moved_away: HashSet<usize>,
    /// 原有批注新加的回复。
    pub replies: HashMap<u32, Vec<u32>>,
    pub done: Vec<(usize, bool)>,
    pub comments: Vec<Comment>,
    pub placed: Vec<Placed>,
    pub ledger: Vec<Entry>,
    pub left_out: Vec<(MarkId, LeftOut)>,
    pub lost: Vec<Lost>,
    /// 引给编辑看的原件批注：第几条，引了什么。
    pub told: Vec<(usize, String)>,
    pub number: String,
}

fn name_of(source: &MarkSource) -> String {
    match source {
        MarkSource::Editor => EDITOR,
        MarkSource::Model { tier, .. } => match tier {
            Some(ModelTier::Low) => "AI7（低档模型）",
            Some(ModelTier::Medium) => "AI7（中档模型）",
            Some(ModelTier::High) => "AI7（高档模型）",
            None => "AI7（模型）",
        },
        MarkSource::Author { name } => signed(name),
    }
    .to_string()
}

pub(super) fn signed(name: &str) -> &str {
    if name.is_empty() { "作者" } else { name }
}

/// Unix 秒写成 Word 用的时间。`offset` 是当地时间早几秒。
pub(super) fn time(at: i64, offset: i32) -> String {
    let at = at.saturating_add(i64::from(offset));
    let (days, seconds) = (at.div_euclid(86_400), at.rem_euclid(86_400));
    // 公历换算：以三月为一年的开头，四百年一轮。
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day = z.rem_euclid(146_097);
    let year = (day - day / 1460 + day / 36524 - day / 146_096) / 365;
    let of_year = day - (365 * year + year / 4 - year / 100);
    let month = (5 * of_year + 2) / 153;
    let date = of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = year + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{date:02}T{:02}:{:02}:{:02}Z",
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60
    )
}

/// 导出号：由原件、稿子、标记和选项算出，同样的东西号相同。
fn export_number(request: &Request<'_>) -> String {
    let mut sum = 0;
    // 每一样单独加进去，字的长短变了也不会和下一样串起来。
    let mut add = |text: &str| sum = fingerprint(&format!("{sum:032x}{text}"));
    let options = request.options;
    for one in [
        options.suggestions,
        options.comments,
        options.notes,
        options.show_edits,
        request.choice == RevisionChoice::AsMarks,
    ] {
        add(if one { "1" } else { "0" });
    }
    let original = request.original;
    let halves = original.chunks(1 << 16).map(|chunk| {
        let spelled: String = chunk.iter().map(|&byte| char::from(byte)).collect();
        fingerprint(&spelled)
    });
    add(&halves
        .fold(0_u128, |all, one| all.rotate_left(7) ^ one)
        .to_string());
    for one in request.paragraphs {
        let part = rank(one.part);
        let anchors = one.anchors.len();
        add(&format!("{} {part} {} {anchors}", one.id, one.level));
        add(&one.text);
        for anchor in &one.anchors {
            let (kind, what) = match &anchor.what {
                Anchored::Note { note } => ("note", note.to_string()),
                Anchored::Image {
                    source, original, ..
                } => ("image", format!("{original} {source}")),
                Anchored::Field { end } => ("field", end.to_string()),
                Anchored::Hidden { end, why } => {
                    let why = match why {
                        HiddenWhy::Hidden => "hidden",
                        HiddenWhy::SameColour => "same colour",
                        HiddenWhy::TooSmall => "too small",
                        HiddenWhy::ZeroWidth => "zero width",
                    };
                    ("hidden", format!("{end} {why}"))
                }
                Anchored::BookmarkStart { source } => ("bookmark start", source.clone()),
                Anchored::BookmarkEnd { source } => ("bookmark end", source.clone()),
                Anchored::CommentStart { source } => ("comment start", source.clone()),
                Anchored::CommentEnd { source } => ("comment end", source.clone()),
                Anchored::Other { source, .. } => ("other", source.clone()),
            };
            add(&format!("{} {kind} {what}", anchor.at));
        }
    }
    for one in request.marks {
        let kind = match one.kind {
            MarkKind::Suggestion => "suggestion",
            MarkKind::Comment => "comment",
            MarkKind::Note => "note",
            MarkKind::Highlight => "highlight",
        };
        let state = match one.state {
            MarkState::Open => "open",
            MarkState::Accepted => "accepted",
            MarkState::Rejected => "rejected",
            MarkState::Resolved => "resolved",
        };
        add(&format!(
            "{} {kind} {state} {} {} {} {} {}",
            one.id, one.paragraph, one.placed, one.start, one.end, one.at
        ));
        add(&name_of(&one.source));
        for words in [&one.replacement, &one.body] {
            add(if words.is_some() { "1" } else { "0" });
            add(words.as_deref().unwrap_or_default());
        }
        let group = one.group.map(|group| group.to_string());
        add(&group.unwrap_or_default());
        add(&one.replies.len().to_string());
        for reply in &one.replies {
            add(&reply.author);
            add(&reply.body);
            add(&reply.at.to_string());
        }
    }
    format!("{sum:032x}")
}

/// 取过的号。
struct Numbers(HashSet<u32>);

impl Numbers {
    fn new(doc: &Document) -> Self {
        let decimal = doc.comments.iter().filter_map(|one| one.id.parse().ok());
        let hex = doc
            .comments
            .iter()
            .flat_map(|one| [&one.para_id, &one.durable_id])
            .chain(doc.paragraphs.iter().map(|one| &one.para_id))
            .filter_map(|one| u32::from_str_radix(one.as_deref()?, 16).ok());
        Self(decimal.chain(hex).collect())
    }

    fn take(&mut self, of: &str) -> u32 {
        let span = u128::from(HIGH - LOW + 1);
        let mut number = LOW + (fingerprint(of) % span) as u32;
        while !self.0.insert(number) {
            number = if number >= HIGH { LOW } else { number + 1 };
        }
        number
    }
}

/// 每条批注归到最上面那一条。绕成圈的停在圈里。
fn tops(comments: &[model::Comment]) -> Vec<usize> {
    let mut known: Vec<Option<usize>> = vec![None; comments.len()];
    let mut seen = vec![usize::MAX; comments.len()];
    for start in 0..comments.len() {
        let mut path = Vec::new();
        let mut at = start;
        let top = loop {
            if let Some(top) = known[at] {
                break top;
            }
            seen[at] = start;
            path.push(at);
            match comments[at].parent {
                Some(parent) if parent < comments.len() && seen[parent] != start => at = parent,
                _ => break at,
            }
        };
        for one in path {
            known[one] = Some(top);
        }
    }
    let all = known.into_iter().enumerate();
    all.map(|(at, top)| top.unwrap_or(at)).collect()
}

/// 原件里的一个元素在哪天的插入、删除里，按它在部件里的开头记。
type Dated<'e> = HashMap<usize, (Option<&'e str>, Option<&'e str>)>;

fn dated<'e>(element: &'e El, inside: (Option<&'e str>, Option<&'e str>), out: &mut Dated<'e>) {
    for one in &element.kids {
        let mut inside = inside;
        let date = one.attr("w:date").unwrap_or_default();
        if is_insertion(&one.name) {
            inside.0 = Some(date);
        } else if is_deletion(&one.name) {
            inside.1 = Some(date);
        }
        if inside != (None, None) {
            out.insert(one.start, inside);
        }
        dated(one, inside, out);
    }
}

/// 一条建议在原件里是哪一处修订。
#[derive(Default)]
struct Known {
    /// 哪个单元的第几处。移动成不了原样留着的，没有。
    whole: Option<(usize, usize)>,
    /// 原件里的第几处修订，移动也算：排先后用。
    revision: Option<usize>,
    /// 换上的字写在删掉的第几个字前面。写在最后的、分在几处的没有。
    split: Option<usize>,
    dates: Dates,
}

/// 原件的每一条建议是哪一处修订。和导入数得一样，署名、时间、位置、内容都对得上才算；
/// 全一样的照先后，一处只归一条。
fn revisions(book: &Book<'_>, elements: &[(&El, (bool, bool))]) -> Vec<Known> {
    #[derive(Default)]
    struct Change {
        start: u32,
        end: u32,
        removed: String,
        added: String,
        /// 换上的字各写在删掉的第几个字前面。
        splits: BTreeSet<usize>,
        dates: Dates,
    }
    let base = book.base;
    let moved_out = moved_out(book.doc);
    let mut found: Vec<Known> = Vec::new();
    while found.len() < base.suggestions.len() {
        let at = found.len();
        let unit = book.unit_of[base.suggestions[at].paragraph];
        let laids = &book.units[unit].laids;
        let end = at + base.suggestions[at..].partition_point(|one| one.paragraph < laids.end);
        // 移动插进来的另记一条，和导入一样。
        let mut changes: BTreeMap<(usize, bool), Change> = BTreeMap::new();
        let mut place = 0;
        for paragraph in book.units[unit].paragraphs.clone() {
            let mut known = Dated::new();
            if revised(elements[paragraph].0) {
                dated(elements[paragraph].0, (None, None), &mut known);
            }
            for inline in &book.doc.paragraphs[paragraph].content {
                let Inline::Text(run) = inline else { continue };
                let known = known.get(&run.bytes.start).copied().unwrap_or_default();
                // 套在段落外面的修订，段落里看不见它的时间。
                let date = |found: Option<&str>, revision: usize| match found {
                    Some(date) => date.to_string(),
                    None => book.doc.revisions[revision].at.clone().unwrap_or_default(),
                };
                let count = run.text.chars().count();
                let length = ai7_text::utf16_len(&run.text);
                let new = Change {
                    start: place,
                    end: place,
                    ..Default::default()
                };
                match (run.revised.inserted, run.revised.deleted) {
                    (None, None) => place += length,
                    (None, Some(revision)) => {
                        let change = changes.entry((revision, false)).or_insert(new);
                        place += length;
                        change.removed.push_str(&run.text);
                        change.end = place;
                        change.dates.removed.push((count, date(known.1, revision)));
                    }
                    (Some(revision), None) => {
                        let moved = book.doc.revisions[revision].kind == RevisionKind::Move;
                        // 移过来的不成建议：旁边有一笔插入和它一模一样的，不能认到它头上。
                        if moved && moved_out[revision] {
                            continue;
                        }
                        let change = changes.entry((revision, moved)).or_insert(new);
                        change.splits.insert(change.removed.chars().count());
                        change.added.push_str(&run.text);
                        change.dates.added.push((count, date(known.0, revision)));
                    }
                    (Some(_), Some(_)) => {}
                }
            }
        }
        for one in &base.suggestions[at..end] {
            let start = base.paragraphs[one.paragraph].place.starts_at + one.start;
            let same = changes.iter().find(|((revision, _), change)| {
                let revision = &book.doc.revisions[*revision];
                (change.start, change.end - change.start) == (start, one.end - one.start)
                    && revision.author.as_deref().unwrap_or_default() == one.author
                    && revision.at == one.at
                    && change.removed == one.quote
                    && change.added == one.replacement
            });
            let same = same.map(|one| *one.0);
            let taken = same.and_then(|one| Some((one, changes.remove(&one)?)));
            found.push(match taken {
                Some(((revision, _), change)) => {
                    let still = book.doc.revisions[revision].kind != RevisionKind::Move;
                    let count = change.removed.chars().count();
                    let split = change.splits.first().filter(|_| change.splits.len() == 1);
                    Known {
                        whole: still.then_some((unit, revision)),
                        revision: Some(revision),
                        split: split.copied().filter(|split| *split < count),
                        dates: change.dates,
                    }
                }
                None => Known::default(),
            });
        }
    }
    found
}

/// 段落里有没有插入、删除的修订。文本框和公式里的不算，那归 `flatten` 管。
fn revised(element: &El) -> bool {
    element.kids.iter().any(|one| match one.name.as_str() {
        "w:txbxContent" | "m:oMath" | "m:oMathPara" => false,
        name => is_insertion(name) || is_deletion(name) || revised(one),
    })
}

/// 原件里的一条批注导进来分成的几截：第几截、现在在现稿第几段、现在的样子。
type Parts<'a> = BTreeMap<usize, Vec<(usize, Option<usize>, &'a Mark)>>;

impl<'a> Marks<'a> {
    pub(super) fn new(book: &Book<'a>, elements: &[(&El, (bool, bool))]) -> Self {
        let doc = book.doc;
        let request = book.request;
        let mut out = Self {
            signers: vec![Signer {
                name: EDITOR.to_string(),
                date: time(request.at, request.offset),
            }],
            suggested: Vec::new(),
            live: Live::new(),
            threads: Vec::new(),
            echoes: Vec::new(),
            held: Vec::new(),
            moved: Vec::new(),
            circles: BTreeMap::new(),
            drifted: BTreeMap::new(),
            rings: Vec::new(),
            own: HashMap::new(),
            claims: Vec::new(),
            loosened: HashMap::new(),
            replaced: HashSet::new(),
            circled: HashSet::new(),
            wants: HashSet::new(),
            needs: HashSet::new(),
            touched: HashSet::new(),
            spots: vec![Vec::new(); doc.comments.len()],
            begun: HashSet::new(),
            ranged: HashSet::new(),
            cited: HashSet::new(),
            tops: tops(&doc.comments),
            dropped: HashSet::new(),
            moved_away: HashSet::new(),
            replies: HashMap::new(),
            done: Vec::new(),
            comments: Vec::new(),
            placed: Vec::new(),
            ledger: Vec::new(),
            left_out: Vec::new(),
            lost: Vec::new(),
            told: Vec::new(),
            number: export_number(request),
        };
        if !doc.comments.is_empty() {
            out.find_spots(doc, elements);
            out.find_circles(book);
        }
        out.sort(book, elements);
        out.touch(book, elements);
        out
    }

    fn find_spots(&mut self, doc: &Document, elements: &[(&El, (bool, bool))]) {
        let numbers: HashMap<&str, usize> = doc
            .comments
            .iter()
            .enumerate()
            .map(|(at, one)| (&*one.id, at))
            .collect();
        for (at, (element, _)) in elements.iter().enumerate() {
            element.walk(&mut |one| {
                if comment_mark(&one.name)
                    && let Some(&comment) = one.attr("w:id").and_then(|id| numbers.get(id))
                {
                    self.spots[comment].push(at);
                    match one.name.as_str() {
                        "w:commentRangeStart" => _ = self.begun.insert(comment),
                        "w:commentRangeEnd" => _ = self.ranged.insert(comment),
                        "w:commentReference" => _ = self.cited.insert(comment),
                        _ => {}
                    }
                }
            });
        }
    }

    /// 每条批注从哪里圈到哪里。写在段落之间的，导入时起的一头归到后一段，止的一头归到前一段。
    fn find_circles(&mut self, book: &Book<'_>) {
        let mut starts = HashMap::new();
        let mut found = Vec::new();
        for (at, one) in book.doc.paragraphs.iter().enumerate() {
            for inline in &one.content {
                match inline {
                    Inline::Anchor(model::Anchor::CommentStart(one)) => {
                        starts.insert(*one, at);
                    }
                    Inline::Anchor(model::Anchor::CommentEnd(one)) => {
                        found.extend(starts.remove(one).map(|from| (*one, from, at)));
                    }
                    _ => {}
                }
            }
        }
        for (comment, from, to) in found {
            let outside = [&self.begun, &self.ranged].map(|all| !all.contains(&comment));
            if !self.cited.contains(&comment) {
                continue;
            }
            self.ranged.insert(comment);
            let one = Circle { from, to, outside };
            self.circles.insert(comment, one);
            if !book.boxed.contains(&comment) && drifted(book, one) {
                self.drifted.insert(comment, Remains::default());
            }
        }
    }

    /// 标记分开：写成修订的、写成批注的、原件自带的。
    fn sort(&mut self, book: &Book<'a>, elements: &[(&El, (bool, bool))]) {
        let request = book.request;
        let options = request.options;
        let base = book.base;
        let wanted = |mark: &Mark| match mark.kind {
            MarkKind::Suggestion => options.suggestions && mark.state == MarkState::Open,
            MarkKind::Comment => matches!(mark.state, MarkState::Open | MarkState::Resolved),
            MarkKind::Note => {
                options.notes && matches!(mark.state, MarkState::Open | MarkState::Resolved)
            }
            MarkKind::Highlight => false,
        };
        let mut parts: Parts<'a> = BTreeMap::new();
        for (mark, &original) in request.marks.iter().zip(&book.originals) {
            if !wanted(mark) {
                continue;
            }
            let current = book.index.get(&mark.paragraph).copied();
            let current = current.filter(|_| mark.placed);
            // 原件自带的批注，位置认不准也照原样留着。
            if mark.kind == MarkKind::Comment
                && let Some(at) = original
                && let Some(comment) = base.comments[at].comment
            {
                let all = parts.entry(comment).or_default();
                all.push((at, current, mark));
                continue;
            }
            if mark.kind == MarkKind::Comment && !options.comments {
                continue;
            }
            let Some(current) = current else {
                self.left_out.push((mark.id, LeftOut::NoParagraph));
                continue;
            };
            let text = &book.paragraph(current).text;
            let start = characters(text, mark.start);
            let end = characters(text, mark.end).max(start);
            let body = mark.body.as_deref().unwrap_or_default();
            let thread = |text| Thread {
                mark,
                from: (current, start),
                to: (current, end),
                text,
            };
            match mark.kind {
                MarkKind::Suggestion => {
                    let veils = self.veils(book, mark, (current, start));
                    self.suggested.push(Suggested {
                        mark,
                        paragraph: current,
                        start,
                        end,
                        replacement: mark.replacement.as_deref().unwrap_or_default(),
                        veils,
                        base: original,
                        turn: usize::MAX,
                        split: None,
                        dates: Dates::default(),
                        alive: None,
                        token: 0,
                        around: (0, 0),
                    });
                }
                MarkKind::Note => self.threads.push(thread(format!("备注：{body}"))),
                _ if let Some(at) = original => {
                    // 那一处修订原样留着时，说明不用写。编辑把说明挪到了别的段、在下面写了回复、标了已解决的，
                    // 单靠修订说不出来，要写。
                    let unit = |laid: usize| book.unit_of[laid];
                    let home = book.base_of[current].map(unit);
                    let moved = home != Some(unit(base.comments[at].paragraph));
                    if moved || !mark.replies.is_empty() || mark.state == MarkState::Resolved {
                        self.needs.insert(current);
                    }
                    self.echoes.push((at, thread(body.to_string())));
                }
                _ => self.threads.push(thread(body.to_string())),
            }
        }
        self.hold(book, parts);
        self.settle(book, elements);
    }

    /// 一条建议换上的每个字藏不藏。编辑和模型的照换掉的头一个字，接受以后稿面上就是这样标的；
    /// 作者的照原件。作者的那几个字里有藏着的、又被改写过，说不清是哪几个了，就都写成藏着，说一声。
    fn veils(&mut self, book: &Book<'_>, mark: &Mark, (current, start): At) -> Vec<Veil> {
        let words = mark.replacement.as_deref().unwrap_or_default();
        let count = words.chars().count();
        let Some(Which::Suggestion(at)) = mark.imported.map(|one| one.which) else {
            return vec![book.veils.at(current, start); count];
        };
        let one = &book.base.suggestions[at as usize];
        if one.replacement == words {
            return letters(words, one.hidden.iter().copied());
        }
        // 导入时补成了整个字、和旁边的几处并成一条的，旁边的字也在里面。
        let whole = pair::whole(book.base, at as usize);
        let hidden = match &whole {
            Some(whole) if whole.words == words => {
                return letters(words, whole.hidden.iter().copied());
            }
            Some(whole) => &whole.hidden,
            None => &one.hidden,
        };
        let odd = hidden.iter().any(|one| veil(one.2).is_some());
        if !odd {
            return vec![None; count];
        }
        self.lost.push(Lost {
            author: String::new(),
            body: "作者的一条修改建议里有藏着的字，建议又改写过，分不清哪几个字该藏。\
                   换上的字都写成了隐藏的，请在 Word 里核对。"
                .into(),
        });
        vec![Some(HiddenWhy::Hidden); count]
    }

    /// 原件自带的批注：留着的、删掉的、改了“已解决”的。
    fn hold(&mut self, book: &Book<'a>, parts: Parts<'a>) {
        let doc = book.doc;
        let base = book.base;
        let options = book.request.options;
        let mut count: HashMap<usize, usize> = HashMap::new();
        for one in base.comments.iter().filter_map(|one| one.comment) {
            *count.entry(one).or_default() += 1;
        }
        for (at, &top) in self.tops.iter().enumerate() {
            let gone = book.marked && count.contains_key(&top) && !parts.contains_key(&top);
            if !options.comments || gone {
                self.dropped.insert(at);
            }
        }
        if !options.comments {
            return;
        }
        for (comment, mut all) in parts {
            all.sort_by_key(|one| one.0);
            let (at, _, first) = all[0];
            let note = &base.comments[at];
            let said = !new_replies(book, first).is_empty();
            let resolved = first.state == MarkState::Resolved;
            let changed = resolved != doc.comments[comment].resolved;
            // 在文本框里的跟着框走，挂着的那个字改没改、在不在都不管。
            if book.boxed.contains(&comment) {
                self.held.push(Held {
                    comment,
                    span: None,
                    stands: None,
                    spilled: false,
                    torn: false,
                    first,
                    note,
                });
                self.done.extend(changed.then_some((comment, resolved)));
                continue;
            }
            let held = self.held.len();
            let mut same = all.len() == count[&comment];
            let mut span: Option<(At, At)> = None;
            let mut own = None;
            let mut whole = same;
            for &(at, current, mark) in &all {
                let note = &base.comments[at];
                let Some(current) = current else {
                    (whole, same) = (false, false);
                    continue;
                };
                let text = &book.paragraph(current).text;
                let from = characters(text, mark.start);
                let to = characters(text, mark.end).max(from);
                let (from, to) = ((current, from), (current, to));
                own = own.or((mark.id == first.id).then_some((from, to)));
                span = Some(span.map_or((from, to), |one| (one.0.min(from), one.1.max(to))));
                same &= book.places[current] == Some(note.paragraph)
                    && *text == base.paragraphs[note.paragraph].text
                    && (mark.start, mark.end) == (note.start, note.end);
            }
            let span = span.filter(|_| whole);
            // 那几段都没有动过的，记号还停在原来的地方。
            let still = |(laid, at): (usize, u32)| {
                let current = book.places.iter().position(|one| *one == Some(laid))?;
                let text = &book.paragraph(current).text;
                let same = *text == base.paragraphs[laid].text;
                same.then(|| (current, characters(text, at)))
            };
            let stands = note
                .stands
                .and_then(|[one, two]| still(one).zip(still(two)));
            // 都写在段落里的，记号跟着字走，后面还要看一遍。
            let outside = self.circles.get(&comment).map(|one| one.outside);
            let drifted = self.drifted.contains_key(&comment) && outside != Some([false; 2]);
            let spilled =
                span.is_some_and(|span| drifted || self.spilled(book, comment, &all, span));
            let torn = said && own.is_some() && book.torn.contains(&comment);
            let span = span.or(own.filter(|_| torn));
            if !same || spilled || torn {
                self.moved.push(held);
                self.touch_comment(book, comment);
                self.needs
                    .extend(span.iter().flat_map(|one| [one.0.0, one.1.0]));
            }
            self.held.push(Held {
                comment,
                span,
                stands,
                spilled,
                torn,
                first,
                note,
            });
            if first.placed && changed {
                self.done.push((comment, resolved));
            } else if !first.placed && (changed || said) {
                // 位置待确认的照原样留着，编辑的回复和“已解决”没有带出去。
                self.left_out.push((first.id, LeftOut::NoParagraph));
            }
        }
    }

    /// 起止写在它批的那几段外面，那一头又添了一段，或者有一条在边上加字的建议。
    fn spilled(
        &self,
        book: &Book<'a>,
        comment: usize,
        all: &[(usize, Option<usize>, &'a Mark)],
        (from, to): (At, At),
    ) -> bool {
        let laid = |one: &(usize, Option<usize>, &Mark)| book.base.comments[one.0].paragraph;
        let (Some(first), Some(last)) = (all.iter().map(laid).min(), all.iter().map(laid).max())
        else {
            return false;
        };
        let spots = &self.spots[comment];
        let (first_of, last_of) = (
            &book.base.paragraphs[first].from,
            &book.base.paragraphs[last].from,
        );
        let before = spots.iter().min() < first_of.first();
        let after = spots.iter().max() > last_of.last();
        // 作者自己插在那里、段里又没动过的不算：在圈里还是圈外，原件里已经是那样了。
        let theirs = |one: &Suggested<'_>| {
            one.base.is_some_and(|at| {
                let base = &book.base.suggestions[at];
                book.places[one.paragraph] == Some(base.paragraph)
                    && book.paragraph(one.paragraph).text
                        == book.base.paragraphs[base.paragraph].text
                    && (one.mark.start, one.mark.end) == (base.start, base.end)
                    && one.replacement == base.replacement
            })
        };
        let grown = |at: At| {
            let mut all = self.suggested.iter();
            all.any(|one| {
                one.paragraph == at.0 && (one.start, one.end) == (at.1, at.1) && !theirs(one)
            })
        };
        // 记号可以隔着几段空的。一段段看到它所在的那一段：还是原来那几段，也没有要加的字。
        let clear = |mut current: usize, mut laid: usize, forward: bool| loop {
            let next = |at: usize| match forward {
                true => Some(at + 1),
                false => at.checked_sub(1),
            };
            let (one, two) = match (next(current), next(laid)) {
                (Some(one), Some(two)) => (one, two),
                (one, two) => return one == two,
            };
            if book.places.get(one).copied().flatten() != Some(two) {
                return false;
            }
            let length = book.paragraph(one).text.chars().count();
            let from = &book.base.paragraphs[two].from;
            let there = match forward {
                true => from.last() >= spots.iter().max(),
                false => from.first() <= spots.iter().min(),
            };
            // 挨着这一头的建议，换上的字也算：记号可能就停在那几个字中间。
            let touches = self.suggested.iter().any(|own| {
                let near = match forward {
                    true => own.start == 0,
                    false => own.end == length,
                };
                own.paragraph == one && near && !own.replacement.is_empty() && !theirs(own)
            });
            if touches || !there && length > 0 {
                return false;
            }
            // 记号所在的那一段改过字的，新打的字可能正好添在记号和段边中间。
            if there && book.paragraph(one).text != book.base.paragraphs[two].text {
                return false;
            }
            if there {
                // 再外面是新添的段的，可能就是从这一段拆出去的：记号跟着哪一截走说不准。
                let count = book.base.paragraphs.len();
                let one = next(one).and_then(|one| book.places.get(one).copied());
                return one == next(two).filter(|two| *two < count).map(Some);
            }
            (current, laid) = (one, two);
        };
        before && (grown(from) || !clear(from.0, first, false))
            || after && (grown(to) || !clear(to.0, last, true))
    }

    /// 正文一处不用重写的时候，批注那边有没有要改的。
    pub(super) fn aside(&self, book: &Book<'_>) -> bool {
        let boxed = |one: &Held<'_>| {
            let placed = one.first.placed && book.boxed.contains(&one.comment);
            placed && !new_replies(book, one.first).is_empty()
        };
        !self.dropped.is_empty() || !self.done.is_empty() || self.held.iter().any(boxed)
    }

    /// 一条原有批注（连同它的回复）的起止和引用所在的单元，都要重写。
    fn touch_comment(&mut self, book: &Book<'_>, comment: usize) {
        for at in 0..self.tops.len() {
            if self.tops[at] == comment {
                let units = self.spots[at].iter().map(|&one| unit_with(book, one));
                self.touched.extend(units);
            }
        }
    }

    /// 重叠的建议：作者原样留着的优先，再按先来的写成修订，后来的改成批注。
    fn settle(&mut self, book: &Book<'a>, elements: &[(&El, (bool, bool))]) {
        let options = book.request.options;
        let circled = book.marked && options.comments && !self.circles.is_empty();
        if self.suggested.is_empty() && !circled {
            return;
        }
        let mut known = match book.marked {
            true => revisions(book, elements),
            false => Vec::new(),
        };
        if circled {
            self.find_rings(book, &known);
        }
        // 导入时一处一处的先后不一定是原件里的先后。
        let mut turns: HashMap<usize, usize> = HashMap::new();
        for inline in book.doc.paragraphs.iter().flat_map(|one| &one.content) {
            let Inline::Text(run) = inline else { continue };
            for one in run.revised.inserted.into_iter().chain(run.revised.deleted) {
                let next = turns.len();
                turns.entry(one).or_insert(next);
            }
        }
        for one in &mut self.suggested {
            let Some(at) = one.base else { continue };
            let Known {
                whole,
                revision,
                split,
                dates,
            } = std::mem::take(&mut known[at]);
            one.dates = dates;
            one.split = split;
            let turn = revision.and_then(|one| turns.get(&one));
            one.turn = turn.copied().unwrap_or(usize::MAX);
            let base = &book.base.suggestions[at];
            let text = &book.paragraph(one.paragraph).text;
            let quote = text.chars().take(one.end).skip(one.start);
            if !quote.eq(base.quote.chars()) {
                // 重新定位过，去掉的不是原来那几个字了。
                one.dates.removed.clear();
                one.split = None;
            } else if book.places[one.paragraph] == Some(base.paragraph) {
                one.alive = whole;
            }
        }
        let mut all = std::mem::take(&mut self.suggested);
        all.sort_by_key(|one| {
            let first = (one.alive.is_none(), one.base.is_none());
            (
                one.paragraph,
                first,
                one.start,
                one.base,
                one.mark.at,
                one.mark.id,
            )
        });
        // 占住的范围：起点到终点；空的是一处插入，记着是不是作者的。
        let mut paragraph = usize::MAX;
        let mut ranges: BTreeMap<usize, usize> = BTreeMap::new();
        let mut points: BTreeMap<usize, bool> = BTreeMap::new();
        for one in all {
            if one.paragraph != paragraph {
                paragraph = one.paragraph;
                ranges.clear();
                points.clear();
            }
            let (start, end) = (one.start, one.end);
            let imported = one.base.is_some();
            let clash = if start == end {
                let around = ranges.range(..start).next_back();
                around.is_some_and(|range| *range.1 > start)
                    || points
                        .get(&start)
                        .is_some_and(|authors| !(*authors && imported))
            } else {
                let before = ranges.range(..end).next_back();
                before.is_some_and(|range| *range.1 > start)
                    || points.range(start + 1..end).next().is_some()
            };
            if !clash {
                match start == end {
                    true => {
                        points.insert(start, imported);
                    }
                    false => {
                        ranges.insert(start, end);
                    }
                }
                if let Some(revision) = one.alive {
                    self.live.insert(
                        revision,
                        Alive {
                            paragraph,
                            start,
                            end,
                        },
                    );
                }
                // 没有说明、下面有回复的也要有一条批注，回复才有地方挂。
                let body = one.mark.body.as_deref().unwrap_or_default();
                if options.comments && !(body.is_empty() && one.mark.replies.is_empty()) {
                    self.threads.push(Thread {
                        mark: one.mark,
                        from: (paragraph, start),
                        to: (paragraph, end),
                        text: body.to_string(),
                    });
                }
                self.suggested.push(one);
                continue;
            }
            self.downgrade(&one, options.comments);
        }
        self.order();
    }

    /// 写不成修订的一条建议改成批注；不带批注的，不带出去。
    fn downgrade(&mut self, one: &Suggested<'a>, comments: bool) {
        if !comments {
            self.left_out.push((one.mark.id, LeftOut::Overlapping));
            return;
        }
        self.left_out.push((one.mark.id, LeftOut::AsComment));
        let what = match one.replacement {
            "" => "建议删掉这几个字。".to_string(),
            _ => format!("建议改为“{}”。", one.spoken()),
        };
        self.threads.push(Thread {
            mark: one.mark,
            from: (one.paragraph, one.start),
            to: (one.paragraph, one.end),
            text: what + one.mark.body.as_deref().unwrap_or_default(),
        });
    }

    /// 同一个位置上谁在前：作者原样留着的插入，别的插入，再是换字的。
    fn order(&mut self) {
        self.suggested.sort_by_key(|one| {
            (
                one.paragraph,
                one.start,
                one.start < one.end,
                one.alive.is_none(),
                one.turn,
                one.mark.at,
                one.mark.id,
            )
        });
    }

    /// 哪几段非重写不可。
    fn touch(&mut self, book: &Book<'a>, elements: &[(&El, (bool, bool))]) {
        for one in &self.suggested {
            // 作者的修订还在原处的，那一段不用动。
            let still = one.base.is_some_and(|at| {
                let base = &book.base.suggestions[at];
                one.alive.is_some() && (one.mark.start, one.mark.end) == (base.start, base.end)
            });
            if !still {
                self.needs.insert(one.paragraph);
            }
        }
        for thread in &self.threads {
            self.needs.extend([thread.from.0, thread.to.0]);
        }
        if book.marked {
            let kept: HashSet<usize> = self
                .suggested
                .iter()
                .filter(|one| one.alive.is_some())
                .filter_map(|one| one.base)
                .collect();
            for (at, one) in book.base.suggestions.iter().enumerate() {
                if !kept.contains(&at) {
                    self.touched.insert(book.unit_of[one.paragraph]);
                }
            }
        }
        if book.strip.is_some() {
            for (at, (element, _)) in elements.iter().enumerate() {
                if revised(element) {
                    self.touched.insert(unit_with(book, at));
                }
            }
        }
        let drifted: Vec<usize> = self.drifted.keys().copied().collect();
        for comment in drifted {
            if !self.dropped.contains(&comment) {
                let one = self.circles[&comment];
                let units = (one.from..=one.to).map(|at| unit_with(book, at));
                self.touched.extend(units);
                self.touch_comment(book, self.tops[comment]);
            }
        }
        for nth in 0..self.held.len() {
            let held = &self.held[nth];
            // 文本框里的写进框里去，那一段不用重写。
            if held.first.placed
                && !book.boxed.contains(&held.comment)
                && !new_replies(book, held.first).is_empty()
            {
                self.touch_comment(book, held.comment);
            }
        }
    }

    /// 各处排好以后，把建议和批注写上去。
    pub(super) fn write(
        &mut self,
        book: &Book<'a>,
        leaves: &Leaves<'_>,
        regions: &mut [Region],
    ) -> Result<(), Failed> {
        let mut home = HashMap::new();
        for (nth, region) in regions.iter().enumerate() {
            for item in &region.items {
                if let Some((paragraph, _)) = item.at {
                    home.entry(paragraph).or_insert(nth);
                }
            }
        }
        // 作者的修订没留在该在的地方的，照建议的字另写。
        for region in regions.iter() {
            for one in misplaced(&region.items, leaves, book, &self.live) {
                self.live.remove(&one);
            }
        }
        // 同一个位置上，作者先写的那一处要另写的（并段并过来的），后写的也另写，不然先后就反了。
        let mut early: HashMap<At, usize> = HashMap::new();
        for one in &self.suggested {
            let alive = one.alive.is_some_and(|one| self.live.contains_key(&one));
            if one.start == one.end && one.base.is_some() && !alive {
                let first = early.entry((one.paragraph, one.start)).or_insert(one.turn);
                *first = one.turn.min(*first);
            }
        }
        for one in &self.suggested {
            let first = early.get(&(one.paragraph, one.start));
            if let Some(alive) = one.alive.filter(|_| one.start == one.end)
                && first.is_some_and(|&first| first < one.turn)
            {
                self.live.remove(&alive);
            }
        }
        for one in &mut self.suggested {
            one.alive = one.alive.filter(|one| self.live.contains_key(one));
        }
        self.order();
        let rewritten: HashSet<usize> = regions.iter().flat_map(|one| one.units.clone()).collect();
        for (at, echo) in std::mem::take(&mut self.echoes) {
            let unit = book.unit_of[book.base.comments[at].paragraph];
            let said = !echo.mark.replies.is_empty() || echo.mark.state == MarkState::Resolved;
            if home.contains_key(&echo.from.0) {
                self.threads.push(echo);
            } else if said || rewritten.contains(&unit) {
                // 那一处修订动过了，现在这一段又没有地方挂批注。
                self.left_out.push((echo.mark.id, LeftOut::NoParagraph));
            }
        }

        let live = std::mem::take(&mut self.live);
        let mut overlay: Vec<Overlay> = regions
            .iter()
            .map(|region| Overlay::new(region, leaves, book, &live))
            .collect();
        self.write_suggestions(book, &home, &mut overlay)?;
        let numbers = &mut Numbers::new(book.doc);
        let mut code = 0;
        self.write_replies(book, numbers, &mut code)?;
        self.write_threads(book, &home, &mut overlay, numbers, &mut code)?;
        self.rest(book, (leaves, &live), (regions, &home), &mut overlay)?;
        let inserts: Vec<_> = overlay.into_iter().map(Overlay::finish).collect();
        for (region, changes) in regions.iter_mut().zip(inserts) {
            changes.apply(&mut region.items);
        }
        self.live = live;
        Ok(())
    }

    fn write_suggestions(
        &mut self,
        book: &Book<'a>,
        home: &HashMap<usize, usize>,
        overlay: &mut [Overlay<'_, '_>],
    ) -> Result<(), Failed> {
        let offset = book.request.offset;
        let mut signers: HashMap<(String, String), u32> = HashMap::new();
        let mut refused = Vec::new();
        for (nth, one) in self.suggested.iter_mut().enumerate() {
            one.token = nth as u32;
            let words = one.replacement;
            // 时间照原件写的，里面也可能有写不了的字。
            let dates = one.dates.removed.iter().chain(&one.dates.added);
            let own = one
                .base
                .and_then(|at| book.base.suggestions[at].at.as_ref());
            let dates = dates.map(|one| &one.1).chain(own).map(String::as_str);
            let name = name_of(&one.mark.source);
            speakable(book, one.mark, dates.chain([words, &*name]))?;
            if words.contains('\r') {
                let why = BlockedWhy::MarkCharacter('\r');
                return Err(book.blocked_mark(why, one.mark));
            }
            let (quote, before, after) = quote(book, one.paragraph, one.start, one.end);
            self.ledger.push(Entry {
                mark: one.mark.id,
                paragraph: one.mark.paragraph,
                comment: None,
                removed: Some(quote.clone()),
                inserted: Some(one.replacement.to_string()),
                quote,
                before,
                after,
            });
            // 原样留着的，已经在文件里。
            if one.alive.is_some() {
                continue;
            }
            // 作者自己的修订，时间照原件写的。
            let date = match one.base {
                Some(at) => book.base.suggestions[at].at.clone().unwrap_or_default(),
                None => time(one.mark.at, offset),
            };
            let mut signer = |date: &str| {
                let key = (name.clone(), date.to_string());
                *signers.entry(key).or_insert_with_key(|key| {
                    let (name, date) = key.clone();
                    self.signers.push(Signer { name, date });
                    self.signers.len() as u32 - 1
                })
            };
            let mut each = |all: &[(usize, String)]| -> Vec<u32> {
                let each = all
                    .iter()
                    .flat_map(|(count, date)| std::iter::repeat_n(signer(date), *count));
                each.collect()
            };
            let (removed, added) = (each(&one.dates.removed), each(&one.dates.added));
            let signs = Signs {
                removed,
                added,
                rest: Sg {
                    signer: signer(&date),
                    mark: nth as u32,
                    add: false,
                },
            };
            let place = home.get(&one.paragraph);
            let place = place.ok_or_else(|| Failed::broken("有一条建议没有地方写"))?;
            // 注音这类拆不开的，另一条建议已经换了它，或者里面有图：改成批注。
            match overlay[*place].suggest(one, &signs) {
                Some(around) => one.around = around,
                None => {
                    self.ledger.pop();
                    refused.push(nth);
                }
            }
        }
        for nth in refused.into_iter().rev() {
            let one = self.suggested.remove(nth);
            self.threads.retain(|thread| thread.mark.id != one.mark.id);
            self.downgrade(&one, book.request.options.comments);
        }
        Ok(())
    }

    fn finish(
        &mut self,
        numbers: &mut Numbers,
        code: &mut u32,
        key: &str,
        comment: Comment,
        at: i64,
        row: usize,
    ) -> u32 {
        *code += 1;
        let number = numbers.take(key);
        self.ledger[row].comment = Some(Written {
            number,
            code: code.to_string(),
            signed_by: comment.signer.clone(),
            signed_at: at,
            digest: Vec::new(),
        });
        self.comments.push(Comment {
            number,
            text: format!("{}〔{code}〕", comment.text),
            ..comment
        });
        number
    }

    fn row(&mut self, mark: &Mark, words: (String, String, String)) -> usize {
        self.ledger.push(Entry {
            mark: mark.id,
            paragraph: mark.paragraph,
            comment: None,
            quote: words.0,
            before: words.1,
            after: words.2,
            removed: None,
            inserted: None,
        });
        self.ledger.len() - 1
    }

    /// 原有批注新加的回复。
    fn write_replies(
        &mut self,
        book: &Book<'a>,
        numbers: &mut Numbers,
        code: &mut u32,
    ) -> Result<(), Failed> {
        for nth in 0..self.held.len() {
            let held = &self.held[nth];
            if !held.first.placed && !book.boxed.contains(&held.comment) {
                continue;
            }
            let (mark, comment, quote) = (held.first, held.comment, held.note.quote.clone());
            let replies = new_replies(book, mark);
            for (nth, reply) in replies.into_iter().enumerate() {
                speakable(book, mark, [&*reply.author, &*reply.body])?;
                let words = (quote.clone(), String::new(), String::new());
                let row = self.row(mark, words);
                let said = said::replied(book, mark, reply);
                self.lost.extend(said.told(*code + 1));
                let one = Comment {
                    number: 0,
                    mark: mark.id,
                    reply: Some(reply.id),
                    parent: Some(book.doc.comments[comment].id.clone()),
                    signer: reply.author.clone(),
                    date: time(reply.at, book.request.offset),
                    text: reply.body.clone(),
                    said,
                    resolved: false,
                };
                let key = format!("{}{}+{nth}", self.number, mark.id);
                let number = self.finish(numbers, code, &key, one, reply.at, row);
                let all = self.replies.entry(comment as u32).or_default();
                all.push(number);
            }
        }
        Ok(())
    }

    fn write_threads(
        &mut self,
        book: &Book<'a>,
        home: &HashMap<usize, usize>,
        overlay: &mut [Overlay<'_, '_>],
        numbers: &mut Numbers,
        code: &mut u32,
    ) -> Result<(), Failed> {
        let offset = book.request.offset;
        // 跨段的一组批注写成一条。
        let mut threads = std::mem::take(&mut self.threads);
        threads.sort_by_key(|one| (one.from, one.mark.id));
        let mut merged: Vec<Thread<'a>> = Vec::new();
        let mut groups = HashMap::new();
        for thread in threads {
            match thread.mark.group.and_then(|group| groups.get(&group)) {
                Some(&at) => {
                    let first: &mut Thread<'_> = &mut merged[at];
                    first.to = first.to.max(thread.to);
                }
                None => {
                    if let Some(group) = thread.mark.group {
                        groups.insert(group, merged.len());
                    }
                    merged.push(thread);
                }
            }
        }
        // 建议已经在账里的，说明记在同一行。
        let rows: HashMap<MarkId, usize> = self
            .ledger
            .iter()
            .enumerate()
            .filter(|one| one.1.comment.is_none())
            .map(|(row, one)| (one.mark, row))
            .collect();
        let suggested: HashMap<MarkId, usize> = self
            .suggested
            .iter()
            .map(|one| (one.mark.id, one.token as usize))
            .collect();
        for thread in merged {
            let mark = thread.mark;
            let (current, start) = thread.from;
            let end = match thread.to.0 == current {
                true => thread.to.1,
                false => book.paragraph(current).text.chars().count(),
            };
            let replies = mark.replies.iter();
            let said = replies.flat_map(|one| [&*one.author, &*one.body]);
            let name = name_of(&mark.source);
            speakable(book, mark, said.chain([&*thread.text, &*name]))?;
            let row = match rows.get(&mark.id) {
                Some(&row) => row,
                None => self.row(mark, quote(book, current, start, end)),
            };
            let said = said::carried(book, mark, &thread.text);
            self.lost.extend(said.told(*code + 1));
            let top = Comment {
                number: 0,
                mark: mark.id,
                reply: None,
                parent: None,
                signer: name_of(&mark.source),
                date: time(mark.at, offset),
                text: thread.text,
                said,
                resolved: mark.state == MarkState::Resolved,
            };
            let key = format!("{}{}", self.number, mark.id);
            let number = self.finish(numbers, code, &key, top, mark.at, row);
            let mut ids = vec![number.to_string()];
            for (nth, reply) in mark.replies.iter().enumerate() {
                let row = self.row(mark, Default::default());
                let said = said::replied(book, mark, reply);
                self.lost.extend(said.told(*code + 1));
                let one = Comment {
                    number: 0,
                    mark: mark.id,
                    reply: Some(reply.id),
                    parent: Some(ids[0].clone()),
                    signer: reply.author.clone(),
                    date: time(reply.at, offset),
                    text: reply.body.clone(),
                    said,
                    resolved: false,
                };
                let key = format!("{key}:{nth}");
                let number = self.finish(numbers, code, &key, one, reply.at, row);
                ids.push(number.to_string());
            }
            let nth = suggested.get(&mark.id).copied();
            let nth = nth.filter(|_| thread.from == thread.to);
            let (from, to) = self.surround(home, overlay, &ids, (thread.from, thread.to), nth)?;
            let id = ids.swap_remove(0);
            let note = ring::note_of(book, mark).filter(|_| book.marked);
            if let Some((comment, note)) = note.and_then(|one| Some((one.comment?, one))) {
                let site = ring::Site {
                    id: id.clone(),
                    span: Some((from, to)),
                    placed: true,
                    note,
                    torn: false,
                    moved: true,
                };
                self.own.insert(comment, site);
            }
            self.placed.push(Placed {
                id,
                from,
                to,
                point: thread.from == thread.to,
            });
        }
        Ok(())
    }

    /// 起止和引用各写一处。`ids` 是批注和它的回复。返回实际圈着哪里：注音这类拆不开的整个圈进去。
    fn surround(
        &self,
        home: &HashMap<usize, usize>,
        overlay: &mut [Overlay<'_, '_>],
        ids: &[String],
        (from, to): (At, At),
        suggestion: Option<usize>,
    ) -> Result<(At, At), Failed> {
        let [starts, ends] = brackets(ids);
        let (Some(&one), Some(&two)) = (home.get(&from.0), home.get(&to.0)) else {
            return Err(Failed::broken("有一条批注没有地方挂"));
        };
        overlay[one].start(from, to, starts, suggestion);
        overlay[two].end(from, to, ends, suggestion);
        Ok(match from < to {
            true => (
                overlay[one].widened(from).0,
                match to.1 {
                    0 => to,
                    _ => overlay[two].widened((to.0, to.1 - 1)).1,
                },
            ),
            // 停在拆不开的元素里头的，写在它的边上，哪一边都对。
            false => match overlay[one].widened(from) {
                (first, last) if first < from && from < last => (first, last),
                _ => (from, to),
            },
        })
    }

    /// 原件自带的批注：字挪了、删了以后，记号还在不在该在的地方。
    fn rest(
        &mut self,
        book: &Book<'a>,
        shown: (&Leaves<'_>, &Live),
        (regions, home): (&[Region], &HashMap<usize, usize>),
        overlay: &mut [Overlay<'_, '_>],
    ) -> Result<(), Failed> {
        let mut covers: HashMap<u32, Cover> = HashMap::new();
        for one in overlay.iter() {
            one.covers(&self.ranged, &mut covers);
        }
        // 自己那一段没动过的也要看：旁边添了、挪了整段，记号会落到别的段里去。
        let moved: HashSet<usize> = std::mem::take(&mut self.moved).into_iter().collect();
        for nth in 0..self.held.len() {
            let held = &self.held[nth];
            let Some((from, to)) = held.span else {
                continue;
            };
            let comment = held.comment;
            let cover = covers.get(&(comment as u32));
            let written = [from.0, to.0].iter().all(|one| home.contains_key(one));
            if !moved.contains(&nth) && !(written && cover.is_some()) {
                continue;
            }
            // 导入时扩成的旁边那个字换成了别的几个字的，是编辑重新放过的：碰巧收在同一个字上也要另写。
            let text = book.paragraph(from.0).text.chars();
            let words = text.skip(from.1).take(to.1.saturating_sub(from.1));
            let replaced = held.note.stands.is_some() && !words.eq(held.note.quote.chars());
            let fresh = held.spilled || held.torn || replaced;
            if !fresh && cover.is_some_and(|one| one.is(from, to) && !one.apart) {
                continue;
            }
            let family = |at: &usize| {
                let own = held.torn && *at == comment;
                self.tops[*at] == comment && (own || !self.spots[*at].is_empty())
            };
            let mut ids: Vec<usize> = (0..self.tops.len()).filter(family).collect();
            if ids.is_empty() {
                continue;
            }
            ids.sort_by_key(|&at| at != comment);
            let new = self.replies.remove(&(comment as u32)).unwrap_or_default();
            let names: Vec<String> = ids
                .iter()
                .map(|&at| book.doc.comments[at].id.clone())
                .chain(new.iter().map(u32::to_string))
                .collect();
            let span = self.surround(home, overlay, &names, (from, to), None)?;
            self.held[nth].span = Some(span);
            self.moved_away.extend(ids);
        }
        for held in &self.held {
            if let Some(span) = held.span {
                // 记号留在原处、一个字也没圈着的，照它自己停的地方看，不照扩过的看。
                let cover = covers.get(&(held.comment as u32));
                let stands = match cover {
                    _ if self.moved_away.contains(&held.comment) => None,
                    Some(one) if one.first.is_some() => None,
                    // 起止隔着段的，各停在各的那一段。
                    Some(one)
                        if let (Some(start), Some(next)) = (one.start, one.next)
                            && start.0 == span.0.0
                            && start.0 < next.0 =>
                    {
                        Some((start, next))
                    }
                    Some(one) if one.next == Some(span.0) => Some((span.0, span.0)),
                    Some(_) => Some((span.1, span.1)),
                    None => held.stands,
                };
                let (from, to) = stands.unwrap_or(span);
                self.placed.push(Placed {
                    id: book.doc.comments[held.comment].id.clone(),
                    from,
                    to,
                    point: cover.is_none_or(|one| one.first.is_none() && !one.emptied),
                });
            }
        }
        let lost = self.astray(book, home, overlay)?;
        self.write_rings(book, shown, (regions, home), overlay);
        // 不记修订时，字删光了的批注没有东西可批，一起删掉，说一声。
        if !book.track {
            let mut emptied: Vec<u32> = covers
                .into_iter()
                .filter(|one| one.1.emptied)
                .map(|one| one.0)
                .chain(lost)
                .collect();
            emptied.sort_unstable();
            emptied.dedup();
            for comment in emptied {
                let top = self.tops[comment as usize];
                let some = self.moved_away.contains(&top) || self.circled.contains(&top);
                if some || top != comment as usize {
                    continue;
                }
                let family = (0..self.tops.len()).filter(|&at| self.tops[at] == top);
                self.dropped.extend(family);
                let held = self.held.iter().position(|one| one.comment == top);
                if held.is_none() && !book.marked {
                    self.quote(book, top);
                }
                if held.is_some() {
                    self.forget(book, top, true);
                }
            }
        }
        Ok(())
    }

    /// 起止写在段落之间、段落又动过的有没有。有的要先认出搬走的字是哪几个，再 [`trace`](Self::trace)。
    pub(super) fn strayed(&self) -> bool {
        !self.drifted.is_empty()
    }

    /// 有没有批注要照作者插进来的字圈。
    pub(super) fn ringed(&self) -> bool {
        !self.rings.is_empty()
    }

    /// 那几条圈着的字现在在哪里。`regions` 里搬来的字已经认过。
    pub(super) fn trace(&mut self, book: &Book<'_>, leaves: &Leaves<'_>, regions: &[Region]) {
        for (&comment, span) in &mut self.drifted {
            let (one, comment) = (self.circles[&comment], comment as u32);
            let edge = |paragraph: usize, role: Role| {
                let mut all = leaves.paragraphs.get(&paragraph)?.clone();
                all.find(|&tok| {
                    let leaf = leaves.toks[tok as usize].leaf;
                    let leaf = leaves.leaves.get(leaf as usize);
                    leaf.is_some_and(|leaf| leaf.role == role)
                })
            };
            let [first, last] = one.outside;
            let start = (!first).then(|| edge(one.from, Role::CommentStart(comment)));
            let end = (!last).then(|| edge(one.to, Role::CommentEnd(comment)));
            let within = |item: &Item| {
                // 单凭一个字一样的，说不上是搬来的。
                let from = item.from.filter(|_| !item.chance);
                let tok = token(item).or(from)?;
                let own = leaves.toks[tok as usize];
                let Kind::Char(letter) = own.kind else {
                    return None;
                };
                // 原来藏着、现在看得见的，只是碰巧一样，不是那几个字。
                let now = item.at.map(|at| book.veils.at(at.0, at.1));
                if now.is_some_and(|now| !alike(letter, own.veil, now)) {
                    return None;
                }
                let paragraph = own.paragraph as usize;
                let after = paragraph > one.from || start.flatten().is_none_or(|start| start < tok);
                let before = paragraph < one.to || end.flatten().is_none_or(|end| tok < end);
                Some((one.from..=one.to).contains(&paragraph) && after && before)
            };
            // 每一段里圈外的字最早、最晚在哪里：记号写在段落外面、段边上只有新写的字的，新写的也圈着。
            let mut others: HashMap<usize, (usize, usize)> = HashMap::new();
            for (nth, region) in regions.iter().enumerate() {
                for (place, item) in region.items.iter().enumerate() {
                    if token(item).is_some_and(|tok| [start, end].contains(&Some(Some(tok)))) {
                        span.spot = Some((nth, place));
                    }
                    match (within(item), item.at) {
                        (Some(true), None) => {
                            let first = span.gone.map_or((nth, place), |one| one[0]);
                            span.gone = Some([first, (nth, place)]);
                        }
                        (Some(true), Some(at)) => {
                            let next = (at.0, at.1 + 1);
                            let (first, last) = span.kept.unwrap_or((at, next));
                            span.kept = Some((first.min(at), last.max(next)));
                        }
                        (Some(false), Some(at)) => {
                            let one = others.entry(at.0).or_insert((at.1, at.1));
                            *one = (one.0.min(at.1), one.1.max(at.1));
                        }
                        _ => {}
                    }
                }
            }
            let Some((from, to)) = &mut span.kept else {
                continue;
            };
            let clear = |at: At, before: bool| {
                others.get(&at.0).is_none_or(|one| match before {
                    true => one.0 > at.1,
                    false => one.1 < at.1,
                })
            };
            if one.outside[0] && clear(*from, true) {
                from.1 = 0;
            }
            if one.outside[1] && clear(*to, false) {
                to.1 = book.paragraph(to.0).text.chars().count();
            }
        }
    }

    /// 起止写在段落之间、段落又动过的：照圈着的那几个字现在在哪里另写进段落里。字一个也不剩的返回是哪几条。
    fn astray(
        &mut self,
        book: &Book<'a>,
        home: &HashMap<usize, usize>,
        overlay: &mut [Overlay<'_, '_>],
    ) -> Result<Vec<u32>, Failed> {
        let mut lost = Vec::new();
        for (comment, span) in std::mem::take(&mut self.drifted) {
            let gone = |at: usize| self.dropped.contains(&at) || self.moved_away.contains(&at);
            if gone(comment) || self.tops[comment] != comment {
                continue;
            }
            // 本来就一个字也没圈着的，不是字没有了。只有一头写在段落里的，段落动过，两头的先后可能颠倒：
            // 挨着写在那一头。
            let hollow = span.kept.is_none() && span.gone.is_none();
            let one = self.circles[&comment].outside;
            if hollow && (span.spot.is_none() || one[0] == one[1]) {
                continue;
            }
            // 转成标记收的，照标记写；标记的位置待确认的，照还在的那几个字。
            let held = self.held.iter().find(|one| one.comment == comment);
            if held.is_some_and(|one| one.span.is_some()) {
                continue;
            }
            if span.kept.is_none() && !hollow && !book.track {
                lost.push(comment as u32);
                continue;
            }
            let family = |at: &usize| self.tops[*at] == comment && !self.spots[*at].is_empty();
            let mut ids: Vec<usize> = (0..self.tops.len()).filter(family).collect();
            ids.sort_by_key(|&at| at != comment);
            // 编辑新写的回复没有别的地方跟，和批注一起另写。
            let new = self.replies.remove(&(comment as u32)).unwrap_or_default();
            let names = ids.iter().map(|&at| book.doc.comments[at].id.clone());
            let names: Vec<String> = names.chain(new.iter().map(u32::to_string)).collect();
            if let Some(kept) = span.kept {
                let (from, to) = self.surround(home, overlay, &names, kept, None)?;
                self.placed.push(Placed {
                    id: names.into_iter().next().unwrap_or_default(),
                    from,
                    to,
                    point: false,
                });
            } else if let Some([first, last]) = span.gone {
                // 都删掉了、看得出删过的，圈着删掉的那几个。
                let [starts, ends] = brackets(&names);
                overlay[first.0].insert(first.1, STARTS, starts);
                overlay[last.0].insert(last.1 + 1, ENDS, ends);
            } else if let Some((nth, place)) = span.spot {
                for one in brackets(&names) {
                    overlay[nth].insert(place, POINT, one);
                }
            }
            self.moved_away.extend(ids);
        }
        Ok(lost)
    }

    /// 原件的一条批注没有了，引给编辑看；记着是哪一条，自检照它核。
    fn quote(&mut self, book: &Book<'_>, comment: usize) {
        let body = said::quoted(book, comment);
        self.told.push((comment, body.clone()));
        let author = book.doc.comments[comment].author.clone();
        self.lost.push(Lost {
            author: author.unwrap_or_default(),
            body,
        });
    }

    /// 原有的一条批注不在文件里了，编辑新加的回复和改过的“已解决”一起不写。
    /// `told`：没有别处可说的，总要说一声；不然有这两样才说。
    fn forget(&mut self, book: &Book<'_>, top: usize, told: bool) {
        let id = &book.doc.comments[top].id;
        self.placed.retain(|one| one.id != *id);
        let count = self.done.len();
        self.done.retain(|one| one.0 != top);
        let new = self.replies.remove(&(top as u32)).unwrap_or_default();
        self.comments.retain(|one| !new.contains(&one.number));
        self.ledger.retain(|row| {
            let number = row.comment.as_ref().map(|one| one.number);
            number.is_none_or(|one| !new.contains(&one))
        });
        let Some(held) = self.held.iter().position(|one| one.comment == top) else {
            return;
        };
        let held = self.held.swap_remove(held);
        let left = (held.first.id, LeftOut::NoParagraph);
        let unsaid = told || self.done.len() < count || !new.is_empty();
        if unsaid && !self.left_out.contains(&left) {
            self.left_out.push(left);
        }
    }

    /// 都写好以后，正文和注文里已经没有引用的原有批注：它的引用在的文本框、那一行没有了。只剩起止的，
    /// Word 里看不见也点不到，一样是没了。连同回复一起去掉，说一声。原件里就没有引用的，记号一个也
    /// 不剩才算。返回去掉的是哪几个号。
    pub(super) fn orphaned(&mut self, book: &Book<'_>, left: &Pointed) -> HashSet<String> {
        let all = &book.doc.comments;
        let there: Vec<bool> = (0..all.len())
            .map(|at| match self.cited.contains(&at) {
                true => left.cited.contains(&all[at].id),
                false => left.any.contains(&all[at].id),
            })
            .collect();
        let there = |at: usize| there[at];
        let mut out = HashSet::new();
        let gone: Vec<usize> = (0..all.len())
            .filter(|&at| !self.spots[at].is_empty() && !self.dropped.contains(&at) && !there(at))
            .collect();
        for &at in &gone {
            let top = self.tops[at];
            // 上面那一条没了的，跟着它说；自己没了、上面那一条还在的，单说。
            if top != at && gone.binary_search(&top).is_ok() {
                continue;
            }
            let family = (0..all.len()).filter(|&one| self.tops[one] == at && !there(one));
            let family: Vec<usize> = family.chain([at]).collect();
            out.extend(family.iter().map(|&one| all[one].id.clone()));
            self.dropped.extend(family);
            self.quote(book, at);
            self.forget(book, at, false);
        }
        out
    }

    /// 文件里的这一条批注，起止和引用不成一套：说清是哪一条标记，没有标记的说在哪一段。
    pub(super) fn torn(&self, book: &Book<'_>, id: &str) -> Failed {
        let number = |one: &&Entry| {
            let written = one.comment.as_ref();
            written.is_some_and(|one| one.number.to_string() == id)
        };
        let new = self.ledger.iter().find(number);
        let old = book.doc.comments.iter().position(|one| one.id == id);
        let held = old.and_then(|at| self.held.iter().find(|one| one.comment == self.tops[at]));
        let mark = new.map(|one| (one.mark, one.paragraph));
        let mark = mark.or(held.map(|one| (one.first.id, one.first.paragraph)));
        let there = old.and_then(|at| book.around(*self.spots[at].first()?));
        let own = mark
            .map(|one| one.1)
            .filter(|one| book.index.contains_key(one));
        Failed::Blocked(Blocked {
            why: BlockedWhy::Comments,
            paragraph: own.or(there.map(|current| book.paragraph(current).id)),
            detail: "批注的起止和引用不成一套",
            mark: mark.map(|one| one.0),
        })
    }
}

/// 作者那条批注导入以后编辑新加的回复。
fn new_replies<'a>(book: &Book<'_>, first: &'a Mark) -> Vec<&'a super::Reply> {
    let all = first.replies.iter();
    all.filter(|one| !book.answers.contains_key(&one.id))
        .collect()
}

/// 起、止和引用。`ids` 是批注和它的回复。
fn brackets(ids: &[String]) -> [Item; 2] {
    let starts = ids
        .iter()
        .map(|id| format!("<w:commentRangeStart w:id=\"{id}\"/>"));
    let ends = ids.iter().map(|id| {
        format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>")
    });
    [starts.collect(), ends.collect()].map(|xml| Item::new(What::Marker(xml), Ed::Kept))
}

/// 圈着的那几段，和写在段落外面的那一头挨着的一段，有没有挪开、并掉、删掉、中间多出一段。记号写在外面的那一段
/// 改过的也算：添上的字可能是别的段并过来的。
fn drifted(book: &Book<'_>, one: Circle) -> bool {
    let within = |laid: &usize| {
        let mut from = book.base.paragraphs[*laid].from.iter();
        from.any(|at| (one.from..=one.to).contains(at))
    };
    let mut laids = (0..book.base.paragraphs.len()).filter(within);
    let Some(first) = laids.next() else {
        return false;
    };
    let last = laids.next_back().unwrap_or(first);
    let place = |laid: usize| book.places.iter().position(|one| *one == Some(laid));
    let Some(start) = place(first) else {
        return true;
    };
    let same = |current: Option<usize>, laid: Option<usize>| {
        let there = current.and_then(|current| book.places.get(current));
        let laid = laid.filter(|&laid| laid < book.base.paragraphs.len());
        there.copied() == laid.map(Some)
    };
    let within = (first..=last).all(|laid| same(Some(start + laid - first), Some(laid)));
    let before = !one.outside[0] || same(start.checked_sub(1), first.checked_sub(1));
    let after = !one.outside[1] || same(Some(start + last - first + 1), Some(last + 1));
    let text = |laid: usize| {
        let current = place(laid).map(|current| &book.paragraph(current).text);
        current == Some(&book.base.paragraphs[laid].text)
    };
    let before = before && (!one.outside[0] || text(first));
    let after = after && (!one.outside[1] || text(last));
    !(within && before && after)
}

pub(super) fn unit_with(book: &Book<'_>, paragraph: usize) -> usize {
    let units = &book.units;
    units.partition_point(|one| one.paragraphs.end <= paragraph)
}

/// 这一条标记的批注、回复和署名里没有 Word 存不下的字。
fn speakable<'t>(
    book: &Book<'_>,
    mark: &Mark,
    all: impl IntoIterator<Item = &'t str>,
) -> Result<(), Failed> {
    let mut letters = all.into_iter().flat_map(str::chars);
    match letters.find(|&one| one != '\r' && !writable(one)) {
        Some(one) => Err(book.blocked_mark(BlockedWhy::MarkCharacter(one), mark)),
        None => Ok(()),
    }
}

fn quote(book: &Book<'_>, current: usize, start: usize, end: usize) -> (String, String, String) {
    let text: Vec<char> = book.paragraph(current).text.chars().collect();
    let collect = |from: usize, to: usize| text[from..to].iter().collect::<String>();
    (
        collect(start, end),
        collect(start.saturating_sub(12), start),
        collect(end, text.len().min(end + 12)),
    )
}

/// 原件的一个记号，不管在原处还是抄过来的。
fn token(item: &Item) -> Option<u32> {
    match item.what {
        What::Orig(tok) | What::Copy(tok) => Some(tok),
        _ => None,
    }
}

/// 占现稿里一个位置的：字、分段、切口。注号和图不算。
fn counts(item: &Item, leaves: &Leaves<'_>) -> bool {
    let anchor = |tok: u32| matches!(leaves.toks[tok as usize].kind, Kind::Anchor(_));
    item.at.is_some() && !token(item).is_some_and(anchor)
}

/// 哪几处作者的修订没落在现稿说的位置上。
fn misplaced(
    items: &[Item],
    leaves: &Leaves<'_>,
    book: &Book<'_>,
    live: &Live,
) -> Vec<(usize, usize)> {
    let mut wrong = HashSet::new();
    let mut kept: HashMap<(usize, usize), usize> = HashMap::new();
    let mut last: Option<At> = None;
    let mut waiting: Vec<(usize, usize)> = Vec::new();
    let mut seen = HashSet::new();
    for item in items {
        let revised = token(item).and_then(|tok| {
            let tok = leaves.toks[tok as usize];
            let leaf = leaves.leaves.get(tok.leaf as usize)?;
            let unit = unit_with(book, tok.paragraph as usize);
            let revision = match tok.kind {
                Kind::Unread => leaf.revised.inserted?,
                Kind::Char(_) => leaf.revised.deleted?,
                _ => return None,
            };
            let key = (unit, revision);
            Some((key, tok.kind, *live.get(&key)?))
        });
        if let Some((key, kind, alive)) = revised {
            seen.insert(key);
            if kind == Kind::Unread {
                if last.is_some_and(|at| at >= (alive.paragraph, alive.end)) {
                    wrong.insert(key);
                }
                waiting.push(key);
            } else {
                let within = item.ed == Ed::Kept
                    && item.at.is_some_and(|at| {
                        at.0 == alive.paragraph && at.1 >= alive.start && at.1 < alive.end
                    });
                match within {
                    true => *kept.entry(key).or_default() += 1,
                    false => {
                        wrong.insert(key);
                    }
                }
            }
        }
        if counts(item, leaves) {
            last = item.at;
            for key in waiting.drain(..) {
                let alive = live[&key];
                if item.at < Some((alive.paragraph, alive.start)) {
                    wrong.insert(key);
                }
            }
        }
    }
    for key in seen {
        let alive = live[&key];
        if kept.get(&key).copied().unwrap_or_default() != alive.end - alive.start {
            wrong.insert(key);
        }
    }
    wrong.into_iter().collect()
}

/// 一条原有批注现在盖着的头一个字和最后一个字。
#[derive(Default)]
struct Cover {
    first: Option<At>,
    last: Option<At>,
    /// 空的范围：后面最近的字或者段末，是不是段末；前面最近的字。
    next: Option<At>,
    tail: bool,
    before: Option<At>,
    /// 和前面最近的字中间隔着段末。
    after: bool,
    /// 起的那一头后面最近的字或者段末。
    start: Option<At>,
    /// 原来有字，现在一个也没有了。
    emptied: bool,
    /// 记号和圈着的字隔着段落标记，中间还有修订插进来的字：从那里拆成两段了。
    apart: bool,
}

impl Cover {
    fn is(&self, from: At, to: At) -> bool {
        let end = (to.0, to.1.wrapping_sub(1));
        match (self.first, self.last) {
            (Some(first), Some(last)) => first == from && last == end,
            // 原来圈着的字都没有了，位置就待确认；还说得出在哪里的，是编辑重新放过的。
            _ if self.emptied => false,
            // 没有宽度的，导入时扩成后面那个字，段末取前面那个。
            // 本来就没有宽度的，隔着段的不算：段落并过，记号落到后一段里去了。
            _ => {
                let inside = !self.tail && self.next.is_some_and(|one| one.0 == from.0);
                let near = !self.after;
                self.next == Some(from) || near && !inside && self.before == Some(end)
            }
        }
    }
}

/// 往一处排好的里面加东西。先都记下来，最后一次插进去。
struct Overlay<'i, 'a> {
    book: &'i Book<'a>,
    live: &'i Live,
    items: &'i [Item],
    /// 一个位置上的字（或者分段）是第几项。
    places: HashMap<At, usize>,
    /// 第几项属于哪一个拆不开的元素。
    whole: HashMap<usize, u32>,
    /// 在全文里的先后。
    key: (usize, i8),
    changes: Changes,
    leaves: &'i Leaves<'i>,
}

#[derive(Default)]
struct Changes {
    marked: Vec<(usize, Sg)>,
    taken: HashSet<usize>,
    /// 拆不开的只改了一部分，整个另写了的：第几项到第几项。以后也当一个拆不开的看。
    remade: Vec<std::ops::Range<usize>>,
    /// 放在第几项以前、同一处的先后、东西。
    inserts: Vec<(usize, u8, Item)>,
}

/// 同一处放好几样时的先后：换上的字、圈到这里为止的、没有宽度的、从这里圈起的。
const WORDS: u8 = 1;
const ENDS: u8 = 2;
const POINT: u8 = 3;
const STARTS: u8 = 4;
/// 写在换掉的字前面、中间的，从后面那个字起圈的也圈着它。
const AHEAD: u8 = 5;

impl Changes {
    fn apply(mut self, items: &mut Vec<Item>) {
        for (at, sg) in self.marked {
            items[at].sg = Some(sg);
        }
        if self.inserts.is_empty() {
            return;
        }
        self.inserts.sort_by_key(|one| (one.0, one.1));
        let mut out = Vec::with_capacity(items.len() + self.inserts.len());
        let mut inserts = self.inserts.into_iter().peekable();
        for (at, item) in std::mem::take(items).into_iter().enumerate() {
            while let Some(one) = inserts.next_if(|one| one.0 <= at) {
                out.push(one.2);
            }
            out.push(item);
        }
        out.extend(inserts.map(|one| one.2));
        *items = out;
    }
}

impl<'i, 'a> Overlay<'i, 'a> {
    fn new(region: &'i Region, leaves: &'i Leaves<'i>, book: &'i Book<'a>, live: &'i Live) -> Self {
        let items = &region.items;
        let mut places = HashMap::new();
        let mut whole = HashMap::new();
        for (nth, item) in items.iter().enumerate() {
            if counts(item, leaves)
                && let Some(at) = item.at
            {
                places.insert(at, nth);
            }
            if let Some(tok) = token(item) {
                let leaf = leaves.toks[tok as usize].leaf;
                let several = leaves
                    .leaves
                    .get(leaf as usize)
                    .is_some_and(|one| !one.text && one.toks.len() > 1);
                if several {
                    whole.insert(nth, leaf);
                }
            }
        }
        Self {
            book,
            live,
            items,
            places,
            whole,
            key: ring::key(book, region),
            changes: Changes::default(),
            leaves,
        }
    }

    fn finish(self) -> Changes {
        self.changes
    }

    fn place(&self, at: At) -> usize {
        self.places.get(&at).copied().unwrap_or(self.items.len())
    }

    /// 这一项所在的拆不开的元素，从第几项到第几项。
    fn around(&self, at: usize) -> std::ops::Range<usize> {
        let mut found = at..at + 1;
        if let Some(leaf) = self.whole.get(&at) {
            let same = |one: &usize| self.whole.get(one) == Some(leaf);
            let first = (0..at).rev().take_while(same).last().unwrap_or(at);
            let last = (at..self.items.len()).take_while(same).last().unwrap_or(at);
            found = first..last + 1;
        }
        for one in &self.changes.remade {
            if one.start < found.end && found.start < one.end {
                found = found.start.min(one.start)..found.end.max(one.end);
            }
        }
        found
    }

    /// 这个字所在的拆不开的元素，盖着现稿里从哪里到哪里。
    fn widened(&self, at: At) -> (At, At) {
        let around = self.around(self.place(at));
        let mine = self.items.get(around).unwrap_or_default().iter();
        let mut all = mine
            .filter(|item| counts(item, self.leaves))
            .filter_map(|item| item.at);
        let first = all.next().unwrap_or(at);
        let last = all.next_back().unwrap_or(first);
        (first, (last.0, last.1 + 1))
    }

    /// 没有宽度的位置：停在那里的注号后面，下一个字前面。
    fn point(&self, at: At) -> usize {
        let stop = self.place(at);
        let before = self.items[..stop].iter().rev();
        let gap = before.take_while(|item| !counts(item, self.leaves)).count();
        // 起止都在这中间的批注，挨着哪边都行；排到它后面，可能就落进旁边另一条的圈里了。
        let role = |item: &Item| {
            let leaf = self.leaves.toks[token(item)? as usize].leaf;
            Some(self.leaves.leaves.get(leaf as usize)?.role)
        };
        let begun: HashSet<u32> = self.items[stop - gap..stop]
            .iter()
            .filter_map(|item| match role(item)? {
                Role::CommentStart(comment) => Some(comment),
                _ => None,
            })
            .collect();
        // 作者原样留着的修订插进来的字，那一处到哪里为止。
        let alive = |item: &Item| {
            let one = self.leaves.toks[token(item)? as usize];
            let leaf = self.leaves.leaves.get(one.leaf as usize)?;
            let unit = unit_with(self.book, one.paragraph as usize);
            let found = self.live.get(&(unit, leaf.revised.inserted?))?;
            (one.kind == Kind::Unread).then_some(found.end)
        };
        // 前面有一条批注从这里起、后面才圈着字的：排到它后面就进了它的圈里。
        let mut here = &self.items[stop - gap..stop];
        let ended = |comment: u32| {
            let mut all = here.iter().filter_map(role);
            all.any(|one| matches!(one, Role::CommentEnd(one) if one == comment))
        };
        let open = here.iter().position(
            |item| matches!(role(item), Some(Role::CommentStart(comment)) if !ended(comment)),
        );
        let after = |(nth, item): (usize, &Item)| {
            let Some(tok) = token(item) else { return false };
            let one = self.leaves.toks[tok as usize];
            match one.kind {
                Kind::Anchor(_) => item.at.is_some(),
                Kind::End(_) => true,
                Kind::Unread => alive(item).is_some_and(|end| end <= at.1),
                _ => {
                    let leaf = self.leaves.leaves.get(one.leaf as usize);
                    leaf.is_some_and(|leaf| match leaf.role {
                        Role::CommentEnd(one) | Role::CommentMark(one) => !begun.contains(&one),
                        role => {
                            let shut = matches!(role, Role::FieldEnds | Role::RangeEnd);
                            shut && open.is_none_or(|open| nth < open)
                        }
                    })
                }
            }
        };
        // 从这里起换字的，换上的字里带着注号：排在它前面。
        let swap = |item: &Item| alive(item).is_some_and(|end| end > at.1);
        if let Some(first) = here.iter().position(swap) {
            here = &here[..first];
        }
        let last = here.iter().enumerate().rposition(after);
        stop - gap + last.map_or(0, |nth| nth + 1)
    }

    fn insert(&mut self, at: usize, phase: u8, item: Item) {
        self.changes.inserts.push((at, phase, item));
    }

    fn suggest(&mut self, one: &Suggested<'_>, signs: &Signs) -> Option<(usize, usize)> {
        let (paragraph, start, end) = (one.paragraph, one.start, one.end);
        let own = one.replacement.chars().zip(one.veils.iter().copied());
        let mut words: Vec<(char, Veil, Option<u32>)> =
            own.map(|(letter, veil)| (letter, veil, None)).collect();
        // 建议没盖到的后一半，还在原来的地方：夹在中间的注号后面。
        let mut rest = Vec::new();
        let mut grown = (0, 0);
        let stop = self.place((paragraph, start));
        let mut first = stop;
        let mut last = match start < end {
            true => self.place((paragraph, end - 1)),
            false => stop,
        };
        // 注音这类拆不开的只盖到一半：整个换掉，没盖到的字补回去。
        let letters = |range: std::ops::Range<usize>| -> Vec<(char, Veil, Option<u32>)> {
            let each = self.items[range].iter().filter_map(|item| {
                let at = token(item)?;
                let tok = self.leaves.toks[at as usize];
                match tok.kind {
                    Kind::Char(one) => Some((one, tok.veil, Some(at))),
                    _ => None,
                }
            });
            each.collect()
        };
        let anchored = |range: std::ops::Range<usize>| {
            self.items[range]
                .iter()
                .filter_map(token)
                .any(|tok| matches!(self.leaves.toks[tok as usize].kind, Kind::Anchor(_)))
        };
        let (left, right) = (self.around(first), self.around(last));
        let split = left.start < first && (start < end || self.whole.contains_key(&first));
        let (mut covers, mut remade) = (start < end, false);
        if split || start < end && right.end > last + 1 {
            if anchored(left.clone()) || anchored(right.clone()) {
                return None;
            }
            let tail = if start < end { last + 1 } else { last };
            let head = letters(left.start..first);
            rest = letters(tail..right.end);
            grown = (head.len(), rest.len());
            words.splice(0..0, head);
            (first, last) = (left.start, right.end - 1);
            remade = true;
            covers = true;
        }
        let place = if covers {
            let mut mine = first..=last;
            if mine.any(|at| self.changes.taken.contains(&at)) {
                return None;
            }
            if remade {
                self.changes.remade.push(first..last + 1);
            }
            let mut words_at = None;
            let mut before = first;
            let mut parted = None;
            for at in first..=last {
                if counts(&self.items[at], self.leaves) {
                    self.changes.taken.insert(at);
                    let mine = self.items[at]
                        .at
                        .filter(|at| at.0 == paragraph && at.1 < end);
                    let nth = mine.and_then(|at| at.1.checked_sub(start));
                    if nth.is_some() && nth == one.split {
                        parted = Some(at);
                    }
                    let sg = nth.map_or(signs.rest, |nth| signs.removed(nth));
                    self.changes.marked.push((at, sg));
                    before = at + 1;
                } else if at > first && self.items[at].at.is_some() {
                    // 圈在里面的注号和图留着，换上的字写在头一个前面。
                    words_at.get_or_insert(before);
                }
            }
            match words_at {
                Some(at) => (at, WORDS),
                None => match parted.filter(|_| !remade) {
                    Some(at) => (at, AHEAD),
                    None => (last + 1, WORDS),
                },
            }
        } else {
            (self.point((paragraph, start)), POINT)
        };
        // 补回去的字不算换上的，照整条的时间写。
        let own = grown.0..words.len();
        let mut nth = 0;
        for (words, place) in [(words, place), (rest, (last + 1, WORDS))] {
            for (letter, veil, from) in words {
                let mut item = Item::new(What::New(letter), Ed::Kept);
                (item.veil, item.from) = (veil, from);
                item.sg = Some(signs.added(own.contains(&nth).then(|| nth - grown.0)));
                nth += 1;
                self.insert(place.0, place.1, item);
            }
        }
        Some(grown)
    }

    /// `suggestion` 是这条批注说的那一处插入，它的字已经排在这个位置上。
    fn start(&mut self, from: At, to: At, item: Item, suggestion: Option<usize>) {
        if from < to {
            let place = self.place(from);
            let place = self.around(place).start;
            self.insert(place, STARTS, item);
            return;
        }
        self.at_point(from, item, suggestion, true);
    }

    fn end(&mut self, from: At, to: At, item: Item, suggestion: Option<usize>) {
        if from == to {
            self.at_point(from, item, suggestion, false);
            return;
        }
        if to.1 == 0 {
            let place = self.place(to);
            self.insert(place, ENDS, item);
            return;
        }
        let last = self.place((to.0, to.1 - 1));
        let mut place = self.around(last).end;
        // 作者在范围里换上的字紧跟在后面的，也圈进去。
        let mut ahead = place;
        while let Some(one) = self.items.get(ahead)
            && let Some(tok) = token(one)
        {
            let tok = self.leaves.toks[tok as usize];
            match tok.kind {
                Kind::Hidden => ahead += 1,
                Kind::Unread => {
                    let leaf = &self.leaves.leaves[tok.leaf as usize];
                    let unit = unit_with(self.book, tok.paragraph as usize);
                    let revision = leaf.revised.inserted;
                    let alive = revision.and_then(|one| self.live.get(&(unit, one)));
                    let mine = alive.is_some_and(|one| {
                        (one.paragraph, one.end) == to
                            && one.start < one.end
                            && (one.paragraph, one.start) >= from
                    });
                    if !mine {
                        break;
                    }
                    ahead += 1;
                    place = ahead;
                }
                _ => break,
            }
        }
        self.insert(place, ENDS, item);
    }

    /// 没有宽度的批注：起、止挨着放；它说的是一处插入的，把插入的字圈在里面。
    fn at_point(&mut self, at: At, item: Item, suggestion: Option<usize>, opens: bool) {
        let own = |one: &(usize, u8, Item)| {
            suggestion.is_some_and(|nth| one.2.sg.is_some_and(|sg| sg.mark == nth as u32))
        };
        let inserts = &mut self.changes.inserts;
        let found = match opens {
            true => inserts.iter().position(own),
            false => inserts.iter().rposition(own).map(|nth| nth + 1),
        };
        if let Some(nth) = found {
            let near = if opens { nth } else { nth - 1 };
            let (place, phase, _) = inserts[near];
            inserts.insert(nth, (place, phase, item));
            return;
        }
        let place = self.point(at);
        self.insert(place, POINT, item);
    }

    /// 每条原有批注的记号现在圈着哪几个字。
    fn covers(&self, ranged: &HashSet<usize>, out: &mut HashMap<u32, Cover>) {
        let (leaves, book) = (self.leaves, self.book);
        let mut lengths: HashMap<usize, usize> = HashMap::new();
        for (paragraph, _) in self.items.iter().filter_map(|item| item.at) {
            let length = || book.paragraph(paragraph).text.chars().count();
            lengths.entry(paragraph).or_insert_with(length);
        }
        // 看得见的字：现稿里有位置、不是段末的。
        let letter = |item: &Item| -> Option<At> {
            let at = item.at.filter(|_| counts(item, leaves))?;
            (at.1 < lengths[&at.0]).then_some(at)
        };
        let mut starts: HashMap<u32, usize> = HashMap::new();
        let mut spans: Vec<(u32, usize, usize)> = Vec::new();
        for (nth, item) in self.items.iter().enumerate() {
            let Some(tok) = token(item) else { continue };
            let leaf = leaves.toks[tok as usize].leaf;
            match leaves.leaves.get(leaf as usize).map(|one| one.role) {
                Some(Role::CommentStart(comment)) => {
                    starts.insert(comment, nth);
                }
                Some(Role::CommentEnd(comment)) => {
                    if let Some(start) = starts.remove(&comment) {
                        spans.push((comment, start, nth));
                    }
                }
                Some(Role::CommentMark(comment)) if !ranged.contains(&(comment as usize)) => {
                    spans.push((comment, nth, nth));
                }
                _ => {}
            }
        }
        if spans.is_empty() {
            return;
        }
        let count = self.items.len();
        let mut before: Vec<Option<At>> = vec![None; count + 1];
        let mut ended = vec![false; count + 1];
        let mut after = before.clone();
        // 段末也算。
        let mut next = before.clone();
        let old = |tok: u32| {
            matches!(
                leaves.toks[tok as usize].kind,
                Kind::Char(_) | Kind::Anchor(_)
            )
        };
        // 现在还有的东西累计到第几个。
        let mut totals = vec![0_u32; count + 1];
        for (nth, item) in self.items.iter().enumerate() {
            before[nth + 1] = letter(item).or(before[nth]);
            let end = item.at.is_some() && counts(item, leaves);
            ended[nth + 1] = letter(item).is_none() && (end || ended[nth]);
            let old = token(item).is_some_and(old);
            let now = item.at.is_some() && (letter(item).is_some() || old);
            totals[nth + 1] = totals[nth] + u32::from(now);
        }
        for (nth, item) in self.items.iter().enumerate().rev() {
            after[nth] = letter(item).or(after[nth + 1]);
            next[nth] = item.at.filter(|_| counts(item, leaves)).or(next[nth + 1]);
        }
        for (comment, start, end) in spans {
            let (first, last) = (after[start], before[end]);
            let some = first.is_some() && first <= last;
            let gone = match start == end {
                // 只有一个点的：它那一段一个字也不剩。
                true => {
                    let tok = token(&self.items[start]).unwrap_or_default();
                    let paragraph = leaves.toks[tok as usize].paragraph;
                    let mine = |item: &&Item| {
                        token(item).is_some_and(|tok| {
                            let tok = leaves.toks[tok as usize];
                            tok.paragraph == paragraph && matches!(tok.kind, Kind::Char(_))
                        })
                    };
                    let mut all = self.items.iter().filter(mine).peekable();
                    all.peek().is_some() && all.all(|item| item.ed == Ed::Deleted)
                }
                false => {
                    let tok = |at: usize| token(&self.items[at]).unwrap_or_default();
                    totals[end] == totals[start] && (tok(start)..tok(end)).any(old)
                }
            };
            // 照着的先后里，先有修订插进来的字，后有段落标记。
            let apart = |items: &mut dyn Iterator<Item = &Item>| {
                let mut read = items.skip_while(|item| {
                    let tok = token(item).map(|tok| leaves.toks[tok as usize].kind);
                    tok != Some(Kind::Unread)
                });
                read.any(|item| item.at.is_some() && counts(item, leaves) && letter(item).is_none())
            };
            let mine = &self.items[start..end];
            let place = |at: At| self.place(at) - start;
            let apart = some
                && (first.is_some_and(|at| apart(&mut mine[..place(at)].iter()))
                    || last.is_some_and(|at| apart(&mut mine[place(at)..].iter().rev())));
            out.insert(
                comment,
                Cover {
                    first: first.filter(|_| some),
                    last: last.filter(|_| some),
                    next: next[end],
                    tail: next[end].is_some_and(|at| at.1 >= lengths[&at.0]),
                    before: before[start],
                    after: ended[start],
                    start: next[start],
                    emptied: gone,
                    apart,
                },
            );
        }
    }
}
