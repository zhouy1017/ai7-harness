//! 本地规则检查的验收：每一档各有应报和不应报的用例，公开样书上定得对标准、不按今天的尺子乱报。
//! 用的文字是自拟的，或来自仓库里准入的公开样书。

mod assessing;
mod checking;
mod levels;
mod library;
mod quotes;
mod report;
mod samples;

use std::{fs, path::PathBuf};

use ai7_docx::import::{self, RevisionChoice};
use ai7_protocol::{
    ids::{ChapterId, ParagraphId, RuleId},
    message::DataVersion,
    work::standard::{Level, PartStandard, ReviewStandard, SetBy, Standard, StandardPart},
};
use ai7_rules::{
    Candidate, Form, InForce, Job, Kind, Layer, Paragraph, Report, Rule, Rules, Source,
    tables::{self, Table},
    word_lists::Entry,
};

fn paragraph(text: &str) -> Paragraph {
    Paragraph {
        id: ParagraphId::random(),
        chapter: None,
        form: Form::Prose,
        text: text.to_owned(),
    }
}

fn paragraphs(texts: &[&str]) -> Vec<Paragraph> {
    texts.iter().map(|one| paragraph(one)).collect()
}

/// 公开样书里的四本旧作。
const OLD_BOOKS: [&str; 4] = [
    "luxun-nahan.docx",
    "luxun-zhaohua-xishi.docx",
    "liue-laocan-youji.docx",
    "wujingzi-rulin-waishi.docx",
];

/// 一本公开样书，标题段起新的一章。
fn book(name: &str) -> Vec<Paragraph> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../SampleBooks")
        .join(name);
    let preview = import::open(name, &fs::read(path).unwrap()).unwrap();
    let stored = preview.manuscript(RevisionChoice::AsMarks);
    let mut chapter = None;
    stored
        .paragraphs
        .iter()
        .map(|one| {
            let heading = one.level > 0;
            if heading {
                chapter = Some(ChapterId::random());
            }
            Paragraph {
                chapter,
                form: if heading { Form::Heading } else { Form::Prose },
                ..paragraph(&one.text)
            }
        })
        .collect()
}

/// 自拟的一章。
fn chapter(title: &str, body: &[&str]) -> Vec<Paragraph> {
    let chapter = Some(ChapterId::random());
    let heading = Paragraph {
        form: Form::Heading,
        ..paragraph(title)
    };
    let mut texts = vec![heading];
    texts.extend(paragraphs(body));
    for one in &mut texts {
        one.chapter = chapter;
    }
    texts
}

/// 按章切开。
fn chapters(texts: &[Paragraph]) -> Vec<Vec<Paragraph>> {
    let same = texts.chunk_by(|one, next| one.chapter == next.chapter);
    same.map(<[Paragraph]>::to_vec).collect()
}

fn standard_of(level: Level, set_by: SetBy) -> Standard {
    Standard {
        level,
        allowed: Vec::new(),
        strict: Vec::new(),
        basis: Vec::new(),
        set_by,
    }
}

fn standard(level: Level) -> ReviewStandard {
    ReviewStandard {
        book: standard_of(level, SetBy::Ai7),
        parts: Vec::new(),
    }
}

fn part(part: StandardPart, level: Level, set_by: SetBy) -> PartStandard {
    PartStandard {
        part,
        standard: standard_of(level, set_by),
    }
}

fn rules(in_force: Vec<InForce>) -> Rules {
    Rules {
        in_force,
        covered: Vec::new(),
        unreadable: Vec::new(),
        versions: (version(), version()),
    }
}

fn version() -> DataVersion {
    serde_json::from_str("0").unwrap()
}

fn rule(layer: Layer, kind: Kind, text: &str, avoid: &[&str]) -> InForce {
    InForce {
        rule: Rule {
            id: RuleId::random(),
            layer,
            kind,
            text: text.to_owned(),
            avoid: avoid.iter().map(|one| (*one).to_owned()).collect(),
            note: None,
            topic: None,
            scope: None,
            applies_when: None,
            enabled: true,
            source: Source::Editor,
        },
        yields_to: Vec::new(),
    }
}

fn entry(preferred: &str, variants: &[&str]) -> Entry {
    Entry {
        preferred: preferred.to_owned(),
        variants: variants.iter().map(|one| (*one).to_owned()).collect(),
        detail: Default::default(),
    }
}

fn table(kind: &str, entries: Vec<Entry>) -> Table {
    Table {
        id: format!("自拟-{kind}"),
        version: "1".to_owned(),
        name: "自拟的表".to_owned(),
        kind: kind.to_owned(),
        builtin: None,
        entries,
    }
}

/// 规范字表，加自拟的几条异形词和字形对照。
fn usual_tables() -> Vec<Table> {
    vec![
        tables::builtin_characters(),
        table(
            tables::WORD_FORMS,
            vec![
                entry("账本", &["帐本"]),
                entry("笔画", &["笔划"]),
                entry("身份", &["身分"]),
            ],
        ),
        table(
            tables::CHARACTER_FORMS,
            vec![entry("个", &["個"]), entry("着", &["著"])],
        ),
    ]
}

fn check_with(
    paragraphs: &[Paragraph],
    standard: &ReviewStandard,
    rules: &Rules,
    tables: &[Table],
    names: &[&str],
) -> Report {
    let names: Vec<String> = names.iter().map(|one| (*one).to_owned()).collect();
    let job = Job {
        paragraphs,
        standard,
        rules,
        tables,
        names: &names,
    };
    ai7_rules::run(&job, &|| false).expect("没有取消")
}

fn check(texts: &[&str], level: Level) -> Vec<Candidate> {
    check_with(
        &paragraphs(texts),
        &standard(level),
        &rules(Vec::new()),
        &usual_tables(),
        &[],
    )
    .candidates
}

/// 没有收起的候选，写成“哪一项 原字”。
fn open(candidates: &[Candidate]) -> Vec<String> {
    candidates
        .iter()
        .filter(|one| one.collapsed.is_none())
        .map(|one| format!("{:?} {}", one.check, one.original))
        .collect()
}
