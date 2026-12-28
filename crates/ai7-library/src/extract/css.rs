//! Static visibility rules in local HTML and EPUB chapters. No stylesheet is fetched.

#[derive(Default)]
pub(super) struct Styles(Vec<Rule>);

pub(super) struct Element {
    pub name: String,
    pub attributes: Vec<(String, String)>,
}

impl Element {
    pub(super) fn attribute(&self, key: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|a| a.0 == key)
            .map(|a| a.1.as_str())
    }
}

#[derive(Default)]
struct Compound {
    tag: Option<String>,
    tests: Vec<Test>,
}

enum Test {
    Id(String),
    Class(String),
    Attr(String, Option<(String, String)>),
}

impl Compound {
    fn matches(&self, element: &Element) -> bool {
        self.tag.as_ref().is_none_or(|name| name == &element.name)
            && self.tests.iter().all(|test| match test {
                Test::Id(id) => element.attribute("id") == Some(id),
                Test::Class(class) => element
                    .attribute("class")
                    .is_some_and(|value| value.split_ascii_whitespace().any(|word| word == class)),
                Test::Attr(key, expected) => element.attribute(key).is_some_and(|actual| {
                    expected
                        .as_ref()
                        .is_none_or(|(op, value)| match op.as_str() {
                            "=" => actual == value,
                            "~=" => actual.split_ascii_whitespace().any(|word| word == value),
                            "|=" => {
                                actual == value
                                    || actual
                                        .strip_prefix(value)
                                        .is_some_and(|s| s.starts_with('-'))
                            }
                            "^=" => actual.starts_with(value),
                            "$=" => actual.ends_with(value),
                            "*=" => actual.contains(value),
                            _ => false,
                        })
                }),
            })
    }
}

struct Selector {
    parts: Vec<Compound>,
    child: Vec<bool>,
    specificity: [usize; 3],
}

fn name(source: &str) -> Option<(&str, &str)> {
    let end = source
        .find(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '_')))
        .unwrap_or(source.len());
    (end != 0).then(|| source.split_at(end))
}

/// A delimiter outside CSS strings, brackets or parentheses.
fn delimiter(source: &str, find: impl Fn(char) -> bool) -> Option<usize> {
    let (mut quote, mut escaped, mut depth) = (None, false, 0usize);
    for (at, c) in source.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if c == '\\' {
            escaped = true;
            continue;
        }
        if let Some(q) = quote {
            if c == q {
                quote = None;
            }
            continue;
        }
        if depth == 0 && find(c) {
            return Some(at);
        }
        match c {
            '\'' | '"' => quote = Some(c),
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    None
}

fn attribute_test(source: &str) -> Option<Test> {
    let (key, rest) = name(source.trim())?;
    let rest = rest.trim();
    if rest.is_empty() {
        return Some(Test::Attr(key.to_ascii_lowercase(), None));
    }
    let (op, value) = ["=", "~=", "|=", "^=", "$=", "*="]
        .into_iter()
        .find_map(|op| Some((op, rest.strip_prefix(op)?.trim())))?;
    let value = match value.as_bytes().first() {
        Some(b'\'' | b'"') => value.get(1..)?.strip_suffix(value.chars().next()?)?,
        _ => {
            let (value, tail) = name(value)?;
            if !tail.is_empty() {
                return None;
            }
            value
        }
    };
    Some(Test::Attr(
        key.to_ascii_lowercase(),
        Some((op.to_owned(), value.to_owned())),
    ))
}

impl Selector {
    fn parse(mut source: &str) -> Option<Self> {
        source = source.trim();
        let mut selector = Self {
            parts: Vec::new(),
            child: Vec::new(),
            specificity: [0; 3],
        };
        while !source.is_empty() && selector.parts.len() < 32 {
            let before = source;
            let mut compound = Compound::default();
            if let Some(rest) = source.strip_prefix('*') {
                source = rest;
            } else if let Some((tag, rest)) = name(source) {
                compound.tag = Some(tag.to_ascii_lowercase());
                selector.specificity[2] += 1;
                source = rest;
            }
            loop {
                let mut chars = source.chars();
                let test = match chars.next() {
                    Some(c @ ('.' | '#')) => {
                        let (part, rest) = name(chars.as_str())?;
                        source = rest;
                        if c == '#' {
                            selector.specificity[0] += 1;
                            Test::Id(part.to_owned())
                        } else {
                            selector.specificity[1] += 1;
                            Test::Class(part.to_owned())
                        }
                    }
                    Some('[') => {
                        let rest = chars.as_str();
                        let end = delimiter(rest, |c| c == ']')?;
                        source = &rest[end + 1..];
                        selector.specificity[1] += 1;
                        attribute_test(&rest[..end])?
                    }
                    _ => break,
                };
                compound.tests.push(test);
            }
            if before.len() == source.len() {
                return None;
            }
            selector.parts.push(compound);
            let rest = source.trim_start();
            if rest.is_empty() {
                return Some(selector);
            }
            if let Some(after) = rest.strip_prefix('>') {
                source = after.trim_start();
                selector.child.push(true);
            } else if rest.len() < source.len() {
                source = rest;
                selector.child.push(false);
            } else {
                return None;
            }
        }
        None
    }

    fn matches<'a>(&self, element: &Element, ancestors: impl Iterator<Item = &'a Element>) -> bool {
        let last = self.parts.len() - 1;
        if !self.parts[last].matches(element) {
            return false;
        }
        if last == 0 {
            return true;
        }
        let ancestors: Vec<_> = ancestors.collect();
        let mut reachable = vec![false; ancestors.len() + 1];
        reachable[0] = true;
        // Keep every possible match of the selector so far. This also handles
        // a descendant followed by a child without exponential backtracking.
        for at in (0..last).rev() {
            let mut direct = std::mem::take(&mut reachable[0]);
            let mut below = false;
            for (slot, ancestor) in reachable[1..].iter_mut().zip(&ancestors) {
                below |= direct;
                let matches = (if self.child[at] { direct } else { below })
                    && self.parts[at].matches(ancestor);
                direct = std::mem::replace(slot, matches);
            }
            if !reachable.iter().any(|&one| one) {
                return false;
            }
        }
        true
    }
}

#[derive(Clone, Copy)]
struct Declaration {
    property: usize,
    hides: bool,
    important: bool,
}

fn declarations(mut source: &str) -> Vec<Declaration> {
    let mut out = Vec::new();
    while !source.is_empty() {
        let end = delimiter(source, |c| c == ';').unwrap_or(source.len());
        let line = &source[..end];
        source = source.get(end + 1..).unwrap_or_default();
        let Some((property, value)) = line.split_once(':') else {
            continue;
        };
        let (value, important) = value
            .split_once('!')
            .map_or((value, false), |(value, suffix)| {
                (value, suffix.trim().eq_ignore_ascii_case("important"))
            });
        let value = value.trim().to_ascii_lowercase();
        let zero = || {
            value
                .trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%')
                .parse::<f32>()
                .is_ok_and(|v| v == 0.0)
        };
        let (property, hides) = match property.trim().to_ascii_lowercase().as_str() {
            "display" => (0, value == "none"),
            "visibility" => (1, matches!(value.as_str(), "hidden" | "collapse")),
            "font-size" => (2, zero()),
            "opacity" => (3, zero()),
            _ => continue,
        };
        if !value.is_empty() {
            out.push(Declaration {
                property,
                hides,
                important,
            });
        }
    }
    out
}

struct Rule {
    selector: Selector,
    declarations: Vec<Declaration>,
}

pub(super) fn screen_media(media: &str) -> bool {
    media.trim().is_empty()
        || media.split(',').any(|one| {
            let one = one.trim();
            one.eq_ignore_ascii_case("all") || one.eq_ignore_ascii_case("screen")
        })
}

fn uncomment(mut source: &str) -> String {
    let mut out = String::new();
    while let Some(at) = source.find("/*") {
        out.push_str(&source[..at]);
        let Some((_, rest)) = source[at + 2..].split_once("*/") else {
            return out;
        };
        source = rest;
    }
    out.push_str(source);
    out
}

impl Styles {
    pub(super) fn read(&mut self, source: &str) {
        self.rules(&uncomment(source), 0);
    }

    fn rules(&mut self, mut source: &str, depth: usize) {
        while let Some(start) = delimiter(source, |c| matches!(c, '{' | ';')) {
            let head = source[..start].trim();
            let after = &source[start + 1..];
            if source.as_bytes()[start] == b';' {
                source = after;
                continue;
            }
            let mut end = 0;
            let mut braces = 1;
            while braces != 0 {
                let Some(at) = delimiter(&after[end..], |c| matches!(c, '{' | '}')) else {
                    return;
                };
                end += at;
                braces += if after.as_bytes()[end] == b'{' { 1 } else { -1 };
                end += 1;
            }
            let body = &after[..end - 1];
            source = &after[end..];
            if let Some(media) = head.strip_prefix("@media ") {
                if depth < 16 && screen_media(media) {
                    self.rules(body, depth + 1);
                }
                continue;
            }
            let changes = declarations(body);
            if changes.is_empty() {
                continue;
            }
            let mut list = head;
            loop {
                let end = delimiter(list, |c| c == ',').unwrap_or(list.len());
                if let Some(selector) = Selector::parse(&list[..end]) {
                    self.0.push(Rule {
                        selector,
                        declarations: changes.clone(),
                    });
                }
                let Some(rest) = list.get(end + 1..) else {
                    break;
                };
                list = rest;
            }
        }
    }

    pub(super) fn hides<'a>(
        &self,
        element: &Element,
        ancestors: impl Iterator<Item = &'a Element> + Clone,
    ) -> bool {
        if element.attribute("hidden").is_some() {
            return true;
        }
        let mut cascade = [None; 4];
        let mut apply = |one: Declaration, inline, specificity, order| {
            let priority = (one.important, inline, specificity, order);
            let slot = &mut cascade[one.property];
            if slot.is_none_or(|(old, _)| priority >= old) {
                *slot = Some((priority, one.hides));
            }
        };
        for (at, rule) in self.0.iter().enumerate() {
            if rule.selector.matches(element, ancestors.clone()) {
                for &one in &rule.declarations {
                    apply(one, false, rule.selector.specificity, at);
                }
            }
        }
        if let Some(style) = element.attribute("style") {
            for one in declarations(&uncomment(style)) {
                apply(one, true, [0; 3], 0);
            }
        }
        cascade.into_iter().flatten().any(|(_, hidden)| hidden)
    }
}
