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
    pub(super) title_by: SetBy,
    pub(super) verified_literals: BTreeSet<String>,
    pub(super) read_through: bool,
}

impl PreparedDraft {
    pub fn notices(&self) -> &[Notice] {
        &self.notices
    }

    /// 给程序组装的条目稿使用。公开块照常过交稿检查，内部块留在条目里，不发给模型。
    pub fn structured(draft: Draft, shown: &[Shown], read_through: bool) -> Self {
        Self::structured_with_title(draft, shown, read_through, SetBy::Ai7)
    }

    /// 标题的定稿人由编辑操作记录给出，不能从模型回复里取。
    pub fn structured_with_title(
        mut draft: Draft,
        shown: &[Shown],
        read_through: bool,
        title_by: SetBy,
    ) -> Self {
        let mut notices = Vec::new();
        let mut retry = Vec::new();
        let mut keys = BTreeSet::new();
        let source = Source::new(shown);
        let mut verified_literals = BTreeSet::new();
        for section in &mut draft.body.sections {
            if section.key.is_empty() || !keys.insert(section.key.clone()) {
                retry.push(section.key.clone());
            }
            let editor = section.set_by == SetBy::Editor;
            if !verify_section(
                section,
                &source,
                &mut notices,
                editor,
                &mut verified_literals,
            ) && !editor
            {
                retry.push(section.key.clone());
            }
        }
        check_findings(&mut draft, &mut retry, &mut notices);
        let retry_title = if draft.title.trim().is_empty() {
            notices.push(Notice::new("标题", "", "标题为空，请补写标题"));
            true
        } else {
            !verify_words(
                "标题",
                &draft.title,
                &source,
                &mut notices,
                &mut verified_literals,
            ) && title_by != SetBy::Editor
        };
        let mut prepared = Self {
            draft,
            retry,
            retry_title,
            title_by,
            verified_literals,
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

/// 同一条目和本节的出处可指同一个编号。先收全稿，再决定哪一节由 AI 重写。
pub(super) fn check_findings(
    draft: &mut Draft,
    retry: &mut Vec<String>,
    notices: &mut Vec<Notice>,
) {
    let mut places = BTreeMap::<FindingId, Vec<usize>>::new();
    let mut conflicts = BTreeSet::new();
    for (index, section) in draft.body.sections.iter_mut().enumerate() {
        // 程序补排的漏列项会在归并时扣掉新认领的编号，不参与作者之间的查重。
        if super::scan::is_other(section) {
            continue;
        }
        let mut ids = BTreeSet::new();
        for block in &section.blocks {
            if let Block::Item { finding, .. } = block
                && !ids.insert(*finding)
            {
                conflicts.insert(index);
            }
        }
        if let Some(entry) = &section.entry {
            let unique: BTreeSet<_> = entry.findings.iter().copied().collect();
            if unique.len() != entry.findings.len() {
                conflicts.insert(index);
            }
            ids.extend(unique);
        }
        for &id in &ids {
            places.entry(id).or_default().push(index);
        }
        if !ids.is_empty() {
            section.entry.get_or_insert_default().findings = ids.into_iter().collect();
        }
    }
    for indices in places.values().filter(|indices| indices.len() > 1) {
        let editor = indices
            .iter()
            .any(|&i| draft.body.sections[i].set_by == SetBy::Editor);
        if editor {
            let ai = indices
                .iter()
                .copied()
                .filter(|&i| draft.body.sections[i].set_by != SetBy::Editor);
            if ai.clone().next().is_some() {
                conflicts.extend(ai);
            } else {
                conflicts.extend(indices);
            }
        } else {
            conflicts.extend(indices.iter().skip(1).copied());
        }
    }
    for i in conflicts {
        let section = &draft.body.sections[i];
        let key = &section.key;
        if section.set_by != SetBy::Editor && !retry.contains(key) {
            retry.push(key.clone());
        }
        let reason = "同一条发现列了多次，请核对";
        if !notices
            .iter()
            .any(|n| n.section == *key && n.reason == reason)
        {
            notices.push(Notice::new(key, "", reason));
        }
    }
}

fn verify_words(
    key: &str,
    text: &str,
    source: &Source<'_>,
    notices: &mut Vec<Notice>,
    verified: &mut BTreeSet<String>,
) -> bool {
    let filled = source.assembled(text);
    verified.extend(filled.verified_literals.iter().cloned());
    if let Some((line, reason)) = quote_issue(key, text, &filled, notices) {
        notices.push(Notice::new(key, line, reason));
        return false;
    }
    if !filled.quotes.is_empty() {
        notices.push(Notice::new(key, text, "结构稿里还有未填入的引文占位"));
        return false;
    }
    true
}

fn verify_section(
    section: &mut Section,
    source: &Source<'_>,
    notices: &mut Vec<Notice>,
    editor: bool,
    literals: &mut BTreeSet<String>,
) -> bool {
    let key = &section.key;
    let mut ok = true;
    let mut unverified = Vec::new();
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
            notices.push(Notice::new(key, text, "引文位置或原话核不上，未核实"));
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
                    unverified.extend(seen.take());
                }
            }
            _ => {}
        }
    }
    if let Some(entry) = &mut section.entry {
        entry.seen.retain(|q| {
            let valid = verify(&q.quote, Some(q.at));
            if !valid && !unverified.contains(q) {
                unverified.push(q.clone());
            }
            valid
        });
        for child in &mut entry.merged {
            ok &= verify_section(
                child,
                source,
                notices,
                editor || child.set_by == SetBy::Editor,
                literals,
            );
        }
    }
    if editor {
        keep_unverified(section, unverified);
    }
    for passage in visible_words(section) {
        ok &= verify_words(&section.key, passage.text, source, notices, literals);
    }
    ok
}

/// 条目和出处只存核过的原话，核不上的仍逐字保存在同节的未核实引文块。
pub(super) fn keep_unverified(
    section: &mut Section,
    quotes: Vec<ai7_protocol::work::standard::Quoted>,
) {
    for q in quotes {
        if !section.blocks.iter().any(|b| {
            matches!(b,Block::Quote{verified:false,text,..} if text==&q.quote)
                || matches!(b,Block::Paragraph{text} if text.contains(&q.quote))
        }) {
            section.blocks.push(Block::Quote {
                text: q.quote,
                at: None,
                verified: false,
            });
        }
    }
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
        Some((
            sentence(at),
            if filled.needs_placeholder {
                "请改用引文占位，不是引原话就去掉引号"
            } else {
                "稿件里找不到这句话，请核对引文，不是引原话就去掉引号"
            },
        ))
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
    let mut verified_literals = BTreeSet::new();
    let mut check = |key: &str, text: &str| {
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let text = normalized.as_str();
        let filled = source.fill(text);
        verified_literals.extend(filled.verified_literals.iter().cloned());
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
    if retry_title && !notices.iter().any(|n| n.section == "标题") {
        notices.push(Notice::new("标题", "", "标题为空，请补写标题"));
    }
    PreparedDraft {
        retained: BTreeSet::new(),
        draft: Draft {
            title: title.map_or_else(String::new, |title| title.text),
            body: DocumentBody { sections },
        },
        retry,
        retry_title,
        title_by: SetBy::Ai7,
        verified_literals,
        read_through,
        relies,
        comments,
        changed_items: None,
        notices,
    }
}

/// 交稿前的核查材料。正文和段落顺序由程序从成稿取得。
#[derive(Clone, Copy)]
pub struct ReviewContext<'a> {
    pub channel: Channel,
    /// None 尚未抽取，Some(&[]) 已抽取且确实没有人物。
    pub people: Option<&'a [check::Person<'a>]>,
    pub titles: &'a [&'a str],
    pub manuscript: Option<&'a [&'a str]>,
    pub sources: Option<check::Sources<'a>>,
    pub secrets: Option<check::Secrets<'a>>,
    pub materials: Option<&'a [check::Material<'a>]>,
    pub examples: Option<check::Examples<'a>>,
}

/// 语义复核只供内部，用成稿和谜底共同标识这次问题。改写后旧答复作废。
pub struct SpoilerQuestion<'a> {
    pub id: String,
    pub secret: usize,
    pub spots: Vec<&'a check::Spot>,
}

pub fn spoiler_questions<'a>(
    draft: &Draft,
    context: ReviewContext<'_>,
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

fn passage_source(draft: &Draft, index: usize) -> &'static str {
    let mut start = 1;
    for section in &draft.body.sections {
        let own = words(section, true);
        if index < start + own.len() {
            return if index >= start && own[index - start].kind == check::PassageKind::Quote {
                "出处，"
            } else {
                ""
            };
        }
        let end = start + section_passages(section).len();
        if index < end {
            let seen = section.entry.as_ref().map_or(0, |entry| entry.seen.len());
            return if index < start + own.len() + seen {
                "出处，"
            } else {
                "并进来的那条，"
            };
        }
        start = end;
    }
    ""
}

/// 每次修改以后对新文字重查，不接收上一版的章。
pub fn screen_draft(draft: &Draft, context: ReviewContext<'_>) -> check::Report {
    screened(draft, context).0
}

/// 第二项只在程序原本查全、仅因揭底章或人物表不完整才降为部分核查时成立。
pub(super) fn screened(draft: &Draft, context: ReviewContext<'_>) -> (check::Report, bool) {
    let passages = passages(draft);
    // 人物表声称无人却又按人物列了谜底，不能据此认定人名和泄底均已查全。
    let extracted = context.people.is_some_and(|people| {
        !people.is_empty()
            || !context
                .secrets
                .is_some_and(|secrets| secrets.list.iter().any(|s| !s.who.is_empty()))
    });
    let context = check::Article {
        channel: context.channel,
        passages: &passages,
        people: context.people.unwrap_or_default(),
        titles: context.titles,
        manuscript: context.manuscript,
        sources: context.sources,
        secrets: context.secrets,
        materials: context.materials,
        examples: context.examples,
    };
    // 底层检查把空切片一律记作没抽过。只在明确抽过且确实为空时修正该项。
    let check_all = |article: &check::Article<'_>| {
        let mut report = check::check_article(article);
        if extracted
            && article.people.is_empty()
            && let Some(check::State::Partly(line)) = report.items.get(&check::Check::Grounds)
            && let Some(summary) = line.strip_suffix("；没有人物表，人名没有查")
        {
            report.items.insert(
                check::Check::Grounds,
                check::State::Done(format!("{summary}；已核对，稿件没有人物")),
            );
        }
        report
    };
    let Some(secrets) = context.secrets else {
        return (check_all(&context), false);
    };
    // 以归并后的人物表补齐每一个人的叫法，重名而无法唯一认人的不擅自合并。
    let mut incomplete = !extracted;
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
    let mut report = check_all(&check::Article {
        passages: &passages,
        secrets: Some(check::Secrets {
            list: &list,
            ..secrets
        }),
        ..context
    });
    // 确实没有人物的书，谜底也没有人物时，程序无法按人名核对。
    // 仍须有结果词并逐条交语义复核，原说明保留。人物信息相互矛盾时 extracted 已为假。
    let no_characters = extracted
        && context.people.is_empty()
        && !list.is_empty()
        && list.iter().all(|s| {
            s.words
                .iter()
                .any(|word| word.contains(char::is_alphanumeric))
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
                    "{}第{}处文字第{}句，{}",
                    passage_source(draft, at.passage),
                    at.passage + 1,
                    index + 1,
                    block.says
                );
            }
        }
        let mut details = Vec::new();
        if incomplete {
            details.push(if extracted {
                "人物表中的称呼不能唯一认定，未查全"
            } else {
                "没有抽取人物表，未查全"
            });
        }
        if list
            .iter()
            .any(|s| !secrets.chapters.contains(&s.reveal.chapter))
        {
            details.push("缺揭底章，未查全");
        }
        if no_characters {
            details.push("稿件没有人物，谜底须逐条复核");
        }
        if !details.is_empty() {
            reviewable = no_characters
                || (extracted
                    && !list.is_empty()
                    && matches!(
                        report.items.get(&check::Check::Spoilers),
                        Some(check::State::Done(_))
                    ));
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
