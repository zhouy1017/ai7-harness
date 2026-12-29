//! 写作办法可换。文章送审、引文和版本用同一条路径。

use std::collections::BTreeSet;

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
/// T-419 可直接替换 article-default.md，或把选用的技能正文传给 WritingInput.directions。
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
    pub old: Option<&'a Scored>,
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
    // 只有内部起草能看到旧依据的说法。给作者用编号核对来历，不能带出内部评语。
    let report = matches!(input.channel, Channel::Internal | Channel::Author);
    let numbered = |score: Option<&Scored>| {
        score
            .into_iter()
            .filter(|_| report)
            .flat_map(|s| &s.sheet.items)
            .flat_map(|item| {
                item.evidence.iter().map(|one| {
                    let mut value = json!({"item":item.key,"number":one.number});
                    if input.channel == Channel::Internal {
                        value["says"] = json!(one.says);
                        let places: Vec<_> = one.seen.iter().map(|q| q.at.paragraph).collect();
                        value["paragraphs"] = json!(places);
                    }
                    value
                })
            })
            .collect::<Vec<_>>()
    };
    json!({
        "directions": input.directions,
        "channel": input.channel,
        "read_through": input.read_through,
        "materials": materials,
        "previous_evidence": numbered(input.old),
        "current_evidence":numbered(input.current),
        "conclusion":input.current.filter(|_|report).and_then(|s|s.sheet.conclusion),
        "findings":if report {input.findings}else{&[]},
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftReply {
    pub title: String,
    pub sections: Vec<DraftSection>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftSection {
    pub key: String,
    pub title: Option<String>,
    pub paragraphs: Vec<String>,
}

pub struct PreparedDraft {
    pub(super) draft: Draft,
    /// 这几节退回重写，不能把部分稿当成完整稿交付。
    pub(super) retry: Vec<String>,
    pub(super) retry_title: bool,
    pub(super) read_through: bool,
}

impl PreparedDraft {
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

pub fn prepare_draft(reply: DraftReply, paragraphs: &[Shown], read_through: bool) -> PreparedDraft {
    let source = Source::new(paragraphs);
    let mut retry = Vec::new();
    let mut sections = Vec::new();
    let mut keys = BTreeSet::new();
    let check = |text: &str| {
        let filled = source.fill(&text.replace("\r\n", "\n").replace('\r', "\n"));
        let valid = filled.dropped == 0
            && filled.unverified.is_empty()
            && calc::absence_claims(&filled.text, read_through).is_empty();
        valid.then_some(filled)
    };
    for one in reply.sections {
        if one.paragraphs.iter().all(|s| s.trim().is_empty()) {
            retry.push(one.key);
            continue;
        }
        let title = match one.title.as_deref().map(check) {
            Some(None) => {
                retry.push(one.key);
                continue;
            }
            Some(Some(title)) => Some(title.text),
            None => None,
        };
        let filled: Option<Vec<_>> = one.paragraphs.iter().map(|text| check(text)).collect();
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
    let title = check(&reply.title).filter(|one| !one.text.trim().is_empty());
    let retry_title = title.is_none();
    PreparedDraft {
        draft: Draft {
            title: title.map_or_else(String::new, |title| title.text),
            body: DocumentBody { sections },
        },
        retry,
        retry_title,
        read_through,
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
            let reveal = chapter(one.reveal.chapter)?;
            if one
                .told_in
                .iter()
                .filter_map(|id| chapter(*id))
                .any(|at| at < reveal)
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
            let key = format!("{digest}/{secret}/{one:?}/{:?}", context.people);
            Some(SpoilerQuestion {
                id: format!("{:032x}", ai7_text::fingerprint(&key)),
                secret,
                spots: hints.chain(blocks).collect(),
            })
        })
        .collect()
}

pub(super) fn passages(draft: &Draft) -> Vec<check::Passage<'_>> {
    let mut found = vec![check::Passage::title(&draft.title)];
    for section in &draft.body.sections {
        found.extend(section.title.as_deref().map(check::Passage::title));
        for block in &section.blocks {
            match block {
                Block::Paragraph { text } | Block::Item { text, .. } => {
                    found.push(check::Passage::text(text))
                }
                Block::List { items } => {
                    found.extend(items.iter().map(|one| check::Passage::text(one)))
                }
                Block::Quote { text, .. } => found.push(check::Passage::quote(text)),
                Block::Table { columns, rows } => {
                    found.extend(
                        columns
                            .iter()
                            .chain(rows.iter().flatten())
                            .map(|one| check::Passage::text(one)),
                    );
                }
            }
        }
    }
    found
}

/// 每次修改以后对新文字重查，不接收上一版的章。
pub fn screen_draft(draft: &Draft, context: check::Article<'_>) -> check::Report {
    let passages = passages(draft);
    let Some(secrets) = context.secrets else {
        return check::check_article(&check::Article {
            passages: &passages,
            ..context
        });
    };
    // 以归并后的人物表补齐每一个人的叫法，重名而无法唯一认人的不擅自合并。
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
                        _ => *who,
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
    if context.channel == Channel::External
        && list
            .iter()
            .any(|s| !secrets.chapters.contains(&s.reveal.chapter))
    {
        let detail = match report.items.get(&check::Check::Spoilers) {
            Some(check::State::Done(s) | check::State::Partly(s)) => s.as_str(),
            _ => "",
        };
        report.items.insert(
            check::Check::Spoilers,
            check::State::Partly(format!("{detail}。缺揭底章，未查全。")),
        );
    }
    report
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
                key: "first".into(),
                title: None,
                paragraphs: vec![format!("{{{{quote:{id}:s1}}}}")],
            },
            DraftSection {
                key: "second".into(),
                title: None,
                paragraphs: vec![format!("{{{{quote:{id}:s9}}}}")],
            },
            DraftSection {
                key: "last".into(),
                title: None,
                paragraphs: vec!["全书没有某个问题。".into()],
            },
        ];
        let prepared = prepare_draft(
            DraftReply {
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
