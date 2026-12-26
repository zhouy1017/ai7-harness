//! 引号、括号、书名号的配对。引号可以跨段，所以按章连着看。
//!
//! 不是见一个记号就当场判它：把连着的一串记号放在一起，找出改动最少的一种读法，
//! 改几处就报几条。这样错一处只报一条，写对的记号不替写错的背账。同一种记号直接套着
//! 自己也算一处，所以漏掉的收号不会和远处多出来的收号凑成一对、把中间的引语都说成套错了。

use super::{Check, Raw, View, punctuation::is_han};
use crate::{context::Form, context::closer_of};

const OPENERS: [char; 10] = ['“', '‘', '「', '『', '（', '《', '〈', '【', '〔', '［'];
/// [`OPENERS`] 里前几个是引号，只有引号能跨段。
const QUOTES: usize = 4;

/// 一串里放到这么多个记号，就把前面的先报掉。
const LONGEST: usize = 150;
/// 报前面的时候，最后这么多个记号留着不动。
const KEPT: usize = LONGEST / 3;

fn closer(kind: usize) -> char {
    if OPENERS[kind] == '［' {
        '］'
    } else {
        closer_of(OPENERS[kind])
    }
}

/// 同一种记号直接套着自己时，里面那一对该换成的。单引号和括号套自己是常事，不管。
fn inner_pair(kind: usize) -> Option<(char, char)> {
    match OPENERS[kind] {
        '“' => Some(('‘', '’')),
        '「' => Some(('『', '』')),
        '『' => Some(('「', '」')),
        '《' => Some(('〈', '〉')),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy)]
struct Token {
    kind: usize,
    opens: bool,
    nth: usize,
    byte: usize,
    /// 前面是冒号。
    after_colon: bool,
    /// “1）”这样的序号只有右半边，没人配它也不算错。
    free: bool,
}

impl Token {
    fn mark(self) -> char {
        if self.opens {
            OPENERS[self.kind]
        } else {
            closer(self.kind)
        }
    }

    fn quote(self) -> bool {
        self.kind < QUOTES
    }
}

/// `first` 和后面的 `second` 配成一对要改几处；配不成是空的。
fn pair_cost(first: Token, second: Token) -> Option<u32> {
    if first.quote() != second.quote() || (!first.quote() && first.nth != second.nth) {
        return None;
    }
    let exact = first.opens && !second.opens && first.kind == second.kind;
    // 打错一个：另一种的收号，或本该是另一半的同一个记号。只认同一段里的。
    let slip = first.nth == second.nth
        && ((first.opens && !second.opens)
            || (first.kind == second.kind && first.opens == second.opens));
    match (exact, slip) {
        (true, _) => Some(0),
        (false, true) => Some(1),
        _ => None,
    }
}

/// 外面那一层会让里面同一种的一对算错，这样的记号有几种；另加“外面不碍事”一种。
const STATES: usize = 5;

/// 外面是 `kind` 这一层时看哪一套账。
fn state(kind: usize) -> usize {
    match OPENERS[kind] {
        '“' => 1,
        '「' => 2,
        '『' => 3,
        '《' => 4,
        _ => 0,
    }
}

/// 最少改几处，和第一个记号跟谁配。
type Best = [(u32, Option<usize>); STATES];

/// 一串记号，和每一段子串最少要改几处。
#[derive(Default)]
struct Chain {
    tokens: Vec<Token>,
    /// `columns[j][i]`：第 `i` 个记号到第 `j` 个之前，按外面那一层分开记。
    columns: Vec<Vec<Best>>,
}

/// 外面直接套着的那一层。
#[derive(Debug, Clone, Copy)]
struct Around {
    kind: usize,
    /// 它自己配上了。
    closed: bool,
}

/// 一种读法里的一件事。
enum Step {
    /// 没人配它。后一个值：它夹在一对已经收上的记号里面，后面的话够不着它了。
    Lone(usize, bool),
    /// 两个配成一对，和外面那一层。
    Pair(usize, usize, Option<Around>),
}

impl Chain {
    fn push(&mut self, token: Token) {
        if self.columns.is_empty() {
            self.columns.push(vec![Best::default()]);
        }
        self.tokens.push(token);
        let end = self.tokens.len();
        let mut column = vec![Best::default(); end + 1];
        for from in (0..end).rev() {
            let first = self.tokens[from];
            let alone = u32::from(!first.free);
            // 一样省事时，让靠前的那个落单，再让最近的两个配对。
            let mut best: Best = std::array::from_fn(|at| (alone + column[from + 1][at].0, None));
            for with in from + 1..end {
                let Some(cost) = pair_cost(first, self.tokens[with]) else {
                    continue;
                };
                let inside = self.columns[with][from + 1][state(first.kind)].0;
                for (around, held) in best.iter_mut().enumerate() {
                    let nested = cost == 0 && around > 0 && state(first.kind) == around;
                    let total = inside + cost + u32::from(nested) + column[with + 1][around].0;
                    if total < held.0 {
                        *held = (total, Some(with));
                    }
                }
            }
            column[from] = best;
        }
        self.columns.push(column);
    }

    fn pop(&mut self) {
        self.tokens.pop();
        self.columns.pop();
    }

    fn cost(&self) -> u32 {
        self.columns.last().map_or(0, |column| column[0][0].0)
    }

    fn reading(&self) -> Vec<Step> {
        let mut steps = Vec::new();
        // 一段子串，外面那一层，记账用的那一套（最近的配上了的一层），和有没有被哪一对包住。
        let mut waiting: Vec<(usize, usize, Option<Around>, usize, bool)> =
            vec![(0, self.tokens.len(), None, 0, false)];
        while let Some((from, end, around, held, enclosed)) = waiting.pop() {
            if from >= end {
                continue;
            }
            let first = self.tokens[from];
            let own = |closed| {
                Some(Around {
                    kind: first.kind,
                    closed,
                })
            };
            match self.columns[end][from][held].1 {
                None => {
                    steps.push(Step::Lone(from, enclosed));
                    // 落单的开号照样把后面的话包在里面。
                    let inside = if first.opens { own(false) } else { around };
                    waiting.push((from + 1, end, inside, held, enclosed));
                }
                Some(with) => {
                    steps.push(Step::Pair(from, with, around));
                    waiting.push((from + 1, with, own(true), state(first.kind), true));
                    waiting.push((with + 1, end, around, held, enclosed));
                }
            }
        }
        steps
    }

    /// 还有引号在等后面的段落来收。
    fn waits(&self) -> bool {
        self.reading().iter().any(|step| {
            matches!(step, Step::Lone(at, false) if self.tokens[*at].opens && self.tokens[*at].quote())
        })
    }

    /// 段首又打了一次还开着的引号，是引文跨段的写法。返回段首有几个这样的记号。
    fn repeated(&mut self, leading: &[Token]) -> usize {
        let mut count = 0;
        while count < leading.len()
            && self.cost_if_closed(&leading[..=count]) < self.cost_if_closed(&leading[..count])
        {
            count += 1;
        }
        count
    }

    /// 假设后面把 `openers` 都收上了（里层的先收），最少改几处。
    fn cost_if_closed(&mut self, openers: &[Token]) -> u32 {
        let held = self.tokens.len();
        for one in openers.iter().rev() {
            self.push(Token {
                opens: false,
                nth: usize::MAX,
                ..*one
            });
        }
        let cost = self.cost();
        while self.tokens.len() > held {
            self.pop();
        }
        cost
    }

    /// 把这一串里的错报出来，从头再来。
    fn settle(&mut self, views: &[View<'_>], found: &mut Vec<Raw>) {
        for step in self.reading() {
            match step {
                Step::Lone(at, _) => lone(self.tokens[at], found),
                Step::Pair(first, second, around) => {
                    let (open, close) = (self.tokens[first], self.tokens[second]);
                    found.extend(judge(views, open, close, around));
                }
            }
        }
        self.tokens.clear();
        self.columns.clear();
    }

    /// 一串太长时，只把前面已经看得清的报掉。还在等另一半的记号带着走，不在这里下结论：
    /// 从中间一刀切开，写对的开号和收号就会各报一条。
    fn trim(&mut self, views: &[View<'_>], found: &mut Vec<Raw>) {
        let cut = self.tokens.len() - KEPT;
        let next = self.tokens[cut].nth;
        let mut carried = Vec::new();
        for step in self.reading() {
            match step {
                Step::Lone(at, enclosed) if at < cut => {
                    let one = self.tokens[at];
                    // 引号可以跨段等下去，别的记号只等同一段里的。
                    if !enclosed && one.opens && (one.quote() || one.nth == next) {
                        carried.push(at);
                    } else {
                        lone(one, found);
                    }
                }
                Step::Pair(first, second, around) if second < cut => {
                    let (open, close) = (self.tokens[first], self.tokens[second]);
                    found.extend(judge(views, open, close, around));
                }
                Step::Pair(first, _, _) if first < cut => carried.push(first),
                _ => {}
            }
        }
        carried.sort_unstable();
        // 带着走的太多，最早的那些就当落单。
        for at in carried.drain(..carried.len().saturating_sub(KEPT)) {
            lone(self.tokens[at], found);
        }
        let kept: Vec<Token> = carried
            .into_iter()
            .map(|at| self.tokens[at])
            .chain(self.tokens[cut..].iter().copied())
            .collect();
        self.tokens.clear();
        self.columns.clear();
        for one in kept {
            self.push(one);
        }
    }
}

/// 没人配它的记号。
fn lone(one: Token, found: &mut Vec<Raw>) {
    if one.free {
        return;
    }
    let mut raw = report(one, "找不到和它配对的另一半");
    // 冒号后面的收号，多半本该是开号。
    if !one.opens && one.after_colon {
        raw.suggestion = Some(OPENERS[one.kind].to_string());
    }
    found.push(raw);
}

fn report(one: Token, note: &str) -> Raw {
    let mut raw = Raw::new(
        one.nth,
        one.byte..one.byte + one.mark().len_utf8(),
        Check::Unpaired,
    );
    raw.note = Some(note.to_owned());
    raw
}

/// 配上的一对有没有错，错在哪一个。
fn judge(views: &[View<'_>], first: Token, second: Token, around: Option<Around>) -> Option<Raw> {
    let wrong = |one: Token, to: char| {
        let mut raw = report(one, "和另一半不是一对");
        raw.suggestion = Some(to.to_string());
        Some(raw)
    };
    match (first.opens, second.opens) {
        // 收号打成了开号。
        (true, true) => wrong(second, closer(second.kind)),
        // 开号打成了收号。
        (false, false) => wrong(first, OPENERS[first.kind]),
        // 和外面那一层同一种的开号，本该是里层的那一种。
        (true, false)
            if first.kind != second.kind && around.is_some_and(|one| one.kind == first.kind) =>
        {
            wrong(first, OPENERS[second.kind])
        }
        (true, false) if first.kind != second.kind => wrong(second, closer(first.kind)),
        (true, false) => {
            // 外面那一层没收上时，多半是它漏了收号，里面这一对不算套着。
            let (open, close) = inner_pair(first.kind)
                .filter(|_| around.is_some_and(|one| one.closed && one.kind == first.kind))?;
            let mut raw = report(first, "里面这一层要换一种记号");
            raw.suggestion = Some(open.to_string());
            if first.nth == second.nth {
                let text = &views[first.nth].paragraph.text;
                let inner = &text[first.byte + first.mark().len_utf8()..second.byte];
                raw.bytes = first.byte..second.byte + second.mark().len_utf8();
                raw.suggestion = Some(format!("{open}{inner}{close}"));
            }
            Some(raw)
        }
        (false, true) => None,
    }
}

/// 一段里的记号。
fn tokens(nth: usize, text: &str) -> Vec<Token> {
    let mut found = Vec::new();
    let mut previous: Option<char> = None;
    let mut chars = text.char_indices().peekable();
    while let Some((byte, mark)) = chars.next() {
        let next = chars.peek().map(|(_, one)| *one);
        let opens = OPENERS.iter().position(|one| *one == mark);
        let kind = opens.or_else(|| (0..OPENERS.len()).find(|kind| closer(*kind) == mark));
        // 外文里的撇号。
        let apostrophe = mark == '’'
            && previous.is_some_and(|one| one.is_ascii_alphabetic())
            && next.is_some_and(|one| one.is_ascii_alphabetic());
        if let Some(kind) = kind
            && !apostrophe
        {
            found.push(Token {
                kind,
                opens: opens.is_some(),
                nth,
                byte,
                after_colon: matches!(previous, Some('：' | ':')),
                free: mark == '）' && numbered(&text[..byte]),
            });
        }
        previous = Some(mark);
    }
    found
}

/// 一段自己就配得整整齐齐。
fn tidy(tokens: &[Token]) -> bool {
    let mut open: Vec<usize> = Vec::new();
    for one in tokens {
        if one.opens {
            if open.last() == Some(&one.kind) && inner_pair(one.kind).is_some() {
                return false;
            }
            open.push(one.kind);
        } else if open.last() == Some(&one.kind) {
            open.pop();
        } else if !one.free {
            return false;
        }
    }
    open.is_empty()
}

pub(super) fn scan(
    views: &[View<'_>],
    cancelled: &dyn Fn() -> bool,
    found: &mut Vec<Raw>,
) -> Option<()> {
    let mut chain = Chain::default();
    let mut chapter = None;
    for (nth, view) in views.iter().enumerate() {
        if cancelled() {
            return None;
        }
        let paragraph = view.paragraph;
        if paragraph.form == Form::Heading || paragraph.chapter != chapter {
            chain.settle(views, found);
        }
        chapter = paragraph.chapter;
        let text = paragraph.text.as_str();
        let own = tokens(nth, text);
        if chain.tokens.is_empty() && tidy(&own) {
            continue;
        }
        let mut skip = 0;
        if !chain.tokens.is_empty() {
            let mut at = text.len() - text.trim_start().len();
            let leading: Vec<Token> = own
                .iter()
                .take_while(|one| {
                    let next = one.opens && one.quote() && one.byte == at;
                    at += one.mark().len_utf8();
                    next
                })
                .copied()
                .collect();
            skip = chain.repeated(&leading);
        }
        for one in &own[skip..] {
            chain.push(*one);
            if chain.tokens.len() >= LONGEST {
                chain.trim(views, found);
            }
        }
        if !chain.waits() {
            chain.settle(views, found);
        }
    }
    chain.settle(views, found);
    Some(())
}

/// `before` 的结尾是不是一个序号：几位数字、一个字母或汉字数目，前面是开头、标点或空白。
fn numbered(before: &str) -> bool {
    let number =
        |one: char| one.is_ascii_alphanumeric() || "一二三四五六七八九十甲乙丙丁".contains(one);
    let rest = before.trim_end_matches(number);
    rest.len() < before.len()
        && before[rest.len()..].chars().count() <= 3
        && !rest.chars().next_back().is_some_and(is_han)
}
