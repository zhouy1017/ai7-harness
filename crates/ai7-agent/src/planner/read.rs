//! 把模型的答复读成计划的样子：只认固定的字段，多的、重的、缺的、写错种类的一次全列出来。
//!
//! 不用 `#[derive(Deserialize)]`：它碰到第一处错就停，也说不出错在第几张单。

use std::{collections::BTreeMap, fmt};

use ai7_skills::core::Problem;
use serde::{
    Deserialize, Deserializer,
    de::{MapAccess, SeqAccess, Visitor},
};

use super::{
    tuning::{ECHO_CHARS, SAID_CHARS},
    words::{has_words, one_line},
};

/// 收集问题。
#[derive(Debug, Default)]
pub(super) struct Found(pub Vec<Problem>);

impl Found {
    pub fn add(
        &mut self,
        code: &'static str,
        at: impl Into<String>,
        why: impl Into<String>,
        next: &'static str,
    ) {
        self.0.push(Problem {
            code,
            at: at.into(),
            why: why.into(),
            next,
        });
    }
}

/// 照抄模型写的几个字，压成一行，太长的截短并写明。
pub(super) fn echo(text: &str) -> String {
    let line = one_line(text);
    match line.char_indices().nth(ECHO_CHARS) {
        Some((end, _)) => format!("“{}……”", &line[..end]),
        None => format!("“{line}”"),
    }
}

/// 读进来的 JSON。对象里写重了的都留着，好报出来。
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Json {
    Null,
    Bool,
    Number(Option<u64>),
    Text(String),
    List(Vec<Self>),
    Map(Vec<(String, Self)>),
}

impl Json {
    const fn kind(&self) -> &'static str {
        match self {
            Self::Null => "空值",
            Self::Bool => "是非",
            Self::Number(_) => "数字",
            Self::Text(_) => "文字",
            Self::List(_) => "清单",
            Self::Map(_) => "对象",
        }
    }
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Any;

        impl<'de> Visitor<'de> for Any {
            type Value = Json;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<Json, E> {
                Ok(Json::Null)
            }
            fn visit_bool<E>(self, _: bool) -> Result<Json, E> {
                Ok(Json::Bool)
            }
            fn visit_u64<E>(self, number: u64) -> Result<Json, E> {
                Ok(Json::Number(Some(number)))
            }
            fn visit_i64<E>(self, number: i64) -> Result<Json, E> {
                Ok(Json::Number(number.try_into().ok()))
            }
            fn visit_f64<E>(self, _: f64) -> Result<Json, E> {
                Ok(Json::Number(None))
            }
            fn visit_str<E>(self, text: &str) -> Result<Json, E> {
                Ok(Json::Text(text.to_owned()))
            }
            fn visit_string<E>(self, text: String) -> Result<Json, E> {
                Ok(Json::Text(text))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut from: A) -> Result<Json, A::Error> {
                let mut list = Vec::new();
                while let Some(one) = from.next_element()? {
                    list.push(one);
                }
                Ok(Json::List(list))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut from: A) -> Result<Json, A::Error> {
                let mut map = Vec::new();
                while let Some(one) = from.next_entry()? {
                    map.push(one);
                }
                Ok(Json::Map(map))
            }
        }

        from.deserialize_any(Any)
    }
}

/// 模型写的计划。认不出的项空着，问题已经记下。
#[derive(Debug, Default)]
pub(super) struct Draft {
    pub intent: String,
    pub constraints: Vec<Said>,
    pub orders: Vec<DraftOrder>,
    pub drop: Vec<Said>,
    pub lacks: Vec<DraftLack>,
}

/// 一段字，和它写在哪里。
#[derive(Debug)]
pub(super) struct Said {
    pub at: String,
    pub text: String,
}

#[derive(Debug)]
pub(super) struct DraftOrder {
    pub at: String,
    pub key: Option<String>,
    pub fragment: Option<String>,
    /// 哪一步，要调的几样。
    pub params: Vec<(String, Json)>,
    pub scope: Vec<Said>,
    pub depends_on: Vec<Said>,
    pub gap_ref: Vec<Said>,
    pub instead_of: Vec<Said>,
}

#[derive(Debug)]
pub(super) struct DraftLack {
    pub at: String,
    pub need: Option<String>,
    pub why: Option<String>,
    pub gap_ref: Vec<Said>,
    pub instead_of: Vec<Said>,
}

/// 有的模型爱在外面套一层代码框。
fn unfenced(text: &str) -> &str {
    let text = text.trim();
    text.strip_prefix("```")
        .and_then(|rest| rest.strip_suffix("```"))
        .and_then(|rest| rest.split_once('\n'))
        .map_or(text, |(_, inner)| inner.trim())
}

pub(super) fn read(reply: &str, found: &mut Found) -> Option<Draft> {
    let json: Json = match serde_json::from_str(unfenced(reply)) {
        Ok(json) => json,
        Err(error) => {
            let at = format!("第 {} 行第 {} 列", error.line(), error.column());
            let why = "这里读不成 JSON";
            found.add(
                "E_SCHEMA_VERSION",
                at,
                why,
                "只交一个 JSON 对象，不加别的字",
            );
            return None;
        }
    };
    let known = ["intent", "constraints", "orders", "drop", "cannot_do"];
    let mut top = Fields::of(&json, "", &known, found)?;
    Some(Draft {
        intent: top.text("intent", found).unwrap_or_default(),
        constraints: top.texts("constraints", false, found),
        orders: top
            .list("orders", true, found)
            .into_iter()
            .filter_map(|(at, one)| order(one, &at, found))
            .collect(),
        drop: top.texts("drop", false, found),
        lacks: top
            .list("cannot_do", false, found)
            .into_iter()
            .filter_map(|(at, one)| lack(one, &at, found))
            .collect(),
    })
}

fn order(json: &Json, at: &str, found: &mut Found) -> Option<DraftOrder> {
    let known = [
        "key",
        "fragment",
        "params",
        "scope",
        "depends_on",
        "gap_ref",
        "instead_of",
    ];
    let mut fields = Fields::of(json, at, &known, found)?;
    let params = match fields.take("params") {
        None => vec![],
        Some(Json::Map(steps)) => steps.clone(),
        Some(other) => {
            wrong(&fields.place("params"), "按步骤写的对象", other, found);
            vec![]
        }
    };
    Some(DraftOrder {
        key: fields.text("key", found),
        fragment: fields.text("fragment", found),
        params,
        scope: fields.texts("scope", true, found),
        depends_on: fields.texts("depends_on", false, found),
        gap_ref: fields.texts("gap_ref", true, found),
        instead_of: fields.texts("instead_of", false, found),
        at: at.to_owned(),
    })
}

fn lack(json: &Json, at: &str, found: &mut Found) -> Option<DraftLack> {
    let known = ["need", "why", "gap_ref", "instead_of"];
    let mut fields = Fields::of(json, at, &known, found)?;
    let instead_of = fields.texts("instead_of", false, found);
    Some(DraftLack {
        need: fields.text("need", found),
        why: fields.text("why", found),
        // 说哪张旧单做不到的，接的就是它那几条。编辑全撤回了的，也没有编号可写。
        gap_ref: fields.texts("gap_ref", instead_of.is_empty(), found),
        instead_of,
        at: at.to_owned(),
    })
}

fn wrong(at: &str, wanted: &str, given: &Json, found: &mut Found) {
    let why = format!("要的是{wanted}，写的是{}", given.kind());
    found.add("E_TYPE_MISMATCH", at, why, "照约定的格式改");
}

/// 一个对象拆开以后。
pub(super) struct Fields<'a> {
    at: String,
    fields: BTreeMap<&'a str, &'a Json>,
}

impl<'a> Fields<'a> {
    /// `at` 空的是最外面那一层。
    pub fn of(json: &'a Json, at: &str, known: &[&str], found: &mut Found) -> Option<Self> {
        let here = if at.is_empty() { "整份答复" } else { at };
        let Json::Map(written) = json else {
            wrong(here, "一个对象", json, found);
            return None;
        };
        let mut fields = BTreeMap::new();
        for (name, value) in written {
            if !known.contains(&name.as_str()) {
                let why = match known {
                    [] => format!("这里什么都不能写，多了 {}", echo(name)),
                    _ => format!("多了 {}，只认 {}", echo(name), known.join("、")),
                };
                found.add("E_UNKNOWN_FIELD", here, why, "删掉这一项");
            } else if fields.insert(name.as_str(), value).is_some() {
                let why = format!("{name} 写了两次");
                found.add("E_UNKNOWN_FIELD", here, why, "只留一处");
            }
        }
        Some(Self {
            at: at.to_owned(),
            fields,
        })
    }

    pub fn place(&self, name: &str) -> String {
        if self.at.is_empty() {
            name.to_owned()
        } else {
            format!("{}.{name}", self.at)
        }
    }

    pub fn has(&self, name: &str) -> bool {
        self.fields.get(name).is_some_and(|one| **one != Json::Null)
    }

    /// 空值当作没有写。
    pub fn take(&mut self, name: &str) -> Option<&'a Json> {
        self.fields.remove(name).filter(|one| **one != Json::Null)
    }

    fn missing(&self, name: &str, found: &mut Found) {
        found.add("E_MISSING_FIELD", self.place(name), "没有写", "补上这一项");
    }

    /// 必写的一段字。
    fn text(&mut self, name: &str, found: &mut Found) -> Option<String> {
        match self.take(name) {
            Some(Json::Text(text)) if has_words(text) => {
                if text.chars().count() > SAID_CHARS {
                    let why = format!("太长，最多 {SAID_CHARS} 个字");
                    found.add("E_TYPE_MISMATCH", self.place(name), why, "写短一些");
                }
                return Some(text.clone());
            }
            Some(Json::Text(_)) | None => self.missing(name, found),
            Some(other) => wrong(&self.place(name), "文字", other, found),
        }
        None
    }

    /// 一列，连同每一样写在哪里。必写的至少要有一样，只有 `orders` 可以是空的一列。
    fn list(&mut self, name: &str, must: bool, found: &mut Found) -> Vec<(String, &'a Json)> {
        let place = self.place(name);
        match self.take(name) {
            Some(Json::List(list)) => {
                if must && list.is_empty() && name != "orders" {
                    self.missing(name, found);
                }
                let at = |(at, one)| (format!("{place}[{at}]"), one);
                return list.iter().enumerate().map(at).collect();
            }
            None if must => self.missing(name, found),
            None => {}
            Some(other) => wrong(&place, "清单", other, found),
        }
        vec![]
    }

    /// 一列字。写重了的报出来，只留一个。
    pub fn texts(&mut self, name: &str, must: bool, found: &mut Found) -> Vec<Said> {
        let mut said: Vec<Said> = Vec::new();
        for (at, one) in self.list(name, must, found) {
            match one {
                Json::Text(text) if said.iter().any(|before| before.text == *text) => {
                    let why = format!("{} 写了两次", echo(text));
                    found.add("E_UNKNOWN_FIELD", at, why, "只留一处");
                }
                Json::Text(text) => said.push(Said {
                    at,
                    text: text.clone(),
                }),
                other => wrong(&at, "文字", other, found),
            }
        }
        said
    }

    /// 一个整数。
    pub fn number(&mut self, name: &str, found: &mut Found) -> Option<u32> {
        match self.take(name)? {
            Json::Number(Some(number)) if u32::try_from(*number).is_ok() => {
                return u32::try_from(*number).ok();
            }
            Json::Number(_) => {
                let at = self.place(name);
                found.add("E_TYPE_MISMATCH", at, "不是能用的整数", "写一个整数");
            }
            other => wrong(&self.place(name), "数字", other, found),
        }
        None
    }
}
