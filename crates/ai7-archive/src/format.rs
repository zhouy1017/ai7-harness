//! 读章固定说明、格式及逐条校验。四家服务商、三个客户端的实际遵从情况【待验】。
use std::sync::LazyLock;

use ai7_protocol::work::norm::{Body, Hold, Kin, Life, Part, Root, Sex, Tense, Unit};
use serde_json::{Value, json};

pub(crate) static FORMAT: LazyLock<(String, Value)> = LazyLock::new(build);

fn object(properties: Value) -> Value {
    let required: Vec<_> = properties.as_object().unwrap().keys().collect();
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}
fn array(items: Value) -> Value {
    json!({"type":"array","items":items})
}
fn choices(words: &[&str]) -> Value {
    json!({"type":"string","enum":words})
}

fn build() -> (String, Value) {
    let mut instructions=String::from("只记本章明写的事实，不作判断。全部字段必填，多余字段不要写。没有的文字用空串，数字用 -1，开关用 false，列表用空数组。交齐后 end 填 true。
summary 写梗概。people 的 key 用 n1、n2 依次编号，names 列书中的称呼。who 用这些短号，subject 写书中的主体，value 留原话，voice 标叙述层，said_by 写说话人。p 是段落序号，从 1 数，quote 抄能在这段唯一定位的原文。
facts 每处说法一条。只拆出下面的部件，不拼规范值，不换算、不推算。只填该类用到的格，书里自己更正前文时 parts.corrects 填 true。
年龄在 parts.min、max 填数字，确数两头相同，约数写范围，age_basis 只记明说的口径。出生填 birth。
生死 life 记到这里时怎么样了，传闻已死和后来揭明原来没死分开。伤病 body 配 detail 写身体部位；持有物 hold 配 detail 写东西，原物找回和另有一件分开。
亲属关系 kin 写主体是对方的什么人，detail 写对方在书里的称呼，不写短号。师徒、结拜、干亲不算。称呼用 sex 和 rank（排行），知道哪项填哪项。
所在地 places 按从大到小列本人当时在的地方，葬在、想去、籍贯都不算。身份职务 detail 写职务，眼下在任的 tense 留空，曾任、新任、将任或冒充要标。籍贯出身用 root 分类，detail 写内容。外貌、知情、其他只留原话。
events 的 gist 写发生什么，place 写地点。who 只列当时在场的人，被说起、被想念的人和办后事的死者不列。死、伤、丢东西记成事件时，同时另记一条事实。
time.text 写时间原话。具体时间 kind 填 absolute，和 birth 一样按 cal、era、year、month、leap、day、part 拆写，闰月才填 true，区间另一头用 end_ 开头的格。保留年号、农历，不知道历法不猜。
相对时间 kind 填 relative，anchor 填从本章哪一处算起，用原数组中从 1 数的序号，事件 e1、事实 f1，找不到留空。dir 填 before 或 after，数量范围填 n_min、n_max，单位填 unit，几天、十来天、半年只抄时间原话，数量留空。含糊时间填 vague，不推算。
threads 写线索和埋下、收回两处，缺的一头 p 填 -1。reveals 写揭开的谜底。quotable、style 记段号和可引用理由、文风或口语线索。notes 记评估项、正反例和段号。\n");
    macro_rules! list {
        ($key:literal,$ty:ident) => {{
            let mut words = vec![""];
            words.extend($ty::ALL.iter().map(|v| v.word()));
            instructions.push_str(&format!("{}：{}\n", $key, words[1..].join("、")));
            choices(&words)
        }};
    }
    let s = json!({"type":"string"});
    let i = json!({"type":"integer"});
    let b = json!({"type":"boolean"});
    let parts = object(json!({
        "corrects":b,"min":i,"max":i,"rank":i,"detail":s,
        "life":list!("life",Life),"body":list!("body",Body),"hold":list!("hold",Hold),
        "kin":list!("kin",Kin),"tense":list!("tense",Tense),"root":list!("root",Root),"sex":list!("sex",Sex)
    }));
    let part = list!("part", Part);
    let mut date = json!({"cal":choices(&["","公历","农历"]),"era":s,
        "year":i,"month":i,"day":i,"leap":b,"part":part,
        "end_year":i,"end_month":i,"end_day":i,"end_leap":b,"end_part":part});
    let birth = object(date.clone());
    date.as_object_mut().unwrap().extend(
        json!({"text":s,
            "kind":choices(&["","absolute","relative","vague"]),"anchor":s,
            "dir":choices(&["","before","after"]),"n_min":i,"n_max":i,"unit":list!("unit",Unit)
        })
        .as_object()
        .unwrap()
        .clone(),
    );
    let time = object(date);
    let facts = object(json!({"who":s,"subject":s,
        "attr":choices(&["年龄","出生","身份职务","亲属关系","称呼","所在地","生死","伤病","持有物","外貌","籍贯出身","知情","其他"]),
        "value":s,"voice":choices(&["","叙述","对白","回忆","梦或假设"]),"said_by":s,
        "age_basis":choices(&["","周岁","虚岁"]),"parts":parts,"places":array(s.clone()),
        "birth":birth,"time":time,"p":i,"quote":s}));
    let events =
        object(json!({"gist":s,"who":array(s.clone()),"place":s,"time":time,"p":i,"quote":s}));
    let spot = object(json!({"p":i,"quote":s}));
    let pointed = array(object(json!({"p":i,"note":s})));
    let schema = object(
        json!({"summary":s,"people":array(object(json!({"key":s,"names":array(s.clone())}))),
        "facts":array(facts),"events":array(events),
        "threads":array(object(json!({"gist":s,"open":spot,"close":spot}))),
        "reveals":array(object(json!({"secret":s,"p":i,"quote":s}))),
        "quotable":pointed,"style":pointed,
        "notes":array(object(json!({"item":s,"good":b,"p":i}))),"end":b}),
    );
    (instructions, schema)
}

/// 顶层只看有没有交齐，数组里的坏条目另计，不能让一条错盖住整章。
pub(crate) fn complete(answer: &Value) -> bool {
    let fields = FORMAT.1["properties"].as_object().unwrap();
    answer["end"] == true
        && fields.iter().all(|(key, schema)| {
            if schema["type"] == "array" {
                answer[key].is_array()
            } else {
                conforms(&answer[key], schema)
            }
        })
}

/// 时间和事实各自验。时间坏了甚至没填，也不连带清空其余字段。
pub(crate) fn row_conforms(raw: &Value, group: &str) -> (bool, bool) {
    let fields = FORMAT.1["properties"][group]["items"]["properties"]
        .as_object()
        .unwrap();
    let rest = raw.as_object().is_some_and(|obj| {
        raw["p"]
            .as_u64()
            .is_some_and(|p| (1..=u64::from(u32::MAX)).contains(&p))
            && raw["quote"].as_str().is_some_and(|s| !s.trim().is_empty())
            && obj.keys().all(|k| fields.contains_key(k))
            && fields
                .iter()
                .all(|(k, s)| k == "time" || conforms(&raw[k], s))
    });
    (rest, conforms(&raw["time"], &fields["time"]))
}

/// 只走上面生成的有限层次。一条不合格式仍能单独取原话和出处。
fn conforms(v: &Value, schema: &Value) -> bool {
    match schema["type"].as_str() {
        Some("object") => {
            let fields = schema["properties"].as_object().unwrap();
            v.as_object().is_some_and(|obj| {
                obj.len() == fields.len() && fields.iter().all(|(k, s)| conforms(&v[k], s))
            })
        }
        Some("array") => v
            .as_array()
            .is_some_and(|a| a.iter().all(|v| conforms(v, &schema["items"]))),
        Some("string") => {
            v.is_string()
                && schema["enum"]
                    .as_array()
                    .is_none_or(|words| words.contains(v))
        }
        Some("integer") => v.is_i64(),
        Some("boolean") => v.is_boolean(),
        _ => false,
    }
}
