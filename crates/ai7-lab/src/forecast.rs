//! 不外发，照配方真跑一遍，数出要发多少次、多少字。应答由本机假接口回空的。

use std::path::Path;

use ai7_model::http::{Format, Secret};
use serde_json::json;

use crate::{
    Error, Result,
    engine::{Channel, Engine, FileJournal},
    fake::{Answer, Fake},
    ledger::FileLedger,
    materials::Materials,
    recipe::{Recipe, Unit},
    report,
    run::{self, Extras},
};

const MODEL: &str = "fake-model";
/// 每块交回的账本按这么多字估，再往后的步骤会带上它。
const NOTE_CHARS: usize = 1_500;

pub async fn run(
    work: &Path,
    recipe: &Recipe,
    materials: &Materials,
    extras: &Extras,
) -> Result<()> {
    let answer = json!({
        "发现": [], "事实": [], "评分": [], "判定": [], "记录": "账".repeat(NOTE_CHARS),
    })
    .to_string();
    let fake = Fake::start(MODEL, move |_, _| Answer::Text(answer.clone()))
        .map_err(|error| Error::io("起本机假接口", &error))?;
    // 每次换一个目录，不然会复用上一次的。
    let work = work.join(format!("forecast-{}-{}", std::process::id(), crate::now()));
    let ledger = FileLedger::open(&work)?;
    let usage = work.join("usage.jsonl");
    let channel = Channel::Http {
        format: Format::ChatCompletions,
        endpoint: fake.endpoint.clone(),
        model: MODEL.into(),
        provider: "fake".into(),
        key: Secret::new("fake-no-key".into()),
        max_output_tokens: 100,
    };
    let journal = Box::new(FileJournal(usage.clone()));
    let mut engine = Engine::new(ledger, channel, journal, "forecast", recipe.version);
    run::run_once(&mut engine, recipe, materials, extras).await?;
    let counted = report::usage(&engine, &usage);
    let value = |name: &str| {
        let one = counted.iter().find(|one| one.name == name);
        one.map_or_else(|| report::UNKNOWN.to_owned(), |one| one.value.to_string())
    };
    println!(
        "{}：{} 份稿，正文 {} 字，外发 {} 次，发出 {} 字",
        recipe.id,
        materials.books.len(),
        materials.chars(),
        value("外发次数"),
        value("发出字数"),
    );
    let depends = recipe.steps.iter().any(|step| match step.unit {
        Unit::Unsure | Unit::Group => true,
        Unit::Verify => step.source != "list",
        _ => false,
    });
    if depends {
        println!("  有几步要看模型报出多少，空应答数不出来，要另加。");
    }
    Ok(())
}
