use std::{collections::BTreeSet, fmt::Debug, fs};

use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::{
    archive::*, inputs::*, keys::*, norm::*, order::*, samples::*, standard::*, status::*, terms::*,
};
use crate::ids::{BookId, ChapterId, DocumentId, ParagraphId};

const DESIGN: &str = include_str!("../../../../docs/0.9/operators-and-recipes.md");

/// 设计文档里一节的表，去掉表头，一行一个，每格去掉反引号。
fn table(heading: &str) -> Vec<Vec<String>> {
    let (_, after) = DESIGN.split_once(heading).unwrap();
    let rows = after.lines().skip_while(|line| !line.starts_with('|'));
    rows.take_while(|line| line.starts_with('|'))
        .skip(2)
        .map(|line| {
            let cells = line.trim_matches('|').split('|');
            cells.map(|cell| cell.trim().replace('`', "")).collect()
        })
        .collect()
}

fn names<T: Debug>(all: impl IntoIterator<Item = T>) -> Vec<String> {
    all.into_iter().map(|one| format!("{one:?}")).collect()
}

fn refused<T: DeserializeOwned + Debug>(value: Value) {
    let read = serde_json::from_value::<T>(value.clone());
    assert!(read.is_err(), "不该读得进来：{value} 读成了 {read:?}");
}

#[test]
fn the_materials_and_mounts_are_the_ones_in_the_design() {
    let rows = table("### 3.1");
    let written: Vec<_> = rows.iter().map(|row| row[0].clone()).collect();
    assert_eq!(names(Artifact::ALL), written);

    let line = DESIGN
        .lines()
        .find(|line| line.starts_with("挂载点代号"))
        .unwrap();
    for (number, mount) in (1..).zip(Mount::ALL) {
        let name = serde_json::to_value(mount).unwrap();
        let written = format!("`M{number}` `{}`", name.as_str().unwrap());
        assert!(line.contains(&written), "设计里没有 {written}");
    }
    assert_eq!(line.matches("`M").count(), Mount::ALL.len());
}

/// 标签经过模型以后怎么样，照设计里“传播铁律”那一格。粘性的摘不掉，“外来”是其中一种。
#[test]
fn a_tag_goes_through_the_model_the_way_the_design_says() {
    let rows = table("### 3.2");
    let written: Vec<_> = rows.iter().map(|row| row[0].clone()).collect();
    assert_eq!(names(Tag::ALL), written);

    let bare = Tags::of([]);
    for (tag, row) in Tag::ALL.into_iter().zip(&rows) {
        let tagged = Tags::of([tag]);
        let alone = Tags::after_model(&[&tagged]).has(tag);
        let mixed = Tags::after_model(&[&bare, &tagged]).has(tag);
        let expected = match row[2].split("**").nth(1).unwrap() {
            "粘性" => (true, true),
            "不传播" => (false, false),
            "取交集" => (true, false),
            other => panic!("认不得的传播规则：{other}"),
        };
        assert_eq!((alone, mixed), expected, "{tag:?}");
    }
}

#[test]
fn outside_text_stays_outside_text() {
    // 又是外来的、又是能外发的，两样都在，不抵消。
    let page = Tags::of([Tag::Untrusted, Tag::ExternalSafe]);
    let own = Tags::of([Tag::ManuscriptExact, Tag::ExternalSafe]);
    let mut told = Tags::after_model(&[&page, &own]);
    for _ in 0..3 {
        assert!(told.has(Tag::Untrusted) && told.has(Tag::ExternalSafe));
        assert!(told.has(Tag::DerivedSummary) && !told.has(Tag::ManuscriptExact));
        told = Tags::after_model(&[&told]);
    }
    // 存进库再读出来，一张不少。认不得的标签不能当成没有。
    let kept = serde_json::to_value(&told).unwrap();
    assert_eq!(serde_json::from_value::<Tags>(kept).unwrap(), told);
    refused::<Tags>(json!(["untrusted", "secret"]));
    // 没有材料，说不上安全。
    assert!(!Tags::after_model(&[]).has(Tag::ExternalSafe));
}

fn digest(byte: u8) -> Digest {
    [byte; 32].into()
}

fn result_key() -> ResultKey {
    ResultKey {
        scope: AuthScope([BookId::random()].into()),
        work: WorkKind::CloseCheck,
        target: Target::Chapter {
            chapter: ChapterId::random(),
        },
        decisive: vec![digest(1), digest(2)],
        versions: [digest(3), digest(4)].into(),
        vote: Vote::FIRST,
    }
}

fn send_key(result: &ResultKey, model: &str) -> SendKey {
    SendKey {
        scope: result.scope.clone(),
        provider: "anthropic".into(),
        line: "api".into(),
        model: model.into(),
        work: result.work,
        target: result.target,
        spans: vec![],
        inputs: result.decisive.clone(),
        versions: result.versions.clone(),
        vote: result.vote,
    }
}

/// 换了模型是另一次发送，却还是同一件事：结果键里没有服务商和模型，多写了也读不进来。
#[test]
fn a_result_key_does_not_know_who_did_it() {
    let result = result_key();
    assert_ne!(send_key(&result, "haiku"), send_key(&result, "opus"));

    let kept = serde_json::to_value(&result).unwrap();
    assert_eq!(
        serde_json::from_value::<ResultKey>(kept.clone()).unwrap(),
        result
    );
    for extra in ["provider", "line", "model", "account", "task"] {
        let mut more = kept.clone();
        more[extra] = "x".into();
        refused::<ResultKey>(more);
    }
    // 账号和任务号也进不了发送键：换号、换单都洗不掉“结果不明”。
    let sent = serde_json::to_value(send_key(&result, "haiku")).unwrap();
    for extra in ["account", "task", "order"] {
        let mut more = sent.clone();
        more[extra] = "x".into();
        refused::<SendKey>(more);
    }
}

#[test]
fn a_key_changes_only_with_what_was_read() {
    let key = result_key();
    // 技能列的先后不算数，正文的先后算数。
    let mut same = key.clone();
    same.versions = [digest(4), digest(3)].into();
    assert_eq!(same, key);
    let mut moved = key.clone();
    moved.decisive.reverse();
    assert_ne!(moved, key);
    let mut again = key.clone();
    again.vote = key.vote.next().unwrap();
    assert_ne!(again, key);
}

#[test]
fn there_are_three_votes_and_no_more() {
    let votes: Vec<_> = std::iter::successors(Some(Vote::FIRST), |vote| vote.next())
        .map(Vote::number)
        .collect();
    assert_eq!(votes, [1, 2, 3]);
    for number in [json!(0), json!(4), json!("1"), json!(null)] {
        refused::<Vote>(number);
    }
}

#[test]
fn a_digest_holds_nothing_but_a_digest() {
    let kept = serde_json::to_value(digest(0xaf)).unwrap();
    assert_eq!(kept, json!("af".repeat(32)));
    assert_eq!(
        serde_json::from_value::<Digest>(kept).unwrap(),
        digest(0xaf)
    );
    for bad in [
        "claude-opus-5-5".to_owned(),
        String::new(),
        "af".repeat(31),
        "AF".repeat(32),
        "+f".repeat(32),
        // 字节数正好，但不是十六进制。
        "摘".repeat(21) + "a",
    ] {
        refused::<Digest>(json!(bad));
    }
}

/// 不判断对错、因此不带审阅标准的，只有这几种。出处是 FR-REF-065、066：别的都要先有标准。
///
/// 照需求写死，不问 `judges()`：它和类型出自同一份名单，放错了组会跟着改口。
const WITHOUT_STANDARD: [WorkKind; 11] = [
    // 定标准这件事自己不能要求先有标准，不然谁也开不了头。
    WorkKind::SetStandard,
    WorkKind::BuildArchive,
    WorkKind::RewriteComments,
    WorkKind::DerivedDocument,
    WorkKind::Plan,
    WorkKind::SeriesArchive,
    WorkKind::Translate,
    WorkKind::ArrangeWords,
    WorkKind::DraftSkill,
    WorkKind::Learn,
    WorkKind::Converse,
];

/// 要判断对错的工作，存着的、模型写来的，没有审阅标准都读不进来。
#[test]
fn judging_work_does_not_come_in_without_a_standard() {
    let standard = &sample("normal").order.work;
    let standard = serde_json::to_value(standard.standard().unwrap()).unwrap();
    for kind in WorkKind::ALL {
        let judges = !WITHOUT_STANDARD.contains(&kind);
        assert_eq!(kind.judges(), judges, "{kind:?} 放错了组");
        let bare = json!({ "kind": kind });
        let full = json!({ "kind": kind, "standard": standard });
        if judges {
            refused::<Work>(bare);
            refused::<Work>(json!({ "kind": kind, "standard": null }));
            let work: Work = serde_json::from_value(full).unwrap();
            assert_eq!(work.kind(), kind);
            assert!(work.standard().is_some());
        } else {
            let work: Work = serde_json::from_value(bare).unwrap();
            assert_eq!(work.kind(), kind);
            assert!(work.standard().is_none());
        }
    }
}

#[test]
fn a_standard_says_all_it_has_to() {
    let work = sample("normal").order.work;
    let standard = serde_json::to_value(work.standard().unwrap()).unwrap();
    // 四样加上适用部分和由谁定，少一样都不行。
    for field in ["level", "allowed", "strict", "basis", "set_by"] {
        let mut less = standard.clone();
        less["book"].as_object_mut().unwrap().remove(field).unwrap();
        refused::<ReviewStandard>(less);
    }
    let mut less = standard.clone();
    less.as_object_mut().unwrap().remove("parts").unwrap();
    refused::<ReviewStandard>(less);
    // 拿不准取较宽的一档，就是较小的那个。
    let looser = Level::Contemporary.min(Level::Light).min(Level::Original);
    assert_eq!(looser, Level::Original);
    // 沿用 0.8.2 的代号。
    let codes = [Level::Original, Level::Light, Level::Contemporary];
    assert_eq!(json!(codes), json!(["original", "light", "contemporary"]));
}

/// 写作年代和故事年代各是各的。旧简报只写了故事年代，不等于有了标准。
#[test]
fn a_story_set_in_the_past_was_not_written_in_the_past() {
    let brief = Brief {
        story_period: Some("民国初年".into()),
        ..Brief::default()
    };
    let kept = serde_json::to_value(&brief).unwrap();
    assert_eq!(kept["written_period"], Value::Null);
    assert_eq!(kept["standard"], Value::Null);
    assert_eq!(serde_json::from_value::<Brief>(kept).unwrap(), brief);
    // 旧库的叫法不说是哪一种年代，不收。
    refused::<Brief>(json!({ "period": "民国初年" }));
}

/// 提示词文件删掉以后，存下的工单和回执照样说得出当时叫模型做什么。
#[test]
fn a_record_is_readable_after_its_prompt_file_is_gone() {
    let dir = ai7_tests::new_data_dir();
    let prompt = dir.join("close_check.md");
    let words = "逐段看有没有错别字。\n拿不准的照样列出，注明拿不准。\n";
    fs::write(&prompt, words).unwrap();

    let Sample {
        mut order,
        mut receipt,
        ..
    } = sample("normal");
    let used = Instruction {
        name: "分段细查".into(),
        version: 3,
        text: fs::read_to_string(&prompt).unwrap(),
    };
    let step = order.steps.iter_mut().find(|step| step.id == "find");
    step.unwrap().instructions = vec![used.clone()];
    receipt.instructions = vec![used.clone()];
    let (kept_order, kept_receipt) = (dir.join("order.json"), dir.join("receipt.json"));
    fs::write(&kept_order, serde_json::to_vec(&order).unwrap()).unwrap();
    fs::write(&kept_receipt, serde_json::to_vec(&receipt).unwrap()).unwrap();

    fs::remove_file(&prompt).unwrap();
    let read: WorkOrder = serde_json::from_slice(&fs::read(&kept_order).unwrap()).unwrap();
    assert_eq!(read, order);
    let find = read.steps.iter().find(|step| step.id == "find").unwrap();
    assert_eq!(find.instructions[0].text, words);
    let read: Receipt = serde_json::from_slice(&fs::read(&kept_receipt).unwrap()).unwrap();
    assert_eq!(read, receipt);
    assert_eq!(read.instructions[0].text, words);

    // 只记了名字和版本的不收。
    refused::<Instruction>(json!({ "name": "close_check.md", "version": 3 }));
}

#[test]
fn the_samples_are_written_the_way_the_types_write_them() {
    let mut seen = BTreeSet::new();
    for (name, text) in SAMPLES {
        let written: Value = serde_json::from_str(text).unwrap();
        let read = sample(name);
        assert_eq!(serde_json::to_value(&read).unwrap(), written, "{name}");
        assert!(seen.insert((read.order.task, read.order.key.clone())));
        assert_eq!(written["order"]["format"], WORK_FORMAT, "{name}");
        assert_eq!(written["receipt"]["format"], WORK_FORMAT, "{name}");
    }
    assert_eq!(seen.len(), 4);
}

fn units(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

#[test]
fn every_receipt_answers_its_order() {
    for (name, _) in SAMPLES {
        let Sample { order, receipt, .. } = sample(name);
        assert_eq!(receipt.task, order.task, "{name}");
        assert_eq!(receipt.order, order.key, "{name}");
        assert_eq!(receipt.work, order.work, "{name}");
        assert_eq!(receipt.target, order.target, "{name}");
        // 说得出做的是哪一稿、哪一版，就是开工时冻结的那一份。
        assert_eq!(receipt.round, order.grant.round, "{name}");
        assert_eq!(receipt.version, order.grant.version, "{name}");

        // 步骤只收排在前面的，步骤号不重。
        let mut before = BTreeSet::new();
        for step in &order.steps {
            assert!(step.takes.iter().all(|id| before.contains(id)), "{name}");
            assert!(before.insert(step.id.clone()), "{name}");
            // 调模型的步骤都带着说明的正文。
            let calls = step.op.name().starts_with("llm.");
            assert_eq!(calls, !step.instructions.is_empty(), "{name}");
            assert!(step.instructions.iter().all(|one| !one.text.is_empty()));
            // 参数是给这个算子的。
            let fits = |params: &Params| params.op() == step.op;
            assert!(step.params.as_ref().is_none_or(fits), "{name}");
        }
        assert!(!order.depends_on.contains(&order.key), "{name}");

        // 交文档的说得出是哪一种，不交的不写。
        let writes = order
            .steps
            .iter()
            .any(|step| step.op == Operator::EmitDocument);
        assert_eq!(writes, order.document.is_some(), "{name}");

        // 没核的地方都写明了，不会不声不响地少一块。
        let gaps = receipt.ending.gaps();
        let accounted = |span| {
            receipt.checked.contains(span) || gaps.iter().any(|gap| gap.spans.contains(span))
        };
        assert!(order.spans.iter().all(accounted), "{name}");
        // 说的是哪一步，那一步真的在单子里。
        let known = |gap: &Gap| gap.step.as_ref().is_none_or(|id| before.contains(id));
        assert!(gaps.iter().all(known), "{name}");

        // 标准的依据带着原文，原文和位置对得上。
        let standard = order.work.standard().unwrap();
        let parts = standard.parts.iter().map(|part| &part.standard);
        for one in parts.chain([&standard.book]) {
            assert!(!one.basis.is_empty(), "{name}");
            for quoted in one.basis.iter().filter_map(|basis| basis.seen.as_ref()) {
                assert_eq!(quoted.at.end - quoted.at.start, units(&quoted.quote));
            }
        }
    }
}

#[test]
fn the_four_samples_are_the_four_cases() {
    let normal = sample("normal");
    assert_eq!(normal.receipt.ending, Ending::Done {});
    assert!(!normal.order.depends_on.is_empty());
    let found = |sample: &Sample| {
        let mut counts = sample.receipt.products.iter().filter_map(|one| match one {
            Product::Findings { found, unsourced } => Some((*found, *unsourced)),
            _ => None,
        });
        counts.next()
    };
    assert_eq!(found(&normal), Some((2, 0)));

    // 越权和缺工具都是没开始：什么也没交，也不说“没有发现”。
    let beyond = sample("out_of_bounds");
    let missing = sample("tool_missing");
    for one in [&beyond, &missing] {
        let Ending::Interrupted { gaps } = &one.receipt.ending else {
            panic!("没做成的不能说做完了：{}", one.case);
        };
        assert!(!gaps.is_empty());
        assert!(one.receipt.products.is_empty() && one.receipt.checked.is_empty());
        assert!(one.receipt.instructions.is_empty(), "没有发过，就没有用过");
    }
    let GapWhy::OpNotAllowed { op } = beyond.receipt.ending.gaps()[0].why else {
        panic!("越权要说清越在哪里");
    };
    assert!(beyond.order.steps.iter().any(|step| step.op == op));
    let GapWhy::ToolMissing { need } = missing.receipt.ending.gaps()[0].why else {
        panic!("缺工具要说清缺哪一样");
    };
    assert!(missing.order.steps.iter().any(|step| step.needs == [need]));

    // 没有来源的照样交，另外数出来。
    let unsourced = sample("no_source");
    assert_eq!(unsourced.receipt.ending, Ending::Done {});
    let (all, bare) = found(&unsourced).unwrap();
    assert!(0 < bare && bare < all);
}

/// 说做完了，又带着缺口：不能把缺口悄悄丢掉、读成做完了。
#[test]
fn done_with_a_gap_is_not_read_as_done() {
    let gap = json!([{ "step": null, "spans": [], "why": { "kind": "outside_grant" } }]);
    let read: Ending = serde_json::from_value(json!({ "state": "done" })).unwrap();
    assert_eq!(read, Ending::Done {});
    refused::<Ending>(json!({ "state": "done", "gaps": gap }));
    // 停下了而不说缺哪里，也不收。
    refused::<Ending>(json!({ "state": "interrupted" }));
    refused::<Work>(json!({ "kind": "set_standard", "skip_check": true }));
    refused::<GapWhy>(json!({ "kind": "outside_grant", "need": "tool_loop" }));
    refused::<StandardPart>(json!({ "part": "verse", "chapters": [] }));
}

/// 模型排的单、存着的单里多出认不得的一项，不能装作没看见。
#[test]
fn an_order_with_something_unknown_is_not_read() {
    let kept = serde_json::to_value(sample("normal").order).unwrap();
    for (place, value) in [("/budget", json!(1)), ("/steps/0/run", json!("rm -rf /"))] {
        let mut more = kept.clone();
        let (inside, field) = place.rsplit_once('/').unwrap();
        more.pointer_mut(inside).unwrap()[field] = value;
        refused::<WorkOrder>(more);
    }
    let mut unknown = kept.clone();
    unknown["steps"][0]["op"] = "fetch.web_search".into();
    refused::<WorkOrder>(unknown);
}

/// 四个去向就是设计里那四个，先后也一样。
#[test]
fn the_channels_are_the_ones_in_the_design() {
    let line = DESIGN
        .lines()
        .find(|line| line.starts_with("四通道对调模型步输入的限制"))
        .unwrap();
    let mut rest = line;
    for channel in Channel::ALL {
        let name = serde_json::to_value(channel).unwrap();
        let written = format!("`{}`（", name.as_str().unwrap());
        (_, rest) = rest.split_once(&written).expect("设计里没有这个去向");
    }
    let rows = table("### 3.3");
    let written: Vec<_> = rows.iter().map(|row| row[0].clone()).collect();
    assert_eq!(names(Seal::ALL), written);
}

/// 以后的写法、以前的写法，都不猜着读。
#[test]
fn a_record_in_another_format_is_refused_whole() {
    let one = sample("normal");
    for record in [
        serde_json::to_value(&one.order).unwrap(),
        serde_json::to_value(&one.receipt).unwrap(),
    ] {
        let order = record.get("order").is_none();
        for format in [json!(0), json!(2), json!("1"), json!(null)] {
            let mut other = record.clone();
            other["format"] = format;
            if order {
                refused::<WorkOrder>(other);
            } else {
                refused::<Receipt>(other);
            }
        }
        let mut without = record.clone();
        without.as_object_mut().unwrap().remove("format").unwrap();
        if order {
            refused::<WorkOrder>(without);
        } else {
            refused::<Receipt>(without);
        }
    }
}

/// 取消了、没有做成的，都不会读成做完了；每一种原因都说得进缺口里。
#[test]
fn every_way_to_stop_says_what_was_left() {
    let mut seen = BTreeSet::new();
    for why in GapWhy::every() {
        let gap = Gap {
            step: None,
            spans: vec![],
            why,
        };
        for ending in [
            Ending::DoneWithGaps {
                gaps: vec![gap.clone()],
            },
            Ending::Interrupted {
                gaps: vec![gap.clone()],
            },
            Ending::Cancelled {
                gaps: vec![gap.clone()],
            },
            Ending::Failed {
                gaps: vec![gap.clone()],
            },
        ] {
            assert_eq!(ending.gaps(), std::slice::from_ref(&gap));
            assert_ne!(ending.state(), TaskState::Done);
            let kept = serde_json::to_value(&ending).unwrap();
            // 收尾的名字就是状态的名字。
            assert_eq!(kept["state"], serde_json::to_value(ending.state()).unwrap());
            assert_eq!(serde_json::from_value::<Ending>(kept).unwrap(), ending);
            seen.insert(format!("{:?}", ending.state()));
        }
    }
    assert_eq!(seen.len(), 4);
    for state in ["cancelled", "failed", "done_with_gaps"] {
        refused::<Ending>(json!({ "state": state }));
    }
    // 三类暂停和本机存储故障，每一类都有原因归得进去。
    let paused: BTreeSet<_> = GapWhy::every().iter().filter_map(GapWhy::pause).collect();
    assert_eq!(paused, Pause::ALL.into());
}

/// 步骤的参数只认写明的几种：给错了地方、多带一项都读不进来。
#[test]
fn step_params_are_only_the_ones_written_down() {
    let params =
        json!({ "for": "fetch.paragraphs", "select": "changed", "spans": [], "around": 0 });
    let read: Params = serde_json::from_value(params.clone()).unwrap();
    assert_eq!(read.op(), Operator::FetchParagraphs);
    let mut more = params.clone();
    more["regex"] = ".*".into();
    refused::<Params>(more);
    refused::<Params>(json!({ "for": "llm.run_skill", "select": "window" }));
    // 条件不许写表达式。
    refused::<Params>(json!({ "for": "control.when", "when": "findings > 3" }));
    let mut names = BTreeSet::new();
    for one in [
        read,
        Params::ChapterSample {
            by: SampleBy::ALL.to_vec(),
            chapters: 3,
            avoid_spoilers: true,
        },
        Params::SentenceScan { words: vec![] },
        Params::When {
            when: When::HasInput,
        },
    ] {
        let kept = serde_json::to_value(&one).unwrap();
        assert_eq!(kept["for"], one.op().name());
        assert_eq!(serde_json::from_value::<Params>(kept).unwrap(), one);
        names.insert(one.op());
    }
    assert_eq!(names.len(), 4);
}

/// 输入表里说得出哪些变了要重判，也记得下“当时没有搜到”。
#[test]
fn an_input_table_remembers_what_was_not_there() {
    let one = |read, weight| Input { read, weight };
    let table = ResultInputs {
        result: ResultRef::Document {
            document: DocumentId::random(),
            version: 2,
        },
        inputs: vec![
            one(
                Seen::Paragraph {
                    paragraph: ParagraphId::random(),
                    digest: digest(1),
                },
                Weight::Decisive,
            ),
            one(
                Seen::Fact {
                    fact: "3/12".into(),
                    digest: digest(2),
                },
                Weight::Reference,
            ),
            one(
                Seen::NotFound {
                    word: "旧怀表".into(),
                },
                Weight::Decisive,
            ),
        ],
    };
    let kept = serde_json::to_value(&table).unwrap();
    assert_eq!(kept["inputs"][2]["read"]["kind"], "not_found");
    assert_eq!(
        serde_json::from_value::<ResultInputs>(kept.clone()).unwrap(),
        table
    );
    // 没搜到的没有内容可摘；读到了的一定有。
    let with = json!({ "kind": "not_found", "word": "旧怀表", "digest": digest(3) });
    refused::<Seen>(with);
    refused::<Seen>(json!({ "kind": "word", "word": "旧怀表" }));
    // 决定性还是参考性，不许空着。
    let mut unsaid = kept["inputs"][0].clone();
    unsaid.as_object_mut().unwrap().remove("weight").unwrap();
    refused::<Input>(unsaid);
    // 种类的名字和存的一样。
    for input in &table.inputs {
        let kind = serde_json::to_value(input.read.kind()).unwrap();
        assert_eq!(serde_json::to_value(&input.read).unwrap()["kind"], kind);
    }
}

/// 五种档案条目各存各的，取不到的写“不明”，读回来一样。
#[test]
fn archive_entries_survive_being_stored() {
    fn kept<T: serde::Serialize + DeserializeOwned + PartialEq + Debug>(one: T) {
        let value = serde_json::to_value(&one).unwrap();
        assert_eq!(serde_json::from_value::<T>(value.clone()).unwrap(), one);
        let mut more = value;
        more["score"] = 95.into();
        refused::<T>(more);
    }
    let chapter = ChapterId::random();
    let who = |number| MentionKey { chapter, number };
    let at = || Place {
        chapter,
        paragraph: ParagraphId::random(),
        start: 0,
        end: 6,
        fingerprint: "ab12".into(),
    };
    kept(Fact {
        mention: who(1),
        subject: "周家二姐".into(),
        attribute: Attribute::Age,
        value: "十九".into(),
        normalized: Some("19".into()),
        time: BookTime::default(),
        said_by: None,
        layer: Layer::Unknown,
        age_basis: AgeBasis::Nominal,
        at: Some(at()),
    });
    kept(Event {
        gist: "渡船误了时辰".into(),
        who: vec![who(1), who(2)],
        place: None,
        time: BookTime {
            text: Some("入伏那天".into()),
            ..BookTime::default()
        },
        at: None,
    });
    kept(Thread {
        gist: "怀表在谁手里".into(),
        opened: Some(at()),
        closed: None,
    });
    kept(Reveal {
        secret: "摆渡人就是当年的学徒".into(),
        chapter,
        at: None,
    });
    kept(MergeDecision {
        id: 0,
        first: who(1),
        second: who(2),
        verdict: Verdict::Unsure,
        revealed: None,
        by: DecidedBy::Model,
        basis: "称呼不同，拿不准".into(),
        revoked: false,
    });
    kept(MergeDecision {
        id: 7,
        first: who(1),
        second: who(2),
        verdict: Verdict::SameFrom,
        revealed: Some(at()),
        by: DecidedBy::Model,
        basis: "摆渡人自己说破了身份".into(),
        revoked: false,
    });
}

/// 没有把握分：协议里只有三档，多写一个分数读不进筛选条件。
#[test]
fn there_is_no_score_for_how_sure() {
    use crate::ops::findings::{FindingFilter, Sureness};
    assert_eq!(json!(Sureness::ALL), json!(["certain", "likely", "doubt"]));
    let mut filter = serde_json::to_value(FindingFilter::default()).unwrap();
    filter["min_confidence"] = 80.into();
    refused::<FindingFilter>(filter);
}

/// 读好的值写出来再认，还是它自己；差一点的都认不出，不猜。
#[test]
fn settled_values_read_back_as_written() {
    let name = || "怀表".to_owned();
    let date = |text: &str| Date::parse(text).unwrap();
    let mut said = vec![
        (Attribute::Age, Said::Age(17, 17)),
        (Attribute::Age, Said::Age(40, 49)),
        (Attribute::Birth, Said::Born(date("1911"), date("1911"))),
        (
            Attribute::Birth,
            Said::Born(date("农历1911-11"), date("农历1912-01")),
        ),
        (Attribute::Whereabouts, Said::Where(vec!["茶馆".into()])),
        (
            Attribute::Whereabouts,
            Said::Where(vec!["上海".into(), "闸北".into()]),
        ),
        (Attribute::Role, Said::Role("教员".into(), None)),
        (Attribute::Address, Said::Called(None, Some(3))),
    ];
    let life = Life::ALL.iter();
    said.extend(life.map(|one| (Attribute::Alive, Said::Life(*one))));
    let body = Body::ALL.iter();
    said.extend(body.map(|one| (Attribute::Health, Said::Body("左腿".into(), *one))));
    let hold = Hold::ALL.iter();
    said.extend(hold.map(|one| (Attribute::Possession, Said::Hold(name(), *one))));
    let kin = Kin::ALL.iter();
    said.extend(kin.map(|one| (Attribute::Kinship, Said::Kin(*one, "周敏".into()))));
    let tense = Tense::ALL.iter();
    said.extend(tense.map(|one| (Attribute::Role, Said::Role("教员".into(), Some(*one)))));
    let root = Root::ALL.iter();
    said.extend(root.map(|one| (Attribute::Origin, Said::Root(*one, "绍兴".into()))));
    let sex = Sex::ALL.iter();
    said.extend(sex.map(|one| (Attribute::Address, Said::Called(Some(*one), None))));
    let mut seen = BTreeSet::new();
    for (attribute, said) in said {
        for corrects in [false, true] {
            let said = said.clone();
            let norm = Norm { corrects, said };
            let text = norm.to_string();
            assert_eq!(Norm::parse(attribute, &text), Some(norm), "{text}");
            assert!(seen.insert((attribute, text.clone())), "写重了：{text}");
        }
    }
    let written = BTreeSet::from_iter(Kin::ALL.iter().map(|one| one.word()));
    assert_eq!(written.len(), Kin::ALL.len());

    use Attribute as A;
    for (attribute, text) in [
        (A::Age, "十七"),
        (A::Age, "+17"),
        (A::Age, "49-40"),
        (A::Age, "17|周岁"),
        (A::Age, ""),
        (A::Birth, "1911-13"),
        (A::Birth, "1911年"),
        (A::Alive, "没抢救过来"),
        (A::Alive, "死亡|战死"),
        (A::Health, "左腿"),
        (A::Health, "|失去"),
        (A::Health, "左腿|截肢"),
        (A::Possession, "怀表|不明"),
        (A::Possession, "怀表|失去|1937"),
        (A::Kinship, "周敏的父亲"),
        (A::Kinship, "父亲"),
        (A::Kinship, "父亲|不明"),
        (A::Whereabouts, "上海//闸北"),
        (A::Role, "教员|以前"),
        (A::Address, "不明|不明"),
        (A::Address, "女"),
        (A::Origin, "绍兴"),
        (A::Appearance, "高个子"),
        (A::Knowledge, "知道"),
        (A::Other, "别的"),
    ] {
        assert_eq!(Norm::parse(attribute, text), None, "{text}");
    }
}

#[test]
fn moments_read_back_as_written() {
    for text in [
        "1937",
        "-221",
        "1937-07",
        "1937-07-07",
        "1937-07-07 上午",
        "民国26-07",
        "光绪27-08-03",
        "农历1937-12-08",
        "农历1937-闰03",
        "农历民国26-闰03-08 深夜",
        "+3天",
        "-2年",
        "+0天",
        "+10个月@7",
        "+5小时",
    ] {
        let moment = Moment::parse(text);
        let written = moment.map(|one| one.to_string());
        assert_eq!(written.as_deref(), Some(text));
    }
    for one in Unit::ALL {
        let moment = Moment::Since {
            count: 2,
            unit: *one,
            anchor: None,
        };
        assert_eq!(Moment::parse(&moment.to_string()), Some(moment));
    }
    for one in Part::ALL {
        let text = format!("1937-07-07 {}", one.word());
        assert_eq!(Date::parse(&text).unwrap().part, Some(*one));
    }
    assert_eq!(
        Moment::parse("1937-7-7").map(|one| one.to_string()),
        Some("1937-07-07".into())
    );
    for text in [
        "",
        "三天后",
        "3天",
        "+天",
        "+-3天",
        "+3周",
        "+3天@",
        "1937@7",
        "1937-07 上午",
        "1937-07-07 茶时",
        "1937-闰03",
        "1937-00",
        "1937-07-32",
        "1937-07-07-01",
        "民国",
        "民国-5",
        "0",
        "几天前",
    ] {
        assert_eq!(Moment::parse(text), None, "{text}");
    }
}
