//! 写作办法可换。文章送审、引文和版本用同一条路径。

use std::collections::{BTreeMap, BTreeSet};

use ai7_protocol::{
    ids::FindingId,
    ops::documents::{Block, DocumentBody, EntryDetail, Section},
    work::{
        standard::SetBy,
        terms::{Channel, Tags},
    },
};
use ai7_runtime::{gate::channel_allowed, ops::shown::Shown};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Draft, scoring::Source};
use crate::{
    calc::{self, Scored},
    check,
};

/// 文章和判档各一份文字，跟随 core 编译，离线重放不依赖工作目录。
/// T-419 的写法放在 assets/writing/，经 WritingInput.directions 传入，不改这里的离线默认稿。
/// 两份审稿报告沿用 assets/skills/report.*.md。写法变动不改组装、核对和存版。
/// 出厂初稿写法，须同样例复核。【待验】
pub const ARTICLE_DIRECTIONS: &str = include_str!("article-default.md");

/// 带进起草请求的材料。原文段用 Shown，资料和已经整理的底账用 Text。
pub enum WritingMaterial<'a> {
    Paragraph {
        text: &'a Shown,
        tags: &'a Tags,
    },
    Text {
        id: &'a str,
        text: &'a str,
        tags: &'a Tags,
    },
}

pub struct WritingInput<'a> {
    pub directions: &'a str,
    pub channel: Channel,
    pub read_through: bool,
    pub materials: &'a [WritingMaterial<'a>],
    pub current: Option<&'a Scored>,
    pub findings: &'a [FindingId],
}

pub fn writing_material(input: WritingInput<'_>) -> Value {
    let materials: Vec<_> = input
        .materials
        .iter()
        .filter_map(|one| match one {
            WritingMaterial::Paragraph { text, tags } => channel_allowed(input.channel, &[tags])
                .is_ok()
                .then(|| json!({"id": text.paragraph(), "text": text.text()})),
            WritingMaterial::Text { id, text, tags } => channel_allowed(input.channel, &[tags])
                .is_ok()
                .then(|| json!({"id": id, "text": text})),
        })
        .collect();
    let report = matches!(input.channel, Channel::Internal | Channel::Author);
    let grades: Vec<_> = input
        .current
        .filter(|_| report)
        .into_iter()
        .flat_map(|s| &s.sheet.items)
        .map(|one| {
            let mut grade = json!({"name":one.name,"grade":one.grade});
            if input.channel == Channel::Internal {
                grade["key"] = json!(one.key);
                grade["score"] = json!(one.edited.or(one.computed));
                grade["comment"] = json!(one.comment);
            }
            grade
        })
        .collect();
    let mut material = json!({
        "directions": input.directions,
        "channel": input.channel,
        "read_through": input.read_through,
        "materials": materials,
        "grades":grades,
        "conclusion":input.current.filter(|_|report).and_then(|s|s.sheet.conclusion),
        "findings":if report {input.findings}else{&[]},
    });
    if input.channel == Channel::Internal
        && let Some(score) = input.current
    {
        material["risks"] = json!(score.sheet.risks);
        material["total"] = json!(score.sheet.total);
    }
    material
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftReply {
    pub title: String,
    pub sections: Vec<DraftSection>,
    #[serde(default)]
    pub comments: Vec<(String, String)>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftSection {
    pub key: String,
    pub title: Option<String>,
    pub paragraphs: Vec<String>,
    #[serde(default)]
    pub relies: Option<calc::Relies>,
}

/// 仅在文档里显示。含原句，不提供调试输出。
#[derive(Clone, serde::Serialize, Deserialize)]
pub struct Notice {
    pub section: String,
    pub sentence: String,
    pub reason: String,
}
impl Notice {
    pub(super) fn new(section: &str, sentence: &str, reason: &str) -> Self {
        Self {
            section: section.into(),
            sentence: sentence.into(),
            reason: reason.into(),
        }
    }
}

pub struct PreparedDraft {
    /// 沿用的节沿用旧版评分依据。新写的节必须另交，不能照抄上次的关联。
    pub(super) retained: BTreeSet<String>,
    pub(super) relies: BTreeMap<String, calc::Relies>,
    pub(super) comments: Vec<(String, String)>,
    pub(super) changed_items: Option<BTreeSet<String>>,
    pub(super) notices: Vec<Notice>,
    pub(super) draft: Draft,
    /// 这几节退回重写，不能把部分稿当成完整稿交付。
    pub(super) retry: Vec<String>,
    pub(super) retry_title: bool,
    pub(super) read_through: bool,
}

impl PreparedDraft {
    pub fn notices(&self) -> &[Notice] {
        &self.notices
    }

    /// 给程序组装的条目稿使用。公开块照常过交稿检查，内部块留在条目里，不发给模型。
    pub fn structured(mut draft: Draft, shown: &[Shown], read_through: bool) -> Self {
        let mut notices = Vec::new();
        let mut retry = Vec::new();
        let mut keys = BTreeSet::new();
        let source = Source::new(shown);
        let mut findings = BTreeSet::<FindingId>::new();
        for section in &mut draft.body.sections {
            if section.key.is_empty() || !keys.insert(section.key.clone()) {
                retry.push(section.key.clone());
            }
            if !verify_section(section, &source, &mut notices) && section.set_by != SetBy::Editor {
                retry.push(section.key.clone());
            }
            // 条目与本节依据可以指同一条，不能在多节各列一次。
            let mut ids = BTreeSet::new();
            for id in section.blocks.iter().filter_map(|block| match block {
                Block::Item { finding, .. } => Some(*finding),
                _ => None,
            }) {
                if !ids.insert(id) {
                    retry.push(section.key.clone());
                }
            }
            if let Some(entry) = &mut section.entry {
                ids.extend(entry.findings.iter().copied());
            }
            if !ids.is_empty() {
                if !ids.is_disjoint(&findings) {
                    retry.push(section.key.clone());
                    notices.push(Notice::new(
                        &section.key,
                        "",
                        "同一条发现列了多次，请只保留一处",
                    ));
                }
                findings.extend(&ids);
                section.entry.get_or_insert_default().findings = ids.into_iter().collect();
            }
        }
        let retry_title = draft.title.trim().is_empty()
            || !verify_words("标题", &draft.title, &source, &mut notices);
        let mut prepared = Self {
            draft,
            retry,
            retry_title,
            read_through,
            notices,
            retained: BTreeSet::new(),
            relies: BTreeMap::new(),
            comments: vec![],
            changed_items: None,
        };
        super::revision::check_coverage(&mut prepared);
        prepared
    }

    pub fn draft(&self) -> &Draft {
        &self.draft
    }
    pub fn retry_sections(&self) -> &[String] {
        &self.retry
    }
    pub fn retry_title(&self) -> bool {
        self.retry_title
    }
}

fn verify_words(key: &str, text: &str, source: &Source<'_>, notices: &mut Vec<Notice>) -> bool {
    let filled = source.assembled(text);
    if let Some((line, _)) = quote_issue(key, text, &filled, notices) {
        notices.push(Notice::new(key, line, "引文与稿件核不上，未复核"));
        return false;
    }
    if !filled.quotes.is_empty() {
        notices.push(Notice::new(key, text, "结构稿里还有未填入的引文占位"));
        return false;
    }
    true
}

fn verify_section(section: &mut Section, source: &Source<'_>, notices: &mut Vec<Notice>) -> bool {
    let key = &section.key;
    let mut ok = true;
    let mut verify = |text: &str, at: Option<ai7_protocol::position::Position>| {
        let valid = !text.is_empty()
            && at.is_some_and(|pos| {
                source.shown.get(&pos.paragraph).is_some_and(|p| {
                    p.text()
                        .char_indices()
                        .filter(|(at, _)| p.text()[*at..].starts_with(text))
                        .any(|(start, _)| {
                            let from = ai7_text::utf16_len(&p.text()[..start]);
                            p.place(ai7_text::TextRange::new(
                                from,
                                from + ai7_text::utf16_len(text),
                            ))
                            .ok()
                                == Some(pos)
                        })
                })
            });
        if !valid {
            ok = false;
            notices.push(Notice::new(key, text, "引文位置或原话核不上，未复核"));
        }
        valid
    };
    for block in &mut section.blocks {
        match block {
            Block::Quote { text, at, verified } => {
                *verified = verify(text, *at);
                if !*verified {
                    *at = None;
                }
            }
            Block::Item { seen, .. } => {
                if let Some(q) = seen
                    && !verify(&q.quote, Some(q.at))
                {
                    *seen = None;
                }
            }
            _ => {}
        }
    }
    if let Some(entry) = &mut section.entry {
        entry.seen.retain(|q| verify(&q.quote, Some(q.at)));
        for child in &mut entry.merged {
            ok &= verify_section(child, source, notices);
        }
    }
    for passage in visible_words(section) {
        ok &= verify_words(key, passage.text, source, notices);
    }
    ok
}

pub(super) fn quote_issue<'a>(
    key: &str,
    text: &'a str,
    filled: &calc::Filled,
    notices: &mut Vec<Notice>,
) -> Option<(&'a str, &'static str)> {
    let sentence = |at: usize| {
        let Some(prefix) = text.get(..at) else {
            return text;
        };
        let pos = ai7_text::utf16_len(prefix);
        ai7_text::sentences(text)
            .into_iter()
            .find(|r| r.start <= pos && pos < r.end)
            .and_then(|r| r.slice(text).ok())
            .unwrap_or(text)
    };
    for &at in &filled.review_at {
        notices.push(Notice::new(
            key,
            sentence(at),
            "引号里的话稿件里没有，看一眼",
        ));
    }
    if filled.dropped > 0 {
        Some((
            sentence(filled.dropped_at.unwrap_or(0)),
            "引文占位核不上，请重写这一节",
        ))
    } else if let Some(at) = filled.unverified_at {
        Some((sentence(at), "引文与稿件核不上，请核对这一句"))
    } else {
        None
    }
}

pub fn prepare_draft(reply: DraftReply, paragraphs: &[Shown], read_through: bool) -> PreparedDraft {
    let source = Source::new(paragraphs);
    let mut retry = Vec::new();
    let mut sections = Vec::new();
    let mut keys = BTreeSet::new();
    let mut relies = BTreeMap::new();
    let mut notices = Vec::new();
    let mut check = |key: &str, text: &str| {
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let text = normalized.as_str();
        let filled = source.fill(text);
        let reason = quote_issue(key, text, &filled, &mut notices).or_else(|| {
            (!calc::absence_claims(&filled.text, read_through).is_empty())
                .then_some((text, "没有通读完，不能断言全书没有"))
        });
        if let Some((line, why)) = reason {
            notices.push(Notice::new(key, line, why));
            None
        } else {
            Some(filled)
        }
    };
    let comments = reply
        .comments
        .into_iter()
        .filter_map(|(key, text)| {
            let value = check(&key, &text);
            if value.is_none() {
                retry.push(key.clone());
            }
            value.map(|f| (key, f.text))
        })
        .collect();
    for one in reply.sections {
        if let Some(on) = one.relies {
            relies.insert(one.key.clone(), on);
        }
        if one.paragraphs.iter().all(|s| s.trim().is_empty()) {
            retry.push(one.key);
            continue;
        }
        let title = match one.title.as_deref().map(|text| check(&one.key, text)) {
            Some(None) => {
                retry.push(one.key);
                continue;
            }
            Some(Some(title)) => Some(title.text),
            None => None,
        };
        let filled: Option<Vec<_>> = one
            .paragraphs
            .iter()
            .map(|text| check(&one.key, text))
            .collect();
        if let Some(filled) = filled.filter(|_| !one.key.is_empty() && keys.insert(one.key.clone()))
        {
            let mut entry = EntryDetail::default();
            let blocks = filled
                .into_iter()
                .map(|part| {
                    entry.seen.extend(part.quotes.iter().cloned());
                    if let [quote] = part.quotes.as_slice()
                        && part.text == quote.quote
                    {
                        return Block::Quote {
                            text: part.text,
                            at: Some(quote.at),
                            verified: true,
                        };
                    }
                    Block::Paragraph { text: part.text }
                })
                .collect();
            sections.push(Section {
                key: one.key,
                title,
                set_by: SetBy::Ai7,
                blocks,
                entry: Some(entry),
            });
        } else {
            retry.push(one.key);
        }
    }
    let title = check("标题", &reply.title).filter(|one| !one.text.trim().is_empty());
    let retry_title = title.is_none();
    PreparedDraft {
        retained: BTreeSet::new(),
        draft: Draft {
            title: title.map_or_else(String::new, |title| title.text),
            body: DocumentBody { sections },
        },
        retry,
        retry_title,
        read_through,
        relies,
        comments,
        changed_items: None,
        notices,
    }
}

/// 语义复核只供内部，用成稿和谜底共同标识这次问题。改写后旧答复作废。
pub struct SpoilerQuestion<'a> {
    pub id: String,
    pub secret: usize,
    pub spots: Vec<&'a check::Spot>,
}

pub fn spoiler_questions<'a>(
    draft: &Draft,
    context: check::Article<'_>,
    report: &'a check::Report,
) -> Vec<SpoilerQuestion<'a>> {
    if context.channel != Channel::External {
        return Vec::new();
    }
    let Some(secrets) = context.secrets else {
        return Vec::new();
    };
    let digest = check::article_digest(context.channel, &passages(draft));
    let chapter = |id| secrets.chapters.iter().position(|one| *one == id);
    secrets
        .list
        .iter()
        .enumerate()
        .filter_map(|(secret, one)| {
            // 即使关键词全换，仍交语义复核；已在揭底章以前写明的除外。
            let reveal = chapter(one.reveal.chapter);
            if one
                .told_in
                .iter()
                .filter_map(|id| chapter(*id))
                .any(|at| reveal.is_some_and(|reveal| at < reveal))
            {
                return None;
            }
            let hints = report
                .hints
                .iter()
                .filter(|h| h.why == check::HintWhy::MaybeSpoiler { secret })
                .flat_map(|h| &h.at);
            let blocks = report
                .blocks
                .iter()
                .filter(|b| b.why == check::BlockWhy::Spoiler { secret })
                .flat_map(|b| &b.at);
            let key = format!(
                "{digest}/{secret}/{one:?}/{:?}/{:?}",
                context.people, secrets.chapters
            );
            Some(SpoilerQuestion {
                id: format!("{:032x}", ai7_text::fingerprint(&key)),
                secret,
                spots: hints.chain(blocks).collect(),
            })
        })
        .collect()
}

/// 按成稿顺序取得事实核对的段落。调用方用 check::factual_sentences 编号，不能自行略过引文和标题。
pub fn passages(draft: &Draft) -> Vec<check::Passage<'_>> {
    let mut found = vec![check::Passage::title(&draft.title)];
    for section in &draft.body.sections {
        found.extend(section_passages(section));
    }
    found
}

pub(super) fn section_passages(section: &Section) -> Vec<check::Passage<'_>> {
    let mut found = words(section, true);
    if let Some(entry) = &section.entry {
        found.extend(entry.seen.iter().map(|q| check::Passage::quote(&q.quote)));
        for child in &entry.merged {
            found.extend(section_passages(child));
        }
    }
    found
}

/// 只取本节需要核对措辞的公开文字。内部块不外发，原话由位置核对。
pub(super) fn visible_words(section: &Section) -> Vec<check::Passage<'_>> {
    words(section, false)
}

fn words(section: &Section, include_quotes: bool) -> Vec<check::Passage<'_>> {
    let mut found = Vec::new();
    found.extend(section.title.as_deref().map(check::Passage::title));
    for block in &section.blocks {
        match block {
            Block::Paragraph { text } | Block::Item { text, .. } => {
                found.push(check::Passage::text(text));
                if include_quotes && let Block::Item { seen: Some(q), .. } = block {
                    found.push(check::Passage::quote(&q.quote));
                }
            }
            Block::List { items } => {
                found.extend(items.iter().map(|one| check::Passage::text(one)))
            }
            Block::Quote { text, verified, .. } => {
                if include_quotes {
                    found.push(if *verified {
                        check::Passage::quote(text)
                    } else {
                        check::Passage::text(text)
                    });
                }
            }
            Block::Table { columns, rows } => found.extend(
                columns
                    .iter()
                    .chain(rows.iter().flatten())
                    .map(|one| check::Passage::text(one)),
            ),
        }
    }
    found
}

/// 每次修改以后对新文字重查，不接收上一版的章。
pub fn screen_draft(draft: &Draft, context: check::Article<'_>) -> check::Report {
    screened(draft, context).0
}

/// 第二项只在程序原本查全、仅因揭底章或人物表不完整才降为部分核查时成立。
pub(super) fn screened(draft: &Draft, context: check::Article<'_>) -> (check::Report, bool) {
    let passages = passages(draft);
    let Some(secrets) = context.secrets else {
        return (
            check::check_article(&check::Article {
                passages: &passages,
                ..context
            }),
            false,
        );
    };
    // 以归并后的人物表补齐每一个人的叫法，重名而无法唯一认人的不擅自合并。
    let mut incomplete = context.people.is_empty();
    let people: Vec<Vec<_>> = secrets
        .list
        .iter()
        .map(|one| {
            one.who
                .iter()
                .map(|who| {
                    let mut matched = context
                        .people
                        .iter()
                        .filter(|person| who.names.iter().any(|name| person.names.contains(name)));
                    match (matched.next(), matched.next()) {
                        (Some(person), None) => *person,
                        _ => {
                            incomplete = true;
                            *who
                        }
                    }
                })
                .collect()
        })
        .collect();
    let list: Vec<_> = secrets
        .list
        .iter()
        .zip(&people)
        .map(|(one, who)| check::Secret { who, ..*one })
        .collect();
    let mut report = check::check_article(&check::Article {
        passages: &passages,
        secrets: Some(check::Secrets {
            list: &list,
            ..secrets
        }),
        ..context
    });
    let mut reviewable = false;
    if context.channel == Channel::External {
        for block in &mut report.blocks {
            if matches!(block.why, check::BlockWhy::Spoiler { .. })
                && let Some(at) = block.at.first()
                && let Some(index) = ai7_text::sentences(passages[at.passage].text)
                    .iter()
                    .position(|s| s.start <= at.range.start && at.range.start < s.end)
            {
                block.says = format!(
                    "第{}处文字第{}句，{}",
                    at.passage + 1,
                    index + 1,
                    block.says
                );
            }
        }
        let mut details = Vec::new();
        if incomplete {
            details.push("人物表为空或称呼不能唯一认定，未查全");
        }
        if list
            .iter()
            .any(|s| !secrets.chapters.contains(&s.reveal.chapter))
        {
            details.push("缺揭底章，未查全");
        }
        if !details.is_empty() {
            reviewable = !list.is_empty()
                && matches!(
                    report.items.get(&check::Check::Spoilers),
                    Some(check::State::Done(_))
                );
            if let Some(check::State::Partly(s) | check::State::Done(s)) =
                report.items.get(&check::Check::Spoilers)
            {
                details.push(s);
            }
            report.items.insert(
                check::Check::Spoilers,
                check::State::Partly(details.join("。")),
            );
        }
    }
    (report, reviewable)
}

/// 更新请求的原文只取差异，旧文新文成对标号。
pub struct ChangedParagraph<'a> {
    pub old: Option<&'a Shown>,
    pub new: Option<&'a Shown>,
}

pub fn update_material(old: &[(&str, &str)], changed: &[ChangedParagraph<'_>]) -> Value {
    let visible = |one: &Shown| json!({"paragraph": one.paragraph(), "text": one.text()});
    let changed: Vec<_> = changed
        .iter()
        .map(|one| {
            json!({
                "old": one.old.map(visible),
                "new": one.new.map(visible),
            })
        })
        .collect();
    let old: Vec<_> = old
        .iter()
        .map(|(key, text)| json!({"id": key, "conclusion": text}))
        .collect();
    json!({"old": old, "changed": changed})
}

#[cfg(test)]
mod tests {
    use ai7_protocol::{ids::ParagraphId, ops::manuscript::Paragraph};
    use ai7_runtime::ops::shown::Shown;

    use super::{DraftReply, DraftSection, prepare_draft};

    #[test]
    fn rejected_quote_rejects_its_section_and_keeps_other_sections() {
        let id = ParagraphId::random();
        let shown = [Shown::of(&Paragraph {
            id,
            text: "天亮了。夜过去了。".into(),
            level: 0,
            chapter: None,
            anchors: vec![],
            cell: None,
        })];
        let sections = vec![
            DraftSection {
                relies: Some(Default::default()),
                key: "first".into(),
                title: None,
                paragraphs: vec![format!("{{{{quote:{id}:s1}}}}")],
            },
            DraftSection {
                relies: Some(Default::default()),
                key: "second".into(),
                title: None,
                paragraphs: vec![format!("{{{{quote:{id}:s9}}}}")],
            },
            DraftSection {
                relies: Some(Default::default()),
                key: "last".into(),
                title: None,
                paragraphs: vec!["全书没有某个问题。".into()],
            },
        ];
        let prepared = prepare_draft(
            DraftReply {
                comments: vec![],
                title: "报告".into(),
                sections,
            },
            &shown,
            false,
        );
        assert_eq!(prepared.retry, ["second", "last"]);
        assert_eq!(prepared.draft.body.sections.len(), 1);
        let first = &prepared.draft.body.sections[0];
        assert_eq!(first.entry.as_ref().unwrap().seen[0].quote, "天亮了。");
    }
}
