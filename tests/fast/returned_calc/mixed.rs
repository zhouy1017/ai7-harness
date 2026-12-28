//! 随机稿走真导出：编辑直接改字、删段、挪段，建议盖着直接改动；作者接受、拒绝、只点一半、在建议
//! 中间改字、开着修订删整段、换掉署名。新稿逐字等于应有的正文。

use ai7_docx::model::{Document, Inline};
use ai7_text::utf16_len;

use super::{regress::round_trip, second::Word};

struct Dice(u64);

impl Dice {
    fn roll(&mut self, below: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % below as u64) as usize
    }
    fn chance(&mut self, percent: usize) -> bool {
        self.roll(100) < percent
    }
    /// 常用字少，会碰上叠字和同样的几个字。
    fn words(&mut self, count: usize) -> String {
        (0..count)
            .map(|_| match self.roll(15) {
                0 => '了',
                1 => '，',
                _ => char::from_u32(0x4e00 + self.roll(120) as u32).unwrap(),
            })
            .collect()
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Action {
    Leave,
    Accept,
    Reject,
    /// 只拒绝了插的那一半。
    KeptDeletion,
    /// 开着修订把我们插的字划掉。
    Struck,
    /// 在换上的字中间加字、换字、删字，开或不开修订。
    Inside(Change, bool),
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Change {
    Add,
    Replace,
    Delete,
}

/// 换上的字中间改在哪里：从第几个字起，去掉几个，打上什么。两头各留着字。
fn inside(replacement: &str, change: Change, typed: &str) -> (usize, usize, String) {
    let half = replacement.chars().count() / 2;
    match change {
        Change::Add => (half, 0, typed.into()),
        Change::Replace => (half, 1, typed.into()),
        Change::Delete => (half, 1, String::new()),
    }
}

struct Suggested {
    paragraph: usize,
    from: usize,
    length: usize,
    replacement: String,
    action: Action,
}

/// 我们署名的一条建议在文件里占哪几截：第几段，`content` 里从哪到哪。
fn groups(document: &Document) -> Vec<(usize, usize, usize)> {
    let model = |one: Option<usize>| {
        let name = one.and_then(|one| document.revisions[one].author.as_deref());
        name.is_some_and(|name| name.starts_with("AI7"))
    };
    let mut out: Vec<(usize, usize, usize)> = Vec::new();
    for (number, paragraph) in document.paragraphs.iter().enumerate() {
        let mut open: Option<(usize, usize)> = None;
        for (nth, one) in paragraph.content.iter().enumerate() {
            let Inline::Text(run) = one else { continue };
            if model(run.revised.deleted) || model(run.revised.inserted) {
                open = Some((open.map_or(nth, |one| one.0), nth + 1));
            } else if run.revised.deleted.is_none() && !run.text.is_empty() {
                out.extend(open.take().map(|(a, b)| (number, a, b)));
            }
        }
        out.extend(open.map(|(a, b)| (number, a, b)));
    }
    out
}

/// 照作者的动作改一条建议在文件里的几截。
fn act(document: &mut Document, group: (usize, usize, usize), action: Action, typed: &str) {
    let (paragraph, from, to) = group;
    let ai = |document: &Document, one: Option<usize>| {
        let name = one.and_then(|one| document.revisions[one].author.as_deref());
        name.is_some_and(|name| name.starts_with("AI7"))
    };
    let inserted: Vec<usize> = (from..to)
        .filter(|&at| match &document.paragraphs[paragraph].content[at] {
            Inline::Text(run) => ai(document, run.revised.inserted),
            Inline::Anchor(_) => false,
        })
        .collect();
    let deleted: Vec<usize> = (from..to)
        .filter(|&at| match &document.paragraphs[paragraph].content[at] {
            Inline::Text(run) => ai(document, run.revised.deleted),
            Inline::Anchor(_) => false,
        })
        .collect();
    let by = match action {
        Action::Struck | Action::Inside(_, true) => {
            Some(Word(document).author(ai7_docx::model::RevisionKind::Delete))
        }
        _ => None,
    };
    let content = &mut document.paragraphs[paragraph].content;
    match action {
        Action::Leave => {}
        Action::Accept => {
            for &at in &inserted {
                if let Inline::Text(run) = &mut content[at] {
                    run.revised.inserted = None;
                }
            }
            for &at in deleted.iter().rev() {
                content.remove(at);
            }
        }
        Action::Reject | Action::KeptDeletion => {
            if action == Action::Reject {
                for &at in &deleted {
                    if let Inline::Text(run) = &mut content[at] {
                        run.revised.deleted = None;
                    }
                }
            }
            for &at in inserted.iter().rev() {
                content.remove(at);
            }
        }
        Action::Struck => {
            for &at in &inserted {
                if let Inline::Text(run) = &mut content[at] {
                    run.revised.deleted = by;
                }
            }
        }
        Action::Inside(change, tracked) => {
            let at = inserted[0];
            let Inline::Text(run) = &mut content[at] else {
                return;
            };
            let (from, taken, added) = inside(&run.text, change, typed);
            let byte =
                |text: &str, nth: usize| text.char_indices().nth(nth).map_or(text.len(), |x| x.0);
            let (start, end) = (byte(&run.text, from), byte(&run.text, from + taken));
            if tracked {
                let mut rest = run.clone();
                rest.text = run.text.split_off(end);
                let mut struck = run.clone();
                struck.text = run.text.split_off(start);
                struck.revised.deleted = by;
                content.insert(at + 1, Inline::Text(rest));
                let mut next = at + 1;
                if !struck.text.is_empty() {
                    content.insert(next, Inline::Text(struck));
                    next += 1;
                }
                if !added.is_empty() {
                    Word(document).put(paragraph, next, &added);
                }
            } else {
                run.text.replace_range(start..end, &added);
            }
        }
    }
}

fn one(seed: u64, wrong: &mut Vec<String>) {
    let dice = &mut Dice(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    let count = 3 + dice.roll(4);
    let old: Vec<String> = (0..count)
        .map(|_| {
            let length = 12 + dice.roll(20);
            format!("{}。", dice.words(length))
        })
        .collect();
    let all: Vec<&str> = old.iter().map(String::as_str).collect();
    // 换掉署名的稿子，作者只做读得出原意的两样：不理、只点一半。
    let unsigned = dice.chance(10);
    // 作者开着修订整段删掉的那一段（按建议挑），和里面的动作无关。
    let delete = !unsigned && dice.chance(15);
    let mut suggestions: Vec<Suggested> = Vec::new();
    let mut texts: Vec<Vec<char>> = Vec::new();
    let (case, mut document) = round_trip(&all, |book| {
        for at in 0..book.paragraphs.len() {
            // 署名换掉以后，编辑直接改的字从文件里认不出来，不和它一起造。
            if dice.chance(50) && !unsigned {
                let letters: Vec<char> = book.paragraphs[at].text.chars().collect();
                let from = dice.roll(letters.len() - 6);
                let length = dice.roll(4);
                let added = match dice.roll(3) {
                    0 => 0,
                    _ => 1 + dice.roll(3),
                };
                if length + added > 0 {
                    let new = dice.words(added);
                    book.change(at, from as u32, (from + length) as u32, &new);
                }
            }
        }
        if dice.chance(10) && !unsigned {
            let at = dice.roll(book.paragraphs.len());
            book.remove(at);
        }
        if dice.chance(10) && !unsigned {
            let at = dice.roll(book.paragraphs.len());
            let to = dice.roll(book.paragraphs.len());
            book.shift(at, to);
        }
        for at in 0..book.paragraphs.len() {
            let letters: Vec<char> = book.paragraphs[at].text.chars().collect();
            texts.push(letters.clone());
            let mut from = dice.roll(5);
            while from + 5 < letters.len() && dice.chance(55) {
                let length = 2 + dice.roll(3);
                let quote: String = letters[from..from + length].iter().collect();
                let replacement = match dice.roll(5) {
                    0 => String::new(),
                    _ => {
                        let long = 2 + dice.roll(4);
                        dice.words(long)
                    }
                };
                if replacement != quote {
                    let units = |to: usize| utf16_len(&letters[..to].iter().collect::<String>());
                    let mark = book.suggest(at, &quote, &replacement);
                    // 同样的几个字在前面出现过的，照要圈的那一处。
                    (mark.start, mark.end) = (units(from), units(from + length));
                    mark.body = dice.chance(40).then(|| "改一下".into());
                    let action = match (unsigned, replacement.is_empty()) {
                        (true, true) => Action::Leave,
                        (true, false) => {
                            [Action::Leave, Action::KeptDeletion, Action::Struck][dice.roll(3)]
                        }
                        (false, true) => {
                            [Action::Leave, Action::Accept, Action::Reject][dice.roll(3)]
                        }
                        (false, false) => [
                            Action::Leave,
                            Action::Accept,
                            Action::Reject,
                            Action::KeptDeletion,
                            Action::Struck,
                            Action::Inside(Change::Add, false),
                            Action::Inside(Change::Add, true),
                            Action::Inside(Change::Replace, false),
                            Action::Inside(Change::Replace, true),
                            Action::Inside(Change::Delete, false),
                            Action::Inside(Change::Delete, true),
                        ][dice.roll(11)],
                    };
                    suggestions.push(Suggested {
                        paragraph: at,
                        from,
                        length,
                        replacement,
                        action,
                    });
                }
                from += length + 2 + dice.roll(6);
            }
        }
    });
    let found = groups(&document);
    assert_eq!(found.len(), suggestions.len(), "seed {seed}");
    let typed: Vec<String> = found.iter().map(|_| dice.words(2)).collect();
    let gone = (delete && !found.is_empty()).then(|| dice.roll(found.len()));
    if let Some(gone) = gone {
        // 删整段时，这一段里的建议都还没碰。
        let paragraph = suggestions[gone].paragraph;
        for one in &mut suggestions {
            if one.paragraph == paragraph {
                one.action = Action::Leave;
            }
        }
    }
    // 作者在没动过的原字上改一个字：可能紧挨着建议和直接改的字。记下是哪一段的第几个字。
    let mut retyped: Vec<(usize, usize, String)> = Vec::new();
    let mut spots: Vec<(usize, String, usize, usize)> = Vec::new();
    for (number, paragraph) in document.paragraphs.iter().enumerate() {
        if unsigned || !dice.chance(40) {
            continue;
        }
        // 全不采纳建议、采纳直接改动看到的，就是导出的那一版。
        let (mut before, mut plain) = (String::new(), Vec::new());
        for (nth, one) in paragraph.content.iter().enumerate() {
            let Inline::Text(run) = one else { continue };
            let name =
                |one: Option<usize>| one.and_then(|one| document.revisions[one].author.clone());
            let ai = |one| name(one).is_some_and(|name| name.starts_with("AI7"));
            let untouched = run.revised == Default::default();
            if untouched && !run.text.is_empty() {
                plain.push((nth, before.chars().count()));
            }
            let gone = run.revised.deleted.is_some() && !ai(run.revised.deleted);
            if !gone && !ai(run.revised.inserted) {
                before.push_str(&run.text);
            }
        }
        let Some(book) = texts
            .iter()
            .position(|one| one.iter().collect::<String>() == before)
        else {
            continue;
        };
        if plain.is_empty() {
            continue;
        }
        let (nth, offset) = plain[dice.roll(plain.len())];
        let Inline::Text(run) = &paragraph.content[nth] else {
            continue;
        };
        spots.push((number, run.text.clone(), book, offset));
    }
    for (at, group) in found.iter().enumerate().rev() {
        act(&mut document, *group, suggestions[at].action, &typed[at]);
    }
    // 动作会挪动截的号，所以按字找回那一个字。
    for (number, text, book, offset) in &spots {
        let (number, book, offset) = (*number, *book, *offset);
        if gone.is_some_and(|one| found[one].0 == number) {
            continue;
        }
        let word: String = texts[book][offset..offset + 1].iter().collect();
        let content = document.paragraphs[number].content.iter().enumerate();
        let same: Vec<usize> = content
            .filter_map(|(nth, one)| match one {
                Inline::Text(run) if run.revised == Default::default() => {
                    (run.text == *text).then_some(nth)
                }
                _ => None,
            })
            .collect();
        let &[nth] = &same[..] else { continue };
        let new = dice.words(1);
        let mut word_of = Word(&mut document);
        let by = word_of.author(ai7_docx::model::RevisionKind::Delete);
        let content = &mut word_of.0.paragraphs[number].content;
        let Inline::Text(run) = &mut content[nth] else {
            continue;
        };
        let mut rest = run.clone();
        rest.text = run.text.split_off(word.len());
        run.revised.deleted = Some(by);
        content.insert(nth + 1, Inline::Text(rest));
        word_of.put(number, nth + 1, &new);
        retyped.push((book, offset, new));
    }
    if let Some(gone) = gone {
        Word(&mut document).delete_paragraph(found[gone].0);
    }
    if unsigned {
        Word(&mut document).unsign(Some("作者"));
    }
    let mut wanted = Vec::new();
    for (paragraph, letters) in texts.iter().enumerate() {
        if gone.is_some_and(|one| suggestions[one].paragraph == paragraph) {
            continue;
        }
        let mut edits: Vec<(usize, usize, Vec<char>)> = Vec::new();
        for (at, one) in suggestions.iter().enumerate() {
            if one.paragraph != paragraph {
                continue;
            }
            let now: Vec<char> = match one.action {
                Action::Leave | Action::Reject | Action::KeptDeletion | Action::Struck => continue,
                Action::Accept => one.replacement.chars().collect(),
                Action::Inside(change, _) => {
                    let mut all: Vec<char> = one.replacement.chars().collect();
                    let (from, taken, added) = inside(&one.replacement, change, &typed[at]);
                    all.splice(from..from + taken, added.chars());
                    all
                }
            };
            edits.push((one.from, one.from + one.length, now));
        }
        for (book, offset, new) in &retyped {
            if *book == paragraph {
                edits.push((*offset, offset + 1, new.chars().collect()));
            }
        }
        edits.sort_by_key(|one| one.0);
        let mut letters = letters.clone();
        for (from, to, now) in edits.into_iter().rev() {
            letters.splice(from..to, now);
        }
        if !letters.is_empty() {
            wanted.push(letters.into_iter().collect::<String>());
        }
    }
    let (_, mut new) = case.run(&document);
    new.retain(|one| !one.is_empty());
    if new != wanted {
        let actions: Vec<_> = suggestions.iter().map(|one| one.action).collect();
        let differs = new.iter().zip(&wanted).find(|(one, two)| one != two);
        wrong.push(format!(
            "seed {seed} unsigned={unsigned} gone={gone:?} {actions:?} {differs:?}"
        ));
    }
}

#[test]
fn returned_manuscripts_with_direct_edits_come_out_word_for_word() {
    let mut wrong = Vec::new();
    for seed in 1..=1_500 {
        one(seed, &mut wrong);
    }
    let shown: Vec<_> = wrong.iter().take(12).collect();
    assert!(wrong.is_empty(), "错 {}：{shown:#?}", wrong.len());
}
